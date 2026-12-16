import { homedir } from "node:os";
import { resolve } from "node:path";
import { commandTarget } from "../metrics/agent-event.js";
import { claudeTranscriptRoot, readPastActs, type PastAct, type PastRead } from "../metrics/hosts/claude-transcripts.js";
import { actOf, spokenBy } from "./decide.js";
import type { LoadedRule, RulesPlaces } from "./load.js";
import { momentCalls } from "./moments.js";
import { EMPTY_MOMENT, type Check, type Moment, type Rule } from "./record.js";
import { slipsIn, type TextValues } from "./text-checks.js";

/**
 * What a proposed rule would have done in the past weeks' sessions on this machine, so that a check
 * that would be in the way is seen before it is on. Each step is judged as the hook judges it, with
 * that rule alone. What is given back holds no more of a step than its day, its tool, the head of its
 * command or its file, and what the rule broke on; a past that could not be read is said and never zero.
 */

export const TRIAL_WEEKS = 4;
/** How long the records are read, and how long a rule is tried, before each stops and says how far it got. */
const LIMIT_MS = 10_000;
const HITS_SHOWN = 5;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface TrialOptions extends RulesPlaces {
  weeks?: number;
  now?: Date;
  home?: string;
  /** Where the host keeps its records of sessions; the person's own when not given. */
  transcriptRoot?: string;
  environment?: NodeJS.ProcessEnv;
  limitMs?: number;
  clock?: () => number;
}

/** One step a rule would have spoken to. */
export interface TrialHit {
  day: string;
  /** The tool, or prompt. */
  step: string;
  /** The head of the command or the file, from the root. */
  about: string;
  on: string;
}

export interface Counted {
  count: number;
  /** The count of each week, the oldest first. */
  weeks: number[];
  /** In how many sessions. */
  sessions: number;
  cannotJudge: number;
  /** The most recent. */
  hits: TrialHit[];
  /** Set when the time was up: how many of them were tried, the most recent first. */
  cutOff?: { tried: number; of: number };
}

/** What became of the steps it would have refused, asked about or been said at. */
export interface Tried extends Counted {
  level: "checked" | "moment";
  acts?: "refuse" | "ask";
  /** Set when the rule asks for a step before another: only this second step was counted. */
  secondStep?: string;
  /** Set when the rule names the conversation: the messages to the person it would have recorded, of how many. */
  messages?: Counted & { of: number };
  /** Set when the rule holds for the conversation alone, so that no step was tried. */
  isOnMessagesAlone?: true;
}

/** A rule always present has no trial, only the characters it adds to what every session carries. */
export type Outcome = Tried | { level: "always"; characters: number };

/** What was looked through. */
export interface PastSpan {
  from: string;
  weeks: number;
  sessions: number;
  steps: number;
  /** The day from which on everything was read, when the time was up before the rest. */
  readBackTo?: string;
  unread: number;
}

interface Spoken {
  count: number;
  hits: TrialHit[];
}

export type Trial =
  | { notTried: string }
  | { span: PastSpan; outcome: Outcome }
  | { span: PastSpan; before: Outcome; after?: Outcome; caughtOnlyAfter?: Spoken; caughtOnlyBefore?: Spoken };

/** The command whose taking is all that can be counted of a rule on a step before another. */
const secondStepOf = (check: Extract<Check, { kind: "step-before" }>): Check => ({ kind: "command", program: check.program, ...(check.subcommand === undefined ? {} : { subcommands: [check.subcommand] }) });

/** What the file of each past write held before it, as far as an earlier write of the same weeks gave it whole. */
function textsBefore(acts: PastAct[]): Map<PastAct, string> {
  const held = new Map<string, string>();
  const before = new Map<PastAct, string>();
  for (const act of acts) {
    if (act.kind !== "step" || act.tool !== "Write" || typeof act.input.file_path !== "string" || typeof act.input.content !== "string") continue;
    const path = resolve(act.cwd, act.input.file_path);
    before.set(act, held.get(path) ?? "");
    held.set(path, act.input.content);
  }
  return before;
}

/** How a rule speaks to a past act: on what, for one it would have spoken to. */
function judgeOf(rule: Rule, acts: PastAct[], options: TrialOptions): (act: PastAct) => "clear" | "cannot-judge" | { on: string } {
  if (rule.level === "moment") {
    const when = rule.when as Moment;
    return (act) => {
      const event = act.kind !== "step" ? { prompt: act.text, cwd: act.cwd } : { tool: act.tool, input: act.input, cwd: act.cwd };
      if (!momentCalls(when, event, options)) return "clear";
      const word = act.kind === "prompt" ? when.prompts.find((each) => momentCalls({ ...EMPTY_MOMENT, prompts: [each] }, event, options)) : undefined;
      return { on: word === undefined ? "" : `the word "${word}"` };
    };
  }
  const check = rule.check?.kind === "step-before" ? secondStepOf(rule.check) : rule.check;
  const alone: LoadedRule = { ...rule, check, source: { place: "", file: "" } };
  const before = textsBefore(acts);
  return (past) => {
    const act = past.kind === "step" ? actOf({ ...past, session: past.sessionId }) : null;
    if (act === null) return "clear";
    const spoken = spokenBy(alone, act, { ...options, now: undefined, textBefore: () => before.get(past) ?? "" });
    if (spoken === "clear") return "clear";
    return spoken === "failed" || "cannotJudge" in spoken ? "cannot-judge" : { on: spoken.named ?? spoken.on };
  };
}

function hitOf(act: PastAct, on: string, rootDir: string): TrialHit {
  const fromRoot = (text: string): string => text.replaceAll(`${rootDir}/`, "");
  const day = act.ts.slice(0, 10);
  if (act.kind !== "step") return { day, step: act.kind, about: "", on };
  const path = act.input.file_path ?? act.input.notebook_path;
  const about = typeof act.input.command === "string" ? commandTarget(act.input.command).head : typeof path === "string" ? fromRoot(resolve(act.cwd, path)) : "";
  return { day, step: act.tool, about, on: fromRoot(on) };
}

const hitsOf = (spoken: Map<PastAct, string>, rootDir: string): TrialHit[] => [...spoken].slice(0, HITS_SHOWN).map(([act, on]) => hitOf(act, on, rootDir));

/** What was tried, parted as the rules are: the steps and prompts, and the messages to the person. */
interface PastActs {
  steps: PastAct[];
  messages: PastAct[];
}

type Judge = ReturnType<typeof judgeOf>;

/** How a rule on the conversation speaks to a message, as the look at a turn's end does. */
const judgeOfMessages = (check: TextValues): Judge => (act) => {
  const slips = act.kind === "message" ? slipsIn(check, act.text) : [];
  return slips.length === 0 ? "clear" : { on: slips.map(({ shown }) => shown).join(", ") };
};

/** Acts put to a judge, the most recent first, until the time is up. */
function countOn(acts: PastAct[], judge: Judge, from: number, isTimeUp: () => boolean, options: TrialOptions): { counted: Counted; spoken: Map<PastAct, string> } {
  const spoken = new Map<PastAct, string>();
  const weeks = Array.from({ length: options.weeks ?? TRIAL_WEEKS }, () => 0);
  const sessions = new Set<string>();
  let cannotJudge = 0;
  let tried = 0;
  for (const act of [...acts].reverse()) {
    if (isTimeUp()) break;
    tried++;
    const judged = judge(act);
    if (judged === "clear") continue;
    if (judged === "cannot-judge") {
      cannotJudge++;
      continue;
    }
    spoken.set(act, judged.on);
    sessions.add(act.sessionId);
    weeks[Math.min(weeks.length - 1, Math.floor((Date.parse(act.ts) - from) / WEEK_MS))]++;
  }
  const counted = { count: spoken.size, weeks, sessions: sessions.size, cannotJudge, hits: hitsOf(spoken, options.rootDir), ...(tried < acts.length ? { cutOff: { tried, of: acts.length } } : {}) };
  return { counted, spoken };
}

/** A rule put to the steps and, where it names the conversation, to the messages, with each act it would have spoken to. */
function tryOn(rule: Rule, { steps, messages }: PastActs, from: number, options: TrialOptions): { outcome: Outcome; spoken: Map<PastAct, string> } {
  if (rule.level === "always") return { outcome: { level: "always", characters: `- ${rule.rule}\n`.length }, spoken: new Map() };
  const clock = options.clock ?? Date.now;
  const start = clock();
  const isTimeUp = (): boolean => clock() - start >= (options.limitMs ?? LIMIT_MS);
  const check = rule.check?.kind === "text" && rule.check.conversation === true ? rule.check : undefined;
  const isOnMessagesAlone = check !== undefined && check.files === undefined;
  const onMessages = check === undefined ? undefined : countOn(messages, judgeOfMessages(check), from, isTimeUp, options);
  const onSteps = countOn(isOnMessagesAlone ? [] : steps, judgeOf(rule, steps, options), from, isTimeUp, options);
  const outcome: Tried = {
    level: rule.level,
    ...onSteps.counted,
    ...(rule.level === "checked" ? { acts: rule.acts ?? "refuse" } : {}),
    ...(rule.check?.kind === "step-before" ? { secondStep: [rule.check.program, rule.check.subcommand].filter((word) => word !== undefined).join(" ") } : {}),
    ...(onMessages === undefined ? {} : { messages: { ...onMessages.counted, of: messages.length } }),
    ...(isOnMessagesAlone ? { isOnMessagesAlone } : {}),
  };
  const spoken = [...onSteps.spoken, ...(onMessages?.spoken ?? [])].sort(([first], [second]) => Date.parse(second.ts) - Date.parse(first.ts));
  return { outcome, spoken: new Map(spoken) };
}

/** Try a new rule, or a change of one in both versions; `after` is null for a rule taken away. */
export async function tryRule(rule: Rule | { before: Rule; after: Rule | null }, options: TrialOptions): Promise<Trial> {
  const weeks = options.weeks ?? TRIAL_WEEKS;
  const now = options.now ?? new Date();
  const from = now.getTime() - weeks * WEEK_MS;
  const read = await readPastActs(options.transcriptRoot ?? claudeTranscriptRoot(options.home ?? homedir()), {
    rootDir: options.rootDir,
    since: new Date(from),
    limitMs: options.limitMs ?? LIMIT_MS,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  if ("unseen" in read) return { notTried: read.unseen };
  if (read.sessions === 0) return { notTried: `no session of the past ${weeks} weeks is recorded here` };
  const past = read.acts.filter((act) => Date.parse(act.ts) <= now.getTime());
  const acts: PastActs = { steps: past.filter((act) => act.kind !== "message"), messages: past.filter((act) => act.kind === "message") };
  const span = spanOf(read, acts.steps, new Date(from), weeks);
  if (!("before" in rule)) return { span, outcome: tryOn(rule, acts, from, options).outcome };

  const before = tryOn(rule.before, acts, from, options);
  if (rule.after === null) return { span, before: before.outcome };
  const after = tryOn(rule.after, acts, from, options);
  const isCompared = rule.before.level === rule.after.level && rule.after.level !== "always";
  const only = (these: Map<PastAct, string>, others: Map<PastAct, string>): Spoken => {
    const left = new Map([...these].filter(([act]) => !others.has(act)));
    return { count: left.size, hits: hitsOf(left, options.rootDir) };
  };
  return { span, before: before.outcome, after: after.outcome, ...(isCompared ? { caughtOnlyAfter: only(after.spoken, before.spoken), caughtOnlyBefore: only(before.spoken, after.spoken) } : {}) };
}

const spanOf = (read: PastRead, acts: PastAct[], from: Date, weeks: number): PastSpan => ({
  from: from.toISOString().slice(0, 10),
  weeks,
  sessions: read.sessions,
  steps: acts.length,
  ...(read.readBackTo === undefined ? {} : { readBackTo: read.readBackTo.slice(0, 10) }),
  unread: read.skipped + read.unreadable,
});

const times = (count: number): string => (count === 1 ? "once" : `${count} times`);
const counted = (count: number, one: string, several = `${one}s`): string => `${count} ${count === 1 ? one : several}`;

const hitLines = (hits: TrialHit[]): string[] => hits.map(({ day, step, about, on }) => `- ${day}, ${step}${about === "" ? "" : ` ${about}`}${on === "" ? "" : `: ${on}`}`);

const spreadOf = ({ count, sessions, weeks }: Counted): string => (count === 0 ? "" : `, in ${counted(sessions, "session")}, by week from the oldest: ${weeks.join(", ")}`);
const shownHits = (count: number, hits: TrialHit[]): string[] => (hits.length === 0 ? [] : [hits.length < count ? `The ${hits.length} most recent:` : "Each of them:", ...hitLines(hits)]);

function messageLines({ messages }: Tried): string[] {
  if (messages === undefined) return [];
  const { count, of, hits, cutOff } = messages;
  return [
    `Of ${counted(of, "message")} to you it would have recorded ${count}${spreadOf(messages)}${count === 0 ? "" : "; each time the agent is reminded before its next one"}.`,
    ...(cutOff === undefined ? [] : [`It was cut off after the time a trial has: only the last ${cutOff.tried} of them were tried.`]),
    ...shownHits(count, hits),
  ];
}

function outcomeLines(outcome: Outcome): string[] {
  if (outcome.level === "always") return [`It adds ${outcome.characters} characters to what every session carries; it speaks at no step, so there is nothing to try.`];
  if (outcome.isOnMessagesAlone === true) return messageLines(outcome);
  const { count, cannotJudge, hits, secondStep, cutOff } = outcome;
  const spread = spreadOf(outcome);
  const what =
    secondStep !== undefined
      ? `${secondStep} was run ${times(count)}${spread}. Whether the step before it had been taken then cannot be known: the check looks at the files that are there now.`
      : outcome.level === "moment"
        ? `It would have been called ${times(count)}${spread}.`
        : `It would have ${outcome.acts === "ask" ? "asked about" : "refused"} ${counted(count, "step")}${spread}.`;
  return [
    what,
    ...(cannotJudge > 0 ? [`It could not judge ${counted(cannotJudge, "step")}, which it would have let through.`] : []),
    ...(cutOff === undefined ? [] : [`It was cut off after the time a trial has: only the last ${cutOff.tried} of ${cutOff.of} steps were tried. A rule this slow would be felt at every step.`]),
    ...shownHits(count, hits),
    ...messageLines(outcome),
  ];
}

/** The trial as the person reads it, in whole sentences. */
export function trialText(trial: Trial): string {
  if ("notTried" in trial) return `Not tried on past sessions: ${trial.notTried}.`;
  const { span } = trial;
  const outcomes = "outcome" in trial ? [trial.outcome] : [trial.before, ...(trial.after === undefined ? [] : [trial.after])];
  const lines = outcomes.every((outcome) => outcome.level === "always")
    ? []
    : [
        `Tried on this machine's sessions of the past ${span.weeks} weeks, since ${span.from}: ${counted(span.sessions, "session")}, ${counted(span.steps, "step")}, reads and prompts counted.`,
        ...(span.readBackTo === undefined ? [] : [`The time was up before all were read: before ${span.readBackTo} some are missing.`]),
        ...(span.unread === 0 ? [] : [`${counted(span.unread, "line or file", "lines or files")} could not be read.`]),
      ];
  if ("outcome" in trial) return [...lines, ...outcomeLines(trial.outcome)].join("\n");
  lines.push("As the rule is now:", ...outcomeLines(trial.before));
  if (trial.after !== undefined) lines.push("As it would be:", ...outcomeLines(trial.after));
  const { caughtOnlyAfter, caughtOnlyBefore } = trial;
  if (caughtOnlyAfter !== undefined && caughtOnlyBefore !== undefined) {
    lines.push(`Newly caught by the change: ${caughtOnlyAfter.count}.`, ...hitLines(caughtOnlyAfter.hits), `No longer caught: ${caughtOnlyBefore.count}.`, ...hitLines(caughtOnlyBefore.hits));
  }
  return lines.join("\n");
}
