import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgentOutput } from "../utils/claude-output.js";
import { currentPidSpace } from "../heavy/registry.js";
import { adapterFor, claudeAdapter, CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { isModelClass, MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";
import { startSession, startTimeOf, type ModelInstall, type SessionResult } from "../models/session.js";
import { DEFAULT_SESSIONS_AT_ONCE, type SessionClassesSetting, type SessionsAtOnce } from "../workspaces/part-settings.js";
import { approvalServerOf, createHostApprovals, engineApprovalProgram, makeAskingFolders, type HostApprovals } from "./approvals.js";
import { goOnMessage } from "./recovery.js";
import { appendEvent, appendSent, conversationFolder, createSession, readEvents, readSession, sessionFolder, updateSession, type HostSessionRecord, type RunEnd, type SessionTokens, type WaitingMessage } from "./sessions.js";
import { decideSessionClass } from "./setting.js";

/**
 * The host starts a session and runs it: one message, one run of the CLI, at the install's root as the
 * host's kind of session, through the one place sessions start, on the model setting's sign-in and inside
 * the spending limit. Every line of a run's output goes to the session's events as it comes, and the
 * record follows the run.
 */

/** A run may wait a night for the person, so it is given a day before it is cut. */
export const HOST_RUN_LIMIT_MS = 24 * 60 * 60 * 1000;

export class HostSettingError extends Error {}

const RUN_SETTINGS_FILE = "run-settings.json";
const RUN_PID_FILE = "run.pid";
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
  now?: () => Date;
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
  /** Make a session and start its first run; a project that does not exist, or a class that is none of the classes, starts nothing. */
  start: (given: { project: string | null; words: string; modelClass?: string; device?: { id: string; name: string } }) => StartAnswer;
  /** The class a new session of the project, or of no project, would run on when none is asked, and whether it is fixed. */
  newSessionClass: (project: string | null) => NewSessionClass;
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
export const NOTHING_TO_STOP = "The session has no run going: nothing was stopped.";
export const LEFT_THE_LINE = "The session left the line on the person's word: its messages still wait.";
export const INTERRUPTED_BY_HOST_END = "The run was interrupted: the host ended, and ended its run with it.";
export const INTERRUPTED_OUTSIDE = "The run was interrupted: its process group was ended outside the host.";
export const CONVERSATION_LOST = "The conversation could not be continued: the command line holds no record of it, which happens when a run is ended in its first moments. The message starts the conversation anew.";
export const NOT_INTERRUPTED = "The session was not interrupted: send it a message to go on.";

/** The person's words, after one plain sentence that names the project when there is one. */
const firstMessage = (project: string | null, words: string): string => (project === null ? words : `The work is in the project ${project}.\n\n${words}`);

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
  const approvals = createHostApprovals(root, now);
  const going = new Map<string, Promise<void>>();
  const stops = new Map<string, AbortController>();
  /** The sessions that wait their turn, the oldest first. */
  const line: string[] = [];
  let isEnding = false;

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
    const folder = sessionFolder(root, id);
    const pidFile = join(folder, RUN_PID_FILE);
    // A run after the first whose conversation was never named, or was lost, cannot continue it: the message starts one anew.
    const anew = before.runs > 0 && before.conversation === null ? `Run ${number} starts the conversation anew: there is no earlier conversation of this session to continue.` : undefined;
    updateSession(
      root,
      id,
      ({ place: _place, ...record }) => ({
        ...record,
        state: "running",
        runs: number,
        waiting: record.waiting.filter((waiting) => waiting.id !== message.id),
        ...(anew === undefined ? {} : { conversationNote: anew }),
        running: { number, startedAt: now().toISOString(), host: { pid: process.pid, processStarted: startTimeOf(process.pid) ?? null, pidSpace: currentPidSpace() } },
      }),
      now(),
    );
    if (anew !== undefined) appendEvent(root, id, { run: number, at: now().toISOString(), host: anew });
    appendSent(root, id, { run: number, at: now().toISOString(), text: message.text, ...(message.by === undefined ? {} : { by: message.by }) });

    const asking = makeAskingFolders(root, id);
    // A record written before the conversation's total was kept holds the cost its conversation reported so far.
    const conversationCostUsd = before.conversation === null ? undefined : (before.conversationCostUsd ?? before.costUsd);
    const tools = adapter.hostRun({
      message: before.conversation === null ? firstMessage(before.project, message.text) : message.text,
      ...(before.conversation === null ? {} : { conversation: before.conversation }),
      approvals: approvalServerOf(approvalProgram, asking, HOST_RUN_LIMIT_MS),
      allow: adapter.folderAllowRules(root),
    });
    const settingsPath = join(folder, RUN_SETTINGS_FILE);
    writeFileSync(settingsPath, `${JSON.stringify(tools.settings, null, 2)}\n`);

    let conversation = before.conversation;
    let groupKnown = false;
    const follow = (line: string): void => {
      appendEvent(root, id, { run: number, at: now().toISOString(), line });
      if (!groupKnown) groupKnown = recordGroup(id, pidFile);
      if (conversation !== null) return;
      try {
        const event = JSON.parse(line) as { session_id?: unknown };
        if (typeof event.session_id !== "string" || event.session_id === "") return;
        conversation = event.session_id;
        updateSession(root, id, (record) => ({ ...record, conversation }), now());
      } catch {
        // A line that is not an event names no conversation.
      }
    };

    const stop = new AbortController();
    stops.set(id, stop);
    const endWatch = approvals.watch(id, number);
    let dropped: ReturnType<typeof endWatch> = [];
    const result = await startSession({
      argv: (values) => [...program, ...tools.arguments, ...(values.model === undefined ? [] : ["--model", values.model])],
      cwd: root,
      timeoutMs: HOST_RUN_LIMIT_MS,
      ...(context.environment === undefined ? {} : { environment: context.environment }),
      settingsPath,
      pidFile,
      purpose: "a session of the host",
      ...(conversationCostUsd === undefined ? {} : { conversationCostUsd }),
      ...(before.modelClass === undefined ? {} : { modelClass: before.modelClass }),
      install,
      isHostSession: true,
      conversationFolder: conversationFolder(root, id),
      // The approval server writes what is asked from inside; the answers stay the host's alone.
      writable: [asking.asked],
      follow,
      tell: (sentence) => appendEvent(root, id, { run: number, at: now().toISOString(), host: sentence }),
      stop: stop.signal,
    }).finally(() => {
      // Also when the starter throws: the watch is a timer that would go on for good.
      stops.delete(id);
      dropped = endWatch();
    });

    const { result: data } = parseAgentOutput(result.stdout, now().toISOString());
    const isInterrupted = result.notStarted === undefined && (isEnding || result.interrupted);
    if (isInterrupted) appendEvent(root, id, { run: number, at: now().toISOString(), host: isEnding ? INTERRUPTED_BY_HOST_END : INTERRUPTED_OUTSIDE });
    const end = stop.signal.aborted && result.notStarted === undefined ? { how: "stopped" as const } : endOf(result, data);
    // The CLI writes a conversation down only some moments into its first run: one ended before that cannot be continued.
    const isLost = before.conversation !== null && end.how === "failed" && adapter.conversationMissing(result.stderr);
    if (isLost) appendEvent(root, id, { run: number, at: now().toISOString(), host: CONVERSATION_LOST });
    const figures = reportedFigures(data);
    const said = typeof data?.result === "string" && end.how !== "refused" ? lastLineOf(data.result) : undefined;
    if (end.how === "refused") appendEvent(root, id, { run: number, at: now().toISOString(), host: `The run was not started: ${String(end.reason)}` });
    if (end.how === "stopped" && !isInterrupted) appendEvent(root, id, { run: number, at: now().toISOString(), host: STOPPED_SENTENCE });
    updateSession(
      root,
      id,
      (record) => {
        const { running: _running, ...withCost } = record;
        const { conversationCostUsd: _lostCost, ...withoutCost } = withCost;
        return {
          ...(isLost ? withoutCost : withCost),
          // A message the starter refused, or one whose conversation was lost, never ran, so it waits again first.
          ...(end.how === "refused" || isLost ? { waiting: [message, ...record.waiting] } : {}),
          ...(isLost ? { conversation: null } : {}),
          // An interrupted run has no end to tell: the session says interrupted, and its last end stays the one before.
          // The steps that waited for the person were not taken: the message that goes on says so.
          ...(isInterrupted && dropped.length > 0 ? { waited: dropped.map((step) => step.id) } : {}),
          ...(isInterrupted ? { state: "interrupted" as const } : { state: "done" as const, lastEnd: { how: end.how, at: now().toISOString(), ...(isLost ? { reason: CONVERSATION_LOST } : end.reason === undefined ? {} : { reason: end.reason }) } }),
          ...(said === undefined ? {} : { lastLine: said }),
          tokens: sumTokens(record.tokens, figures.tokens),
          ...(figures.costUsd === undefined || isLost
            ? {}
            : { costUsd: record.costUsd + Math.max(0, figures.costUsd - (conversationCostUsd ?? 0)), conversationCostUsd: Math.max(figures.costUsd, conversationCostUsd ?? 0) }),
        };
      },
      now(),
    );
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

  function launch(id: string): void {
    going.set(
      id,
      run(id).finally(() => {
        going.delete(id);
        goOnIfWaiting(id);
        takeTurns();
      }),
    );
  }

  /** A session with a message to run starts now if a place is free and nobody waits before it, or takes its place at the end of the line. */
  function ask(id: string): void {
    if (isEnding || going.has(id) || line.includes(id)) return;
    if (going.size < atOnce && line.length === 0) return launch(id);
    line.push(id);
    tellPlaces();
  }

  /** The oldest of the line start while places are free. */
  function takeTurns(): void {
    while (!isEnding && going.size < atOnce && line.length > 0) launch(String(line.shift()));
    tellPlaces();
  }

  function tellPlaces(): void {
    line.forEach((id, index) => updateSession(root, id, (record) => ({ ...record, state: "waiting-turn", place: index + 1 }), now()));
  }

  /** The first waiting message starts the next run by itself, unless the starter refused the last or the person stopped it. */
  function goOnIfWaiting(id: string): void {
    const record = readSession(root, id);
    if (record === undefined || record.state === "interrupted" || record.waiting.length === 0 || record.lastEnd?.how === "refused" || record.lastEnd?.how === "stopped") return;
    ask(id);
  }

  const newMessage = (text: string, by?: "host"): WaitingMessage => ({ id: randomBytes(8).toString("hex"), text, at: now().toISOString(), ...(by === undefined ? {} : { by }) });

  return {
    start: ({ project, words, modelClass, device }) => {
      const fixed = fixedClassFor(context.fixedClassOf, project);
      if ("problem" in fixed) return { refused: `${fixed.problem} No session was started.` };
      // A class sent for a project whose class is fixed is set aside: a refusal would tell of a choice the form does not show.
      const asked = fixed.fixed === undefined ? modelClass : undefined;
      if (asked !== undefined && !isModelClass(asked)) return { refused: notAClass(asked) };
      if (project !== null && !projectExists(install, project)) return { refused: `There is no project ${project} in this install: no session was started.` };
      const created = createSession(root, { project, firstWords: words, ...(device === undefined ? {} : { device }), modelClass: decideSessionClass({ project, ...(asked === undefined ? {} : { asked }), classes, ...fixed }), state: "running", now: now() });
      updateSession(root, created.id, (present) => ({ ...present, waiting: [newMessage(words)] }), now());
      ask(created.id);
      return { session: readSession(root, created.id) ?? created };
    },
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
      if (readSession(root, id) === undefined) return { stopped: false, sentence: noSession(id) };
      if (line.includes(id)) {
        line.splice(line.indexOf(id), 1);
        updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done", lastEnd: { how: "stopped", at: now().toISOString(), reason: LEFT_THE_LINE } }), now());
        appendEvent(root, id, { run: readSession(root, id)?.runs ?? 0, at: now().toISOString(), host: LEFT_THE_LINE });
        tellPlaces();
        return { stopped: true, sentence: LEFT_THE_LINE };
      }
      const running = going.get(id);
      if (running === undefined) return { stopped: false, sentence: NOTHING_TO_STOP };
      stops.get(id)?.abort(STOPPED_SENTENCE);
      await running;
      return { stopped: true, sentence: STOPPED_SENTENCE };
    },
    goOn: (id) => {
      const record = readSession(root, id);
      if (record === undefined) return { refused: noSession(id) };
      if (record.state !== "interrupted") return { refused: NOT_INTERRUPTED };
      const message = newMessage(goOnMessage(record, readEvents(root, id)), "host");
      updateSession(root, id, ({ waited: _waited, ...present }) => ({ ...present, state: "done", waiting: [message, ...present.waiting] }), now());
      ask(id);
      return { message, waits: !going.has(id) };
    },
    endAll: async () => {
      isEnding = true;
      for (const id of line.splice(0)) updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done" }), now());
      for (const stop of stops.values()) stop.abort(INTERRUPTED_BY_HOST_END);
      await Promise.all(going.values());
    },
    idle: async () => {
      while (going.size > 0) await Promise.all(going.values());
    },
    approvals,
  };
}
