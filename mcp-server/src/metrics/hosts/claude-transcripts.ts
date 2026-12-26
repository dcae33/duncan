import { lstat, readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { LARGEST_TRANSCRIPT_BYTES, type Json, type TranscriptFile, asNumber, asObject, byName, listSubagentFiles, listTranscriptFiles, tokensOf } from "../../utils/claude-transcripts.js";
import { commandTarget } from "../../utils/command-target.js";
import { type AgentEventTokens, contextSizeOf, sumTokens } from "../../utils/token-counts.js";
import {
  AGENT_EVENT_SCHEMA_VERSION,
  type AgentEvent,
  type AgentEventImages,
  workflowCallsOf,
} from "../agent-event.js";
import { NotPlainFile, readPlain, readPlainBytes } from "../../utils/plain-read.js";

/**
 * The Claude Code adapter: turns Claude Code's transcripts into neutral agent events. Finding the
 * files and reading what a person said and a session did is in utils/claude-transcripts.ts.
 *
 * The host keeps one JSONL file per session under ~/.claude/projects/<dir>/<session>.jsonl, and one
 * per subagent under <dir>/<session>/subagents/agent-<id>.jsonl with a meta file beside it. Four
 * facts about that format shape this reader:
 *
 *  - one API message is written as several assistant records, one per content block, each
 *    repeating the message id and the same usage — so usage is counted once per message id;
 *  - a tool call's result arrives later in a user record, matched by tool-use id — the pair gives
 *    the call's duration and its error flag;
 *  - images a tool returned (a screenshot, an image file read) sit in that result's content, with
 *    their dimensions in the record's tool-use result when the host knows them; the result's text
 *    sits there too, and is measured for its size and then dropped;
 *  - files are appended to while a session runs, so a read can stop anywhere, including between a
 *    call and its result. The reader reports where the next read should resume, holding back a
 *    final message whose calls are still open so it is read whole next time.
 *
 * Everything else in the file (titles, modes, snapshots, attachments) is ignored without being
 * counted as malformed; a line that does not parse is skipped and counted, never fatal.
 */

export const CLAUDE_CODE_HOST = "claude-code";

/**
 * Per-image token estimate when the dimensions are unknown: the ceiling the API resizes any image
 * down to (about 1.15 megapixels), so an unknown image is never under-counted.
 */
export const FIXED_IMAGE_TOKENS = 1600;

/** The API's long-edge limit; larger images are scaled down before they are tokenized. */
const MAX_IMAGE_EDGE = 1568;

/** Tokens for an image of the given size, by the API's published rule of width × height / 750. */
export function estimateImageTokens(width: number, height: number): number {
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(width, height));
  const tokens = Math.ceil((width * scale * (height * scale)) / 750);
  return Math.min(tokens, FIXED_IMAGE_TOKENS);
}

/** The tools that spawn a subagent; `Task` is the name older host versions used. */
export const SPAWN_TOOLS = new Set(["Agent", "Task"]);

/** Which input field names a call's target, per tool; the first one present wins. */
const TARGET_FIELDS = [
  "file_path",
  "notebook_path",
  "url",
  "pattern",
  "query",
  "skill",
  "subagent_type",
  "path",
];

export interface TranscriptReadOptions {
  /** Byte offset to start from; 0 (the default) reads the whole file and states its start. */
  offset?: number;
}

export interface TranscriptRead {
  events: AgentEvent[];
  /** Lines that did not parse as a record. */
  skipped: number;
  /** Assistant records whose usage had already been counted under the same message id. */
  messagesDeduplicated: number;
  /** Where the next read of this file should start. */
  resumeOffset: number;
  /** Earliest and latest record timestamps seen in this read. */
  firstTs?: string;
  lastTs?: string;
  /** The calls of the held final message whose results have not arrived: those still running. */
  running?: AgentEvent[];
}

/** The spawning call's id, from the meta file the host writes beside a subagent's transcript. */
async function spawningToolUseId(file: TranscriptFile): Promise<string | undefined> {
  const metaPath = join(dirname(file.path), `${basename(file.path, ".jsonl")}.meta.json`);
  try {
    const meta: unknown = JSON.parse(readPlain(metaPath));
    const id = (meta as Record<string, unknown> | null)?.toolUseId;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

interface MessageState {
  id: string;
  /** Byte offset of the message's first record, where a held-back read resumes. */
  offset: number;
  ts: string;
  cwd?: string;
  tokens: AgentEventTokens;
  calls: string[];
}

interface CallState {
  event: AgentEvent;
  issuedMs: number;
}

/** The bytes from `offset` to the end of the file; an offset past the end reads from the start. */
async function readTail(path: string, offset: number): Promise<{ text: Buffer; start: number }> {
  const { bytes, start } = readPlainBytes(path, { from: offset, limit: LARGEST_TRANSCRIPT_BYTES });
  return { text: bytes, start };
}

/** Image blocks in a tool result, estimated from the record's dimensions when there is one image. */
function imagesOf(content: unknown, toolUseResult: unknown): AgentEventImages | undefined {
  if (!Array.isArray(content)) return undefined;
  const count = content.filter((block) => asObject(block)?.type === "image").length;
  if (count === 0) return undefined;

  const dimensions = asObject(asObject(asObject(toolUseResult)?.file)?.dimensions);
  const width = asNumber(dimensions?.displayWidth ?? dimensions?.originalWidth);
  const height = asNumber(dimensions?.displayHeight ?? dimensions?.originalHeight);
  if (count === 1 && width > 0 && height > 0) {
    return { count, estimatedTokens: estimateImageTokens(width, height), basis: "dimensions" };
  }
  return { count, estimatedTokens: count * FIXED_IMAGE_TOKENS, basis: "fixed" };
}

/** The rule of thumb the size estimate rests on: about four characters of text per token. */
const CHARS_PER_TOKEN = 4;

/**
 * Estimated tokens a tool result put into context: its text, by length, plus its images by their
 * own estimate. An image block's base64 payload is not text the model reads, so it is never
 * measured as text, and the image is counted once. Only the size leaves this function.
 */
function resultTokensOf(content: unknown, images: AgentEventImages | undefined): number {
  let chars = 0;
  if (typeof content === "string") chars = content.length;
  else if (Array.isArray(content)) {
    for (const block of content) {
      const value = asObject(block);
      if (value?.type === "text" && typeof value.text === "string") chars += value.text.length;
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN) + (images?.estimatedTokens ?? 0);
}

function targetOf(tool: string, input: Json): Pick<AgentEvent, "target" | "commandHash" | "workflow"> {
  if (typeof input.command === "string") {
    const { head, hash } = commandTarget(input.command);
    const workflow = workflowCallsOf(input.command);
    return { ...(head === "" ? {} : { target: head }), commandHash: hash, ...(workflow.length > 0 ? { workflow } : {}) };
  }
  const fields = SPAWN_TOOLS.has(tool) ? ["subagent_type", "name"] : TARGET_FIELDS;
  for (const field of fields) {
    if (typeof input[field] === "string" && input[field] !== "") return { target: input[field] as string };
  }
  return {};
}

/**
 * Read one transcript file, from `offset`, into agent events.
 *
 * A main session yields session-start (on a read from the beginning) and session-end (at the last
 * record read); a subagent file yields subagent-start and subagent-end with the parent session set
 * and, when the host recorded it, the spawning call's tool-use id. Between them: one event per tool
 * call, carrying the issuing message's tokens on the first call of each message, and one message
 * event per message that issued no call.
 *
 * A call whose result never arrived is emitted without duration or status once a later message
 * shows the conversation moved past it. Calls in the file's final message with no result yet are
 * still running: that message is held back, and `resumeOffset` points at its first record.
 */
export async function readTranscriptFile(
  file: TranscriptFile,
  options: TranscriptReadOptions = {},
): Promise<TranscriptRead> {
  const { text, start } = await readTail(file.path, options.offset ?? 0);
  const isSubagent = file.parentSessionId !== undefined;
  const anchors = {
    v: AGENT_EVENT_SCHEMA_VERSION,
    host: CLAUDE_CODE_HOST,
    sessionId: file.sessionId,
    ...(isSubagent ? { parentSessionId: file.parentSessionId } : {}),
  };

  const read: TranscriptRead = { events: [], skipped: 0, messagesDeduplicated: 0, resumeOffset: start };
  const messages = new Map<string, MessageState>();
  const calls = new Map<string, CallState>();
  let firstCwd: string | undefined;
  let firstMs = Infinity;
  let lastMs = -Infinity;

  let lineStart = 0;
  for (let newline = text.indexOf(10); newline !== -1; newline = text.indexOf(10, lineStart)) {
    const offset = start + lineStart;
    const line = text.toString("utf-8", lineStart, newline);
    lineStart = newline + 1;
    read.resumeOffset = start + lineStart;
    if (line.trim() === "") continue;

    let record: Json | null;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      record = null;
    }
    if (record === null) {
      read.skipped++;
      continue;
    }

    const ts = typeof record.timestamp === "string" ? record.timestamp : "";
    const ms = Date.parse(ts);
    if (Number.isNaN(ms)) continue;
    const cwd = typeof record.cwd === "string" ? record.cwd : undefined;
    if (ms < firstMs) {
      firstMs = ms;
      firstCwd = cwd;
    }
    lastMs = Math.max(lastMs, ms);

    const content = asObject(record.message)?.content;
    if (record.type === "assistant") {
      const apiMessage = asObject(record.message) ?? {};
      // Synthetic host messages can lack an API id; their record's own id keeps them distinct.
      const id =
        typeof apiMessage.id === "string"
          ? apiMessage.id
          : typeof record.uuid === "string"
            ? record.uuid
            : `@${offset}`;
      let state = messages.get(id);
      if (state) {
        read.messagesDeduplicated++;
        // The repeats carry the same usage; on the rare record where a count moved on, keep the larger.
        const repeat = tokensOf(apiMessage.usage);
        for (const key of Object.keys(repeat) as (keyof AgentEventTokens)[]) {
          state.tokens[key] = Math.max(state.tokens[key], repeat[key]);
        }
      } else {
        state = { id, offset, ts, cwd, tokens: tokensOf(apiMessage.usage), calls: [] };
        messages.set(id, state);
      }
      for (const block of Array.isArray(content) ? content : []) {
        const use = asObject(block);
        if (use?.type !== "tool_use" || typeof use.id !== "string" || calls.has(use.id)) continue;
        const tool = typeof use.name === "string" ? use.name : "unknown";
        state.calls.push(use.id);
        calls.set(use.id, {
          issuedMs: ms,
          event: {
            ...anchors,
            kind: "tool-call",
            ts,
            ...(cwd ? { cwd } : {}),
            tool,
            ...targetOf(tool, asObject(use.input) ?? {}),
            messageId: id,
            toolUseId: use.id,
          },
        });
      }
    } else if (record.type === "user" && Array.isArray(content)) {
      for (const block of content) {
        const outcome = asObject(block);
        if (outcome?.type !== "tool_result" || typeof outcome.tool_use_id !== "string") continue;
        const call = calls.get(outcome.tool_use_id);
        if (!call || call.event.status !== undefined) continue;
        call.event.durationMs = Math.max(0, ms - call.issuedMs);
        call.event.status = outcome.is_error === true ? "error" : "ok";
        const images = imagesOf(outcome.content, record.toolUseResult);
        if (images) call.event.images = images;
        call.event.resultTokens = resultTokensOf(outcome.content, images);
        call.event.resultTokensBasis = "estimated";
      }
    }
  }

  const ordered = [...messages.values()];
  const final = ordered[ordered.length - 1];
  const held = final !== undefined && final.calls.some((id) => calls.get(id)?.event.status === undefined);
  if (held) {
    read.resumeOffset = final.offset;
    read.running = final.calls.map((id) => (calls.get(id) as CallState).event).filter((event) => event.status === undefined);
  }

  for (const state of held ? ordered.slice(0, -1) : ordered) {
    const contextSize = contextSizeOf(state.tokens);
    const counted = { tokens: state.tokens, contextSize };
    if (state.calls.length === 0) {
      // Synthetic host messages (an aborted request, an API error) cost nothing and say nothing.
      if (sumTokens(state.tokens) === 0) continue;
      read.events.push({
        ...anchors,
        kind: "message",
        ts: state.ts,
        ...(state.cwd ? { cwd: state.cwd } : {}),
        ...counted,
        messageId: state.id,
      });
      continue;
    }
    state.calls.forEach((id, index) => {
      const event = (calls.get(id) as CallState).event;
      read.events.push(index === 0 ? { ...event, ...counted } : event);
    });
  }

  if (Number.isFinite(firstMs)) {
    read.firstTs = new Date(firstMs).toISOString();
    read.lastTs = new Date(lastMs).toISOString();
    if (start === 0) {
      const toolUseId = isSubagent ? await spawningToolUseId(file) : undefined;
      read.events.push({
        ...anchors,
        kind: isSubagent ? "subagent-start" : "session-start",
        ts: read.firstTs,
        ...(firstCwd ? { cwd: firstCwd } : {}),
        ...(toolUseId ? { toolUseId } : {}),
      });
    }
    read.events.push({ ...anchors, kind: isSubagent ? "subagent-end" : "session-end", ts: read.lastTs });
  }

  read.events.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return read;
}

/** How long ago a record may have changed last and still hold a call that is running. */
const RUNNING_WITHIN_MS = 24 * 60 * 60 * 1000;

/** The end of a record read for its final message; a running call is the last thing written. */
const RUNNING_TAIL_BYTES = 1024 * 1024;

export interface RunningCalls {
  /** Every call still running in the records, as agent events, in file order. */
  calls: AgentEvent[];
  /** Folders and files that could not be read, with why. */
  unreadable: { path: string; reason: string }[];
}

/**
 * The calls still running in every session and subagent record under the root changed in the last
 * day: those of a file's final message with no result yet, as the import holds them back. Throws
 * when the root itself cannot be read, so the caller can tell a missing root from a broken one.
 */
export async function readRunningCalls(transcriptRoot: string, nowMs = Date.now()): Promise<RunningCalls> {
  const folders = (await readdir(transcriptRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).sort(byName);
  const found: RunningCalls = { calls: [], unreadable: [] };
  const reasonOf = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? String(error);
  for (const folder of folders) {
    const dir = join(transcriptRoot, folder.name);
    let files: TranscriptFile[];
    try {
      files = await listTranscriptFiles(dir);
    } catch (error) {
      found.unreadable.push({ path: dir, reason: reasonOf(error) });
      continue;
    }
    for (const file of files) {
      try {
        const { size, mtimeMs } = await stat(file.path);
        if (nowMs - mtimeMs > RUNNING_WITHIN_MS) continue;
        // A read that starts inside a line skips that line, which is never the final message's.
        const read = await readTranscriptFile(file, { offset: Math.max(0, size - RUNNING_TAIL_BYTES) });
        found.calls.push(...(read.running ?? []));
      } catch (error) {
        found.unreadable.push({ path: file.path, reason: reasonOf(error) });
      }
    }
  }
  return found;
}

/** A whole session, main file and subagents, read from the beginning. */
export async function readClaudeSession(sessionPath: string): Promise<TranscriptRead> {
  const sessionId = basename(sessionPath, ".jsonl");
  const files: TranscriptFile[] = [
    { path: sessionPath, sessionId },
    ...(await listSubagentFiles(join(dirname(sessionPath), sessionId, "subagents"), sessionId)),
  ];
  const total: TranscriptRead = { events: [], skipped: 0, messagesDeduplicated: 0, resumeOffset: 0 };
  let bytes = 0;
  for (const file of files) {
    bytes += (await lstat(file.path)).size;
    if (bytes > LARGEST_TRANSCRIPT_BYTES) throw new NotPlainFile(file.path);
    const read = await readTranscriptFile(file);
    total.events.push(...read.events);
    total.skipped += read.skipped;
    total.messagesDeduplicated += read.messagesDeduplicated;
    if (read.firstTs && (!total.firstTs || read.firstTs < total.firstTs)) total.firstTs = read.firstTs;
    if (read.lastTs && (!total.lastTs || read.lastTs > total.lastTs)) total.lastTs = read.lastTs;
  }
  total.events.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  return total;
}

