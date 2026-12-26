import { lstat, open, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { STARTED_SESSION_VARIABLE } from "../tests-for/send-back.js";
import { readPlain } from "./plain-read.js";
import type { AgentEventTokens } from "./token-counts.js";
import { systemPaths } from "./windows.js";

/**
 * Claude Code's records of sessions: where they lie, and what a person said and a session did in them.
 * Turning them into events for the metrics is the work of metrics/hosts/claude-transcripts.ts.
 */

/** The folder the CLI keeps a working folder's transcripts in: the path with every character but a letter or a digit made a dash. */
export const transcriptFolderName = (workingFolder: string): string => workingFolder.replace(/[^A-Za-z0-9]/g, "-");

/** The host's transcript root. */
export function claudeTranscriptRoot(home: string): string {
  return join(home, ".claude", "projects");
}

export interface TranscriptFile {
  path: string;
  /** The session this file records: the session id, or a subagent's agent id. */
  sessionId: string;
  /** Subagent files only: the session that spawned it. */
  parentSessionId?: string;
}

/** Session files of one transcript directory, each followed by its subagent files. */
export async function listTranscriptFiles(dir: string): Promise<TranscriptFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: TranscriptFile[] = [];
  for (const entry of entries.filter((e) => e.isFile() && e.name.endsWith(".jsonl")).sort(byName)) {
    const sessionId = entry.name.slice(0, -".jsonl".length);
    files.push({ path: join(dir, entry.name), sessionId });
    files.push(...(await listSubagentFiles(join(dir, sessionId, "subagents"), sessionId)));
  }
  return files;
}

export const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);

/** The most of one record that is read, and of one session's records together where a session of a run wrote them: under what a string can hold. */
export const LARGEST_TRANSCRIPT_BYTES = 500_000_000;

export async function listSubagentFiles(subagentsDir: string, parentSessionId: string): Promise<TranscriptFile[]> {
  try {
    // No link on the way is followed, to the session's folder or to the one below it.
    for (const folder of [dirname(subagentsDir), subagentsDir]) if (!(await lstat(folder)).isDirectory()) return [];
    const entries = await readdir(subagentsDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /^agent-.+\.jsonl$/.test(entry.name))
      .sort(byName)
      .map((entry) => ({
        path: join(subagentsDir, entry.name),
        sessionId: entry.name.slice("agent-".length, -".jsonl".length),
        parentSessionId,
      }));
  } catch {
    // A session that never spawned a subagent has no subagents directory.
    return [];
  }
}

export type Json = Record<string, unknown>;

export const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

export const asNumber = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** An API message's usage block as neutral token counts; anything missing or malformed counts zero. */
export function tokensOf(usage: unknown): AgentEventTokens {
  const u = asObject(usage) ?? {};
  return {
    input: asNumber(u.input_tokens),
    cacheRead: asNumber(u.cache_read_input_tokens),
    cacheCreation: asNumber(u.cache_creation_input_tokens),
    output: asNumber(u.output_tokens),
  };
}

/** The fields common to all that a past session did, as its record holds them. */
interface PastBase {
  ts: string;
  /** The session, also for what a subagent of it did. */
  sessionId: string;
  /** The subagent that did it. */
  agent?: string;
  cwd: string;
}

/** A step a session took, whole; a file that was read is a step of the tool that reads. */
export interface PastStep extends PastBase {
  kind: "step";
  tool: string;
  input: Json;
}

/** A prompt the person wrote, or a message the agent wrote to the person. */
export interface PastWords extends PastBase {
  kind: "prompt" | "message";
  text: string;
  /** Where it stands in its session's record, the first line being 1. */
  line: number;
  /** Set for a prompt that a person typed and no program wrote. */
  isTyped?: true;
}

export type PastAct = PastStep | PastWords;

export interface PastOptions {
  /** Only sessions started in this folder or below it. */
  rootDir: string;
  /** Where that folder has no session of the time asked for, read those started anywhere else. */
  orElsewhere?: true;
  /** Only what happened from this time on. */
  since: Date;
  /** Sessions are read, the most recently changed first, until this much time has passed. */
  limitMs: number;
  clock?: () => number;
  environment?: NodeJS.ProcessEnv;
}

export interface PastRead {
  /** In the order they happened. */
  acts: PastAct[];
  /** The sessions read, those of another folder left out. */
  sessions: number;
  /** Set when the folder asked for had none and these were started elsewhere. */
  isElsewhere?: true;
  /** Lines that did not parse as a record. */
  skipped: number;
  /** Files that could not be read. */
  unreadable: number;
  /** When the time was up before every session was read: from here on everything was read. */
  readBackTo?: string;
}

/** Why the records cannot be seen from here, which is not the same as none being there. */
export interface PastUnseen {
  unseen: string;
}

/** What the host writes as a prompt of the person's and no person wrote: the report of a subagent, the output of a command, an interruption. */
const HOST_PROMPT = /^\s*(?:<(?:task-notification|local-command-[a-z]+|bash-[a-z]+|system-reminder)>|\[Request interrupted by user)/;

/** Whether a prompt is the host's own and no person wrote it. */
export const isHostPrompt = (prompt: string): boolean => HOST_PROMPT.test(prompt);

/** What the host puts around a text pasted into a prompt, and around the state of a page it adds to one. */
const HOST_BLOCK = /<(pasted_content|artifact-view-context)\b[^>]*>[\s\S]*?(?:<\/\1\b[^>]*>|$)/g;

/** A prompt without the blocks in which the host marks words as not typed there; each leaves an empty line. */
export const withoutHostBlocks = (prompt: string): string => prompt.replace(HOST_BLOCK, "\n\n");

/**
 * Whether a person typed a prompt, by what the host wrote beside it. A record of an older host says only
 * which program the session ran in, and a name that begins with sdk is one a program started; a record
 * that says nothing is not taken for a person's.
 */
function isTypedByPerson(record: Json): boolean {
  const origin = asObject(record.origin)?.kind ?? record.turnOrigin;
  if (origin !== undefined) return origin === "human";
  return typeof record.entrypoint === "string" && !record.entrypoint.startsWith("sdk");
}

/** The words of a prompt a person wrote, or undefined; a command of the host is given as it was typed. */
function personsPrompt(record: Json): string | undefined {
  if (record.isMeta === true || record.isCompactSummary === true) return undefined;
  const content = asObject(record.message)?.content;
  let text = typeof content === "string" ? content : "";
  if (Array.isArray(content)) {
    if (content.some((block) => asObject(block)?.type === "tool_result")) return undefined;
    text = content.map((block) => textOf(block) ?? "").join("\n");
  }
  if (text.trim() === "" || HOST_PROMPT.test(text)) return undefined;
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];
  if (command === undefined) return text;
  return `${command} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ""}`.trim();
}

function textOf(block: unknown): string | undefined {
  const value = asObject(block);
  return value?.type === "text" && typeof value.text === "string" ? value.text : undefined;
}

/** How much of a record's end is read at first, and the most of it: a turn is found at the end, whatever came before. */
const TURN_FIRST_BYTES = 1024 * 1024;
const TURN_MOST_BYTES = 64 * TURN_FIRST_BYTES;

/** Whether a record begins a turn: a prompt, the person's or the host's, and no result, note or summary. */
function beginsTurn(record: Json): boolean {
  if (record.type !== "user" || record.isMeta === true || record.isCompactSummary === true) return false;
  const content = asObject(record.message)?.content;
  return !Array.isArray(content) || !content.some((block) => asObject(block)?.type === "tool_result");
}

/** The messages the agent wrote to the person in the last turn of a session's record, in order; it throws when the record cannot be read. */
export async function readTurnMessages(path: string): Promise<{ ts: string; text: string }[]> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    for (let length = Math.min(size, TURN_FIRST_BYTES); ; length = Math.min(size, length * 2)) {
      const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length);
      const lines = buffer.toString("utf-8").split("\n");
      const messages: { ts: string; text: string }[] = [];
      let hasStart = false;
      for (let index = lines.length - 1; index >= 0 && !hasStart; index--) {
        let record: Json | null = null;
        try {
          record = asObject(JSON.parse(lines[index]));
        } catch {
          // An empty line, or the first one cut in its middle.
        }
        if (record === null || record.isSidechain === true) continue;
        hasStart = beginsTurn(record);
        const content = record.type === "assistant" ? asObject(record.message)?.content : undefined;
        for (const block of Array.isArray(content) ? [...content].reverse() : []) {
          const text = textOf(block);
          if (text !== undefined && text.trim() !== "") messages.unshift({ ts: String(record.timestamp), text });
        }
      }
      if (hasStart || length === size || length >= TURN_MOST_BYTES) return messages;
    }
  } finally {
    await file.close();
  }
}

/** What one file holds, each with the key that names it in every copy a resumed session makes of its record. */
async function actsOf(file: TranscriptFile): Promise<{ acts: { key: string; act: PastAct }[]; skipped: number; folder?: string }> {
  const found: { acts: { key: string; act: PastAct }[]; skipped: number; folder?: string } = { acts: [], skipped: 0 };
  for (const [index, line] of readPlain(file.path, { limit: LARGEST_TRANSCRIPT_BYTES }).split("\n").entries()) {
    if (line.trim() === "") continue;
    let record: Json | null;
    try {
      record = asObject(JSON.parse(line));
    } catch {
      record = null;
    }
    if (record === null) {
      found.skipped++;
      continue;
    }
    if (typeof record.cwd === "string") found.folder ??= record.cwd;
    const ts = record.timestamp;
    if (typeof ts !== "string" || Number.isNaN(Date.parse(ts))) continue;
    const isSubagent = file.parentSessionId !== undefined;
    const base = { ts, sessionId: file.parentSessionId ?? file.sessionId, ...(isSubagent ? { agent: file.sessionId } : {}), cwd: typeof record.cwd === "string" ? record.cwd : "" };
    if (record.type === "user" && !isSubagent) {
      const text = personsPrompt(record);
      if (text !== undefined) found.acts.push({ key: `prompt ${ts} ${text}`, act: { kind: "prompt", ...base, text, line: index + 1, ...(isTypedByPerson(record) ? { isTyped: true } : {}) } });
    }
    if (record.type !== "assistant") continue;
    const content = asObject(record.message)?.content;
    for (const block of Array.isArray(content) ? content : []) {
      const use = asObject(block);
      const text = textOf(block);
      // What a subagent writes goes to its session and not to the person.
      if (text !== undefined && text.trim() !== "" && !isSubagent) found.acts.push({ key: `message ${ts} ${text}`, act: { kind: "message", ...base, text, line: index + 1 } });
      if (use?.type !== "tool_use" || typeof use.name !== "string") continue;
      found.acts.push({ key: `step ${String(use.id)}`, act: { kind: "step", ...base, tool: use.name, input: asObject(use.input) ?? {} } });
    }
  }
  return found;
}

/**
 * What the sessions of a folder did, whole: each step with its input, each prompt of the person's and
 * each message to the person. The store of events keeps none of it, since a command may carry a secret;
 * so this is for a question asked on this machine, and nothing here writes or keeps anything.
 */
export async function readPastActs(transcriptRoot: string, options: PastOptions): Promise<PastRead | PastUnseen> {
  if ((options.environment ?? process.env)[STARTED_SESSION_VARIABLE] === "1") return { unseen: "this session was started by Duncan, whose sandbox does not show it the records of other sessions" };
  const clock = options.clock ?? Date.now;
  const start = clock();
  const isTimeUp = (): boolean => clock() - start >= options.limitMs;
  const { comparable, isWindows } = systemPaths();
  const nameOf = (folder: string): string => (isWindows ? folder.toLowerCase() : folder);
  const name = nameOf(transcriptFolderName(options.rootDir));
  const root = comparable(options.rootDir);
  const isOwn = (folder: string): boolean => comparable(folder) === root || comparable(folder).startsWith(`${root}/`);
  let folders: string[];
  try {
    folders = await readdir(transcriptRoot);
  } catch (error) {
    return { unseen: `the host's records of sessions cannot be read from here (${(error as NodeJS.ErrnoException).code ?? "unknown error"})` };
  }
  const own = await readSessions(transcriptRoot, folders.filter((folder) => nameOf(folder) === name || nameOf(folder).startsWith(`${name}-`)), options.since, isTimeUp, isOwn);
  if (options.orElsewhere !== true || own.sessions > 0 || own.readBackTo !== undefined) return own;
  const others = await readSessions(transcriptRoot, folders, options.since, isTimeUp, (folder) => !isOwn(folder));
  return others.sessions === 0 ? own : { ...others, isElsewhere: true };
}

/** What the sessions kept in some folders of the records did, those started in a folder that is asked for. */
async function readSessions(transcriptRoot: string, folders: string[], from: Date, isTimeUp: () => boolean, isAskedFor: (folder: string) => boolean): Promise<PastRead> {
  const read: PastRead = { acts: [], sessions: 0, skipped: 0, unreadable: 0 };

  const sessions = new Map<string, { files: TranscriptFile[]; changed: number }>();
  for (const folder of folders) {
    let files: TranscriptFile[];
    try {
      files = await listTranscriptFiles(join(transcriptRoot, folder));
    } catch {
      read.unreadable++;
      continue;
    }
    for (const file of files) {
      const key = join(folder, file.parentSessionId ?? file.sessionId);
      const session = sessions.get(key) ?? { files: [], changed: 0 };
      const { mtimeMs } = await stat(file.path).catch(() => ({ mtimeMs: 0 }));
      session.files.push(file);
      session.changed = Math.max(session.changed, mtimeMs);
      sessions.set(key, session);
    }
  }

  const since = from.getTime();
  const seen = new Set<string>();
  const recent = [...sessions.values()].filter((session) => session.changed >= since).sort((first, second) => second.changed - first.changed);
  for (const session of recent) {
    if (isTimeUp()) {
      read.readBackTo = new Date(session.changed).toISOString();
      break;
    }
    // The session's own file comes first and says in which folder it was started.
    for (const file of session.files) {
      let found: Awaited<ReturnType<typeof actsOf>>;
      try {
        found = await actsOf(file);
      } catch {
        read.unreadable++;
        if (file.parentSessionId === undefined) break;
        continue;
      }
      if (file.parentSessionId === undefined) {
        if (found.folder === undefined || !isAskedFor(found.folder)) break;
        read.sessions++;
      }
      read.skipped += found.skipped;
      for (const { key, act } of found.acts) {
        if (Date.parse(act.ts) < since || seen.has(key)) continue;
        seen.add(key);
        read.acts.push(act);
      }
    }
  }
  read.acts.sort((first, second) => Date.parse(first.ts) - Date.parse(second.ts));
  return read;
}
