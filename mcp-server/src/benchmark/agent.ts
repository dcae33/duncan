import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentEvent } from "../metrics/agent-event.js";
import { SPAWN_TOOLS, readClaudeSession } from "../metrics/hosts/claude-transcripts.js";
import { CLAUDE_PROGRAM, continueArguments } from "../models/claude-adapter.js";
import { startSession, type ModelInstall, type SessionRefusal, type SessionResult } from "../models/session.js";
import type { ModelClass } from "../utils/model-classes.js";
import { tokensOf, transcriptFolderName } from "../utils/claude-transcripts.js";
import { realPathOf } from "../sandbox/rules.js";
import { sumTokens, type AgentEventTokens } from "../utils/token-counts.js";
import type { Figure } from "./figures.js";
import type { Configuration } from "./schema.js";
import { parseAgentOutput, type UsageReading } from "../utils/claude-output.js";

/**
 * Running one agent on one task. The agent is a command, so the host CLI is swappable: the default
 * is the claude CLI in print mode, a configuration can replace it with its own argv template, and the
 * tests replace it with a stub that prints a fixture result. Whatever the command does, the outcome
 * is data: a timeout, a non-zero exit or a spent cap is recorded and never thrown.
 */

export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

const STDERR_EXCERPT_CHARS = 300;

export type AgentOutcome = "completed" | "agent-failed" | "timed-out" | "capped" | "interrupted" | "not-started";

export interface AgentCommandValues {
  instruction: string;
  runDir: string;
  settingsPath: string;
  model?: string;
  effort?: string;
  guardUsd: number;
  /** The conversation to continue; absent for a session that starts one. */
  conversation?: string;
}

/**
 * The default claude argv. Only project and local setting sources are read, so the operator's user
 * settings cannot vary a run; the permission mode denies instead of prompting, since nobody answers.
 */
export function defaultAgentArgv(values: AgentCommandValues): string[] {
  return [
    CLAUDE_PROGRAM,
    "-p",
    values.instruction,
    "--output-format",
    "stream-json",
    "--verbose",
    "--settings",
    values.settingsPath,
    "--setting-sources",
    "project,local",
    "--permission-mode",
    "dontAsk",
    "--max-budget-usd",
    String(values.guardUsd),
    ...(values.model === undefined ? [] : ["--model", values.model]),
    ...(values.effort === undefined ? [] : ["--effort", values.effort]),
    ...continueArguments(values.conversation),
  ];
}

/** Where an agent command says which conversation to continue. */
export const CONVERSATION_PLACEHOLDER = "{conversation}";

const PLACEHOLDERS: Record<string, (values: AgentCommandValues) => string> = {
  "{instruction}": (values) => values.instruction,
  "{runDir}": (values) => values.runDir,
  "{settingsPath}": (values) => values.settingsPath,
  "{model}": (values) => values.model ?? "",
  "{effort}": (values) => values.effort ?? "",
  "{guardUsd}": (values) => String(values.guardUsd),
  [CONVERSATION_PLACEHOLDER]: (values) => values.conversation ?? "",
};

/** A configuration's argv template with every placeholder replaced. Values are never re-expanded. An argument that names the conversation is left out of a session that starts one. */
export function expandAgentCommand(template: readonly string[], values: AgentCommandValues): string[] {
  const pattern = new RegExp(Object.keys(PLACEHOLDERS).map((name) => name.replace(/[{}]/g, "\\$&")).join("|"), "g");
  const given = values.conversation === undefined ? template.filter((argument) => !argument.includes(CONVERSATION_PLACEHOLDER)) : template;
  return given.map((argument) => argument.replace(pattern, (name) => PLACEHOLDERS[name](values)));
}

export function agentArgvFor(configuration: Configuration, values: AgentCommandValues): string[] {
  return configuration.agentCommand === undefined
    ? defaultAgentArgv(values)
    : expandAgentCommand(configuration.agentCommand, values);
}

/** A conversation an earlier session of the run began. */
export interface ContinuedConversation {
  id: string;
  /** What it reported it cost so far. */
  costUsd: number;
  /** Its transcript's events so far. */
  events?: AgentEvent[];
}

export interface AgentRunRequest {
  instruction: string;
  runDir: string;
  settingsPath: string;
  configuration: Configuration;
  /** What this session may spend, where it is less than the configuration's cap. */
  capUsd?: number;
  /** The folder that keeps the session's conversation, so that a later session can continue it. */
  conversationFolder?: string;
  continues?: ContinuedConversation;
  /** The class of model for a configuration that names none. */
  modelClass?: ModelClass;
  /** The install whose setting says where its models come from; without one, the subscription. */
  install?: ModelInstall;
  /** What the run is for, as the count of spending records it. */
  purpose?: string;
  /** The host's transcript root, searched for the run's session file. */
  transcriptRoot: string;
  timeoutMs?: number;
  /** Added to the process environment for the agent only. */
  environment?: NodeJS.ProcessEnv;
  /** Written with the agent's process group id while it runs, and removed when it ends. */
  pidFile?: string;
  /** The folders the agent writes beside its run directory; in the sandbox it writes nowhere else. */
  writable?: readonly string[];
  /** The folders the agent reads beside its run directory. */
  readable?: readonly string[];
  /** True for an agent that is not shown the install or its workspaces. */
  withoutInstall?: boolean;
  /** False for an agent that writes nothing in its run directory. */
  writesRunDir?: boolean;
  /** The clock a usage reading is stamped with; the night runner passes its own. */
  now?: () => Date;
}

/** The helper agents a session started: how many, and the tokens they used beside its own. */
export interface HelperAgents {
  count: number;
  tokens: AgentEventTokens;
}

export interface AgentRun {
  outcome: AgentOutcome;
  exitCode: number | null;
  /** Why a run that did not complete did not, in a line. */
  failure?: string;
  /** Which sign-in the run was found to use. */
  signInFound: SessionResult["signInFound"];
  /** How the session ran: inside the sandbox, or open, outside it. Absent when none was started. */
  sandbox?: "sandboxed" | "open";
  /** Each host the door refused the session. */
  refusedHosts?: string[];
  /** Why the run was not started, when it was not. */
  notStarted?: SessionRefusal;
  sessionId?: string;
  answer: string;
  /** With those of its helper agents, where they could be read. */
  tokens: AgentEventTokens;
  helperAgents: Figure<HelperAgents>;
  /** Of this session alone: the host reports a continued conversation's whole cost. */
  reportedCost?: number;
  turns?: number;
  durationMs?: number;
  wallMs: number;
  transcriptPath?: string;
  /** The subscription's usage after the run, from the stream's last rate_limit_event; absent means unknown, not zero. */
  usage?: UsageReading;
  /** The transcript's events from the metrics reader; absent when the transcript was not found or not read. */
  events?: AgentEvent[];
  /** Why the transcript that is there was not read. */
  transcriptUnread?: string;
}

type Json = Record<string, unknown>;

/** The session file `<sessionId>.jsonl` in any project directory under the transcript root that is asked about. */
export async function findTranscript(transcriptRoot: string, sessionId: string, isAsked: (folder: string) => boolean = () => true): Promise<string | undefined> {
  let directories: string[];
  try {
    directories = (await readdir(transcriptRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && isAsked(entry.name)).map((entry) => entry.name);
  } catch {
    return undefined;
  }
  for (const directory of directories.sort()) {
    const files = await readdir(join(transcriptRoot, directory)).catch(() => [] as string[]);
    if (files.includes(`${sessionId}.jsonl`)) return join(transcriptRoot, directory, `${sessionId}.jsonl`);
  }
  return undefined;
}

const ZERO_TOKENS: AgentEventTokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

/** The sum of several counts of tokens, kind by kind. */
export const totalTokens = (counts: readonly AgentEventTokens[]): AgentEventTokens =>
  counts.reduce<AgentEventTokens>(
    (total, count) => ({
      input: total.input + count.input,
      output: total.output + count.output,
      cacheRead: total.cacheRead + count.cacheRead,
      cacheCreation: total.cacheCreation + count.cacheCreation,
    }),
    { ...ZERO_TOKENS },
  );

const countsIn = (events: readonly AgentEvent[]): AgentEventTokens[] => events.flatMap((event) => event.tokens ?? []);

/** What the transcript counts beyond what its conversation had counted before. */
function transcriptTokens(events: readonly AgentEvent[], before: readonly AgentEvent[]): AgentEventTokens {
  const [now, then] = [totalTokens(countsIn(events)), totalTokens(countsIn(before))];
  return { input: now.input - then.input, output: now.output - then.output, cacheRead: now.cacheRead - then.cacheRead, cacheCreation: now.cacheCreation - then.cacheCreation };
}

const isOfHelper = (event: AgentEvent): boolean => event.parentSessionId !== undefined;

/** The helper agents started since a conversation's last session; unmeasured when a record that should be there is not. */
function helperAgentsIn(events: readonly AgentEvent[] | undefined, before: readonly AgentEvent[]): Figure<HelperAgents> {
  if (events === undefined) return { basis: "unmeasured" };
  const recorded = (list: readonly AgentEvent[]): number => new Set(list.filter(isOfHelper).map((event) => event.sessionId)).size;
  const started = events.filter((event) => event.kind === "tool-call" && SPAWN_TOOLS.has(event.tool ?? "") && event.status !== "error").length;
  if (recorded(events) < started) return { basis: "unmeasured" };
  return { basis: "measured", value: { count: recorded(events) - recorded(before), tokens: transcriptTokens(events.filter(isOfHelper), before.filter(isOfHelper)) } };
}

/** The CLI cuts a very long folder name and adds to it, so this much of one is enough to know it. */
const CUT_NAME_CHARS = 180;

async function transcriptOf(request: AgentRunRequest, sessionId: string): Promise<string | undefined> {
  // The name is the session's own word, so one that is a path names no file.
  if (basename(sessionId) !== sessionId) return undefined;
  const kept = request.conversationFolder === undefined ? undefined : join(request.conversationFolder, `${sessionId}.jsonl`);
  if (kept !== undefined && existsSync(kept)) return kept;
  // Only the run directory's own folder: the id is the session's word, and may name a conversation of the person's.
  const name = transcriptFolderName(realPathOf(request.runDir));
  return findTranscript(request.transcriptRoot, sessionId, (folder) => folder === name || (name.length > CUT_NAME_CHARS && folder.startsWith(name.slice(0, CUT_NAME_CHARS))));
}

function isBudgetStop(result: Json): boolean {
  return typeof result.subtype === "string" && /budget/i.test(result.subtype);
}

/** Run the agent for one task in its run directory and capture its figures. Never throws for an agent's failure. */
export async function runAgent(request: AgentRunRequest): Promise<AgentRun> {
  const { configuration, continues } = request;
  const capUsd = request.capUsd ?? configuration.guardUsd;
  const argvWith = (values: { settingsPath?: string; model?: string; capUsd?: number }): string[] =>
    agentArgvFor(configuration, {
      instruction: request.instruction,
      runDir: request.runDir,
      settingsPath: values.settingsPath ?? request.settingsPath,
      model: values.model,
      effort: configuration.effort,
      guardUsd: values.capUsd ?? capUsd,
      ...(continues === undefined ? {} : { conversation: continues.id }),
    });

  const started = Date.now();
  const execution = await startSession({
    argv: argvWith,
    cwd: request.runDir,
    timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    settingsPath: request.settingsPath,
    capUsd,
    ...(request.conversationFolder === undefined ? {} : { conversationFolder: request.conversationFolder }),
    ...(continues === undefined ? {} : { conversationCostUsd: continues.costUsd }),
    ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
    ...(configuration.model === undefined ? {} : { model: configuration.model }),
    ...(request.modelClass === undefined ? {} : { modelClass: request.modelClass }),
    ...(request.environment === undefined ? {} : { environment: request.environment }),
    ...(request.pidFile === undefined ? {} : { pidFile: request.pidFile }),
    ...(request.writable === undefined ? {} : { writable: request.writable }),
    ...(request.readable === undefined ? {} : { readable: request.readable }),
    ...(request.withoutInstall === undefined ? {} : { withoutInstall: request.withoutInstall }),
    ...(request.writesRunDir === undefined ? {} : { writesWorkingFolder: request.writesRunDir }),
    ...(request.install === undefined ? {} : { install: request.install }),
    ...(request.now === undefined ? {} : { now: request.now }),
  });
  const wallMs = Date.now() - started;

  // Parsed first: a run that timed out or was cut by the limit may still have printed its last reading.
  const { result, usage } = parseAgentOutput(execution.stdout, (request.now ?? (() => new Date()))().toISOString());
  const base = {
    exitCode: execution.exitCode,
    answer: "",
    tokens: { ...ZERO_TOKENS },
    helperAgents: { basis: "unmeasured" as const },
    wallMs,
    signInFound: execution.signInFound,
    ...(execution.sandbox === undefined ? {} : { sandbox: execution.sandbox }),
    ...(execution.refusedHosts === undefined ? {} : { refusedHosts: execution.refusedHosts }),
    ...(usage === undefined ? {} : { usage }),
  };
  if (execution.notStarted !== undefined) {
    return { ...base, outcome: "not-started", failure: execution.notStarted.reason, notStarted: execution.notStarted };
  }
  if (execution.endedEarly !== undefined) {
    return { ...base, outcome: "agent-failed", failure: execution.endedEarly };
  }
  if (execution.timedOut) {
    return { ...base, outcome: "timed-out", failure: `no result within ${request.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms` };
  }
  if (execution.interrupted) {
    return { ...base, outcome: "interrupted", failure: "the run was interrupted: the runner was stopped or its process group was killed" };
  }
  if (execution.spawnError !== undefined) {
    return { ...base, outcome: "agent-failed", failure: `could not start ${argvWith({})[0]}: ${execution.spawnError}` };
  }

  const failure = (reason: string): string => `${reason}; stderr: ${execution.stderr.trim().slice(0, STDERR_EXCERPT_CHARS)}`;
  if (result === null) {
    return { ...base, outcome: "agent-failed", failure: failure(`exit ${execution.exitCode} with no JSON result`) };
  }

  const sessionId = typeof result.session_id === "string" ? result.session_id : undefined;
  const transcriptPath = sessionId === undefined ? undefined : await transcriptOf(request, sessionId);
  let read: Awaited<ReturnType<typeof readClaudeSession>> | undefined;
  let transcriptUnread: string | undefined;
  try {
    read = transcriptPath === undefined ? undefined : await readClaudeSession(transcriptPath);
  } catch (error) {
    transcriptUnread = `The transcript of a session could not be read, so what only it tells is unmeasured: ${(error as Error).message}.`;
  }

  const reportedTokens = result.usage === undefined ? undefined : tokensOf(result.usage);
  const helperAgents = helperAgentsIn(read?.events, continues?.events ?? []);
  const tokens =
    reportedTokens !== undefined && sumTokens(reportedTokens) > 0
      ? // The host reports a session's own messages, and its helpers' stand in records of their own.
        totalTokens([reportedTokens, ...(helperAgents.basis === "measured" ? [helperAgents.value.tokens] : [])])
      : transcriptTokens(read?.events ?? [], continues?.events ?? []);

  const isElsewhere = continues !== undefined && sessionId !== undefined && sessionId !== continues.id;
  const outcome: AgentOutcome = isBudgetStop(result)
    ? "capped"
    : result.is_error === true || execution.exitCode !== 0 || isElsewhere
      ? "agent-failed"
      : "completed";
  const whyNot = isElsewhere ? "the session answered in another conversation than the one it was to continue" : failure(`exit ${execution.exitCode}, result subtype ${String(result.subtype)}`);

  return {
    outcome,
    exitCode: execution.exitCode,
    ...(outcome === "completed" ? {} : { failure: whyNot }),
    ...(sessionId === undefined ? {} : { sessionId }),
    answer: typeof result.result === "string" ? result.result : "",
    tokens,
    helperAgents,
    ...(typeof result.total_cost_usd === "number" ? { reportedCost: Math.max(0, result.total_cost_usd - (continues?.costUsd ?? 0)) } : {}),
    ...(typeof result.num_turns === "number" ? { turns: result.num_turns } : {}),
    ...(typeof result.duration_ms === "number" ? { durationMs: result.duration_ms } : {}),
    wallMs,
    signInFound: execution.signInFound,
    ...(execution.sandbox === undefined ? {} : { sandbox: execution.sandbox }),
    ...(execution.refusedHosts === undefined ? {} : { refusedHosts: execution.refusedHosts }),
    ...(usage === undefined ? {} : { usage }),
    ...(transcriptPath === undefined ? {} : { transcriptPath }),
    ...(read === undefined ? {} : { events: read.events }),
    ...(transcriptUnread === undefined ? {} : { transcriptUnread }),
  };
}
