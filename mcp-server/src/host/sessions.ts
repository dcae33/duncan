import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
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
/** The folder a session with a reach runs in and writes, which it finds as it left it. */
const OWN_FOLDER = "own";

/** Made from the system's randomness, and nothing else is a session's identifier, so none can name a folder outside. */
const SESSION_ID = /^[0-9a-f]{32}$/;

/** 1 to 200 signs of plain ASCII, none a control sign, with no space at either end. */
const SESSION_NAME = /^[!-~]([ -~]{0,198}[!-~])?$/;
export const isSessionName = (name: unknown): name is string => typeof name === "string" && SESSION_NAME.test(name);
export const NOT_A_NAME = "That is not a name a session can carry: 1 to 200 signs of plain ASCII, with no control sign and no space at either end. Nothing was done.";

export const SESSION_STATES = ["waiting-for-person", "running", "waiting-turn", "interrupted", "done"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** How a run ended: answered, stopped on the person's word, refused by the starter before it ran, failed, or cut by its time limit. */
export const RUN_ENDS = ["answered", "stopped", "refused", "failed", "cut"] as const;
export type RunEnd = (typeof RUN_ENDS)[number];

/** A message's cap is the most the one run it starts may spend, in dollars. */
export const waitingMessageSchema = z.object({ id: z.string(), text: z.string(), at: z.string(), by: z.literal("host").optional(), capUsd: z.number().optional() });
export type WaitingMessage = z.infer<typeof waitingMessageSchema>;

const tokensSchema = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheCreation: z.number() });
export type SessionTokens = z.infer<typeof tokensSchema>;

/** The run that is going: its number, and the host and the process group it runs in, so a later host can tell whether it is left. */
const runningSchema = z.object({
  number: z.number(),
  startedAt: z.string(),
  host: z.object({ pid: z.number(), processStarted: z.string().nullable(), pidSpace: z.string().nullable(), boot: z.string().nullable().optional() }),
  group: z.object({ pid: z.number(), processStarted: z.string().nullable() }).optional(),
  /** The cap the starter admitted, written before the program starts so that a crash does not lose it. */
  capUsd: z.number().optional(),
});
export type RunningRun = z.infer<typeof runningSchema>;

/** What a run's cost is: what the command line reported, its cap or unknown where it reported none, or nothing where no run began. */
export const COST_KINDS = ["reported", "cap", "unknown", "nothing"] as const;
export const ENDED_HOW = [...RUN_ENDS, "interrupted"] as const;

/** One run that has ended: its own cost, never the conversation's total. */
const endedRunSchema = z.object({
  run: z.number(),
  startedAt: z.string(),
  endedAt: z.string(),
  how: z.enum(ENDED_HOW),
  reason: z.string().optional(),
  /** Set where the run was cut because it reached its cap. */
  atCap: z.literal(true).optional(),
  capUsd: z.number().optional(),
  /** Left out where the cost is unknown. */
  costUsd: z.number().optional(),
  costIs: z.enum(COST_KINDS),
});
export type EndedRun = z.infer<typeof endedRunSchema>;

/** A step the session asks the person about, held while the run waits for the answer; a question's are read out of its input. */
export const heldStepSchema = z.object({ id: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()), at: z.string(), run: z.number(), questions: z.array(questionSchema).optional() });
export type HeldStep = z.infer<typeof heldStepSchema>;

/** What a session with a reach reads and writes, by real paths, and its own folder. */
const recordedReachSchema = z.strictObject({ read: z.array(z.string()), write: z.array(z.string()), own: z.string() });

export const sessionRecordSchema = z.object({
  /** A question is written in a format of its own, which a host of a release before does not take for a session's: it hides it, and never goes on there as a session that writes. */
  format: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  /** Set when the record is made and never changed: a question only reads. Nothing for a session. */
  kind: z.literal("question").optional(),
  /** Whom a program started it for, never changed; its format of its own keeps a release before from reading the record and dropping it. */
  name: z.string().regex(SESSION_NAME).optional(),
  /** Set when the record is made and never changed; its format of its own keeps a release before from reading the record and running the session without it. */
  reach: recordedReachSchema.optional(),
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
  /** Set in place of a place while another session of its name is before it. */
  behindName: z.literal(true).optional(),
  runs: z.number(),
  /** The runs that have ended, in order; a record from before holds none of them. */
  ended: z.array(endedRunSchema).optional(),
  tokens: tokensSchema,
  costUsd: z.number(),
  /** The last total its conversation reported: the CLI reports a continued conversation's cost since it began. */
  conversationCostUsd: z.number().optional(),
  /** What a killed host's runs added to that total and the count of spending has not been told, so that it still takes it. */
  uncountedUsd: z.number().optional(),
  lastEnd: z.object({ how: z.enum(RUN_ENDS), at: z.string(), reason: z.string().optional() }).optional(),
  lastLine: z.string().optional(),
  running: runningSchema.optional(),
  /** What the session asks the person and waits for, in the order it came. */
  held: z.array(heldStepSchema).optional(),
  /** The steps that waited for the person when the run was interrupted, which were not taken, for the message that goes on. */
  waited: z.array(z.string()).optional(),
  /** Set while the session is interrupted because its run lost the connection to the model. */
  lostConnection: z.literal(true).optional(),
}).refine((record) => {
  const isCapped = record.format === 5;
  return record.format === formOf(record.kind, record.name, record.reach, isCapped).format && (record.kind === undefined || record.reach === undefined) && (isCapped || !hasCappedMessage(record.waiting));
});
export type HostSessionRecord = z.infer<typeof sessionRecordSchema>;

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

/** The same words for an identifier of no session and for another's session, so that neither tells of the other. */
export const noSession = (id: string): string => `There is no session ${id} in this host.`;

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
export function createSession(rootDir: string, given: { kind?: "question"; name?: string; reach?: { read: string[]; write: string[] }; project: string | null; firstWords: string; device?: { id: string; name: string }; modelClass?: ModelClass; state?: SessionState; now?: Date }): HostSessionRecord {
  const id = randomBytes(16).toString("hex");
  const at = (given.now ?? new Date()).toISOString();
  mkdirSync(conversationFolder(rootDir, id), { recursive: true, mode: 0o700 });
  const reach = given.reach === undefined ? undefined : { read: given.reach.read, write: given.reach.write, own: makeOwnFolder(rootDir, id) };
  const record: HostSessionRecord = { ...formOf(given.kind, given.name, reach, false), id, project: given.project, firstWords: given.firstWords, ...(given.device === undefined ? {} : { device: { id: given.device.id, name: given.device.name } }), ...(given.modelClass === undefined ? {} : { modelClass: given.modelClass }), state: given.state ?? "done", startedAt: at, changedAt: at, conversation: null, waiting: [], runs: 0, tokens: { ...NO_TOKENS }, costUsd: 0 };
  writeRecord(rootDir, record);
  return record;
}

function makeOwnFolder(rootDir: string, id: string): string {
  const folder = join(sessionFolder(rootDir, id), OWN_FOLDER);
  mkdirSync(folder, { mode: 0o700 });
  return realpathSync(folder);
}

const hasCappedMessage = (waiting: WaitingMessage[]): boolean => waiting.some((message) => message.capUsd !== undefined);

/**
 * The format, the kind, the name and the reach of a record, which always go together. A record that holds
 * or has held a message with a cap has a format of its own, so that no older host runs it without the cap.
 */
function formOf(kind: "question" | undefined, name: string | undefined, reach: z.infer<typeof recordedReachSchema> | undefined, isCapped: boolean): { format: 1 | 2 | 3 | 4 | 5; kind?: "question"; name?: string; reach?: z.infer<typeof recordedReachSchema> } {
  const format = isCapped ? 5 : reach !== undefined ? 4 : name !== undefined ? 3 : kind !== undefined ? 2 : 1;
  return { format, ...(kind === undefined ? {} : { kind }), ...(name === undefined ? {} : { name }), ...(reach === undefined ? {} : { reach }) };
}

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
  const checked = sessionRecordSchema.safeParse(parsed);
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
  const { kind: _kind, name: _name, reach: _reach, ...after } = change(present);
  const isCapped = present.format === 5 || hasCappedMessage(after.waiting);
  // What the line says of a session holds only while it waits its turn.
  if (after.state !== "waiting-turn") delete after.behindName;
  const changed = { ...after, ...formOf(present.kind, present.name, present.reach, isCapped), id, changedAt: now.toISOString() };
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
