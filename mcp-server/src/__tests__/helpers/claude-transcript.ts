import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Synthetic Claude Code transcripts for the importer's tests, written into a temp directory per
 * test. The records carry only the fields the importer reads, in the host's own shapes: one API
 * message split into one assistant record per content block (each repeating the message id and
 * usage), tool results in user records, subagents in <session>/subagents/agent-<id>.jsonl with a
 * meta file beside them. Never copies of real transcripts.
 */

export const CWD = "/work/repo";

export interface Usage {
  input_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
}

export const usage = (input: number, cacheCreation: number, cacheRead: number, output: number): Usage => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheCreation,
  cache_read_input_tokens: cacheRead,
  output_tokens: output,
});

export type Block = Record<string, unknown>;

export const text = (value: string): Block => ({ type: "text", text: value });
export const thinking = (): Block => ({ type: "thinking", thinking: "", signature: "x" });
export const toolUse = (id: string, name: string, input: Record<string, unknown>): Block => ({
  type: "tool_use",
  id,
  name,
  input,
});
export const bash = (id: string, command: string): Block => toolUse(id, "Bash", { command });

/** Seconds from a fixed start, so durations are exact. */
export function at(seconds: number, start = "2026-10-01T09:00:00.000Z"): string {
  return new Date(Date.parse(start) + seconds * 1000).toISOString();
}

interface Anchors {
  sessionId: string;
  /** Subagent records carry the agent id beside the parent's session id. */
  agentId?: string;
  cwd?: string;
}

function base(anchors: Anchors, ts: string): Record<string, unknown> {
  return {
    sessionId: anchors.sessionId,
    ...(anchors.agentId ? { agentId: anchors.agentId, isSidechain: true } : { isSidechain: false }),
    cwd: anchors.cwd ?? CWD,
    timestamp: ts,
    uuid: `u-${Math.random().toString(36).slice(2)}`,
  };
}

/** A human prompt. */
export function prompt(anchors: Anchors, ts: string, value = "do the thing"): Record<string, unknown> {
  return { ...base(anchors, ts), type: "user", message: { role: "user", content: value } };
}

/** One API message as the host writes it: one record per block, all repeating id and usage. */
export function message(
  anchors: Anchors,
  ts: string,
  id: string,
  messageUsage: Usage,
  blocks: Block[],
): Record<string, unknown>[] {
  return blocks.map((block) => ({
    ...base(anchors, ts),
    type: "assistant",
    requestId: `req-${id}`,
    message: { id, role: "assistant", usage: messageUsage, content: [block] },
  }));
}

export interface ResultOptions {
  isError?: boolean;
  content?: string | Block[];
  toolUseResult?: unknown;
}

/** A tool result, in the user record the host writes it to. */
export function result(
  anchors: Anchors,
  ts: string,
  toolUseId: string,
  options: ResultOptions = {},
): Record<string, unknown> {
  return {
    ...base(anchors, ts),
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolUseId,
          content: options.content ?? "ok",
          ...(options.isError ? { is_error: true } : {}),
        },
      ],
    },
    ...(options.toolUseResult === undefined ? {} : { toolUseResult: options.toolUseResult }),
  };
}

export const image = (): Block => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
});

/** Metadata records the importer must ignore without counting them as malformed. */
export const metadata = (sessionId: string): Record<string, unknown>[] => [
  { type: "last-prompt", sessionId, lastPrompt: "x" },
  { type: "mode", sessionId, mode: "default" },
];

export type Line = Record<string, unknown> | string;

const serialize = (lines: Line[]): string =>
  lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n";

export async function writeLines(path: string, lines: Line[]): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, serialize(lines), "utf-8");
  return path;
}

export async function appendLines(path: string, lines: Line[]): Promise<void> {
  await appendFile(path, serialize(lines), "utf-8");
}

/** A main session file: <root>/<dir>/<sessionId>.jsonl. */
export function sessionPath(root: string, dir: string, sessionId: string): string {
  return join(root, dir, `${sessionId}.jsonl`);
}

/** A subagent file and its meta file under the parent session's directory. */
export async function writeSubagent(
  root: string,
  dir: string,
  sessionId: string,
  agentId: string,
  lines: Line[],
  meta: Record<string, unknown>,
): Promise<string> {
  const subagents = join(root, dir, sessionId, "subagents");
  await mkdir(subagents, { recursive: true });
  await writeFile(join(subagents, `agent-${agentId}.meta.json`), JSON.stringify(meta), "utf-8");
  return writeLines(join(subagents, `agent-${agentId}.jsonl`), lines);
}
