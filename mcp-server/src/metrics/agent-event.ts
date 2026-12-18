import { createHash } from "node:crypto";

/**
 * The neutral agent-event record — what an agent did between workflow events, one line per tool
 * call plus the boundaries of sessions and subagents.
 *
 * Neutral is the point: this module knows nothing about any host. A host adapter (for Claude Code,
 * the transcript importer under metrics/hosts/) turns its native record into these events, and
 * everything downstream — the store, attribution, the reports — reads only this shape. A host
 * with no adapter is unmeasured, which reports say, rather than measured as zero.
 *
 * Shell commands are stored as their head plus a hash of the full text, never in full: commands
 * carry credentials often enough (sign-in recipes, tokens in headers) that keeping them is not
 * worth what they would add. The head says what kind of call it was, the hash lets repeats be
 * counted. Workflow CLI calls are the exception that keeps a little more, and only the ids the
 * workflow itself issues: their project, milestone and task are what attribution reads, and a
 * resume's handoff id is what links a fresh session to the one it continues. One shell
 * command often chains several of them (`update-status … && claim-task …` at a task boundary), so
 * `workflow` is the list of every call in the command, in order — reading only the first missed
 * four claims in five on the 2026-10-13 backfill.
 */

/** Event-schema version, stamped on every event. */
export const AGENT_EVENT_SCHEMA_VERSION = 4;

/**
 * What a line records. `message` covers an API message that issued no tool call — a final answer,
 * a question to the operator — whose tokens would otherwise appear on no line at all.
 *
 * Every API message's tokens appear on exactly one line: on the first tool call it issued, or on
 * its `message` line when it issued none. So summing tokens over events counts each message once,
 * and no reader has to deduplicate by message id to get a total.
 */
export const AGENT_EVENT_KINDS = [
  "tool-call",
  "message",
  "session-start",
  "session-end",
  "subagent-start",
  "subagent-end",
] as const;

export type AgentEventKind = (typeof AGENT_EVENT_KINDS)[number];

/** Token counts of the API message that issued a call, as the host reported them. */
export interface AgentEventTokens {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

/** What a workflow CLI call said about itself, read from its own arguments. */
export interface AgentEventWorkflow {
  /** The CLI command name, e.g. `claim-task`. */
  command: string;
  project?: string;
  milestone?: string;
  task?: string;
  /** The status an `update-status` call set; attribution needs it to know when a task ends. */
  status?: string;
  /**
   * The handoff id a `resume` (or `checkpoint`) call names, as checkpoint issued it. Only a string
   * argument is an id: checkpoint's own `handoff: true` asks for one and names none.
   */
  handoff?: string;
}

/** Image content a tool result carried. */
export interface AgentEventImages {
  count: number;
  estimatedTokens: number;
  /** How the estimate was made: from each image's dimensions, a fixed per-image figure, or both. */
  basis: "dimensions" | "fixed" | "mixed";
}

export interface AgentEvent {
  /** Schema version. */
  v: number;
  kind: AgentEventKind;
  /** The host that produced the event, e.g. `claude-code`. */
  host: string;
  sessionId: string;
  /** Subagents only: the session that spawned this one. */
  parentSessionId?: string;
  /** ISO timestamp: when the call was issued, or when the boundary was observed. */
  ts: string;
  cwd?: string;
  tool?: string;
  /** A file path, URL or pattern; for shell commands only the command head. */
  target?: string;
  /** Shell commands only: a stable hash of the full command text. */
  commandHash?: string;
  /** Every workflow CLI call the command made, in the order it made them. Never empty when present. */
  workflow?: AgentEventWorkflow[];
  /**
   * The issuing message's tokens. One message can issue several calls, so the tokens sit on the
   * first of them only (see AGENT_EVENT_KINDS) and summing over events counts each message once.
   */
  tokens?: AgentEventTokens;
  /** Context size of the issuing message: input plus cache read plus cache creation. */
  contextSize?: number;
  images?: AgentEventImages;
  /**
   * Estimated tokens the call's result put into context: its text length divided by four, plus the
   * image estimate above when it carried images. Without it no figure could say what reading a file
   * or running a command cost, since the host reports tokens per message and not per result. Only
   * the size is kept, never the text. Absent on a call whose result has not arrived.
   */
  resultTokens?: number;
  /** How resultTokens was arrived at; always an estimate, since no host reports it per result. */
  resultTokensBasis?: "estimated";
  /** From the call to its result. */
  durationMs?: number;
  status?: "ok" | "error";
  /** Host dedup key: the API message id. */
  messageId?: string;
  /** Host dedup key: the tool-use id. */
  toolUseId?: string;
}

/**
 * Every field of the record, by name. Typed against the interface so a field added there and not
 * here fails to compile — and the registry test then refuses a field that has no introduction date.
 */
export const AGENT_EVENT_FIELDS = Object.keys({
  v: true,
  kind: true,
  host: true,
  sessionId: true,
  parentSessionId: true,
  ts: true,
  cwd: true,
  tool: true,
  target: true,
  commandHash: true,
  workflow: true,
  tokens: true,
  contextSize: true,
  images: true,
  resultTokens: true,
  resultTokensBasis: true,
  durationMs: true,
  status: true,
  messageId: true,
  toolUseId: true,
} satisfies Record<keyof AgentEvent, true>) as (keyof AgentEvent)[];

/** Why a record is not an event: the first offending field, and what is wrong with it. */
export interface AgentEventProblem {
  field: string;
  reason: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function optionalString(record: Record<string, unknown>, field: string): AgentEventProblem | null {
  if (record[field] === undefined || typeof record[field] === "string") return null;
  return { field, reason: "must be a string" };
}

function optionalCount(record: Record<string, unknown>, field: string): AgentEventProblem | null {
  if (record[field] === undefined || isCount(record[field])) return null;
  return { field, reason: "must be a non-negative number" };
}

function nestedProblem(
  record: Record<string, unknown>,
  field: string,
  check: (value: Record<string, unknown>) => string | null,
): AgentEventProblem | null {
  const value = record[field];
  if (value === undefined) return null;
  if (!isObject(value)) return { field, reason: "must be an object" };
  const inner = check(value);
  return inner === null ? null : { field: `${field}.${inner}`, reason: "is missing or malformed" };
}

/** The workflow list: absent, or a non-empty array of calls that each name their command. */
function workflowProblem(record: Record<string, unknown>): AgentEventProblem | null {
  const value = record.workflow;
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) return { field: "workflow", reason: "must be a non-empty list" };
  for (const [index, call] of value.entries()) {
    const field = `workflow.${index}`;
    if (!isObject(call)) return { field, reason: "must be an object" };
    if (typeof call.command !== "string" || call.command === "") {
      return { field: `${field}.command`, reason: "is missing or malformed" };
    }
    for (const key of ["project", "milestone", "task", "status", "handoff"]) {
      if (call[key] !== undefined && typeof call[key] !== "string") {
        return { field: `${field}.${key}`, reason: "is missing or malformed" };
      }
    }
  }
  return null;
}

/**
 * Check one record, naming the first field that is wrong, or null when it is an event.
 *
 * Required are the anchors every line has and the dedup key its kind needs: a tool call without its
 * tool-use id, or a message without its message id, could not be told apart from itself on a
 * re-import. Fields this version does not know are left alone, so a newer writer's lines still read.
 */
export function validateAgentEvent(value: unknown): AgentEventProblem | null {
  if (!isObject(value)) return { field: "(record)", reason: "must be an object" };

  if (typeof value.v !== "number") return { field: "v", reason: "must be a number" };
  if (!AGENT_EVENT_KINDS.includes(value.kind as AgentEventKind)) {
    return { field: "kind", reason: `must be one of ${AGENT_EVENT_KINDS.join(", ")}` };
  }
  for (const field of ["host", "sessionId"]) {
    if (typeof value[field] !== "string" || value[field] === "") {
      return { field, reason: "must be a non-empty string" };
    }
  }
  if (typeof value.ts !== "string" || Number.isNaN(Date.parse(value.ts))) {
    return { field: "ts", reason: "must be an ISO timestamp" };
  }
  if (value.kind === "tool-call") {
    if (typeof value.tool !== "string" || value.tool === "") {
      return { field: "tool", reason: "is required on a tool call" };
    }
    if (typeof value.toolUseId !== "string" || value.toolUseId === "") {
      return { field: "toolUseId", reason: "is required on a tool call" };
    }
  }
  if (value.kind === "message" && (typeof value.messageId !== "string" || value.messageId === "")) {
    return { field: "messageId", reason: "is required on a message" };
  }
  if (value.status !== undefined && value.status !== "ok" && value.status !== "error") {
    return { field: "status", reason: 'must be "ok" or "error"' };
  }
  if (value.resultTokensBasis !== undefined && value.resultTokensBasis !== "estimated") {
    return { field: "resultTokensBasis", reason: 'must be "estimated"' };
  }

  const simple =
    optionalString(value, "parentSessionId") ??
    optionalString(value, "cwd") ??
    optionalString(value, "tool") ??
    optionalString(value, "target") ??
    optionalString(value, "commandHash") ??
    optionalString(value, "messageId") ??
    optionalString(value, "toolUseId") ??
    optionalCount(value, "contextSize") ??
    optionalCount(value, "resultTokens") ??
    optionalCount(value, "durationMs");
  if (simple) return simple;

  return (
    workflowProblem(value) ??
    nestedProblem(value, "tokens", (tokens) => {
      for (const key of ["input", "cacheRead", "cacheCreation", "output"]) {
        if (!isCount(tokens[key])) return key;
      }
      return null;
    }) ??
    nestedProblem(value, "images", (images) => {
      if (!isCount(images.count)) return "count";
      if (!isCount(images.estimatedTokens)) return "estimatedTokens";
      if (!["dimensions", "fixed", "mixed"].includes(images.basis as string)) return "basis";
      return null;
    })
  );
}

/** The tolerant reader's test: a line counts only if it validates. */
export function isAgentEvent(value: unknown): value is AgentEvent {
  return validateAgentEvent(value) === null;
}

/**
 * The key that makes an import idempotent: two events with the same key are the same event.
 *
 * Calls and messages carry the host's own ids. A start happens once per session. An end does not:
 * a session that is still running when it is imported ends later than the import saw, so the end
 * is keyed by its time and re-stated when the session grows — the latest end of a session stands.
 */
export function dedupKeyOf(event: AgentEvent): string {
  switch (event.kind) {
    case "tool-call":
      return `${event.sessionId}|tool|${event.toolUseId}`;
    case "message":
      return `${event.sessionId}|message|${event.messageId}`;
    case "session-end":
    case "subagent-end":
      return `${event.sessionId}|${event.kind}|${event.ts}`;
    default:
      return `${event.sessionId}|${event.kind}`;
  }
}

/** Interpreters whose first argument names the program actually being run. */
const INTERPRETERS = new Set(["node", "npx", "python", "python3", "tsx", "bash", "sh", "bun", "deno"]);

/** Package managers whose `run` subcommand names a script. */
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/** A word that can be a subcommand: lowercase, as subcommands are, and nothing that looks like data. */
const SUBCOMMAND = /^[a-z][a-z0-9-]*(:[a-z0-9-]+)*$/;

/**
 * What opens a command without being it: a `cd <dir>` hop or a `NAME=value` assignment joined to
 * what follows (by `&&`, `;` or a newline, or for an assignment just a space), and the `(`, `{` or
 * `!` that opens a subshell, a group or a negation. They say where and how a command runs, not what
 * it is. An assignment's value can be a `$(…)` substitution, which may itself contain spaces.
 */
const PREAMBLE = [
  /^cd\s+("[^"]*"|'[^']*'|\S+)[ \t]*(&&|;|\n)\s*/,
  /^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&|()]*)([ \t]*(&&|;|\n)\s*|\s+)/,
  /^[({!]\s*/,
];

function stripPreamble(command: string): string {
  let rest = command.trim();
  for (;;) {
    const hop = PREAMBLE.map((pattern) => rest.match(pattern)).find((match) => match !== null);
    if (!hop) return rest;
    rest = rest.slice(hop[0].length);
  }
}

/**
 * The command's first segment: everything before the first unquoted `;`, `&`, `|`, `)` or newline.
 * The head is read from this alone, so `pwd; npx jest` is `pwd` rather than nothing, and a word
 * after the separator is never mistaken for a subcommand.
 */
function firstSegment(command: string): string {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote !== null) {
      if (char === "\\" && quote === '"') i++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (";&|)\n".includes(char)) return command.slice(0, i);
  }
  return command;
}

/**
 * The stored form of a shell command: its head — the program plus its first subcommand, with an
 * interpreter's script counted as part of the program, so a workflow CLI call keeps its command
 * name — and a hash of the full text. The full text is never returned.
 *
 * The head stops at the first token that could carry data: a quoted string, a shell operator, an
 * assignment, anything not shaped like a subcommand. Losing a subcommand to that rule costs a
 * little precision; keeping a credential would cost far more.
 */
export function commandTarget(command: string): { head: string; hash: string } {
  const hash = createHash("sha256").update(command).digest("hex").slice(0, 16);
  const tokens = firstSegment(stripPreamble(command)).split(/\s+/).filter(Boolean);
  const head: string[] = [];

  const program = tokens.shift();
  if (program === undefined || !/^[\w./-]+$/.test(program)) return { head: "", hash };
  head.push(program);

  const nextPositional = (): string | undefined => {
    while (tokens.length > 0 && tokens[0].startsWith("-") && /^[\w-]+$/.test(tokens[0])) tokens.shift();
    return tokens.shift();
  };

  if (INTERPRETERS.has(program.split("/").pop() ?? program)) {
    const script = nextPositional();
    if (script === undefined || !/^[\w./@-]+$/.test(script)) return { head: head.join(" "), hash };
    head.push(script);
  }

  const subcommand = nextPositional();
  if (subcommand !== undefined && SUBCOMMAND.test(subcommand)) {
    head.push(subcommand);
    // `npm run` says nothing until its script is named, and a script name is shaped like a subcommand.
    if (subcommand === "run" && PACKAGE_RUNNERS.has(program)) {
      const script = nextPositional();
      if (script !== undefined && SUBCOMMAND.test(script)) head.push(script);
    }
  }
  return { head: head.join(" "), hash };
}

/**
 * The workflow CLI as it is invoked: `node [path/]dist/cli.js <command>` anywhere in a command, or an
 * install's launcher `[path/]duncan <command>` where a command starts, so that a folder named duncan
 * among a program's arguments is not taken for it.
 */
const WORKFLOW_CALL = /(?:^|[\s;&|(])node\s+(?:\S*\/)?dist\/cli\.js\s+([a-z][a-z0-9-]*)|(?:^\s*|[;&|(\n]\s*)(?:\S*\/)?duncan\s+([a-z][a-z0-9-]*)/g;

/**
 * A call's JSON argument, single-quoted or double-quoted with its inner quotes escaped, as the
 * first word after the command name that is not a flag or a redirection.
 */
const JSON_ARGUMENT = /^(?:\s+(?:-[\w-]+|\d?>&?\S+))*\s+(?:'(\{[^']*\})'|"(\{(?:[^"\\]|\\.)*\})")/;

/** The same JSON, echoed and piped into the call: the CLI reads its argument from stdin too. */
const PIPED_ARGUMENT = /(?:echo|printf)\s+(?:'(\{[^']*\})'|"(\{(?:[^"\\]|\\.)*\})")\s*\|\s*$/;

/**
 * The JSON text of a matched argument, or null when the shell would have built it: a double-quoted
 * argument that expands a variable or a substitution says nothing readable about its ids.
 */
function argumentText(argument: RegExpMatchArray): string | null {
  if (argument[1] !== undefined) return argument[1];
  const quoted = argument[2];
  if (/(^|[^\\])(\\\\)*[$`]/.test(quoted)) return null;
  return quoted.replace(/\\(["\\$`])/g, "$1");
}

/**
 * Every workflow CLI call in a shell command, in order — command name, and the project, milestone,
 * task, status and handoff id from each call's own JSON argument. Empty when the command makes none. Read
 * before the command is reduced to its head, and only these fields survive. A call whose argument
 * does not parse (piped from a file, built from a variable or in a subshell) still yields its
 * command name.
 */
export function workflowCallsOf(command: string): AgentEventWorkflow[] {
  const calls: AgentEventWorkflow[] = [];
  for (const match of command.matchAll(WORKFLOW_CALL)) {
    const workflow: AgentEventWorkflow = { command: match[1] ?? match[2] };
    calls.push(workflow);

    const start = match.index ?? 0;
    // The pattern may open on the separator before the program, which belongs to what precedes the call.
    const before = command.slice(0, /^[\s;&|(]/.test(match[0]) ? start + 1 : start);
    const argument =
      command.slice(start + match[0].length).match(JSON_ARGUMENT) ?? before.match(PIPED_ARGUMENT);
    const json = argument ? argumentText(argument) : null;
    if (json === null) continue;
    try {
      const parsed: unknown = JSON.parse(json);
      if (!isObject(parsed)) continue;
      const pick = (key: string): string | undefined =>
        typeof parsed[key] === "string" ? (parsed[key] as string) : undefined;
      const fields = {
        project: pick("project"),
        milestone: pick("milestone"),
        task: pick("taskId"),
        status: pick("status"),
        handoff: pick("handoff"),
      };
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) workflow[key as keyof typeof fields] = value;
      }
    } catch {
      // An argument that is not JSON leaves the command name, which is still worth having.
    }
  }
  return calls;
}
