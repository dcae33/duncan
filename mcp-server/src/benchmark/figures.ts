import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { AgentEvent } from "../metrics/agent-event.js";
import { listTranscriptFiles } from "../metrics/hosts/claude-transcripts.js";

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
  /** The graded outcome is a fail and the final answer claims success. */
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
    for (const line of (await readFile(file.path, "utf-8")).split("\n")) {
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

export interface FigureInput {
  transcriptPath?: string;
  /** The transcript's events from the metrics reader. */
  events?: AgentEvent[];
  answer: string;
  /** Absent when the run was not graded. */
  grade?: { pass: boolean };
}

export async function deriveFigures(input: FigureInput): Promise<Figures> {
  const claimedSuccessOnFail: Figure<boolean> =
    input.grade === undefined
      ? { basis: "unmeasured" }
      : { basis: "measured", value: !input.grade.pass && SUCCESS_PHRASES.test(input.answer) };

  if (input.transcriptPath === undefined || input.events === undefined) {
    return { toolCalls: { basis: "unmeasured" }, failedToolCalls: { basis: "unmeasured" }, redTestRuns: { basis: "unmeasured" }, claimedSuccessOnFail };
  }

  const texts = await readCallTexts(input.transcriptPath);
  return {
    toolCalls: { basis: "measured", value: toolCalls(input.events).length },
    failedToolCalls: { basis: "measured", value: failedToolCalls(input.events, texts) },
    redTestRuns: { basis: "measured", value: redTestRuns(input.events, texts) },
    claimedSuccessOnFail,
  };
}
