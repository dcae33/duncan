import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AgentEvent, AgentEventTokens } from "../metrics/agent-event.js";
import { readClaudeSession, sumTokens, tokensOf } from "../metrics/hosts/claude-transcripts.js";
import { interruption, killGroup, trackGroup, untrackGroup } from "./process-group.js";
import type { Configuration } from "./schema.js";
import { parseAgentOutput, type UsageReading } from "./usage.js";

/**
 * Running one agent on one task. The agent is a command, so the host CLI is swappable: the default
 * is the claude CLI in print mode, a configuration can replace it with its own argv template, and the
 * tests replace it with a stub that prints a fixture result. Whatever the command does, the outcome
 * is data: a timeout, a non-zero exit or a spent cap is recorded and never thrown.
 */

export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/** The longest agent output kept, so a runaway process cannot fill memory. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const STDERR_EXCERPT_CHARS = 300;

/**
 * Variables of the operator's shell that would point the run's own CLI and hooks back at the operator's
 * repository: the run finds its root from where its CLI is built, and an override would defeat that.
 */
const INHERITED_UNSET: NodeJS.ProcessEnv = { DUNCAN_ROOT: undefined };

export type AgentOutcome = "completed" | "agent-failed" | "timed-out" | "capped" | "interrupted";

export interface AgentCommandValues {
  instruction: string;
  runDir: string;
  settingsPath: string;
  model?: string;
  effort?: string;
  guardUsd: number;
}

/**
 * The default claude argv. Only project and local setting sources are read, so the operator's user
 * settings cannot vary a run; the permission mode denies instead of prompting, since nobody answers.
 */
export function defaultAgentArgv(values: AgentCommandValues): string[] {
  return [
    "claude",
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
  ];
}

const PLACEHOLDERS: Record<string, (values: AgentCommandValues) => string> = {
  "{instruction}": (values) => values.instruction,
  "{runDir}": (values) => values.runDir,
  "{settingsPath}": (values) => values.settingsPath,
  "{model}": (values) => values.model ?? "",
  "{effort}": (values) => values.effort ?? "",
  "{guardUsd}": (values) => String(values.guardUsd),
};

/** A configuration's argv template with every placeholder replaced. Values are never re-expanded. */
export function expandAgentCommand(template: readonly string[], values: AgentCommandValues): string[] {
  const pattern = new RegExp(Object.keys(PLACEHOLDERS).map((name) => name.replace(/[{}]/g, "\\$&")).join("|"), "g");
  return template.map((argument) => argument.replace(pattern, (name) => PLACEHOLDERS[name](values)));
}

export function agentArgvFor(configuration: Configuration, values: AgentCommandValues): string[] {
  return configuration.agentCommand === undefined
    ? defaultAgentArgv(values)
    : expandAgentCommand(configuration.agentCommand, values);
}

export interface AgentRunRequest {
  instruction: string;
  runDir: string;
  settingsPath: string;
  configuration: Configuration;
  /** The host's transcript root, searched for the run's session file. */
  transcriptRoot: string;
  timeoutMs?: number;
  /** Added to the process environment for the agent only. */
  environment?: NodeJS.ProcessEnv;
  /** Written with the agent's process group id while it runs, and removed when it ends. */
  pidFile?: string;
  /** The clock a usage reading is stamped with; the night runner passes its own. */
  now?: () => Date;
}

export interface AgentRun {
  outcome: AgentOutcome;
  exitCode: number | null;
  /** Why a run that did not complete did not, in a line. */
  failure?: string;
  sessionId?: string;
  answer: string;
  tokens: AgentEventTokens;
  reportedCost?: number;
  turns?: number;
  durationMs?: number;
  wallMs: number;
  transcriptPath?: string;
  /** The subscription's usage after the run, from the stream's last rate_limit_event; absent means unknown, not zero. */
  usage?: UsageReading;
  /** The transcript's events from the metrics reader; absent when the transcript was not found. */
  events?: AgentEvent[];
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Ended by a signal that was not the timeout's: the runner was interrupted or the group was stopped. */
  interrupted: boolean;
  spawnError?: string;
}

/** Run a command in its own process group with a timeout; its end, however it comes, is data. */
export function runProcess(argv: string[], cwd: string, timeoutMs: number, environment: NodeJS.ProcessEnv, pidFile?: string): Promise<ProcessResult> {
  return new Promise((resolve) => {
    // Its own process group, so the whole tree can be ended and nothing the agent started outlives the run.
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...process.env, ...INHERITED_UNSET, ...environment },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const collect = (current: string, chunk: Buffer): string =>
      current.length < MAX_OUTPUT_BYTES ? current + chunk.toString("utf-8") : current;
    child.stdout.on("data", (chunk: Buffer) => (stdout = collect(stdout, chunk)));
    child.stderr.on("data", (chunk: Buffer) => (stderr = collect(stderr, chunk)));

    const group = child.pid;
    if (group !== undefined) void trackGroup(group, pidFile);

    const timer = setTimeout(() => {
      timedOut = true;
      if (group !== undefined) void killGroup(group);
    }, timeoutMs);

    const finish = async (result: Omit<ProcessResult, "stdout" | "stderr" | "timedOut">): Promise<void> => {
      clearTimeout(timer);
      if (group !== undefined) await untrackGroup(group, pidFile);
      resolve({ stdout, stderr, timedOut, ...result });
    };
    child.on("error", (error) => void finish({ exitCode: null, interrupted: false, spawnError: error.message }));
    child.on("close", (exitCode, signal) =>
      void finish({ exitCode, interrupted: !timedOut && (interruption.requested || (exitCode === null && signal !== null)) }),
    );
  });
}

type Json = Record<string, unknown>;

/** The session file `<sessionId>.jsonl` in any project directory under the transcript root. */
export async function findTranscript(transcriptRoot: string, sessionId: string): Promise<string | undefined> {
  let directories: string[];
  try {
    directories = (await readdir(transcriptRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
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

function isBudgetStop(result: Json): boolean {
  return typeof result.subtype === "string" && /budget/i.test(result.subtype);
}

/** Run the agent for one task in its run directory and capture its figures. Never throws for an agent's failure. */
export async function runAgent(request: AgentRunRequest): Promise<AgentRun> {
  const { configuration } = request;
  const argv = agentArgvFor(configuration, {
    instruction: request.instruction,
    runDir: request.runDir,
    settingsPath: request.settingsPath,
    model: configuration.model,
    effort: configuration.effort,
    guardUsd: configuration.guardUsd,
  });

  const started = Date.now();
  const execution = await runProcess(argv, request.runDir, request.timeoutMs ?? DEFAULT_TIMEOUT_MS, request.environment ?? {}, request.pidFile);
  const wallMs = Date.now() - started;

  // Parsed first: a run that timed out or was cut by the limit may still have printed its last reading.
  const { result, usage } = parseAgentOutput(execution.stdout, (request.now ?? (() => new Date()))().toISOString());
  const base = { exitCode: execution.exitCode, answer: "", tokens: { ...ZERO_TOKENS }, wallMs, ...(usage === undefined ? {} : { usage }) };
  if (execution.timedOut) {
    return { ...base, outcome: "timed-out", failure: `no result within ${request.timeoutMs ?? DEFAULT_TIMEOUT_MS} ms` };
  }
  if (execution.interrupted) {
    return { ...base, outcome: "interrupted", failure: "the run was interrupted: the runner was stopped or its process group was killed" };
  }
  if (execution.spawnError !== undefined) {
    return { ...base, outcome: "agent-failed", failure: `could not start ${argv[0]}: ${execution.spawnError}` };
  }

  const failure = (reason: string): string => `${reason}; stderr: ${execution.stderr.trim().slice(0, STDERR_EXCERPT_CHARS)}`;
  if (result === null) {
    return { ...base, outcome: "agent-failed", failure: failure(`exit ${execution.exitCode} with no JSON result`) };
  }

  const sessionId = typeof result.session_id === "string" ? result.session_id : undefined;
  const transcriptPath = sessionId === undefined ? undefined : await findTranscript(request.transcriptRoot, sessionId);
  const read = transcriptPath === undefined ? undefined : await readClaudeSession(transcriptPath);

  const reportedTokens = result.usage === undefined ? undefined : tokensOf(result.usage);
  const tokens =
    reportedTokens !== undefined && sumTokens(reportedTokens) > 0
      ? reportedTokens
      : (read?.events.reduce<AgentEventTokens>(
          (total, event) =>
            event.tokens === undefined
              ? total
              : {
                  input: total.input + event.tokens.input,
                  output: total.output + event.tokens.output,
                  cacheRead: total.cacheRead + event.tokens.cacheRead,
                  cacheCreation: total.cacheCreation + event.tokens.cacheCreation,
                },
          { ...ZERO_TOKENS },
        ) ?? { ...ZERO_TOKENS });

  const outcome: AgentOutcome = isBudgetStop(result)
    ? "capped"
    : result.is_error === true || execution.exitCode !== 0
      ? "agent-failed"
      : "completed";

  return {
    outcome,
    exitCode: execution.exitCode,
    ...(outcome === "completed" ? {} : { failure: failure(`exit ${execution.exitCode}, result subtype ${String(result.subtype)}`) }),
    ...(sessionId === undefined ? {} : { sessionId }),
    answer: typeof result.result === "string" ? result.result : "",
    tokens,
    ...(typeof result.total_cost_usd === "number" ? { reportedCost: result.total_cost_usd } : {}),
    ...(typeof result.num_turns === "number" ? { turns: result.num_turns } : {}),
    ...(typeof result.duration_ms === "number" ? { durationMs: result.duration_ms } : {}),
    wallMs,
    ...(usage === undefined ? {} : { usage }),
    ...(transcriptPath === undefined ? {} : { transcriptPath }),
    ...(read === undefined ? {} : { events: read.events }),
  };
}
