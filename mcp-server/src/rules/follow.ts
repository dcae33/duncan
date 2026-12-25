import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readEvents, type RuleEvent } from "./events.js";
import { loadRules, type LoadedRule, type RulesPlaces } from "./load.js";
import type { CheckKind, RuleLevel } from "./record.js";
import { readRulesSettings } from "./settings.js";
import { appendPlain } from "../utils/plain-write.js";

/**
 * Whether the rules are followed, as far as the record of events can say it: for each rule how often
 * it spoke, stopped a step, was said and was seen broken, for a span of weeks and in all, and in words
 * what the figures cannot hold. That a rule is in the way shows by signs in the events; what a person
 * said of a rule is a record of its own beside them, and the two are never added up. No model is called.
 */

export const FOLLOW_WEEKS = 4;
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** What a person can say of a rule: that it was in the way, that they saw it broken, that they looked at it. */
export const NOTE_KINDS = ["in-the-way", "broken", "looked-at"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const RULES_NOTES_FILE = "assistant/rules/notes.jsonl";

export interface RuleNote {
  at: string;
  rule: string;
  place: string;
  what: NoteKind;
  session: string | null;
}

/** A rule that refuses one session this often within this time did not carry its word on what to do instead. */
const REFUSED_AGAIN = 3;
const REFUSED_AGAIN_WITHIN_MS = 10 * 60 * 1000;

/** From this many breaches in the span on, a rule is brought before the person. */
const BROKEN_AGAIN = 2;
/** A step that could not be judged is let through and is in nobody's way; this many say that the check does not fit. */
const OFTEN_NOT_JUDGED = 10;
const SILENT_DAYS = 90;

export interface Figures {
  /** Every time it spoke: a refusal, a question, a saying, a breach seen. */
  applied: number;
  said: number;
  /** Steps stopped before they were taken. */
  refused: number;
  asked: number;
  /** Breaches code saw: a text a script wrote, a slip in the conversation. */
  broken: number;
  cannotJudge: number;
  failed: number;
  /** How often it refused one session three times or more within ten minutes. */
  refusedAgain: number;
  /** What a person said, apart from what code saw. */
  saidInTheWay: number;
  saidBroken: number;
}

export interface FollowedRule {
  name: string;
  place: string;
  level: RuleLevel;
  off: boolean;
  /** The owner turned it off and it had refused before: a sign that it was in the way. */
  offAfterRefusal: boolean;
  span: Figures;
  all: Figures;
  /** When it last spoke. */
  lastAt?: string;
  /** When a person last looked at it. */
  lookedAt?: string;
}

/** What the figures propose for one rule; a change is only made by a proposal and the person's yes. */
export interface Advice {
  name: string;
  place: string;
  kind: "stronger" | "not-held-by-code" | "silent" | "in-the-way";
  why: string;
  /** For a stronger level, the checks that fit its moment. */
  checks?: CheckKind[];
}

/** What the list does not say, for whoever reads it. */
export const NOT_IN_ADVICE = "A rule always present is never listed for its silence, since code does not see it apply.";

export interface Follow {
  weeks: number;
  /** The start of the span. */
  from: string;
  /** The first event the record holds. */
  recordFrom?: string;
  rules: FollowedRule[];
  advice: Advice[];
  /** Lines of the record of events, and of the notes, that could not be read. */
  brokenLines: number;
  brokenNotes: number;
}

/** What code cannot see of a rule, by its level. */
export const UNSEEN: Record<RuleLevel, string> = {
  checked: "A step that a checked rule looked at and let through is not counted, and what was answered to its question is not told to the hook.",
  moment: "Whether the agent did what a rule said at its moment is not seen by code: such a rule shows as broken only when a person says so.",
  always: "A rule always present speaks at no step, so code counts nothing of it: what a person says of it is all that shows.",
};

const noFigures = (): Figures => ({ applied: 0, said: 0, refused: 0, asked: 0, broken: 0, cannotJudge: 0, failed: 0, refusedAgain: 0, saidInTheWay: 0, saidBroken: 0 });
const FIGURE_OF = { said: "said", refused: "refused", asked: "asked", broken: "broken", "cannot-judge": "cannotJudge", failed: "failed" } as const;

const hasSpoken = ({ kind }: RuleEvent): boolean => kind !== "cannot-judge" && kind !== "failed";

function count(figures: Figures, event: RuleEvent): void {
  figures[FIGURE_OF[event.kind]]++;
  if (hasSpoken(event)) figures.applied++;
}

/** A rule's name is its own only within its place. */
const keyOf = (place: string, name: string): string => `${place}/${name}`;

/** Write down what a person said of a rule; a name that fits no rule, or fits two, is refused. */
export function noteRule(data: unknown, places: RulesPlaces, now = new Date()): RuleNote {
  const { rule, what, place, session, ...more } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (typeof rule !== "string" || !NOTE_KINDS.includes(what as NoteKind) || Object.keys(more).length > 0) {
    throw new Error(`rules-note takes rule, the name of a rule, and what, one of ${NOTE_KINDS.join(", ")}, and where needed place and session; nothing of what was said.`);
  }
  const named = loadRules(places).rules.filter((each) => each.name === rule && (place === undefined || each.source.place === place));
  if (named.length === 0) throw new Error(`No rule is named ${rule}${place === undefined ? "" : ` in ${String(place)}`}. rules-status lists them.`);
  if (named.length > 1) throw new Error(`${rule} is a rule of ${named.map((each) => each.source.place).join(" and ")}: say which with place.`);
  const note: RuleNote = { at: now.toISOString(), rule, place: named[0].source.place, what: what as NoteKind, session: typeof session === "string" ? session : null };
  const file = join(places.rootDir, RULES_NOTES_FILE);
  mkdirSync(dirname(file), { recursive: true });
  appendPlain(file, `${JSON.stringify(note)}\n`);
  return note;
}

function isNote(value: unknown): value is RuleNote {
  const note = value as Partial<RuleNote> | null;
  return typeof note === "object" && note !== null && typeof note.at === "string" && typeof note.rule === "string" && typeof note.place === "string" && NOTE_KINDS.includes(note.what as NoteKind);
}

export function readNotes(rootDir: string): { notes: RuleNote[]; broken: number } {
  let text: string;
  try {
    text = readFileSync(join(rootDir, RULES_NOTES_FILE), "utf-8");
  } catch {
    return { notes: [], broken: 0 };
  }
  const notes: RuleNote[] = [];
  let broken = 0;
  for (const line of text.split("\n").filter((each) => each.trim() !== "")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (isNote(parsed)) notes.push(parsed);
      else broken++;
    } catch {
      broken++;
    }
  }
  return { notes, broken };
}

/** When each run of refusals ended that came close enough together, in one session, to say that the rule's word did not carry. */
function refusedAgain(refusals: RuleEvent[]): string[] {
  const bySession = new Map<string, number[]>();
  for (const { session, agent, at } of refusals) {
    if (session === null) continue;
    const who = `${session} ${agent ?? ""}`;
    if (!bySession.has(who)) bySession.set(who, []);
    bySession.get(who)?.push(Date.parse(at));
  }
  return [...bySession.values()].flatMap((times) => {
    const ends: number[] = [];
    times.sort((first, second) => first - second);
    for (let last = REFUSED_AGAIN - 1; last < times.length; last++) {
      const first = times[last - REFUSED_AGAIN + 1];
      if (times[last] - first > REFUSED_AGAIN_WITHIN_MS) continue;
      const goesOn = ends.length > 0 && first <= ends[ends.length - 1];
      if (goesOn) ends[ends.length - 1] = times[last];
      else ends.push(times[last]);
    }
    return ends.map((time) => new Date(time).toISOString());
  });
}

/** When things happened to a rule that the figures only count. */
interface Trace {
  said: string[];
  /** Breaches, seen by code or said by a person. */
  broken: string[];
  failed: string[];
  notJudged: string[];
  refused: RuleEvent[];
  refusedAgain: string[];
  saidInTheWay: string[];
}

const latest = (times: string[]): string | undefined => times.reduce<string | undefined>((last, time) => (last === undefined || time > last ? time : last), undefined);
const often = (count: number): string => (count === 1 ? "once" : `${count} times`);

/** The checks that fit a rule's own moment, judged by what the moment names. */
function checksFor({ when }: LoadedRule): CheckKind[] {
  if (when === undefined) return [];
  return [...(when.commands.length > 0 || when.steps.length > 0 ? (["command", "step-before"] as const) : []), ...(when.changes.length > 0 ? (["path", "text"] as const) : [])];
}

const CHECK_WORDS: Partial<Record<CheckKind, string>> = { command: "on the command", "step-before": "on a step that must come before it", path: "on the path", text: "on the text" };

/** What the figures propose for one rule, each with its reason; nothing that a person looked at since it last happened. */
function adviceFor(rule: LoadedRule, followed: FollowedRule, trace: Trace, span: { weeks: number; from: string; now: Date; recordFrom: string | undefined }): Advice[] {
  const { name, place, lookedAt, lastAt, off } = followed;
  const isNew = (at: string | undefined): boolean => at !== undefined && (lookedAt === undefined || at > lookedAt);
  const inSpan = (all: string[]): string[] => all.filter((at) => at >= span.from);
  const advice: Advice[] = [];

  const firstSaid = trace.said.reduce<string | undefined>((first, at) => (first === undefined || at < first ? at : first), undefined);
  const broken = inSpan(trace.broken).filter((at) => rule.level !== "moment" || (firstSaid !== undefined && at > firstSaid));
  if (!off && broken.length >= BROKEN_AGAIN && isNew(latest(broken))) {
    const checks = checksFor(rule);
    const how = `Broken ${often(broken.length)} in the past ${span.weeks} weeks ${rule.level === "moment" ? "after it was said" : rule.level === "always" ? "with the rule always present" : "with its check on"}.`;
    const left = "What is left is the person's: a narrower moment or clearer words.";
    if (rule.level === "moment" && checks.length > 0) advice.push({ name, place, kind: "stronger", why: `${how} A check could hold it before the step: ${checks.map((kind) => CHECK_WORDS[kind]).join(", or ")}.`, checks });
    else if (rule.level === "checked") advice.push({ name, place, kind: "not-held-by-code", why: `${how} It was broken where no check reaches before the fact, such as a text a script writes or a message in the conversation. ${left}` });
    else advice.push({ name, place, kind: "not-held-by-code", why: `${how} ${rule.level === "always" ? "It names no moment a check could stand at" : "No check fits a moment like its own"}, so code cannot hold it. ${left}` });
  }

  const notJudged = inSpan(trace.notJudged);
  const [called, again, failed] = [inSpan(trace.saidInTheWay), inSpan(trace.refusedAgain), inSpan(trace.failed)];
  const signs = [
    { at: latest(called), words: `a person called it in the way ${often(called.length)}` },
    { at: latest(again), words: `it refused one session three times or more within ten minutes, ${often(again.length)}, so its word on what to do instead did not carry` },
    { at: followed.offAfterRefusal ? latest(trace.refused.map((event) => event.at)) : undefined, words: "the owner turned it off after it had refused" },
    { at: latest(failed), words: `its check failed ${often(failed.length)}` },
    { at: notJudged.length >= OFTEN_NOT_JUDGED ? latest(notJudged) : undefined, words: `it could not judge ${notJudged.length} steps` },
  ].filter(({ at }) => at !== undefined);
  if (signs.some(({ at }) => isNew(at))) {
    const why = signs.map(({ words }) => words).join("; ");
    advice.push({ name, place, kind: "in-the-way", why: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` });
  }

  const cut = new Date(span.now.getTime() - SILENT_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const isOld = rule.givenOn < cut.slice(0, 10) && span.recordFrom !== undefined && span.recordFrom <= cut;
  if (!off && rule.level !== "always" && isOld && (lastAt === undefined || lastAt < cut) && (lookedAt === undefined || (lastAt !== undefined && lastAt > lookedAt))) {
    advice.push({ name, place, kind: "silent", why: `It has not spoken in ${SILENT_DAYS} days, and the record reaches back further. Does it still fit?` });
  }
  return advice;
}

/** The figures of each rule in force or off, from the record of events and the notes of what a person said. */
export function followRules(places: RulesPlaces, options: { weeks?: number; now?: Date; rules?: LoadedRule[]; record?: ReturnType<typeof readEvents> } = {}): Follow {
  const weeks = options.weeks ?? FOLLOW_WEEKS;
  const now = options.now ?? new Date();
  const from = new Date(now.getTime() - weeks * WEEK_MS).toISOString();
  const rules = options.rules ?? loadRules(places).rules;
  const off = new Set(readRulesSettings(places.rootDir, rules.map((rule) => rule.name)).off);
  const followed = new Map<string, FollowedRule>();
  for (const { name, level, source } of rules) followed.set(keyOf(source.place, name), { name, place: source.place, level, off: off.has(name), offAfterRefusal: false, span: noFigures(), all: noFigures() });
  const traces = new Map<string, Trace>([...followed.keys()].map((key) => [key, { said: [], broken: [], failed: [], notJudged: [], refused: [], refusedAgain: [], saidInTheWay: [] }]));

  const { events, broken } = options.record ?? readEvents(places.rootDir);
  let recordFrom: string | undefined;
  for (const event of events) {
    if (recordFrom === undefined || event.at < recordFrom) recordFrom = event.at;
    const key = keyOf(event.place, event.rule);
    const rule = followed.get(key);
    const trace = traces.get(key);
    if (rule === undefined || trace === undefined) continue;
    if (event.kind === "refused") trace.refused.push(event);
    else if (event.kind !== "asked") trace[event.kind === "cannot-judge" ? "notJudged" : event.kind].push(event.at);
    count(rule.all, event);
    if (event.at >= from) count(rule.span, event);
    if (hasSpoken(event) && (rule.lastAt === undefined || event.at > rule.lastAt)) rule.lastAt = event.at;
  }
  for (const [key, trace] of traces) {
    const rule = followed.get(key) as FollowedRule;
    rule.offAfterRefusal = rule.off && trace.refused.length > 0;
    trace.refusedAgain = refusedAgain(trace.refused);
    for (const at of trace.refusedAgain) {
      rule.all.refusedAgain++;
      if (at >= from) rule.span.refusedAgain++;
    }
  }

  const { notes, broken: brokenNotes } = readNotes(places.rootDir);
  for (const { at, rule: name, place, what } of notes) {
    const rule = followed.get(keyOf(place, name));
    if (rule === undefined) continue;
    if (what === "looked-at") {
      rule.lookedAt = rule.lookedAt === undefined || at > rule.lookedAt ? at : rule.lookedAt;
      continue;
    }
    traces.get(keyOf(place, name))?.[what === "broken" ? "broken" : "saidInTheWay"].push(at);
    for (const figures of [rule.all, ...(at >= from ? [rule.span] : [])]) figures[what === "broken" ? "saidBroken" : "saidInTheWay"]++;
  }
  const advice = rules.flatMap((rule) => {
    const key = keyOf(rule.source.place, rule.name);
    return adviceFor(rule, followed.get(key) as FollowedRule, traces.get(key) as Trace, { weeks, from, now, recordFrom });
  });
  return { weeks, from, ...(recordFrom === undefined ? {} : { recordFrom }), rules: [...followed.values()], advice, brokenLines: broken, brokenNotes };
}
