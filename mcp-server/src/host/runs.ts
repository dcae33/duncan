import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgentOutput } from "../utils/claude-output.js";
import { currentBootId, currentPidSpace } from "../heavy/registry.js";
import { adapterFor, claudeAdapter, CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { isModelClass, MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";
import type { NotReady } from "../models/readiness.js";
import { startSession, startTimeOf, trialRefusal, type ModelInstall, type SessionResult } from "../models/session.js";
import { foldersAReaderSees } from "../sandbox/rules.js";
import { DEFAULT_SESSIONS_AT_ONCE, type SessionClassesSetting, type SessionsAtOnce } from "../workspaces/part-settings.js";
import { approvalServerOf, createHostApprovals, engineApprovalProgram, makeAskingFolders, type HostApprovals } from "./approvals.js";
import { CONNECTION_LOST, CONNECTION_LOST_AFTER_SLEEP, goOnMessage } from "./recovery.js";
import { SILENT_AFTER_SLEEP_MS, startRunClock, TICK_MS } from "./run-clock.js";
import { appendSent, conversationFolder, createEventKeeper, createSession, readEvents, readSent, readSession, sessionFolder, updateSession, type HostSessionRecord, type SentMessage, type SessionEvent, type RunEnd, type SessionTokens, type WaitingMessage } from "./sessions.js";
import { decideSessionClass } from "./setting.js";

/**
 * The host starts a session and runs it: one message, one run of the CLI, at the install's root as the
 * host's kind of session, through the one place sessions start, on the model setting's sign-in and inside
 * the spending limit. Every line of a run's output goes to the session's events as it comes, and the
 * record follows the run.
 */

export { CONNECTION_LOST, CONNECTION_LOST_AFTER_SLEEP };

/** A run may wait a night for the person, so it is given a day before it is cut. */
export const HOST_RUN_LIMIT_MS = 24 * 60 * 60 * 1000;

export class HostSettingError extends Error {}

const RUN_SETTINGS_FILE = "run-settings.json";
const RUN_PID_FILE = "run.pid";
const GROUP_LOOKED_FOR_EVERY_MS = 100;
const END_TRIED_AGAIN_EVERY_MS = 500;
/** The starter's own timer counts no sleep and is left out of it: the longest a timer of Node takes. */
const NO_TIMER_MS = 2 ** 31 - 1;
/** How the command line words a connection that failed, which the vendor's service answered nothing to. */
const CONNECTION_FAULT = /^(API Error: )?(Unable to connect|Connection (error|refused|dropped|lost|closed)|Couldn't connect|Request timed out|Response stalled|The response (stalled|stopped arriving)|Stream idle timeout|No response from API|Can't reach the API|No internet route|Socket is closed|Your computer went to sleep|Streaming response ended|fetch failed)/i;
const REASON_CHARS = 300;
/** How the CLI names, in its result, a run it ended for its cap. */
const CAPPED_SUBTYPE = "error_max_budget_usd";

export interface HostRunsContext {
  install: ModelInstall;
  /** The CLI's command; the tests give the stand-in program. */
  program?: string[];
  /** Added to every run's environment; the tests give the stand-in program its words. */
  environment?: NodeJS.ProcessEnv;
  /** The command that starts the server the CLI asks for the person: Duncan's MCP server of the engine in use, unless the tests give another. */
  approvalProgram?: readonly string[];
  /** How many sessions run at once, as the install's setting gives it; the default without it. */
  atOnce?: SessionsAtOnce;
  /** The default classes of new sessions, as the install's settings give them; standard for every session without them. */
  classes?: SessionClassesSetting;
  /** The class fixed for a project, given in code by whoever starts the host; see HostOptions. */
  fixedClassOf?: FixedClassOf;
  /** What is missing for a session to start, asked anew each time; nothing where one could, or where nobody looks. */
  notReady?: () => NotReady | undefined;
  now?: () => Date;
  /** How often a run's time is looked at, how long it may run and how long it may say nothing after a sleep; tests give short ones. */
  tickMs?: number;
  runLimitMs?: number;
  silentAfterSleepMs?: number;
}

/**
 * The class fixed for a project, or for no project, or nothing when none is: answered at once. A program
 * beside the engine gives it in code when it starts the host; it is no setting, so the person it binds
 * cannot take it off. To move under the general way for a component to plug into the engine, once there is one.
 */
export type FixedClassOf = (project: string | null) => ModelClass | undefined;

export type StartAnswer = { session: HostSessionRecord } | { refused: string };

export interface NewSessionClass {
  modelClass: ModelClass;
  fixed: boolean;
}

/** A message is taken: it runs now, or it waits for the run that is going. */
export type SendAnswer = { message: WaitingMessage; waits: boolean } | { refused: string };

export type TakeBackAnswer = { takenBack: string } | { refused: string };

/** Whether a stop ended something, and what it says. */
export interface StopAnswer {
  stopped: boolean;
  sentence: string;
}

export interface HostRuns {
  /** The record as the host holds it, where what is written could not yet follow. */
  asItStands?: (record: HostSessionRecord) => HostSessionRecord;
  /** Make a session and start its first run; a project that does not exist, or a class that is none of the classes, starts nothing. */
  start: (given: { project: string | null; words: string; modelClass?: string; device?: { id: string; name: string } }) => StartAnswer;
  /** Make a question and start its first run: it takes the words and nothing else, only reads, and so do its follow-ups. */
  ask: (given: { words: string; device?: { id: string; name: string } }) => StartAnswer;
  /** The class a new session of the project, or of no project, would run on when none is asked, and whether it is fixed. */
  newSessionClass: (project: string | null) => NewSessionClass;
  /** What is missing for a session to start, as whoever starts the host has it looked for. */
  notReady?: () => NotReady | undefined;
  /** A message to a session: it continues the conversation now, or waits while a run is going. */
  send: (id: string, text: string) => SendAnswer;
  /** Take back a message that waits, by its own identifier. */
  takeBack: (id: string, messageId: string) => TakeBackAnswer;
  /** End the run that is going, its whole process group with it, or take a session that waits its turn out of the line; the conversation stays and the waiting messages wait. */
  stop: (id: string) => Promise<StopAnswer>;
  /** An interrupted session goes on, on the person's word, with the one message the host writes from its events. */
  goOn: (id: string) => SendAnswer;
  /** The host's orderly end: every run that is going ends with its group and its session is interrupted; the line is left, its messages kept. */
  endAll: () => Promise<void>;
  /** Resolves once no run of this host is going. */
  idle: () => Promise<void>;
  /** What the sessions ask the person, held while their runs go. */
  approvals: HostApprovals;
}

const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Whether a workspace of the install holds the project. */
function projectExists(install: ModelInstall, project: string): boolean {
  return PROJECT_NAME.test(project) && install.workspaces.some((workspace) => existsSync(join(workspace.dir, "projects", project)));
}

/** The projects the install holds, in every workspace. */
function projectsOf(install: ModelInstall): string[] {
  return install.workspaces.flatMap((workspace) => {
    try {
      return readdirSync(join(workspace.dir, "projects"), { withFileTypes: true }).filter((entry) => entry.isDirectory() && PROJECT_NAME.test(entry.name)).map((entry) => entry.name);
    } catch {
      return [];
    }
  });
}

const forProject = (project: string | null): string => (project === null ? "a session with no project" : `the project ${project}`);

/** The class fixed for a project, or the sentence that says why the answer cannot be used; a throw counts as such an answer. */
function fixedClassFor(fixedClassOf: FixedClassOf | undefined, project: string | null): { fixed?: ModelClass } | { problem: string } {
  if (fixedClassOf === undefined) return {};
  let answer: unknown;
  try {
    answer = fixedClassOf(project);
  } catch (error) {
    return { problem: `The class fixed for ${forProject(project)} could not be read: ${error instanceof Error ? error.message : String(error)}.` };
  }
  if (answer === undefined) return {};
  return isModelClass(answer) ? { fixed: answer } : { problem: `The class fixed for ${forProject(project)} is ${JSON.stringify(answer)}: it must be one of ${MODEL_CLASSES.join(", ")}.` };
}

const noSession = (id: string): string => `There is no session ${id} in this host.`;

export const notAClass = (value: string): string => `${JSON.stringify(value)} is not a class of model: the classes are ${MODEL_CLASSES.join(", ")}. No session was started.`;

export const STOPPED_SENTENCE = "The run was stopped on the person's word.";
export const STOPPED_BEFORE_ITS_RUN = "The session was stopped on the person's word before its run began: its message still waits.";
export const NOTHING_TO_STOP = "The session has no run going: nothing was stopped.";
export const LEFT_THE_LINE = "The session left the line on the person's word: its messages still wait.";
export const INTERRUPTED_BY_HOST_END = "The run was interrupted: the host ended, and ended its run with it.";
export const INTERRUPTED_OUTSIDE = "The run was interrupted: its process group was ended outside the host.";
export const CONVERSATION_LOST = "The conversation could not be continued: the command line holds no record of it, which happens when a run is ended in its first moments. The message starts the conversation anew.";
export const NOT_INTERRUPTED = "The session was not interrupted: send it a message to go on.";

/** A sentence on a session, said of a question where the record is one. */
export const ofKind = (kind: HostSessionRecord["kind"], sentence: string): string => (kind === "question" ? sentence.replace("session", "question") : sentence);

/** Said once, before the person's words: the install's rules would send the agent to commands a question does not have. */
export const QUESTION_SENTENCE =
  "This is a question: you read and search the files of this install and have no other tool, no shell and no web, so you can change nothing and run none of the commands the instructions name; when something is to be done, say that nothing was changed and that a session has to be started for it.";

/** The person's words, after one plain sentence that says what a question is, or names the project when there is one. */
function firstMessage(record: Pick<HostSessionRecord, "kind" | "project">, words: string): string {
  if (record.kind === "question") return `${QUESTION_SENTENCE}\n\n${words}`;
  return record.project === null ? words : `The work is in the project ${record.project}.\n\n${words}`;
}

const UNREAD_WORDS = "What the person wrote before the interruption, which may not have reached you:";
const WORDS_SINCE = "And now:";
/** How every sentence begins that the host writes into the events of a run that was interrupted. */
const INTERRUPTED = "The run was interrupted:";
const NOT_STARTED = "The run was not started:";

/**
 * The message of a run that goes on after an interruption, and before it what the person wrote to the runs
 * that were interrupted before the agent said a word: the command line may not have written it down, and it
 * would be lost. Only the host's own message to go on carries it, or the one after such a message whose run
 * never began. Each run is judged by its own marks in the events. The first that was stopped by the person,
 * ended otherwise, or in which the agent had begun, ends the look: older words may ask for what was stopped
 * or is done already. A run that never began is passed over.
 */
function withUnreadWords(message: WaitingMessage, runs: number, sent: SentMessage[], events: SessionEvent[]): string {
  const of = (run: number) => {
    const ofRun = events.filter((event) => event.run === run);
    const says = (start: string): boolean => ofRun.some((event) => "host" in event && event.host.startsWith(start));
    const isStopped = says(STOPPED_SENTENCE);
    const isInterrupted = says(INTERRUPTED);
    const isToGoOn = sent.some((one) => one.run === run && one.by === "host");
    const neverBegan = says(NOT_STARTED) || says(CONVERSATION_LOST) || (isToGoOn && !isStopped && !isInterrupted && !ofRun.some((event) => "line" in event));
    return { isStopped, isInterrupted, isToGoOn, neverBegan, hasBegun: ofRun.some(isOfAgent) };
  };
  const { text } = message;
  const last = of(runs);
  if (message.by !== "host" && !(last.isToGoOn && last.neverBegan)) return text;
  const unread: string[] = [];
  for (let run = runs; run > 0; run -= 1) {
    const { isStopped, isInterrupted, neverBegan, hasBegun } = of(run);
    if (isStopped) break;
    if (neverBegan) continue;
    if (!isInterrupted || hasBegun) break;
    unread.unshift(...sent.filter((one) => one.run === run && one.by === undefined && one.text !== text).map((one) => one.text));
  }
  return unread.length === 0 ? text : [UNREAD_WORDS, ...new Set(unread), WORDS_SINCE, text].join("\n\n");
}

/** Whether a line of a run is the agent's own, or its result. */
function isOfAgent(event: SessionEvent): boolean {
  if (!("line" in event)) return false;
  try {
    const { type } = JSON.parse(event.line) as { type?: unknown };
    return type === "assistant" || type === "result";
  } catch {
    return false;
  }
}

/** The last line of an answer that says something: a line that only closes a block of code says nothing in a list of sessions. */
export const lastLineOf = (text: string): string | undefined =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^(```|~~~)/.test(line))
    .at(-1);

/** The tokens and the cost as the CLI reported them in its result; the cost is the conversation's total since it began. */
function reportedFigures(data: Record<string, unknown> | null): { tokens: SessionTokens; costUsd?: number } {
  const usage = (data?.usage ?? {}) as Record<string, unknown>;
  const count = (name: string): number => (typeof usage[name] === "number" ? (usage[name] as number) : 0);
  return {
    tokens: { input: count("input_tokens"), output: count("output_tokens"), cacheRead: count("cache_read_input_tokens"), cacheCreation: count("cache_creation_input_tokens") },
    ...(typeof data?.total_cost_usd === "number" ? { costUsd: data.total_cost_usd } : {}),
  };
}

/** The words of a run whose connection failed, when the command line ended it for that. */
function lostConnectionOf(data: Record<string, unknown> | null): string | undefined {
  return data?.is_error === true && typeof data.result === "string" && typeof data.api_error_status !== "number" && CONNECTION_FAULT.test(data.result) ? data.result.slice(0, REASON_CHARS) : undefined;
}

/** How the run ended, and why when it did not answer. */
function endOf(result: SessionResult, data: Record<string, unknown> | null): { how: RunEnd; reason?: string } {
  if (result.notStarted !== undefined) return { how: "refused", reason: result.notStarted.reason };
  if (result.timedOut) return { how: "cut", reason: `the run reached its limit of ${HOST_RUN_LIMIT_MS / 3_600_000} hours` };
  if (result.endedEarly !== undefined) return { how: "failed", reason: result.endedEarly };
  if (result.spawnError !== undefined) return { how: "failed", reason: `the CLI could not be started: ${result.spawnError}` };
  // A run ended by its cap has no words of its own, and what the CLI printed beside is about something else.
  if (data?.subtype === CAPPED_SUBTYPE) return { how: "cut", reason: `the run reached the most a run may spend${result.capUsd === undefined ? "" : `, ${String(result.capUsd)} dollars`}, and was ended before its next step` };
  if (data !== null && data.is_error !== true && result.exitCode === 0) return { how: "answered" };
  if (data !== null && typeof data.result === "string") return { how: "failed", reason: data.result.slice(0, REASON_CHARS) };
  const stderr = result.stderr.trim();
  return { how: "failed", reason: stderr === "" ? `the CLI ended with exit code ${String(result.exitCode)} and no result` : stderr.slice(0, REASON_CHARS) };
}

const sumTokens = (first: SessionTokens, second: SessionTokens): SessionTokens => ({
  input: first.input + second.input,
  output: first.output + second.output,
  cacheRead: first.cacheRead + second.cacheRead,
  cacheCreation: first.cacheCreation + second.cacheCreation,
});

export function createHostRuns(context: HostRunsContext): HostRuns {
  const { install } = context;
  const root = install.rootDir;
  const now = (): Date => context.now?.() ?? new Date();
  const program = context.program ?? [CLAUDE_PROGRAM];
  const adapter = adapterFor(program[0]) ?? claudeAdapter;
  if (context.atOnce !== undefined && "problem" in context.atOnce) throw new HostSettingError(context.atOnce.problem);
  const atOnce = context.atOnce?.count ?? DEFAULT_SESSIONS_AT_ONCE;
  if (context.classes !== undefined && "problem" in context.classes) throw new HostSettingError(context.classes.problem);
  const classes = context.classes?.classes ?? { projects: {} };
  for (const project of [...projectsOf(install), null]) {
    const fixed = fixedClassFor(context.fixedClassOf, project);
    if ("problem" in fixed) throw new HostSettingError(`${fixed.problem} The host does not start.`);
  }
  const approvalProgram = context.approvalProgram ?? engineApprovalProgram();
  const events = createEventKeeper(root);
  const approvals = createHostApprovals(root, now, events);
  const going = new Map<string, Promise<void>>();
  const stops = new Map<string, AbortController>();
  /** The sessions a stop took out of the line while their record could not be written, with the moment of it. */
  const leftUnrecorded = new Map<string, Date>();
  const hasLeftTheLine = (id: string): boolean => leftUnrecorded.has(id) && !going.has(id) && !line.includes(id) && readSession(root, id)?.state === "waiting-turn";
  const asLeft = ({ place: _place, ...record }: HostSessionRecord, at: Date): HostSessionRecord => ({ ...record, state: "done", lastEnd: { how: "stopped", at: at.toISOString(), reason: ofKind(record.kind, LEFT_THE_LINE) } });
  /** The sessions that wait their turn, the oldest first. */
  const line: string[] = [];
  let isEnding = false;

  /**
   * What a run's end writes, tried until it is written, so that a full disk neither ends the host nor
   * leaves the session called running. The host's own end waits for none of it: the next host's start
   * finds the run left and calls it interrupted.
   */
  async function writtenAtEnd<Written>(write: () => Written, what = "The end of a run"): Promise<Written | undefined> {
    for (let isSaid = false; ; isSaid = true) {
      try {
        return write();
      } catch (error) {
        if (!isSaid) console.error(`${what} could not be recorded: ${(error as Error).message}. The host goes on and tries again.`);
        if (isEnding) return undefined;
        await new Promise((resolve) => setTimeout(resolve, END_TRIED_AGAIN_EVERY_MS));
      }
    }
  }

  /** One run of the session with its first waiting message, from the record's start to the record of its end. */
  async function run(id: string): Promise<void> {
    const before = readSession(root, id);
    const [message] = before?.waiting ?? [];
    if (before === undefined) return;
    if (message === undefined) {
      updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: record.state === "waiting-turn" ? "done" : record.state }), now());
      return;
    }
    const number = before.runs + 1;
    // Every way a session goes on comes here, and what a run is given follows from the kind in the record.
    const isQuestion = before.kind === "question";
    const folder = sessionFolder(root, id);
    const pidFile = join(folder, RUN_PID_FILE);
    // A run after the first whose conversation was never named, or was lost, cannot continue it: the message starts one anew.
    const anew = before.runs > 0 && before.conversation === null ? `Run ${number} starts the conversation anew: there is no earlier conversation of this session to continue.` : undefined;
    // What may fail before the run comes before the record that says it runs.
    const asking = isQuestion ? undefined : makeAskingFolders(root, id);
    // A record written before the conversation's total was kept holds the cost its conversation reported so far.
    const conversationCostUsd = before.conversation === null ? undefined : (before.conversationCostUsd ?? before.costUsd);
    const words = before.runs === 0 ? message.text : withUnreadWords(message, before.runs, readSent(root, id), readEvents(root, id));
    const tools = adapter.hostRun({
      message: before.conversation === null ? firstMessage(before, words) : words,
      ...(before.conversation === null ? {} : { conversation: before.conversation }),
      ...(asking === undefined ? { readsOnly: true, readable: foldersAReaderSees(install) } : { approvals: approvalServerOf(approvalProgram, asking, HOST_RUN_LIMIT_MS), allow: adapter.folderAllowRules(root) }),
    });
    const settingsPath = join(folder, RUN_SETTINGS_FILE);
    writeFileSync(settingsPath, `${JSON.stringify(tools.settings, null, 2)}\n`);

    updateSession(
      root,
      id,
      ({ place: _place, lostConnection: _lost, ...record }) => ({
        ...record,
        state: "running",
        runs: number,
        waiting: record.waiting.filter((waiting) => waiting.id !== message.id),
        ...(anew === undefined ? {} : { conversationNote: anew }),
        running: { number, startedAt: now().toISOString(), host: { pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace(), boot: currentBootId() } },
      }),
      now(),
    );
    if (anew !== undefined) events.note(id, { run: number, at: now().toISOString(), host: anew });
    try {
      appendSent(root, id, { run: number, at: now().toISOString(), text: message.text, ...(message.by === undefined ? {} : { by: message.by }) });
    } catch (error) {
      // The message is in no file now: it waits again, as if the run had not been begun.
      await writtenAtEnd(() => updateSession(root, id, ({ running: _running, ...record }) => ({ ...record, state: "done", runs: before.runs, waiting: [message, ...record.waiting] }), now()));
      throw error;
    }

    let conversation = before.conversation;
    let groupKnown = false;
    let isGroupUntold = false;
    /** A record that cannot be written, as on a full disk, must not end the host: the next look tries again. */
    const seekGroup = (): void => {
      if (groupKnown) return;
      try {
        groupKnown = recordGroup(id, pidFile);
      } catch (error) {
        if (!isGroupUntold) console.error(`The process group of a run could not be recorded: ${(error as Error).message}. The host goes on and tries again.`);
        isGroupUntold = true;
      }
    };
    // A file a killed host left would name another program's group by now.
    rmSync(pidFile, { force: true });
    const endWatch = isQuestion ? () => [] : approvals.watch(id, number);
    const stop = new AbortController();
    const limitMs = context.runLimitMs ?? HOST_RUN_LIMIT_MS;
    let cut: string | undefined;
    let isSilent = false;
    const clock = startRunClock({
      now,
      tickMs: context.tickMs ?? TICK_MS,
      limitMs,
      silentMs: context.silentAfterSleepMs ?? SILENT_AFTER_SLEEP_MS,
      isHeld: () => (readSession(root, id)?.held?.length ?? 0) > 0,
      onLimit: () => {
        cut = `the run reached its limit of ${limitMs / 3_600_000} hours`;
        stop.abort(cut);
      },
      onLost: () => {
        isSilent = true;
        stop.abort(CONNECTION_LOST_AFTER_SLEEP);
      },
    });
    const follow = (line: string): void => {
      clock.line(line);
      events.note(id, { run: number, at: now().toISOString(), line });
      seekGroup();
      if (conversation !== null) return;
      try {
        const event = JSON.parse(line) as { session_id?: unknown };
        if (typeof event.session_id !== "string" || event.session_id === "") return;
        conversation = event.session_id;
        updateSession(root, id, (record) => ({ ...record, conversation }), now());
      } catch {
        // A line that is not an event names no conversation, and a record that cannot be written gets it at the run's end.
      }
    };

    // The file is written beside the start, so a run may have said all it will say before it is there.
    const seeking = setInterval(seekGroup, GROUP_LOOKED_FOR_EVERY_MS);
    stops.set(id, stop);
    let dropped: ReturnType<typeof endWatch> = [];
    const result: SessionResult = await startSession({
      argv: (values) => [...program, ...tools.arguments, ...(values.model === undefined ? [] : ["--model", values.model])],
      input: tools.input,
      cwd: root,
      timeoutMs: NO_TIMER_MS,
      ...(context.environment === undefined ? {} : { environment: context.environment }),
      settingsPath,
      pidFile,
      purpose: isQuestion ? "a question of the host" : "a session of the host",
      ...(conversationCostUsd === undefined ? {} : { conversationCostUsd }),
      ...(before.modelClass === undefined ? {} : { modelClass: before.modelClass }),
      install,
      conversationFolder: conversationFolder(root, id),
      // The approval server writes what is asked from inside; the answers stay the host's alone.
      ...(asking === undefined ? { readsOnly: true, writesWorkingFolder: false } : { isHostSession: true, writable: [asking.asked] }),
      follow,
      tell: (sentence) => events.note(id, { run: number, at: now().toISOString(), host: sentence }),
      stop: stop.signal,
    })
      .catch((error: unknown) => {
        heldBack.add(id);
        return faulted(id, error);
      })
      .finally(async () => {
      clock.stop();
      clearInterval(seeking);
      // Also when the starter throws: the watch is a timer that would go on for good.
      stops.delete(id);
      dropped = (await writtenAtEnd(endWatch)) ?? [];
    });

    const { result: data } = parseAgentOutput(result.stdout, now().toISOString());
    const failed = lostConnectionOf(data);
    // What the host itself gave up, or the command line, for the connection; the person's stop and the host's end come before it.
    const isStopped = stop.signal.aborted && !isSilent && cut === undefined;
    const lost = result.notStarted !== undefined || isEnding || isStopped ? undefined : isSilent ? CONNECTION_LOST_AFTER_SLEEP : failed === undefined ? undefined : `${CONNECTION_LOST} The command line said: ${failed}`;
    const isInterrupted = result.notStarted === undefined && (isEnding || result.interrupted || lost !== undefined);
    if (isInterrupted) events.note(id, { run: number, at: now().toISOString(), host: lost ?? (isEnding ? INTERRUPTED_BY_HOST_END : INTERRUPTED_OUTSIDE) });
    const end = isStopped && result.notStarted === undefined ? { how: "stopped" as const } : cut !== undefined ? { how: "cut" as const, reason: cut } : endOf(result, data);
    // The CLI writes a conversation down only some moments into its first run: one ended before that cannot be continued.
    const isLost = before.conversation !== null && end.how === "failed" && adapter.conversationMissing(result.stderr);
    if (isLost) events.note(id,{ run: number, at: now().toISOString(), host: CONVERSATION_LOST });
    const figures = reportedFigures(data);
    const said = typeof data?.result === "string" && end.how !== "refused" ? lastLineOf(data.result) : undefined;
    if (end.how === "refused") events.note(id, { run: number, at: now().toISOString(), host: `${NOT_STARTED} ${String(end.reason)}` });
    const atEnd = (record: HostSessionRecord): HostSessionRecord => {
      const { running: _running, ...withCost } = record;
      const { conversationCostUsd: _lostCost, ...withoutCost } = withCost;
      return {
        ...(isLost ? withoutCost : withCost),
        // Named during the run, where the record could not be written then.
        ...(conversation === null ? {} : { conversation }),
        // A message the starter refused, or one whose conversation was lost, never ran, so it waits again first.
        ...(end.how === "refused" || isLost ? { waiting: [message, ...record.waiting] } : {}),
        ...(isLost ? { conversation: null } : {}),
        // An interrupted run has no end to tell: the session says interrupted, and its last end stays the one before.
        // The steps that waited for the person were not taken: the message that goes on says so.
        ...(isInterrupted && dropped.length > 0 ? { waited: dropped.map((step) => step.id) } : {}),
        ...(lost === undefined ? {} : { lostConnection: true as const }),
        ...(isInterrupted ? { state: "interrupted" as const } : { state: "done" as const, lastEnd: { how: end.how, at: now().toISOString(), ...(isLost ? { reason: CONVERSATION_LOST } : end.reason === undefined ? {} : { reason: end.reason }) } }),
        ...(said === undefined ? {} : { lastLine: said }),
        tokens: sumTokens(record.tokens, figures.tokens),
        ...(figures.costUsd === undefined || isLost
          ? {}
          : { costUsd: record.costUsd + Math.max(0, figures.costUsd - (conversationCostUsd ?? 0)), conversationCostUsd: Math.max(figures.costUsd, conversationCostUsd ?? 0) }),
      };
    };
    await writtenAtEnd(() => updateSession(root, id, atEnd, now()));
    await writtenAtEnd(() => events.flush(id));
  }

  /** The sessions whose run a fault ended: what waits in them goes on the person's next word, not by itself into the same fault. */
  const heldBack = new Set<string>();

  const faultSentence = (id: string, error: unknown): string => {
    const held = (readSession(root, id)?.waiting.length ?? 0) > 0 ? " What waits is held until you send a message." : "";
    return `The run ended by a fault of the host (${(error as Error).message}). Its message can be sent again.${held}`;
  };

  const faulted = (id: string, error: unknown): SessionResult => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, interrupted: false, signInFound: "not-proven", endedEarly: faultSentence(id, error) });

  /** What no step of a run answered for: the session is not left as running, and the host goes on. */
  async function endFaulted(id: string, error: unknown): Promise<void> {
    heldBack.add(id);
    console.error(faultSentence(id, error));
    await writtenAtEnd(() => {
      const left = readSession(root, id);
      // Left as running by either of its two marks, as the pause before a start tells it too.
      if (left === undefined || (left.state !== "running" && left.running === undefined)) return;
      const at = now();
      updateSession(root, id, ({ running: _running, place: _place, ...record }) => ({ ...record, state: "done", lastEnd: { how: "failed", at: at.toISOString(), reason: faultSentence(id, error) } }), at);
    });
  }

  /** Note the run's process group and its start, which tell it from a later process of the same number. */
  function recordGroup(id: string, pidFile: string): boolean {
    let group: number;
    try {
      group = Number(readFileSync(pidFile, "utf-8").trim());
    } catch {
      return false;
    }
    if (!Number.isInteger(group) || group <= 0) return false;
    updateSession(root, id, (record) => (record.running === undefined ? record : { ...record, running: { ...record.running, group: { pid: group, processStarted: startTimeOf(group) ?? null } } }), now());
    return true;
  }

  /** The sessions whose start could not be recorded, so that each is said once. */
  const unstarted = new Set<string>();
  /** Ends the pause of a session before its start is tried again, told whether the person stopped it. */
  const pauses = new Map<string, (isStopped: boolean) => void>();

  /** Stopped by the person at a moment with neither a run nor a pause to end, as while its message is put back. */
  const stoppedBetween = new Set<string>();

  const pauseOf = (id: string): Promise<boolean> =>
    new Promise((resolve) => {
      const end = (isStopped: boolean): void => {
        clearTimeout(timer);
        pauses.delete(id);
        resolve(isStopped);
      };
      const timer = setTimeout(() => end(false), END_TRIED_AGAIN_EVERY_MS);
      pauses.set(id, end);
    });

  /**
   * One run, or a pause where its start could not be recorded, as on a full disk: its message still
   * waits, and a try at once would leave the host no moment for anything else. Whether to try again.
   */
  async function runOrPause(id: string): Promise<boolean> {
    stoppedBetween.delete(id);
    try {
      await run(id);
      unstarted.delete(id);
      return false;
    } catch (error) {
      const record = readSession(root, id);
      if (record === undefined || record.running !== undefined) throw error;
      if (!unstarted.has(id)) console.error(`The start of a run could not be recorded: ${(error as Error).message}. Its message waits, and the host goes on and tries again.`);
      unstarted.add(id);
    }
    const isStopped = !isEnding && (stoppedBetween.has(id) || (await pauseOf(id)));
    const stoppedSentence = ofKind(readSession(root, id)?.kind, STOPPED_BEFORE_ITS_RUN);
    if (isEnding) return false;
    const isWaiting = (readSession(root, id)?.waiting.length ?? 0) > 0;
    if (isWaiting && !isStopped) return true;
    unstarted.delete(id);
    await writtenAtEnd(() => updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done", ...(isStopped ? { lastEnd: { how: "stopped" as const, at: now().toISOString(), reason: stoppedSentence } } : {}) }), now()));
    if (isStopped) events.note(id, { run: readSession(root, id)?.runs ?? 0, at: now().toISOString(), host: stoppedSentence });
    return false;
  }

  function launch(id: string): void {
    let isTriedAgain = false;
    going.set(
      id,
      runOrPause(id)
        .then((again) => void (isTriedAgain = again))
        .catch((error: unknown) => endFaulted(id, error))
        .finally(() => {
          going.delete(id);
          // Its last end is of a run before, and says nothing of the one that is tried again.
          if (isTriedAgain) ask(id);
          else if (!heldBack.delete(id)) goOnIfWaiting(id);
          takeTurns();
        })
        .catch((error: unknown) => console.error(`What follows the end of a run could not be done: ${(error as Error).message}. The host goes on.`)),
    );
  }

  /** A session with a message to run starts now if a place is free and nobody waits before it, or takes its place at the end of the line. */
  function ask(id: string): void {
    if (isEnding || going.has(id) || line.includes(id)) return;
    leftUnrecorded.delete(id);
    if (going.size < atOnce && line.length === 0) return launch(id);
    line.push(id);
    tellPlaces();
  }

  /** The oldest of the line start while places are free. */
  function takeTurns(): void {
    while (!isEnding && going.size < atOnce && line.length > 0) launch(String(line.shift()));
    tellPlaces();
  }

  let placesTold: NodeJS.Timeout | undefined;
  let isPlaceUntold = false;

  /** Write each place in the line; one that cannot be written holds up neither the line nor the host, and is written later. */
  function tellPlaces(): void {
    clearTimeout(placesTold);
    let fault: Error | undefined;
    line.forEach((id, index) => {
      try {
        updateSession(root, id, (record) => ({ ...record, state: "waiting-turn", place: index + 1 }), now());
      } catch (error) {
        fault = error as Error;
      }
    });
    if (fault !== undefined && !isPlaceUntold) console.error(`A place in the line could not be recorded: ${fault.message}. The host goes on and tries again.`);
    isPlaceUntold = fault !== undefined;
    if (isPlaceUntold && !isEnding) placesTold = setTimeout(tellPlaces, END_TRIED_AGAIN_EVERY_MS);
  }

  /** The first waiting message starts the next run by itself, unless the starter refused the last or the person stopped it. */
  function goOnIfWaiting(id: string): void {
    const record = readSession(root, id);
    if (record === undefined || record.state === "interrupted" || record.waiting.length === 0 || record.lastEnd?.how === "refused" || record.lastEnd?.how === "stopped") return;
    ask(id);
  }

  const newMessage = (text: string, by?: "host"): WaitingMessage => ({ id: randomBytes(8).toString("hex"), text, at: now().toISOString(), ...(by === undefined ? {} : { by }) });

  /** The one way a session and a question are made, once their words may start: the record with the words waiting in it, and its turn. */
  function begin(given: Parameters<typeof createSession>[1]): StartAnswer {
    const lacking = context.notReady?.();
    if (lacking !== undefined) return { refused: `${lacking.missing} ${lacking.todo}` };
    const created = createSession(root, { ...given, state: "running", now: now() });
    updateSession(root, created.id, (present) => ({ ...present, waiting: [newMessage(given.firstWords)] }), now());
    ask(created.id);
    return { session: readSession(root, created.id) ?? created };
  }

  return {
    start: ({ project, words, modelClass, device }) => {
      const fixed = fixedClassFor(context.fixedClassOf, project);
      if ("problem" in fixed) return { refused: `${fixed.problem} No session was started.` };
      // A class sent for a project whose class is fixed is set aside: a refusal would tell of a choice the form does not show.
      const asked = fixed.fixed === undefined ? modelClass : undefined;
      if (asked !== undefined && !isModelClass(asked)) return { refused: notAClass(asked) };
      if (project !== null && !projectExists(install, project)) return { refused: `There is no project ${project} in this install: no session was started.` };
      return begin({ project, firstWords: words, ...(device === undefined ? {} : { device }), modelClass: decideSessionClass({ project, ...(asked === undefined ? {} : { asked }), classes, ...fixed }) });
    },
    ask: ({ words, device }) => {
      // A question that could not start leaves nothing behind, so a trial is looked at before its record is made.
      const trial = trialRefusal(install);
      if (trial !== undefined) return { refused: trial };
      const fixed = fixedClassFor(context.fixedClassOf, null);
      if ("problem" in fixed) return { refused: `${fixed.problem} No question was asked.` };
      return begin({ kind: "question", project: null, firstWords: words, ...(device === undefined ? {} : { device }), modelClass: decideSessionClass({ project: null, classes, ...fixed }) });
    },
    ...(context.notReady === undefined ? {} : { notReady: context.notReady }),
    asItStands: (record) => (hasLeftTheLine(record.id) ? asLeft(record, leftUnrecorded.get(record.id) as Date) : record),
    newSessionClass: (project) => {
      // An answer of the entry that cannot be used shows the choice: the start then refuses with its sentence.
      const answer = fixedClassFor(context.fixedClassOf, project);
      const fixed = "fixed" in answer ? answer.fixed : undefined;
      return { modelClass: decideSessionClass({ project, classes, ...(fixed === undefined ? {} : { fixed }) }), fixed: fixed !== undefined };
    },
    send: (id, text) => {
      const message = newMessage(text);
      const before = readSession(root, id);
      if (before === undefined) return { refused: noSession(id) };
      // A message to an interrupted session goes on first: the agent is told what was open before it reads the person's words.
      const isInterrupted = before.state === "interrupted";
      const first = isInterrupted ? [newMessage(goOnMessage(before, readEvents(root, id)), "host")] : [];
      updateSession(
        root,
        id,
        (present) => {
          const { waited: _waited, ...withoutWaited } = present;
          return { ...(isInterrupted ? { ...withoutWaited, state: "done" as const } : present), waiting: [...first, ...present.waiting, message] };
        },
        now(),
      );
      if (going.has(id) || line.includes(id)) return { message, waits: true };
      ask(id);
      return { message, waits: isInterrupted || !going.has(id) };
    },
    takeBack: (id, messageId) => {
      const record = readSession(root, id);
      if (record === undefined) return { refused: noSession(id) };
      if (!record.waiting.some((message) => message.id === messageId)) return { refused: `The message ${messageId} is not waiting in this session: it has run, or was taken back.` };
      const left = updateSession(root, id, (present) => ({ ...present, waiting: present.waiting.filter((message) => message.id !== messageId) }), now());
      // A session in the line with nothing left to run has no turn to wait for.
      if (left?.waiting.length === 0 && line.includes(id)) {
        line.splice(line.indexOf(id), 1);
        updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done" }), now());
        tellPlaces();
      }
      return { takenBack: messageId };
    },
    stop: async (id) => {
      const kind = readSession(root, id)?.kind;
      if (readSession(root, id) === undefined) return { stopped: false, sentence: noSession(id) };
      const left = { stopped: true, sentence: ofKind(kind, LEFT_THE_LINE) };
      if (line.includes(id)) {
        line.splice(line.indexOf(id), 1);
        const at = now();
        leftUnrecorded.set(id, at);
        void writtenAtEnd(() => {
          // Written late, it must not speak over a run or a place the session has by then.
          if (!hasLeftTheLine(id)) return;
          updateSession(root, id, (record) => asLeft(record, at), at);
          leftUnrecorded.delete(id);
          events.note(id, { run: readSession(root, id)?.runs ?? 0, at: at.toISOString(), host: left.sentence });
        }, "That a session left the line");
        tellPlaces();
        return left;
      }
      if (hasLeftTheLine(id)) return left;
      const endPause = pauses.get(id);
      if (endPause !== undefined) {
        endPause(true);
        return { stopped: true, sentence: ofKind(kind, STOPPED_BEFORE_ITS_RUN) };
      }
      const running = going.get(id);
      if (running === undefined) return { stopped: false, sentence: ofKind(kind, NOTHING_TO_STOP) };
      if (!stops.has(id)) stoppedBetween.add(id);
      const toStop = stops.get(id);
      if (toStop !== undefined && !toStop.signal.aborted) {
        // Written when it is asked and not when the run has ended, since the host may end before that.
        events.note(id, { run: readSession(root, id)?.runs ?? 0, at: now().toISOString(), host: STOPPED_SENTENCE });
        toStop.abort(STOPPED_SENTENCE);
      }
      await running;
      return { stopped: true, sentence: STOPPED_SENTENCE };
    },
    goOn: (id) => {
      const record = readSession(root, id);
      if (record === undefined) return { refused: noSession(id) };
      if (record.state !== "interrupted") return { refused: ofKind(record.kind, NOT_INTERRUPTED) };
      const message = newMessage(goOnMessage(record, readEvents(root, id)), "host");
      updateSession(root, id, ({ waited: _waited, ...present }) => ({ ...present, state: "done", waiting: [message, ...present.waiting] }), now());
      ask(id);
      return { message, waits: !going.has(id) };
    },
    endAll: async () => {
      isEnding = true;
      clearTimeout(placesTold);
      for (const endPause of [...pauses.values()]) endPause(false);
      // The runs first: no record of the line holds up their end.
      for (const stop of stops.values()) stop.abort(INTERRUPTED_BY_HOST_END);
      for (const id of line.splice(0)) {
        try {
          updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done" }), now());
        } catch (error) {
          console.error(`That a session left the line could not be recorded: ${(error as Error).message}. The next start of the host puts it right.`);
        }
      }
      await Promise.all(going.values());
    },
    idle: async () => {
      while (going.size > 0) await Promise.all(going.values());
    },
    approvals,
  };
}
