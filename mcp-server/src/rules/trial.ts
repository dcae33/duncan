import { homedir } from "node:os";
import { resolve } from "node:path";
import { claudeTranscriptRoot, readPastActs, type PastAct, type PastRead, type PastUnseen } from "../utils/claude-transcripts.js";
import { commandTarget } from "../utils/command-target.js";
import { actOf, spokenBy } from "./decide.js";
import type { LoadedRule, RulesPlaces } from "./load.js";
import { momentCalls } from "./moments.js";
import { withoutBlocks } from "./patterns.js";
import { countSigns, personsMessages, type OwnMessage, type SignCount } from "./own-words.js";
import { CHECK_VALUES, EMPTY_MOMENT, zodFaults, type Check, type Moment, type Rule } from "./record.js";
import { forbiddenBy, forbiddenShown, slipsIn, type TextValues } from "./text-checks.js";
import { weakInAct, weakInMessage, weakTogether } from "./weak.js";

/**
 * What a proposed rule would have done in the past weeks' sessions on this machine, so that a check
 * that would be in the way is seen before it is on. Each step is judged as the hook judges it, with
 * that rule alone. What is given back holds no more of a step than its day, its tool, the head of its
 * command or its file, and what the rule broke on; a past that could not be read is said and never zero.
 * The signs of a rule on texts are counted in the person's own words too, since a sign they use
 * themselves is better not refused.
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
  /** Set when the rule names weak signs: where their number would have been reached, and whether they are all it names. */
  weak?: { steps?: Counted; messages?: Counted; isAlone: boolean };
}

/** How often the signs of a rule stand in the person's own words. */
export interface OwnUse {
  /** The messages taken as the person's, and those of them that were read before the time was up. */
  messages: number;
  read: number;
  /** The prompts a program wrote, or of which nothing says who did. */
  leftOut: number;
  refused: SignCount[];
  weak: SignCount[];
  /** In how many of them the number of weak signs was reached. */
  together?: number;
}

/** A rule always present has no trial, only the characters it adds to what sessions carry, and to which. */
export type Outcome = Tried | { level: "always"; characters: number; for?: Rule["for"] };

/** What was looked through. */
export interface PastSpan {
  from: string;
  weeks: number;
  sessions: number;
  /** Set when the install has no session of its own in these weeks and those of the machine's other folders were looked through. */
  isElsewhere?: true;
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
  | { span: PastSpan; outcome: Outcome; own?: OwnUse }
  | { span: PastSpan; before: Outcome; after?: Outcome; own?: OwnUse; caughtOnlyAfter?: Spoken; caughtOnlyBefore?: Spoken };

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

/** Where the weak signs of a rule on texts reach their number, at a step and in a message. */
function judgeOfWeak(check: TextValues, acts: PastAct[], options: TrialOptions): Judge {
  const before = textsBefore(acts);
  return (past) => {
    if (past.kind === "message") return weakInMessage(check, past.text).length === 0 ? "clear" : { on: "" };
    const act = past.kind === "step" ? actOf({ ...past, session: past.sessionId }) : null;
    if (act === null) return "clear";
    return weakInAct(check, act, { rootDir: options.rootDir, textBefore: () => before.get(past) ?? "" }).length === 0 ? "clear" : { on: "" };
  };
}

/** Whether the time a trial has is up, counted from now. */
function timeLimit({ clock = Date.now, limitMs = LIMIT_MS }: TrialOptions): () => boolean {
  const start = clock();
  return () => clock() - start >= limitMs;
}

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
  if (rule.level === "always") return { outcome: { level: "always", characters: `- ${rule.rule}\n`.length, ...(rule.for === undefined ? {} : { for: rule.for }) }, spoken: new Map() };
  const isTimeUp = timeLimit(options);
  const onTexts = rule.check?.kind === "text" ? rule.check : undefined;
  const check = onTexts?.conversation === true ? onTexts : undefined;
  const isOnMessagesAlone = check !== undefined && check.files === undefined;
  const onMessages = check === undefined ? undefined : countOn(messages, judgeOfMessages(check), from, isTimeUp, options);
  const onSteps = countOn(isOnMessagesAlone ? [] : steps, judgeOf(rule, steps, options), from, isTimeUp, options);
  const weakOn = (acts: PastAct[]): Counted => countOn(acts, judgeOfWeak(onTexts as TextValues, steps, options), from, isTimeUp, options).counted;
  const weak = onTexts?.weak === undefined ? undefined : {
    ...(onTexts.files === undefined ? {} : { steps: weakOn(steps) }),
    ...(check === undefined ? {} : { messages: weakOn(messages) }),
    isAlone: forbiddenBy(onTexts).length === 0,
  };
  const outcome: Tried = {
    level: rule.level,
    ...onSteps.counted,
    ...(rule.level === "checked" ? { acts: rule.acts ?? "refuse" } : {}),
    ...(rule.check?.kind === "step-before" ? { secondStep: [rule.check.program, rule.check.subcommand].filter((word) => word !== undefined).join(" ") } : {}),
    ...(onMessages === undefined ? {} : { messages: { ...onMessages.counted, of: messages.length } }),
    ...(isOnMessagesAlone ? { isOnMessagesAlone } : {}),
    ...(weak === undefined ? {} : { weak }),
  };
  const spoken = [...onSteps.spoken, ...(onMessages?.spoken ?? [])].sort(([first], [second]) => Date.parse(second.ts) - Date.parse(first.ts));
  return { outcome, spoken: new Map(spoken) };
}

const leftOutOf = (acts: PastAct[]): number => acts.filter((act) => act.kind === "prompt" && act.isTyped !== true).length;

/** The signs of a rule on texts counted in the person's own words; undefined for any other rule. */
function ownUseOf(rule: Rule, acts: PastAct[], options: TrialOptions): OwnUse | undefined {
  if (rule.check?.kind !== "text") return undefined;
  const isTimeUp = timeLimit(options);
  const { weak } = rule.check;
  const messages: OwnMessage[] = personsMessages(acts);
  const refusedSigns = forbiddenBy(rule.check);
  const { signs, read } = countSigns([...refusedSigns, ...(weak === undefined ? [] : forbiddenBy(weak))], messages, isTimeUp);
  return {
    messages: messages.length,
    read,
    leftOut: leftOutOf(acts),
    refused: signs.slice(0, refusedSigns.length),
    weak: signs.slice(refusedSigns.length),
    ...(weak === undefined ? {} : { together: messages.slice(messages.length - read).filter(({ words }) => weakTogether(weak, words).length > 0).length }),
  };
}

/** What the sessions of the past weeks did, as far as the records can be read. */
async function readPast(options: TrialOptions, orElsewhere = false): Promise<{ read: PastRead | PastUnseen; past: PastAct[]; from: Date }> {
  const now = options.now ?? new Date();
  const from = new Date(now.getTime() - (options.weeks ?? TRIAL_WEEKS) * WEEK_MS);
  const read = await readPastActs(options.transcriptRoot ?? claudeTranscriptRoot(options.home ?? homedir()), {
    rootDir: options.rootDir,
    ...(orElsewhere ? { orElsewhere: true as const } : {}),
    since: from,
    limitMs: options.limitMs ?? LIMIT_MS,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  return { read, past: "unseen" in read ? [] : read.acts.filter((act) => Date.parse(act.ts) <= now.getTime()), from };
}

/** Try a new rule, or a change of one in both versions; `after` is null for a rule taken away. */
export async function tryRule(rule: Rule | { before: Rule; after: Rule | null }, options: TrialOptions): Promise<Trial> {
  const weeks = options.weeks ?? TRIAL_WEEKS;
  const { read, past, from: fromDate } = await readPast(options, true);
  const from = fromDate.getTime();
  if ("unseen" in read) return { notTried: read.unseen };
  if (read.sessions === 0) return { notTried: `no session of the past ${weeks} weeks is recorded here` };
  const acts: PastActs = { steps: past.filter((act) => act.kind !== "message"), messages: past.filter((act) => act.kind === "message") };
  const span = spanOf(read, acts.steps, fromDate, weeks);
  const willBe = "before" in rule ? rule.after : rule;
  const ownUse = willBe === null ? undefined : ownUseOf(willBe, past, options);
  const own = ownUse === undefined ? {} : { own: ownUse };
  if (!("before" in rule)) return { span, outcome: tryOn(rule, acts, from, options).outcome, ...own };

  const before = tryOn(rule.before, acts, from, options);
  if (rule.after === null) return { span, before: before.outcome };
  const after = tryOn(rule.after, acts, from, options);
  const isCompared = rule.before.level === rule.after.level && rule.after.level !== "always";
  const only = (these: Map<PastAct, string>, others: Map<PastAct, string>): Spoken => {
    const left = new Map([...these].filter(([act]) => !others.has(act)));
    return { count: left.size, hits: hitsOf(left, options.rootDir) };
  };
  return { span, before: before.outcome, after: after.outcome, ...own, ...(isCompared ? { caughtOnlyAfter: only(after.spoken, before.spoken), caughtOnlyBefore: only(before.spoken, after.spoken) } : {}) };
}

const spanOf = (read: PastRead, acts: PastAct[], from: Date, weeks: number): PastSpan => ({
  from: from.toISOString().slice(0, 10),
  weeks,
  sessions: read.sessions,
  ...(read.isElsewhere === undefined ? {} : { isElsewhere: read.isElsewhere }),
  steps: acts.length,
  ...(read.readBackTo === undefined ? {} : { readBackTo: read.readBackTo.slice(0, 10) }),
  unread: read.skipped + read.unreadable,
});

const SIGN_FIELDS = ["words", "phrases", "signs", "patterns"] as const;
const COUNT_FIELDS = ["weeks", "records", "sample"] as const;
const MOST_WEEKS = 52;
const MOST_SAMPLE = 50;

/** Why a list of signs cannot be counted, with the field named. */
export class SignsRefusal extends Error {}

/** In how many messages of one writer a sign stands, and on how many days. */
type Standing = Pick<SignCount, "messages" | "days">;

export interface SignsCounted {
  from: string;
  weeks: number;
  /** The messages found and, where the time was up, how many of them were read. */
  person: { messages: number; read: number; leftOut: number };
  agent: { messages: number; read: number };
  signs: { sign: string; person: Standing; agent: Standing }[];
  /** Lines or files of the records that could not be read. */
  unread: number;
  readBackTo?: string;
  /** Where messages taken as the person's stand, for a reader to look at: no word of them is given. */
  sample?: { session: string; day: string; line: number }[];
}

/** A list of signs counted in the person's messages and in the agent's to them, before any rule names one. */
export async function countAskedSigns(data: unknown, options: TrialOptions): Promise<SignsCounted> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new SignsRefusal("rules-signs takes a JSON object with its signs.");
  const { weeks = TRIAL_WEEKS, records, sample, ...lists } = data as Record<string, unknown>;
  const unknown = Object.keys(lists).filter((field) => !(SIGN_FIELDS as readonly string[]).includes(field));
  if (unknown.length > 0) throw new SignsRefusal(`rules-signs does not take ${unknown.join(", ")} (allowed: ${[...SIGN_FIELDS, ...COUNT_FIELDS].join(", ")}).`);
  const isWhole = (value: unknown, most: number): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= most;
  if (!isWhole(weeks, MOST_WEEKS)) throw new SignsRefusal(`weeks is not a whole number from 1 to ${MOST_WEEKS}.`);
  if (sample !== undefined && !isWhole(sample, MOST_SAMPLE)) throw new SignsRefusal(`sample is not a whole number from 1 to ${MOST_SAMPLE}.`);
  if (records !== undefined && (typeof records !== "string" || records.trim() === "")) throw new SignsRefusal("records is not the path of a folder.");
  const valued = CHECK_VALUES.text.safeParse({ ...lists, conversation: true });
  if (!valued.success) throw new SignsRefusal(`${zodFaults(valued.error, lists).map(({ field, reason }) => `${field} ${reason}`).join("; ")}.`);
  const signs = forbiddenBy(valued.data);
  if (signs.length === 0) throw new SignsRefusal(`No sign is given: name at least one under ${SIGN_FIELDS.join(", ")}.`);

  const { read, past, from } = await readPast({ ...options, weeks, ...(records === undefined ? {} : { transcriptRoot: resolve(records) }) });
  if ("unseen" in read) throw new SignsRefusal(`Nothing was counted: ${read.unseen}.`);
  const isTimeUp = timeLimit(options);
  const persons = personsMessages(past);
  const agents = past.flatMap((act) => (act.kind === "message" ? [{ act, words: withoutBlocks(act.text) }] : []));
  const [inPersons, inAgents] = [countSigns(signs, persons, isTimeUp), countSigns(signs, agents, isTimeUp)];
  const standingOf = ({ messages, days }: SignCount): Standing => ({ messages, days });
  // Spread over the weeks, so that a look at a few says something of all.
  const spread = Array.from({ length: Math.min(sample ?? 0, persons.length) }, (_, index) => persons[Math.floor((index * persons.length) / Math.min(sample ?? 0, persons.length))]);
  return {
    from: from.toISOString().slice(0, 10),
    weeks,
    person: { messages: persons.length, read: inPersons.read, leftOut: leftOutOf(past) },
    agent: { messages: agents.length, read: inAgents.read },
    signs: signs.map((sign, index) => ({ sign: forbiddenShown(sign), person: standingOf(inPersons.signs[index]), agent: standingOf(inAgents.signs[index]) })),
    unread: read.skipped + read.unreadable,
    ...(read.readBackTo === undefined ? {} : { readBackTo: read.readBackTo }),
    ...(sample === undefined ? {} : { sample: spread.map(({ act }) => ({ session: act.sessionId, day: act.ts.slice(0, 10), line: act.line })) }),
  };
}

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

function weakLines({ weak }: Tried): string[] {
  if (weak === undefined) return [];
  const { steps, messages, isAlone } = weak;
  const reached = [
    ...(steps === undefined ? [] : [`at ${counted(steps.count, "step that writes a text", "steps that write a text")}${spreadOf(steps)}`]),
    ...(messages === undefined ? [] : [`in ${counted(messages.count, "message")} to you${spreadOf(messages)}`]),
  ];
  return [
    `${isAlone ? "It refuses nothing. The number from which its signs count" : "The number from which its weak signs count, which refuse nothing,"} would have been reached ${reached.join(", and ")}. The agent is shown them then and asked to read the text again.`,
    ...(steps?.cutOff === undefined && messages?.cutOff === undefined ? [] : ["The time a trial has was up before all were looked at: the oldest are not counted."]),
    ...(steps === undefined ? [] : shownHits(steps.count, steps.hits)),
  ];
}

function outcomeLines(outcome: Outcome): string[] {
  if (outcome.level === "always") return [`It adds ${outcome.characters} characters to what every ${outcome.for === undefined ? "session" : "main session"} carries; it speaks at no step, so there is nothing to try.`];
  if (outcome.weak?.isAlone === true) return weakLines(outcome);
  if (outcome.isOnMessagesAlone === true) return [...messageLines(outcome), ...weakLines(outcome)];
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
    ...weakLines(outcome),
  ];
}

const standing = ({ shown, messages, days, last }: SignCount, read: number): string => `${shown} in ${messages} of your ${counted(read, "message")}, on ${counted(days, "day")}, last on ${last}`;

/** What the person is told first when they write themselves what the rule would refuse. */
function ownRefusedLines(own: OwnUse | undefined): string[] {
  const used = own?.refused.filter(({ messages }) => messages > 0) ?? [];
  if (own === undefined || used.length === 0) return [];
  return [
    `You write yourself what this rule would refuse: ${used.map((sign) => standing(sign, own.read)).join("; ")}.`,
    "A sign you use is no sign of a machine's text. Such a sign is proposed as one that counts only with others, or left out; which of the two, or neither, is yours to decide.",
  ];
}

function ownLines(own: OwnUse | undefined): string[] {
  if (own === undefined) return [];
  const { messages, read, leftOut, refused, weak, together } = own;
  const left = leftOut === 0 ? "" : ` ${counted(leftOut, "prompt was", "prompts were")} left out, since a program wrote ${leftOut === 1 ? "it" : "them"} or nothing says who did.`;
  if (messages === 0) return [`None of your own messages was found in these weeks, so its signs were not counted in your words.${left}`];
  const used = weak.filter((sign) => sign.messages > 0);
  return [
    `Its signs were counted in your own words, ${counted(read, "message")}${read < messages ? ` of ${messages}, since the time was up` : ""}.${left}`,
    ...(refused.length > 0 && refused.every((sign) => sign.messages === 0) ? ["Nothing it would refuse stands in them."] : []),
    ...(together === undefined
      ? []
      : [
          `Of the signs that count only together, ${used.length === 0 ? "none stands in them" : `${used.map((sign) => standing(sign, read)).join("; ")}`}. ${together === 0 ? "Their number was reached in none of them" : `Their number was reached in ${counted(together, "message")}`}.`,
        ]),
  ];
}

/** What was tried, as the first line of a trial: the steps, or the messages where no step is tried. */
function triedOn({ sessions, steps }: PastSpan, outcomes: Outcome[]): string {
  const tried = outcomes.filter((outcome): outcome is Tried => outcome.level !== "always");
  const onMessages = tried.every((outcome) => outcome.isOnMessagesAlone === true) ? tried.find(({ messages }) => messages !== undefined)?.messages : undefined;
  return `${counted(sessions, "session")}, ${onMessages === undefined ? `${counted(steps, "step")}, reads and prompts counted` : counted(onMessages.of, "message to you", "messages to you")}`;
}

/** The trial as the person reads it, in whole sentences. */
export function trialText(trial: Trial): string {
  if ("notTried" in trial) return `Not tried on past sessions: ${trial.notTried}.`;
  const { span, own } = trial;
  const outcomes = "outcome" in trial ? [trial.outcome] : [trial.before, ...(trial.after === undefined ? [] : [trial.after])];
  const lines = [
    ...ownRefusedLines(own),
    ...(outcomes.every((outcome) => outcome.level === "always")
      ? []
      : [
          span.isElsewhere === true
            ? `This install has no session of its own from the past ${span.weeks} weeks, so it was tried on the sessions of this machine's other folders, since ${span.from}: ${triedOn(span, outcomes)}.`
            : `Tried on this machine's sessions of the past ${span.weeks} weeks, since ${span.from}: ${triedOn(span, outcomes)}.`,
          ...(span.readBackTo === undefined ? [] : [`The time was up before all were read: before ${span.readBackTo} some are missing.`]),
          ...(span.unread === 0 ? [] : [`${counted(span.unread, "line or file", "lines or files")} could not be read.`]),
        ]),
  ];
  if ("outcome" in trial) return [...lines, ...outcomeLines(trial.outcome), ...ownLines(own)].join("\n");
  lines.push("As the rule is now:", ...outcomeLines(trial.before));
  if (trial.after !== undefined) lines.push("As it would be:", ...outcomeLines(trial.after));
  const { caughtOnlyAfter, caughtOnlyBefore } = trial;
  if (caughtOnlyAfter !== undefined && caughtOnlyBefore !== undefined) {
    lines.push(`Newly caught by the change: ${caughtOnlyAfter.count}.`, ...hitLines(caughtOnlyAfter.hits), `No longer caught: ${caughtOnlyBefore.count}.`, ...hitLines(caughtOnlyBefore.hits));
  }
  return [...lines, ...ownLines(own)].join("\n");
}
