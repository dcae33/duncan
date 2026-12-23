import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tokensOf } from "../utils/claude-transcripts.js";
import { contextSizeOf, sumTokens } from "../utils/token-counts.js";
import { type ContextBudgetWarning, decideBudget, warningLine } from "./budget.js";

/**
 * The context governor's Claude Code sensor: the host half of the budget trigger.
 *
 * Claude Code runs it after every tool call (PostToolUse) with the session id and the transcript
 * path on stdin. It reads only the tail of the transcript for the latest assistant message's usage,
 * hands that context to the neutral budget rule with the highest step this session has already
 * been warned at, and at a crossing returns the host's additionalContext JSON — the one line the
 * agent sees. Below the cap, and at every step already warned, it returns nothing, so it costs no
 * tokens on the calls that do not cross.
 *
 * The posture is the turn marker's: this runs on every tool call, so every failure — malformed
 * stdin, a missing or unreadable transcript, a state file that will not parse or write — ends in
 * nothing returned and nothing thrown. Losing the state costs at most one repeated warning.
 *
 * A subagent's hook carries its parent's session id and transcript path plus its own `agent_id`; its
 * context is read from its own transcript, `{session}/subagents/agent-{agent_id}.jsonl` beside the
 * parent's, never the parent's, and its state is kept apart from the parent's.
 *
 * The warning is opt-in: the setting says whether nobody, only subagents, or every session sees it,
 * and when nobody does the sensor returns before reading anything.
 *
 * The adapter cannot tell which milestone a session serves, so the line it injects carries both
 * instructions (checkpoint with handoff on a milestone, otherwise stop and suggest a fresh session)
 * and the agent, which knows, follows the one that applies.
 */

/** Sensor state home relative to the repo root, beside the turn markers' store; gitignored. */
export const CONTEXT_BUDGET_STATE_PATH = "assistant/activity/context-budget.json";

/** Sessions not warned for this long are pruned when the state is written. */
export const STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The first tail read. A transcript's latest assistant record is almost always within it. */
export const TAIL_INITIAL_BYTES = 64 * 1024;

/**
 * The most a read takes from the end. Measured on real transcripts, the span from one assistant
 * record to the next is under 1.3 MB at the 99.9th percentile; the rare longer one (image-heavy
 * results) is a crossing noticed one tool call late, never a whole-file read.
 */
export const TAIL_MAX_BYTES = 4 * 1024 * 1024;

export interface SensorState {
  /** Per session key: the highest step warned and when. */
  sessions: Record<string, { step: number; ts: string }>;
}

export interface HookInput {
  sessionId: string;
  transcriptPath: string;
  /** Present when the tool call is a subagent's. */
  agentId?: string;
}

export interface LatestContext {
  context: number;
  /** How much of the file the read took from its end. */
  bytesRead: number;
}

export interface ContextBudgetOptions {
  rootDir: string;
  cap: number;
  /** Who sees the warning; the entry passes the configured setting. */
  warning: ContextBudgetWarning;
  /** Injected by tests; the entry passes the wall clock. */
  now?: Date;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

/**
 * The session id, transcript path and, for a subagent's call, agent id from the hook's stdin JSON,
 * or null when the transcript path is missing.
 */
export function hookInputOf(input: string): HookInput | null {
  try {
    const parsed = asObject(JSON.parse(input));
    const sessionId = parsed?.session_id;
    const transcriptPath = parsed?.transcript_path;
    if (typeof transcriptPath !== "string" || transcriptPath === "") return null;
    const hook: HookInput = { sessionId: typeof sessionId === "string" ? sessionId : "", transcriptPath };
    if (typeof parsed?.agent_id === "string" && parsed.agent_id !== "") hook.agentId = parsed.agent_id;
    return hook;
  } catch {
    return null;
  }
}

/**
 * The transcript a call's context is read from: a subagent's own file when the hook names an agent
 * id and points at the session's file, otherwise the path the hook gave.
 */
export function transcriptOf(hook: HookInput): string {
  if (hook.agentId === undefined) return hook.transcriptPath;
  const file = basename(hook.transcriptPath, ".jsonl");
  if (file === `agent-${hook.agentId}`) return hook.transcriptPath;
  return join(dirname(hook.transcriptPath), file, "subagents", `agent-${hook.agentId}.jsonl`);
}

/**
 * The key a session's state is kept under: the session id for the main thread, joined by the
 * subagent's transcript name for a subagent, so the parent and each subagent climb their own steps.
 * A subagent is known by its agent id, or by a transcript that is not the session's own file.
 */
export function sessionKeyOf(hook: HookInput): string {
  if (hook.agentId !== undefined) return `${hook.sessionId}/agent-${hook.agentId}`;
  const file = basename(hook.transcriptPath, ".jsonl");
  return file === hook.sessionId ? hook.sessionId : `${hook.sessionId}/${file}`;
}

/** The context of the latest assistant record with usage among complete lines, scanning back. */
function latestContextIn(text: string, fromFileStart: boolean): number | null {
  const lines = text.split("\n");
  // Unless the read began at the file's start, its first line is the cut-off end of an earlier one.
  const first = fromFileStart ? 0 : 1;
  for (let index = lines.length - 1; index >= first; index--) {
    const line = lines[index];
    if (!line.includes('"assistant"')) continue;
    let record: Json | null;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      continue;
    }
    if (record?.type !== "assistant") continue;
    const tokens = tokensOf(asObject(record.message)?.usage);
    // Synthetic host messages (an aborted request, an API error) carry no usage and say nothing.
    if (sumTokens(tokens) === 0) continue;
    return contextSizeOf(tokens);
  }
  return null;
}

/**
 * The latest context in a transcript, read from its end: a small tail first, doubled until an
 * assistant record with usage turns up, the file's start is reached, or the read limit is.
 */
export async function readLatestContext(
  transcriptPath: string,
  limits: { initialBytes?: number; maxBytes?: number } = {},
): Promise<LatestContext | null> {
  const maxBytes = limits.maxBytes ?? TAIL_MAX_BYTES;
  const handle = await open(transcriptPath, "r");
  try {
    const { size } = await handle.stat();
    for (let want = limits.initialBytes ?? TAIL_INITIAL_BYTES; ; want *= 2) {
      const length = Math.min(want, maxBytes, size);
      const start = size - length;
      const buffer = Buffer.alloc(length);
      if (length > 0) await handle.read(buffer, 0, length, start);
      const context = latestContextIn(buffer.toString("utf-8"), start === 0);
      if (context !== null) return { context, bytesRead: length };
      if (start === 0 || length >= maxBytes) return null;
    }
  } finally {
    await handle.close();
  }
}

/** The state file, tolerantly: anything missing or malformed reads as no sessions. */
export async function readSensorState(statePath: string): Promise<SensorState> {
  try {
    const sessions = asObject(asObject(JSON.parse(await readFile(statePath, "utf-8")))?.sessions) ?? {};
    const kept: SensorState["sessions"] = {};
    for (const [key, value] of Object.entries(sessions)) {
      const entry = asObject(value);
      if (typeof entry?.step === "number" && typeof entry.ts === "string") kept[key] = { step: entry.step, ts: entry.ts };
    }
    return { sessions: kept };
  } catch {
    return { sessions: {} };
  }
}

/** Write the state through a temporary file, dropping sessions older than the retention window. */
export async function writeSensorState(statePath: string, state: SensorState, now: Date): Promise<boolean> {
  try {
    const sessions: SensorState["sessions"] = {};
    for (const [key, entry] of Object.entries(state.sessions)) {
      if (now.getTime() - Date.parse(entry.ts) <= STATE_RETENTION_MS) sessions[key] = entry;
    }
    await mkdir(dirname(statePath), { recursive: true });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ sessions }, null, 2)}\n`, "utf-8");
    await rename(temporary, statePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * One sensor run: the hook's stdin in, the host output out — the PostToolUse additionalContext
 * JSON at a crossing, or the empty string. Never throws.
 */
export async function runContextBudget(input: string, options: ContextBudgetOptions): Promise<string> {
  try {
    if (options.warning === "off") return "";
    const hook = hookInputOf(input);
    if (hook === null) return "";
    const key = sessionKeyOf(hook);
    if (options.warning === "subagents" && key === hook.sessionId) return "";
    const latest = await readLatestContext(transcriptOf(hook));
    if (latest === null || !(latest.context > options.cap)) return "";

    const statePath = join(options.rootDir, CONTEXT_BUDGET_STATE_PATH);
    const state = await readSensorState(statePath);
    const decision = decideBudget({
      context: latest.context,
      cap: options.cap,
      highestWarned: state.sessions[key]?.step ?? null,
    });
    if (!decision.warn || decision.step === null) return "";

    const now = options.now ?? new Date();
    state.sessions[key] = { step: decision.step, ts: now.toISOString() };
    await writeSensorState(statePath, state, now);
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: warningLine({ context: latest.context, cap: options.cap }),
      },
    });
  } catch {
    return "";
  }
}
