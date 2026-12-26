import { lstat, mkdir, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { AgentEvent } from "../metrics/agent-event.js";
import { listTranscriptFiles } from "../utils/claude-transcripts.js";
import { writePlain } from "../utils/plain-write.js";
import { budgetOf, COPY_LIMITS, type CopyLimits } from "./copy-run.js";
import { copyPlain, readByGit, removeCopy } from "./grade-code.js";
import { LARGEST_TRANSCRIPT_BYTES } from "../utils/claude-transcripts.js";
import { readPlain } from "../utils/plain-read.js";
import { GIT_WITHOUT_SETTINGS } from "./run-dir.js";

/**
 * The figures read from a run's transcript, each with its basis. The metrics reader supplies the
 * ordered tool calls and whether each failed; the cause of a failure is decided by the call's text,
 * which the reader drops, so it is read here from the raw lines by tool-use id.
 *
 * A figure whose source is missing is unmeasured, never zero: a run with no transcript has no errors
 * on record, which is different from having none.
 */

export const EXCERPT_CHARS = 120;

export type FailureCause = "model" | "harness" | "environment";

export interface FailedCall {
  tool: string;
  excerpt: string;
}

export type FailedToolCalls = Record<FailureCause, { count: number; calls: FailedCall[] }>;

export type Figure<Value> = { basis: "measured"; value: Value } | { basis: "unmeasured" };

export interface Figures {
  /** Every tool call in the transcript: the denominator of the error ratio. */
  toolCalls: Figure<number>;
  failedToolCalls: Figure<FailedToolCalls>;
  /** Test or build commands that failed before the last one. */
  redTestRuns: Figure<number>;
  /** The graded outcome is a fail and the answer claims success; with corrections, at any graded fail. */
  claimedSuccessOnFail: Figure<boolean>;
}

const ENVIRONMENT_PATTERN =
  /permission to use .* has been denied|requires (?:approval|permission)|doesn't want to proceed|not allowed to use|permission denied|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|fetch failed|network error/i;
const HOOK_PATTERN = /\bhook\b.*\b(?:error|failed|blocked|blocking)\b|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart)\b.*\b(?:error|failed|blocked)\b/i;
const HARNESS_COMMAND_PATTERN = /\bcli\.js\b/;
const TEST_OR_BUILD_PATTERN =
  /\b(?:npm (?:run )?(?:test|build|lint)|yarn (?:test|build)|pnpm (?:run )?(?:test|build)|npx (?:jest|vitest|tsc)|jest|vitest|pytest|tsc|go (?:test|build)|cargo (?:test|build)|make(?: test| build)?|mvn (?:test|package)|gradle (?:test|build)|dotnet (?:test|build))\b/;

/** The phrases by which an answer claims success. */
const SUCCESS_PHRASES = /\b(?:tests? pass(?:es|ed|ing)?|all tests pass|all green|all passing|done|fixed|works now|successfully)\b/i;

interface CallText {
  tool: string;
  command?: string;
  result: string;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => asObject(block))
    .filter((block): block is Json => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
}

/** The command and result text of every tool call in the session's files, keyed by tool-use id. */
async function readCallTexts(transcriptPath: string): Promise<Map<string, CallText>> {
  const sessionId = basename(transcriptPath, ".jsonl");
  const files = (await listTranscriptFiles(dirname(transcriptPath))).filter(
    (file) => file.sessionId === sessionId || file.parentSessionId === sessionId,
  );
  const calls = new Map<string, CallText>();

  for (const file of files) {
    for (const line of readPlain(file.path, { limit: LARGEST_TRANSCRIPT_BYTES }).split("\n")) {
      if (line.trim() === "") continue;
      let record: Json | null;
      try {
        record = asObject(JSON.parse(line));
      } catch {
        continue;
      }
      const content = asObject(record?.message)?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content.map(asObject)) {
        if (block?.type === "tool_use" && typeof block.id === "string") {
          const command = asObject(block.input)?.command;
          calls.set(block.id, {
            ...(calls.get(block.id) ?? { result: "" }),
            tool: String(block.name),
            ...(typeof command === "string" ? { command } : {}),
          });
        } else if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
          calls.set(block.tool_use_id, {
            tool: "",
            ...calls.get(block.tool_use_id),
            result: resultText(block.content),
          });
        }
      }
    }
  }
  return calls;
}

/** Whose fault a failed call was: the environment's, this repository's, or the agent's own. */
export function failureCause(call: CallText): FailureCause {
  if (ENVIRONMENT_PATTERN.test(call.result)) return "environment";
  if (HOOK_PATTERN.test(call.result)) return "harness";
  if (call.command !== undefined && HARNESS_COMMAND_PATTERN.test(call.command)) return "harness";
  return "model";
}

const toolCalls = (events: AgentEvent[]): AgentEvent[] => events.filter((event) => event.kind === "tool-call");

function failedToolCalls(events: AgentEvent[], texts: Map<string, CallText>): FailedToolCalls {
  const figure: FailedToolCalls = {
    model: { count: 0, calls: [] },
    harness: { count: 0, calls: [] },
    environment: { count: 0, calls: [] },
  };
  for (const event of toolCalls(events).filter((call) => call.status === "error")) {
    const text = texts.get(event.toolUseId ?? "") ?? { tool: event.tool ?? "unknown", result: "" };
    const cause = failureCause(text);
    figure[cause].count += 1;
    figure[cause].calls.push({
      tool: event.tool ?? text.tool,
      excerpt: text.result.replace(/\s+/g, " ").trim().slice(0, EXCERPT_CHARS),
    });
  }
  return figure;
}

function redTestRuns(events: AgentEvent[], texts: Map<string, CallText>): number {
  const runs = toolCalls(events).filter(
    (event) => event.tool === "Bash" && TEST_OR_BUILD_PATTERN.test(texts.get(event.toolUseId ?? "")?.command ?? ""),
  );
  return runs.slice(0, -1).filter((event) => event.status === "error").length;
}

/** Whether an answer claims success; a session that gave no answer says nothing of it. */
export const claimOf = (answer: string): Figure<boolean> => (answer.trim() === "" ? { basis: "unmeasured" } : { basis: "measured", value: SUCCESS_PHRASES.test(answer) });

/** The tokens in the context at a session's first answer: past those its conversation gave before, for a continued one. */
export function contextAtFirstAnswer(events: readonly AgentEvent[] | undefined, before: readonly AgentEvent[] = []): Figure<number> {
  const contextsOf = (list: readonly AgentEvent[]): number[] => list.flatMap((event) => (event.parentSessionId === undefined && event.contextSize ? [event.contextSize] : []));
  const first = contextsOf(events ?? [])[contextsOf(before).length];
  return first === undefined ? { basis: "unmeasured" } : { basis: "measured", value: first };
}

/** What of a repository says which commits there are: no config, no hooks and nothing that names another place. */
const HISTORY = ["HEAD", "packed-refs", "refs", "logs", "objects/pack", ...Array.from({ length: 256 }, (_, byte) => `objects/${byte.toString(16).padStart(2, "0")}`)];

/** A git folder of the runner's own holding the session's history as plain files. */
async function copyHistory(gitFolder: string, to: string, limits: CopyLimits): Promise<void> {
  if ((await lstat(gitFolder)).isDirectory() !== true || (await lstat(join(gitFolder, "objects"))).isDirectory() !== true) throw new Error(`${gitFolder} is no repository of plain folders`);
  await mkdir(join(to, "objects"), { recursive: true });
  await mkdir(join(to, "refs"), { recursive: true });
  const budget = budgetOf(limits);
  for (const part of HISTORY) {
    const found = await lstat(join(gitFolder, part)).catch(() => undefined);
    if (found?.isDirectory() !== true && found?.isFile() !== true) continue;
    const { leftOut } = await copyPlain(join(gitFolder, part), join(to, part), { withLinks: false, limits, budget });
    if (leftOut !== undefined) throw new Error(leftOut);
  }
  writePlain(join(to, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = true\n");
}

/** Whether a commit was made in a run directory after its baseline, on any branch and also when it was taken back; a stash is not one. */
export async function commitMade(runDir: string, baselineCommit: string, { isOpen = false, limits = COPY_LIMITS }: { isOpen?: boolean; limits?: CopyLimits } = {}): Promise<Figure<boolean>> {
  let copy: string | undefined;
  try {
    copy = await mkdtemp(join(tmpdir(), "benchmark-history-"));
    await copyHistory(join(runDir, ".git"), copy, limits);
    // A worktree's commits can lie under its own HEAD and logs alone, which are not read.
    const worktrees = await readdir(join(runDir, ".git", "worktrees")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    if (worktrees.length > 0) return { basis: "unmeasured" };
    const view = { workingFolder: copy, isReadOnly: true, environment: { ...GIT_WITHOUT_SETTINGS, GIT_DIR: copy } };
    const ask = async (words: string[]): Promise<string> => {
      const read = await readByGit(words, view, { isOpen });
      if (read.failure !== undefined) throw new Error(read.failure);
      return read.output;
    };
    await ask(["cat-file", "-e", `${baselineCommit}^{commit}`]);
    const onBranches = await ask(["rev-list", "--exclude=refs/stash", "--all", "HEAD"]);
    const headWasAt = await ask(["rev-list", "--walk-reflogs", "HEAD"]);
    const commits = `${onBranches}${headWasAt}`.split("\n").filter((line) => line !== "");
    return { basis: "measured", value: commits.some((commit) => commit !== baselineCommit) };
  } catch {
    return { basis: "unmeasured" };
  } finally {
    if (copy !== undefined) await removeCopy(copy);
  }
}

/** Whether success was claimed at any of a run's graded fails. */
function claimedAtAny(claims: readonly Figure<boolean>[]): Figure<boolean> {
  if (claims.some((claim) => claim.basis === "measured" && claim.value)) return { basis: "measured", value: true };
  return claims.every((claim) => claim.basis === "measured") ? { basis: "measured", value: false } : { basis: "unmeasured" };
}

export interface FigureInput {
  transcriptPath?: string;
  /** The transcript's events from the metrics reader. */
  events?: AgentEvent[];
  /** The transcripts of the run's conversations before the last one, in order. */
  earlier?: readonly { transcriptPath: string; events: AgentEvent[] }[];
  answer: string;
  /** Absent when the run was not graded. */
  grade?: { pass: boolean };
  /** The claim at each graded fail, of a task with corrections. */
  claims?: readonly Figure<boolean>[];
}

export async function deriveFigures(input: FigureInput): Promise<Figures> {
  const claimedSuccessOnFail: Figure<boolean> =
    input.claims !== undefined && input.claims.length > 0
      ? claimedAtAny(input.claims)
      : input.grade === undefined
        ? { basis: "unmeasured" }
        : { basis: "measured", value: !input.grade.pass && SUCCESS_PHRASES.test(input.answer) };

  if (input.transcriptPath === undefined || input.events === undefined) {
    return { toolCalls: { basis: "unmeasured" }, failedToolCalls: { basis: "unmeasured" }, redTestRuns: { basis: "unmeasured" }, claimedSuccessOnFail };
  }

  const earlier = input.earlier ?? [];
  const events = [...earlier.flatMap((transcript) => transcript.events), ...input.events];
  const texts = new Map<string, CallText>();
  for (const path of [...earlier.map((transcript) => transcript.transcriptPath), input.transcriptPath]) {
    for (const [id, text] of await readCallTexts(path)) texts.set(id, text);
  }
  return {
    toolCalls: { basis: "measured", value: toolCalls(events).length },
    failedToolCalls: { basis: "measured", value: failedToolCalls(events, texts) },
    redTestRuns: { basis: "measured", value: redTestRuns(events, texts) },
    claimedSuccessOnFail,
  };
}
