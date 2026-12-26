import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseAgentOutput } from "../utils/claude-output.js";
import { currentBootId, currentPidSpace } from "../heavy/registry.js";
import { adapterFor, claudeAdapter, CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { isModelClass, MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";
import type { NotReady } from "../models/readiness.js";
import { MIN_CAP_USD } from "../models/spending.js";
import { readModelSetting } from "../workspaces/model-setting.js";
import { engineFolder, startSession, startTimeOf, trialRefusal, type ModelInstall, type SessionResult } from "../models/session.js";
import { withHidden } from "../sandbox/hidden.js";
import { foldersAReaderSees, judgeReach, machineFacts, type Reach } from "../sandbox/rules.js";
import { DEFAULT_SESSIONS_AT_ONCE, DEFAULT_WAITING_AT_MOST, type ProgramSetting, type SessionClassesSetting, type SessionsAtOnce } from "../workspaces/part-settings.js";
import { marksOf, nextInLine, startsAtOnce, type LineRules, type Mark, type Running } from "./line.js";
import { approvalServerOf, askingProgram, createHostApprovals, engineApprovalProgram, makeAskingFolders, type AnswerResult, type QuestionWord, type StepWord } from "./approvals.js";
import { CONNECTION_LOST, CONNECTION_LOST_AFTER_SLEEP, goOnMessage } from "./recovery.js";
import { SILENT_AFTER_SLEEP_MS, startRunClock, TICK_MS, type Every } from "./run-clock.js";
import { CAPPED_SUBTYPE, cappedReason, costOfRun, endOfResult, lostConnectionOf, ownCostUsd, REASON_CHARS, reportedFigures, withEnded } from "./run-record.js";
import { appendEvent, appendSent, conversationFolder, createEventKeeper, createSession, isSessionName, NOT_A_NAME, noSession, readEvents, readSent, readSession, sessionFolder, updateSession, type EndedRun, type HostSessionRecord, type SentMessage, type SessionEvent, type RunEnd, type SessionTokens, type WaitingMessage } from "./sessions.js";
import { decideSessionClass } from "./setting.js";
import { createRunSteps, type RunSteps } from "./steps.js";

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
/** The most a cap may name, far above any run and still written out in digits on the command line. */
const MAX_CAP_USD = 1_000_000;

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
  /** How a program's host counts its line besides; without it the number at once is all. */
  line?: Pick<ProgramSetting, "atOncePerName" | "waitingHoldsNoPlace" | "waitingAtMost">;
  /** The default classes of new sessions, as the install's settings give them; standard for every session without them. */
  classes?: SessionClassesSetting;
  /** Who runs the host: only one a program runs takes names at a start, and only the person's lets an act leave out a session's name. Without it both are refused. */
  runBy?: "program" | "person";
  /** The class fixed for a project, given in code by whoever starts the host; see HostOptions. */
  fixedClassOf?: FixedClassOf;
  /** What is missing for a session to start, asked anew each time; nothing where one could, or where nobody looks. */
  notReady?: () => NotReady | undefined;
  now?: () => Date;
  /** How often a run's time is looked at, how long it may run and how long it may say nothing after a sleep; tests give short ones. */
  tickMs?: number;
  every?: Every;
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

/** The answers to what the sessions ask, each behind the same check as every other act. */
export interface HostAnswers {
  answerStep: (id: string, stepId: string, word: StepWord, name?: string) => AnswerResult;
  answerQuestion: (id: string, stepId: string, word: QuestionWord, name?: string) => AnswerResult;
}

/** The acts on a session take the name it was started for, where it has one. */
export interface HostRuns {
  /** The record as the host holds it, where what is written could not yet follow. */
  asItStands?: (record: HostSessionRecord) => HostSessionRecord;
  /** Make a session and start its first run; a project that does not exist, or a class that is none of the classes, starts nothing. */
  start: (given: { project: string | null; words: string; name?: string; modelClass?: string; device?: { id: string; name: string }; reach?: { read: string[]; write: string[] }; capUsd?: unknown }) => StartAnswer;
  /** Make a question and start its first run: it takes the words and nothing else, only reads, and so do its follow-ups. */
  ask: (given: { words: string; name?: string; device?: { id: string; name: string }; capUsd?: unknown }) => StartAnswer;
  /** The class a new session of the project, or of no project, would run on when none is asked, and whether it is fixed. */
  newSessionClass: (project: string | null) => NewSessionClass;
  /** What is missing for a session to start, as whoever starts the host has it looked for. */
  notReady?: () => NotReady | undefined;
  /** A message to a session: it continues the conversation now, or waits while a run is going. */
  send: (id: string, text: string, name?: string, capUsd?: unknown) => SendAnswer;
  /** Take back a message that waits, by its own identifier. */
  takeBack: (id: string, messageId: string, name?: string) => TakeBackAnswer;
  /** End the run that is going, its whole process group with it, or take a session that waits its turn out of the line; the conversation stays and the waiting messages wait. */
  stop: (id: string, name?: string) => Promise<StopAnswer>;
  /** An interrupted session goes on, on the person's word, with the one message the host writes from its events. */
  goOn: (id: string, name?: string, capUsd?: unknown) => SendAnswer;
  /** The host's orderly end: every run that is going ends with its group and its session is interrupted; the line is left, its messages kept. */
  endAll: () => Promise<void>;
  /** Resolves once no run of this host is going. */
  idle: () => Promise<void>;
  /** The person's answers to what the sessions ask while their runs go. */
  approvals: HostAnswers;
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

export const NO_NAMES_TAKEN = "This host takes no name: only a host that a program runs does. Nothing was started.";
const nameMissing = (id: string): string => `The session ${id} was started for a name: the act must give it. Nothing was done.`;

export const notAClass = (value: string): string => `${JSON.stringify(value)} is not a class of model: the classes are ${MODEL_CLASSES.join(", ")}. No session was started.`;

export const STOPPED_SENTENCE = "The run was stopped on the person's word.";
export const STOPPED_BEFORE_ITS_RUN = "The session was stopped on the person's word before its run began: its message still waits.";
export const NOTHING_TO_STOP = "The session has no run going: nothing was stopped.";
export const LEFT_THE_LINE = "The session left the line on the person's word: its messages still wait.";
export const INTERRUPTED_BY_HOST_END = "The run was interrupted: the host ended, and ended its run with it.";
export const INTERRUPTED_OUTSIDE = "The run was interrupted: its process group was ended outside the host.";
export const CONVERSATION_LOST = "The conversation could not be continued: the command line holds no record of it, which happens when a run is ended in its first moments. The message starts the conversation anew.";
export const NOT_INTERRUPTED = "The session was not interrupted: send it a message to go on.";
export const NOT_A_CAP = `A cap is a sum in dollars, written as a number, of at least ${MIN_CAP_USD} and at most ${MAX_CAP_USD}. Nothing was done.`;
export const NO_CAP_ON_SUBSCRIPTION = "No cap can be held on a subscription. Nothing was done.";
export const CAP_NEEDS_GO_ON = "The session was interrupted: let it go on first, which takes a cap of its own. Nothing was done.";
export const CAP_BEHIND_WAITING = "A message waits in this session and would run first: take it back, or send without a cap. Nothing was done.";

/** Said in the events with the message's own words, which are in no other place once it is set aside. */
const setAsideSentence = ({ capUsd, text }: WaitingMessage): string => `A message with a cap of ${String(capUsd)} dollars was set aside and not run, since no cap can be held on a subscription. It read:\n\n${text}`;

const isCap = (cap: unknown): cap is number => typeof cap === "number" && cap >= MIN_CAP_USD && cap <= MAX_CAP_USD;

/** A sentence on a session, said of a question where the record is one. */
export const ofKind = (kind: HostSessionRecord["kind"], sentence: string): string => (kind === "question" ? sentence.replace("session", "question") : sentence);

/** Said once, before the person's words: the install's rules would send the agent to commands a question does not have. */
export const QUESTION_SENTENCE =
  "This is a question: you read and search the files of this install and have no other tool, no shell and no web, so you can change nothing and run none of the commands the instructions name; when something is to be done, say that nothing was changed and that a session has to be started for it.";

/** What a session with a reach is told of where it is: the folders it has, and nothing it cannot see. */
function reachSentence(project: string | null, { read, write, own }: NonNullable<HostSessionRecord["reach"]>): string {
  const listed = (folders: string[]): string => folders.join(", ");
  return [
    ...(project === null ? [] : [`The work is about the project ${project}.`]),
    "Of this install you see only what is named here.",
    ...(read.length === 0 ? [] : [`You read ${listed(read)}.`]),
    ...(write.length === 0 ? [] : [`You read and write ${listed(write)}.`]),
    `Your own folder is ${own}: you work there, and find it again at your next run.`,
  ].join(" ");
}

/** The person's words, after one plain sentence that says what a question is, what a reach holds, or the project when there is one. */
function firstMessage(record: Pick<HostSessionRecord, "kind" | "project" | "reach">, words: string): string {
  if (record.kind === "question") return `${QUESTION_SENTENCE}\n\n${words}`;
  if (record.reach !== undefined) return `${reachSentence(record.project, record.reach)}\n\n${words}`;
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

/** How the run ended, and why when it did not answer. */
function endOf(result: SessionResult, data: Record<string, unknown> | null): { how: RunEnd; reason?: string } {
  if (result.notStarted !== undefined) return { how: "refused", reason: result.notStarted.reason };
  if (result.timedOut) return { how: "cut", reason: `the run reached its limit of ${HOST_RUN_LIMIT_MS / 3_600_000} hours` };
  if (result.endedEarly !== undefined) return { how: "failed", reason: result.endedEarly };
  if (result.spawnError !== undefined) return { how: "failed", reason: `the CLI could not be started: ${result.spawnError}` };
  if (data?.subtype === CAPPED_SUBTYPE) return { how: "cut", reason: cappedReason(result.capUsd) };
  if (data !== null && data.is_error !== true && result.exitCode === 0) return { how: "answered" };
  if (data !== null && typeof data.result === "string") return { how: "failed", reason: data.result.slice(0, REASON_CHARS) };
  const stderr = result.stderr.trim();
  return { how: "failed", reason: stderr === "" ? `the CLI ended with exit code ${String(result.exitCode)} and no result` : stderr.slice(0, REASON_CHARS) };
}

/** Whether the program ended badly after it printed a success, with an error code or a signal, and not because the host ended it. */
function isSuccessDisowned(result: SessionResult, data: Record<string, unknown> | null): boolean {
  if (result.endedEarly !== undefined || result.exitCode === 0) return false;
  return data !== null && endOfResult(data, undefined).how === "answered";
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
  // A session that is not shown the install is asked for by a program that needs none of it.
  const reachApprovalProgram = context.approvalProgram ?? askingProgram();
  const events = createEventKeeper(root);
  /** The sessions whose run was handed to the program, which may have spent something. */
  const handed = new Set<string>();
  /** The sessions whose message the starter set aside, which go on with what waits behind it. */
  const goesOn = new Set<string>();
  const rules: LineRules = {
    atOnce,
    ...(context.line?.atOncePerName === undefined ? {} : { atOncePerName: context.line.atOncePerName }),
    freedPerName: context.line?.waitingHoldsNoPlace === true ? (context.line.waitingAtMost ?? DEFAULT_WAITING_AT_MOST) : 0,
  };
  /** For each run that may give up its place: what it began, and what it asks. Kept only where waiting frees a place. */
  const watched = new Map<string, { steps: RunSteps; held: readonly string[] }>();
  /** The sessions that wait for their person with nothing else at work. */
  const waiting = new Set<string>();
  const approvals = createHostApprovals(root, now, events, (id, held) => {
    const run = watched.get(id);
    if (run === undefined) return;
    run.held = held;
    lookAtWaiting(id);
  });
  const going = new Map<string, Promise<void>>();
  const stops = new Map<string, AbortController>();
  /** The sessions a stop took out of the line while their record could not be written, with the moment of it. */
  const leftUnrecorded = new Map<string, Date>();
  const hasLeftTheLine = (id: string): boolean => leftUnrecorded.has(id) && !going.has(id) && !line.includes(id) && readSession(root, id)?.state === "waiting-turn";
  const asLeft = ({ place: _place, behindName: _behind, ...record }: HostSessionRecord, at: Date): HostSessionRecord => ({ ...record, state: "done", lastEnd: { how: "stopped", at: at.toISOString(), reason: ofKind(record.kind, LEFT_THE_LINE) } });
  /** The sessions that wait their turn, the oldest first. */
  const line: string[] = [];
  /** Whom each session was started for, which never changes. */
  const names = new Map<string, string | undefined>();
  const lined = (): { name?: string }[] => line.map((id) => ({ name: names.get(id) }));
  const runningNow = (): Running[] => [...going.keys()].map((id) => ({ name: names.get(id), isWaiting: waiting.has(id) }));
  let isEnding = false;

  /** A run that begins or stops waiting changes what is taken, so the line is looked at again. */
  function lookAtWaiting(id: string): void {
    const run = watched.get(id);
    if (run === undefined) return;
    const isWaiting = run.held.length > 0 && run.steps.isOnlyWaiting(run.held);
    if (isWaiting === waiting.has(id)) return;
    if (isWaiting) waiting.add(id);
    else waiting.delete(id);
    takeTurns();
  }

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

  const isOnSubscription = (): boolean => readModelSetting(install.rootDir, install.workspaces).setting?.signIn === "subscription";

  /** Why an act cannot take its cap, if it gives one. */
  function capRefusal(capUsd: unknown): string | undefined {
    if (capUsd === undefined) return undefined;
    if (!isCap(capUsd)) return NOT_A_CAP;
    return isOnSubscription() ? NO_CAP_ON_SUBSCRIPTION : undefined;
  }

  /**
   * A cap may have been taken while a key or a gateway paid. A message whose cap cannot be held any more is
   * set aside before its run. The host's own message to go on leaves its session interrupted, so that the
   * agent is not sent on without being told. Whether a run may still follow.
   */
  function setAsideUnheld(id: string): boolean {
    for (;;) {
      const record = readSession(root, id);
      const [message] = record?.waiting ?? [];
      if (record === undefined || message?.capUsd === undefined || !isOnSubscription()) return true;
      const isHosts = message.by === "host";
      // Written before the message leaves the record: its words must not be lost.
      events.flush(id);
      appendEvent(root, id, { run: record.runs, at: now().toISOString(), host: setAsideSentence(message) });
      updateSession(root, id, ({ place: _place, ...present }) => ({ ...present, ...(isHosts ? { state: "interrupted" as const } : {}), waiting: present.waiting.filter((waiting) => waiting.id !== message.id) }), now());
      if (isHosts) return false;
    }
  }

  /** One run of the session with its first waiting message, from the record's start to the record of its end. */
  async function run(id: string): Promise<void> {
    if (!setAsideUnheld(id)) return;
    const before = readSession(root, id);
    const [message] = before?.waiting ?? [];
    if (before === undefined) return;
    if (message === undefined) {
      updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: record.state === "waiting-turn" || record.state === "running" ? "done" : record.state }), now());
      return;
    }
    const number = before.runs + 1;
    // Every way a session goes on comes here, and what a run is given follows from the kind and the reach in the record.
    const { reach } = before;
    const isQuestion = before.kind === "question";
    const folder = sessionFolder(root, id);
    const pidFile = join(folder, RUN_PID_FILE);
    // A run after the first whose conversation was never named, or was lost, cannot continue it: the message starts one anew.
    const anew = before.runs > 0 && before.conversation === null ? `Run ${number} starts the conversation anew: there is no earlier conversation of this session to continue.` : undefined;
    // What may fail before the run comes before the record that says it runs.
    const made = isQuestion ? undefined : makeAskingFolders(root, id);
    // A view with a reach names every folder by its real path.
    const asking = made === undefined || reach === undefined ? made : { asked: realpathSync(made.asked), answers: realpathSync(made.answers) };
    // A record written before the conversation's total was kept holds the cost its conversation reported so far.
    const conversationCostUsd = before.conversation === null ? undefined : (before.conversationCostUsd ?? before.costUsd);
    const words = before.runs === 0 ? message.text : withUnreadWords(message, before.runs, readSent(root, id), readEvents(root, id));
    const tools = adapter.hostRun({
      message: before.conversation === null ? firstMessage(before, words) : words,
      ...(before.conversation === null ? {} : { conversation: before.conversation }),
      ...(asking === undefined
        ? { readsOnly: true, readable: foldersAReaderSees(install) }
        : { approvals: approvalServerOf(reach === undefined ? approvalProgram : reachApprovalProgram, asking, HOST_RUN_LIMIT_MS), ...(reach === undefined ? { allow: adapter.folderAllowRules(root) } : { reach }) }),
    });
    const settingsPath = join(folder, RUN_SETTINGS_FILE);
    writeFileSync(settingsPath, `${JSON.stringify(tools.settings, null, 2)}\n`);

    const startedAt = now().toISOString();
    updateSession(
      root,
      id,
      ({ place: _place, lostConnection: _lost, uncountedUsd, ...record }) => ({
        ...record,
        // Of the conversation that is continued, so a new one has none.
        ...(before.conversation === null || uncountedUsd === undefined ? {} : { uncountedUsd }),
        state: "running",
        runs: number,
        waiting: record.waiting.filter((waiting) => waiting.id !== message.id),
        ...(anew === undefined ? {} : { conversationNote: anew }),
        // A new conversation has cost nothing: what an earlier one cost must not be taken off its first total.
        conversationCostUsd: conversationCostUsd ?? 0,
        running: { number, startedAt, host: { pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace(), boot: currentBootId() } },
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
    handed.delete(id);
    let admittedCap: number | undefined;
    let isCapRecorded = false;
    /** Tried at once and, as on a full disk, again with each look for the group. */
    const recordCap = (): void => {
      if (admittedCap === undefined || isCapRecorded) return;
      try {
        updateSession(root, id, (record) => (record.running === undefined ? record : { ...record, running: { ...record.running, capUsd: admittedCap } }), now());
        isCapRecorded = true;
      } catch {
        // The next look tries again.
      }
    };
    // A file a killed host left would name another program's group by now.
    rmSync(pidFile, { force: true });
    if (rules.freedPerName > 0) watched.set(id, { steps: createRunSteps(), held: [] });
    const endWatch = isQuestion ? () => [] : approvals.watch(id, number);
    const stop = new AbortController();
    const limitMs = context.runLimitMs ?? HOST_RUN_LIMIT_MS;
    let cut: string | undefined;
    let isSilent = false;
    const clock = startRunClock({
      now,
      tickMs: context.tickMs ?? TICK_MS,
      ...(context.every === undefined ? {} : { every: context.every }),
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
      watched.get(id)?.steps.read(line);
      lookAtWaiting(id);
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
    const seeking = setInterval(() => {
      seekGroup();
      recordCap();
    }, GROUP_LOOKED_FOR_EVERY_MS);
    stops.set(id, stop);
    let dropped: ReturnType<typeof endWatch> = [];
    const result: SessionResult = await startSession({
      argv: (values) => [...program, ...tools.arguments, ...(values.model === undefined ? [] : ["--model", values.model])],
      input: tools.input,
      cwd: reach?.own ?? root,
      timeoutMs: NO_TIMER_MS,
      ...(context.environment === undefined && tools.environment === undefined ? {} : { environment: { ...context.environment, ...tools.environment } }),
      settingsPath,
      pidFile,
      purpose: isQuestion ? "a question of the host" : "a session of the host",
      // The count is told the total it last heard of, so that what it takes holds the runs a killed host left.
      ...(conversationCostUsd === undefined ? {} : { conversationCostUsd: conversationCostUsd - (before.uncountedUsd ?? 0) }),
      ...(before.name === undefined ? {} : { name: before.name }),
      ...(before.modelClass === undefined ? {} : { modelClass: before.modelClass }),
      ...(message.capUsd === undefined ? {} : { capUsd: message.capUsd, mustHoldCap: true }),
      beforeRun: (capUsd) => {
        handed.add(id);
        admittedCap = capUsd;
        recordCap();
      },
      install,
      conversationFolder: conversationFolder(root, id),
      // The approval server writes what is asked from inside; the answers stay the host's alone.
      ...(asking === undefined ? { readsOnly: true, writesWorkingFolder: false } : reach === undefined ? { isHostSession: true, writable: [asking.asked] } : { reach: { read: reach.read, write: reach.write, asking } }),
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
    const end = isStopped && result.notStarted === undefined ? { how: "stopped" as const } : cut !== undefined ? { how: "cut" as const, reason: cut } : endOf(result, data);
    // The CLI writes a conversation down only some moments into its first run: one ended before that cannot be continued.
    const isLost = before.conversation !== null && end.how === "failed" && adapter.conversationMissing(result.stderr);
    if (isLost) events.note(id,{ run: number, at: now().toISOString(), host: CONVERSATION_LOST });
    const figures = reportedFigures(data);
    const isSetAside = result.notStarted?.rule === "model-cap";
    const isHosts = message.by === "host";
    const endedAt = now().toISOString();
    const interruption = isInterrupted ? (lost ?? (isEnding ? INTERRUPTED_BY_HOST_END : INTERRUPTED_OUTSIDE)) : undefined;
    const reason = interruption ?? (isLost ? CONVERSATION_LOST : end.reason);
    const entry: EndedRun = {
      run: number,
      startedAt,
      endedAt,
      how: isInterrupted ? "interrupted" : end.how,
      ...(reason === undefined ? {} : { reason }),
      ...(end.how === "cut" && cut === undefined && !isInterrupted && data?.subtype === CAPPED_SUBTYPE ? { atCap: true as const } : {}),
      ...(admittedCap === undefined ? {} : { capUsd: admittedCap }),
      ...costOfRun({ isWithoutRun: end.how === "refused" || isLost, isNeverStarted: !handed.has(id) || result.programNeverRan === true, isDoubted: isSuccessDisowned(result, data), ...(figures.costUsd === undefined ? {} : { totalUsd: figures.costUsd }), ...(conversationCostUsd === undefined ? {} : { beforeUsd: conversationCostUsd }), ...(admittedCap === undefined ? {} : { capUsd: admittedCap }) }),
    };
    if (isInterrupted) events.note(id, { run: number, at: endedAt, host: String(interruption) });
    if (isSetAside) events.note(id, { run: number, at: endedAt, host: setAsideSentence(message) });
    if (isSetAside && !isHosts) goesOn.add(id);
    const said = typeof data?.result === "string" && end.how !== "refused" ? lastLineOf(data.result) : undefined;
    if (end.how === "refused") events.note(id, { run: number, at: now().toISOString(), host: `${NOT_STARTED} ${String(end.reason)}` });
    const atEnd = (record: HostSessionRecord): HostSessionRecord => {
      const { running: _running, ...withCost } = record;
      const { uncountedUsd, ...withoutUncounted } = withCost;
      const { conversationCostUsd: _lostCost, ...withoutCost } = withoutUncounted;
      return {
        ...(isLost ? withoutCost : withoutUncounted),
        // The count has taken it once a run of the conversation has told a total.
        ...(uncountedUsd === undefined || isLost || figures.costUsd !== undefined ? {} : { uncountedUsd }),
        // Named during the run, where the record could not be written then.
        ...(conversation === null ? {} : { conversation }),
        // A message the starter refused, or one whose conversation was lost, never ran, so it waits again first;
        // one set aside for its cap does not.
        ...((end.how === "refused" && !isSetAside) || isLost ? { waiting: [message, ...record.waiting] } : {}),
        ...(isLost ? { conversation: null } : {}),
        // An interrupted run has no end to tell: the session says interrupted, and its last end stays the one before.
        // The steps that waited for the person were not taken: the message that goes on says so.
        ...(isInterrupted && dropped.length > 0 ? { waited: dropped.map((step) => step.id) } : {}),
        ...(lost === undefined ? {} : { lostConnection: true as const }),
        ...(isInterrupted || (isSetAside && isHosts) ? { state: "interrupted" as const } : { state: "done" as const, lastEnd: { how: end.how, at: now().toISOString(), ...(isLost ? { reason: CONVERSATION_LOST } : end.reason === undefined ? {} : { reason: end.reason }) } }),
        ...(said === undefined ? {} : { lastLine: said }),
        tokens: sumTokens(record.tokens, figures.tokens),
        ...(figures.costUsd === undefined || isLost
          ? {}
          : { costUsd: record.costUsd + ownCostUsd(figures.costUsd, conversationCostUsd), conversationCostUsd: figures.costUsd }),
      };
    };
    await writtenAtEnd(() => updateSession(root, id, (record) => withEnded(atEnd(record), entry), now()));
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
      const reason = faultSentence(id, error);
      updateSession(
        root,
        id,
        ({ running, place: _place, ...record }) => {
          const failed = { ...record, state: "done" as const, lastEnd: { how: "failed" as const, at: at.toISOString(), reason } };
          if (running === undefined) return failed;
          const { number, startedAt, capUsd } = running;
          const cap = capUsd === undefined ? {} : { capUsd };
          return withEnded(failed, { run: number, startedAt, endedAt: at.toISOString(), how: "failed", reason, ...cap, ...costOfRun({ isWithoutRun: false, isNeverStarted: !handed.has(id), ...cap }) });
        },
        at,
      );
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
          watched.delete(id);
          waiting.delete(id);
          // Its last end is of a run before, and says nothing of the one that is tried again.
          const isPastSetAside = goesOn.delete(id);
          if (isTriedAgain) ask(id);
          else if (heldBack.delete(id)) return takeTurns();
          else if (isPastSetAside) askIfWaiting(id);
          else goOnIfWaiting(id);
          takeTurns();
        })
        .catch((error: unknown) => console.error(`What follows the end of a run could not be done: ${(error as Error).message}. The host goes on.`)),
    );
  }

  /** A session with a message to run starts now if there is room for it and nobody before it may start, or takes its place at the end of the line. */
  function ask(id: string): void {
    if (isEnding || going.has(id) || line.includes(id)) return;
    leftUnrecorded.delete(id);
    names.set(id, readSession(root, id)?.name);
    if (startsAtOnce(rules, runningNow(), lined(), names.get(id))) return launch(id);
    line.push(id);
    tellPlaces();
  }

  /** The oldest of the line whose name has room start while places are free. */
  function takeTurns(): void {
    for (let next: number; !isEnding && (next = nextInLine(rules, runningNow(), lined())) >= 0; ) launch(line.splice(next, 1)[0]);
    tellPlaces();
  }

  let placesTold: NodeJS.Timeout | undefined;
  let isPlaceUntold = false;

  /**
   * A program reads for one name, which is shown no place: a record whose place alone moved keeps its time
   * on a program's host, since a new one would tell that others moved.
   */
  function tellPlace(id: string, { place, behindName }: Mark): void {
    const record = readSession(root, id);
    if (record === undefined) return;
    const saysTheSame = context.runBy === "program" && record.state === "waiting-turn" && record.behindName === behindName;
    if (saysTheSame && record.place === place) return;
    updateSession(root, id, (present) => ({ ...present, state: "waiting-turn", place, behindName }), saysTheSame ? new Date(record.changedAt) : now());
  }

  /** Write each place in the line; one that cannot be written holds up neither the line nor the host, and is written later. */
  function tellPlaces(): void {
    clearTimeout(placesTold);
    let fault: Error | undefined;
    const marks = marksOf(rules, runningNow(), lined());
    line.forEach((id, index) => {
      try {
        tellPlace(id, marks[index]);
      } catch (error) {
        fault = error as Error;
      }
    });
    if (fault !== undefined && !isPlaceUntold) console.error(`A place in the line could not be recorded: ${fault.message}. The host goes on and tries again.`);
    isPlaceUntold = fault !== undefined;
    if (isPlaceUntold && !isEnding) placesTold = setTimeout(tellPlaces, END_TRIED_AGAIN_EVERY_MS);
  }

  /** What waited behind a message set aside goes on, whatever the end of that run says. */
  function askIfWaiting(id: string): void {
    if ((readSession(root, id)?.waiting.length ?? 0) > 0) ask(id);
  }

  /** The first waiting message starts the next run by itself, unless the starter refused the last or the person stopped it. */
  function goOnIfWaiting(id: string): void {
    const record = readSession(root, id);
    if (record === undefined || record.state === "interrupted" || record.waiting.length === 0 || record.lastEnd?.how === "refused" || record.lastEnd?.how === "stopped") return;
    ask(id);
  }

  const newMessage = (text: string, by?: "host", capUsd?: number): WaitingMessage => ({ id: randomBytes(8).toString("hex"), text, at: now().toISOString(), ...(by === undefined ? {} : { by }), ...(capUsd === undefined ? {} : { capUsd }) });

  /** The one check before every act on a session and before anything of it is told; nothing may be awaited between it and the act. */
  function reach(id: string, name: string | undefined): { record: HostSessionRecord } | { refused: string } {
    const record = readSession(root, id);
    if (record === undefined) return { refused: noSession(id) };
    if (name === undefined) return record.name === undefined || context.runBy === "person" ? { record } : { refused: ofKind(record.kind, nameMissing(id)) };
    return name === record.name ? { record } : { refused: noSession(id) };
  }

  const answers: HostAnswers = {
    answerStep: (id, stepId, word, name) => {
      const reached = reach(id, name);
      return "refused" in reached ? reached : approvals.answerStep(id, stepId, word);
    },
    answerQuestion: (id, stepId, word, name) => {
      const reached = reach(id, name);
      return "refused" in reached ? reached : approvals.answerQuestion(id, stepId, word);
    },
  };

  /** The reach by its real paths, or why it cannot be held. */
  function judgedReach(asked: Reach): { read: string[]; write: string[] } | { refused: string } {
    const facts = machineFacts({ ...process.env, ...context.environment }, context.environment?.HOME ?? homedir(), adapter.files);
    try {
      return judgeReach(install, asked, engineFolder() ?? "", (view) => withHidden(view, install), facts);
    } catch (error) {
      return { refused: `The reach could not be checked: ${(error as Error).message}.` };
    }
  }

  /** The one way a session and a question are made, once their words may start: the record with the words waiting in it, and its turn. */
  function begin(given: Parameters<typeof createSession>[1] & { capUsd?: unknown }): StartAnswer {
    if (given.name !== undefined && context.runBy !== "program") return { refused: NO_NAMES_TAKEN };
    if (given.name !== undefined && !isSessionName(given.name)) return { refused: NOT_A_NAME };
    const lacking = context.notReady?.();
    if (lacking !== undefined) return { refused: `${lacking.missing} ${lacking.todo}` };
    const capped = capRefusal(given.capUsd);
    if (capped !== undefined) return { refused: capped };
    let { reach } = given;
    if (reach !== undefined) {
      // Everything that can refuse does so before a record is made, so that nothing is left behind.
      const trial = trialRefusal(install);
      if (trial !== undefined) return { refused: trial };
      const judged = judgedReach(reach);
      if ("refused" in judged) return { refused: `${judged.refused} No session was started.` };
      reach = judged;
    }
    const created = createSession(root, { ...given, ...(reach === undefined ? {} : { reach }), state: "running", now: now() });
    updateSession(root, created.id, (present) => ({ ...present, waiting: [newMessage(given.firstWords, undefined, given.capUsd as number | undefined)] }), now());
    ask(created.id);
    return { session: readSession(root, created.id) ?? created };
  }

  return {
    start: ({ project, words, name, modelClass, device, reach, capUsd }) => {
      const fixed = fixedClassFor(context.fixedClassOf, project);
      if ("problem" in fixed) return { refused: `${fixed.problem} No session was started.` };
      // A class sent for a project whose class is fixed is set aside: a refusal would tell of a choice the form does not show.
      const asked = fixed.fixed === undefined ? modelClass : undefined;
      if (asked !== undefined && !isModelClass(asked)) return { refused: notAClass(asked) };
      if (project !== null && !projectExists(install, project)) return { refused: `There is no project ${project} in this install: no session was started.` };
      return begin({ capUsd, project, firstWords: words, ...(name === undefined ? {} : { name }), ...(reach === undefined ? {} : { reach }), ...(device === undefined ? {} : { device }), modelClass: decideSessionClass({ project, ...(asked === undefined ? {} : { asked }), classes, ...fixed }) });
    },
    ask: ({ words, name, device, capUsd }) => {
      // A question that could not start leaves nothing behind, so a trial is looked at before its record is made.
      const trial = trialRefusal(install);
      if (trial !== undefined) return { refused: trial };
      const fixed = fixedClassFor(context.fixedClassOf, null);
      if ("problem" in fixed) return { refused: `${fixed.problem} No question was asked.` };
      return begin({ capUsd, kind: "question", project: null, firstWords: words, ...(name === undefined ? {} : { name }), ...(device === undefined ? {} : { device }), modelClass: decideSessionClass({ project: null, classes, ...fixed }) });
    },
    ...(context.notReady === undefined ? {} : { notReady: context.notReady }),
    asItStands: (record) => (hasLeftTheLine(record.id) ? asLeft(record, leftUnrecorded.get(record.id) as Date) : record),
    newSessionClass: (project) => {
      // An answer of the entry that cannot be used shows the choice: the start then refuses with its sentence.
      const answer = fixedClassFor(context.fixedClassOf, project);
      const fixed = "fixed" in answer ? answer.fixed : undefined;
      return { modelClass: decideSessionClass({ project, classes, ...(fixed === undefined ? {} : { fixed }) }), fixed: fixed !== undefined };
    },
    send: (id, text, name, capUsd) => {
      const reached = reach(id, name);
      if ("refused" in reached) return reached;
      const before = reached.record;
      const capped = capRefusal(capUsd);
      if (capped !== undefined) return { refused: capped };
      // Going on starts a run of its own before the message's, and an act with a cap never leads to two.
      if (capUsd !== undefined && before.state === "interrupted") return { refused: CAP_NEEDS_GO_ON };
      // At rest, what waits starts with this message and runs before it.
      const isAtRest = !going.has(id) && !line.includes(id);
      if (capUsd !== undefined && isAtRest && before.waiting.length > 0) return { refused: ofKind(before.kind, CAP_BEHIND_WAITING) };
      const message = newMessage(text, undefined, capUsd as number | undefined);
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
    takeBack: (id, messageId, name) => {
      const reached = reach(id, name);
      if ("refused" in reached) return reached;
      const { record } = reached;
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
    stop: async (id, name) => {
      const reached = reach(id, name);
      if ("refused" in reached) return { stopped: false, sentence: reached.refused };
      const { kind } = reached.record;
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
    goOn: (id, name, capUsd) => {
      const reached = reach(id, name);
      if ("refused" in reached) return reached;
      const { record } = reached;
      if (record.state !== "interrupted") return { refused: ofKind(record.kind, NOT_INTERRUPTED) };
      const capped = capRefusal(capUsd);
      if (capped !== undefined) return { refused: capped };
      const message = newMessage(goOnMessage(record, readEvents(root, id)), "host", capUsd as number | undefined);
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
    approvals: answers,
  };
}
