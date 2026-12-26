import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";
import { questionSchema } from "./asking.js";

/**
 * What the host knows of its sessions, as files under assistant/host/sessions/ and nothing else. Each
 * session has a folder named by its identifier: its record, the events of its runs as lines appended
 * to one file, and the folder of its conversation, which the sandbox lays writable for that session
 * alone. A record is written beside and renamed over, so a reader never sees half of one. Nothing here
 * is removed when the host ends.
 */

// In the host's folder beside its record; named here, since the module of the record brings the console with it.
export const SESSIONS_FOLDER = join("assistant", "host", "sessions");
const RECORD_FILE = "session.json";
const EVENTS_FILE = "events.jsonl";
const SENT_FILE = "sent.jsonl";
const CONVERSATION_FOLDER = "conversation";

/** Made from the system's randomness, and nothing else is a session's identifier, so none can name a folder outside. */
const SESSION_ID = /^[0-9a-f]{32}$/;

export const SESSION_STATES = ["waiting-for-person", "running", "waiting-turn", "interrupted", "done"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** How a run ended: answered, stopped on the person's word, refused by the starter before it ran, failed, or cut by its time limit. */
export const RUN_ENDS = ["answered", "stopped", "refused", "failed", "cut"] as const;
export type RunEnd = (typeof RUN_ENDS)[number];

const waitingMessageSchema = z.object({ id: z.string(), text: z.string(), at: z.string(), by: z.literal("host").optional() });
export type WaitingMessage = z.infer<typeof waitingMessageSchema>;

const tokensSchema = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheCreation: z.number() });
export type SessionTokens = z.infer<typeof tokensSchema>;

/** The run that is going: its number, and the host and the process group it runs in, so a later host can tell whether it is left. */
const runningSchema = z.object({
  number: z.number(),
  startedAt: z.string(),
  host: z.object({ pid: z.number(), processStarted: z.string().nullable(), pidSpace: z.string().nullable(), boot: z.string().nullable().optional() }),
  group: z.object({ pid: z.number(), processStarted: z.string().nullable() }).optional(),
});
export type RunningRun = z.infer<typeof runningSchema>;

/** A step the session asks the person about, held while the run waits for the answer; a question's are read out of its input. */
const heldSchema = z.object({ id: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()), at: z.string(), run: z.number(), questions: z.array(questionSchema).optional() });
export type HeldStep = z.infer<typeof heldSchema>;

const recordSchema = z.object({
  /** A question is written in a format of its own, which a host of a release before does not take for a session's: it hides it, and never goes on there as a session that writes. */
  format: z.union([z.literal(1), z.literal(2)]),
  /** Set when the record is made and never changed: a question only reads. Nothing for a session. */
  kind: z.literal("question").optional(),
  id: z.string().regex(SESSION_ID),
  project: z.string().nullable(),
  firstWords: z.string(),
  /** The paired device that started the session, which is how the use from a phone is counted. */
  device: z.object({ id: z.string(), name: z.string() }).optional(),
  /** The class of model every run of the session asks for, written at its start; a session from before has none and names no model. */
  modelClass: z.enum(MODEL_CLASSES).optional(),
  state: z.enum(SESSION_STATES),
  startedAt: z.string(),
  changedAt: z.string(),
  /** The identifier the CLI gave the conversation, from the first event that carried one. */
  conversation: z.string().nullable(),
  /** Set when a message started the conversation anew, since there was no earlier conversation to continue. */
  conversationNote: z.string().optional(),
  waiting: z.array(waitingMessageSchema),
  /** Where the session stands in the host's line, while it waits its turn: 1 is next. */
  place: z.number().optional(),
  runs: z.number(),
  tokens: tokensSchema,
  costUsd: z.number(),
  /** The last total its conversation reported: the CLI reports a continued conversation's cost since it began. */
  conversationCostUsd: z.number().optional(),
  lastEnd: z.object({ how: z.enum(RUN_ENDS), at: z.string(), reason: z.string().optional() }).optional(),
  lastLine: z.string().optional(),
  running: runningSchema.optional(),
  /** What the session asks the person and waits for, in the order it came. */
  held: z.array(heldSchema).optional(),
  /** The steps that waited for the person when the run was interrupted, which were not taken, for the message that goes on. */
  waited: z.array(z.string()).optional(),
  /** Set while the session is interrupted because its run lost the connection to the model. */
  lostConnection: z.literal(true).optional(),
}).refine((record) => (record.format === 2) === (record.kind === "question"));
export type HostSessionRecord = z.infer<typeof recordSchema>;

/** One line of the events: a line of a run's output, or one the host wrote. */
export type SessionEvent = { run: number; at: string } & ({ line: string } | { host: string });

/** An entry of the index that hides itself, and why. */
export interface HiddenEntry {
  folder: string;
  reason: string;
}

export interface SessionList {
  sessions: HostSessionRecord[];
  hidden: HiddenEntry[];
}

export class SessionIdError extends Error {}

export const sessionsFolder = (rootDir: string): string => join(rootDir, SESSIONS_FOLDER);

export const isSessionId = (id: string): boolean => SESSION_ID.test(id);

export function sessionFolder(rootDir: string, id: string): string {
  if (!isSessionId(id)) throw new SessionIdError(`${JSON.stringify(id)} is not the identifier of a session`);
  return join(sessionsFolder(rootDir), id);
}

export const conversationFolder = (rootDir: string, id: string): string => join(sessionFolder(rootDir, id), CONVERSATION_FOLDER);

const recordPath = (rootDir: string, id: string): string => join(sessionFolder(rootDir, id), RECORD_FILE);

const NO_TOKENS: SessionTokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

/** Written beside and renamed over, as the host's own record is. */
function writeRecord(rootDir: string, record: HostSessionRecord): void {
  const path = recordPath(rootDir, record.id);
  const next = `${path}.${process.pid}.next`;
  writeFileSync(next, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(next, path);
}

/** Make a session: its folder, its conversation's folder and its first record. */
export function createSession(rootDir: string, given: { kind?: "question"; project: string | null; firstWords: string; device?: { id: string; name: string }; modelClass?: ModelClass; state?: SessionState; now?: Date }): HostSessionRecord {
  const id = randomBytes(16).toString("hex");
  const at = (given.now ?? new Date()).toISOString();
  mkdirSync(conversationFolder(rootDir, id), { recursive: true, mode: 0o700 });
  const record: HostSessionRecord = { ...formOf(given.kind), id, project: given.project, firstWords: given.firstWords, ...(given.device === undefined ? {} : { device: { id: given.device.id, name: given.device.name } }), ...(given.modelClass === undefined ? {} : { modelClass: given.modelClass }), state: given.state ?? "done", startedAt: at, changedAt: at, conversation: null, waiting: [], runs: 0, tokens: { ...NO_TOKENS }, costUsd: 0 };
  writeRecord(rootDir, record);
  return record;
}

/** The format and the kind of a record, which always go together. */
const formOf = (kind: "question" | undefined): Pick<HostSessionRecord, "format" | "kind"> => (kind === undefined ? { format: 1 } : { format: 2, kind });

type ReadRecord = { record: HostSessionRecord } | { reason: string };

function readRecordOf(rootDir: string, id: string): ReadRecord {
  let text: string;
  try {
    text = readFileSync(recordPath(rootDir, id), "utf-8");
  } catch {
    return { reason: "it holds no record" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { reason: "its record cannot be read" };
  }
  const checked = recordSchema.safeParse(parsed);
  if (!checked.success) return { reason: "its record is not a session's" };
  if (checked.data.id !== id) return { reason: "its record is another session's" };
  return { record: checked.data };
}

/** The session's record, or undefined when there is none that can be read. */
export function readSession(rootDir: string, id: string): HostSessionRecord | undefined {
  if (!isSessionId(id)) return undefined;
  const read = readRecordOf(rootDir, id);
  return "record" in read ? read.record : undefined;
}

/** Change a record whole: read, changed and written in one go, so two changes never mix. Undefined when there is no session. */
export function updateSession(rootDir: string, id: string, change: (record: HostSessionRecord) => HostSessionRecord, now: Date = new Date()): HostSessionRecord | undefined {
  const present = readSession(rootDir, id);
  if (present === undefined) return undefined;
  const { kind: _kind, ...after } = change(present);
  const changed = { ...after, ...formOf(present.kind), id, changedAt: now.toISOString() };
  writeRecord(rootDir, changed);
  return changed;
}

export function appendEvent(rootDir: string, id: string, event: SessionEvent): void {
  appendFileSync(join(sessionFolder(rootDir, id), EVENTS_FILE), `${JSON.stringify(event)}\n`);
}

export interface EventKeeper {
  /** Add the event after those still kept; it never fails. */
  note: (id: string, event: SessionEvent) => void;
  /** Write what is kept of the session, and fail as the writing does. */
  flush: (id: string) => void;
}

/** A line that cannot be written, as on a full disk, must not end the host: it is kept here and written, in its order, when one can be. */
export function createEventKeeper(rootDir: string): EventKeeper {
  const kept = new Map<string, SessionEvent[]>();
  let isSaid = false;
  const flush = (id: string): void => {
    const events = kept.get(id);
    if (events === undefined) return;
    while (events.length > 0) {
      appendEvent(rootDir, id, events[0]);
      events.shift();
    }
    kept.delete(id);
    isSaid = false;
  };
  return {
    flush,
    note: (id, event) => {
      kept.set(id, [...(kept.get(id) ?? []), event]);
      try {
        flush(id);
      } catch (error) {
        if (!isSaid) console.error(`The events of a session could not be written: ${(error as Error).message}. The host keeps them and tries again.`);
        isSaid = true;
      }
    },
  };
}

/** A message as it was sent to the run it started: the CLI's output does not repeat it. */
export interface SentMessage {
  run: number;
  at: string;
  text: string;
  /** Who wrote it when it was the host; a message kept before this was told reads as the person's. */
  by?: "host";
}

/** Kept beside the events and not among them, so the places of the events stay as they were. */
export function appendSent(rootDir: string, id: string, sent: SentMessage): void {
  appendFileSync(join(sessionFolder(rootDir, id), SENT_FILE), `${JSON.stringify(sent)}\n`);
}

/** The messages sent, in order; a line that cannot be read is left out. */
export function readSent(rootDir: string, id: string): SentMessage[] {
  return readLines(join(sessionFolder(rootDir, id), SENT_FILE)) as SentMessage[];
}

function readLines(path: string): unknown[] {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      return line === "" ? [] : [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

/** The session's events in the order they came; a line that cannot be read is left out. */
export function readEvents(rootDir: string, id: string): SessionEvent[] {
  return readLines(join(sessionFolder(rootDir, id), EVENTS_FILE)) as SessionEvent[];
}

/** Waiting for the person first, then running, then the rest; each newest first. */
const GROUP: Record<SessionState, number> = { "waiting-for-person": 0, running: 1, "waiting-turn": 2, interrupted: 2, done: 2 };

/** Every session in the spec's order, and beside them each entry that hides itself, so one damaged entry never empties the list. */
export function listSessions(rootDir: string): SessionList {
  const folder = sessionsFolder(rootDir);
  if (!existsSync(folder)) return { sessions: [], hidden: [] };
  const sessions: HostSessionRecord[] = [];
  const hidden: HiddenEntry[] = [];
  for (const name of readdirSync(folder).sort()) {
    if (!statSync(join(folder, name), { throwIfNoEntry: false })?.isDirectory()) continue;
    if (!isSessionId(name)) {
      hidden.push({ folder: name, reason: "its name is not a session's" });
      continue;
    }
    const read = readRecordOf(rootDir, name);
    if ("record" in read) sessions.push(read.record);
    else hidden.push({ folder: name, reason: read.reason });
  }
  sessions.sort((first, second) => GROUP[first.state] - GROUP[second.state] || second.changedAt.localeCompare(first.changedAt));
  return { sessions, hidden };
}
