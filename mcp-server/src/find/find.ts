import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProjectConflictError, projectAmong, projectNotFound } from "../workspaces/resolve.js";
import { COMMANDS } from "../layers.js";
import { SKELETON_FILES } from "../workspaces/init.js";
import { cutRecord, enginePlaces, fromRoot, isOfEngine, recordsAt, searchedPlaces, skillPassage, type CutPassage, type FindPlaces, type PassageKind, type SearchedPlace } from "./passages.js";
import { replacedMark, replacedPassages, sentencesThatEnd, type Replaced } from "./replaced.js";
import { TITLED_SHARE, askedWords, foldInPlace, wordFinder, type AskedWord, type FoundWord } from "./words.js";

export type { FindPlaces, SkillNote } from "./passages.js";

/** One question in plain words, answered with the passages of the records that bear on it: no model and no index, so an answer is never older than the files. */

export const DEFAULT_FIND_BUDGET = 3000;

export interface Passage {
  /** Relative to the root, forward slashes. */
  file: string;
  line: number;
  kind: PassageKind;
  date?: string;
  /** Of a passage of a project's history, the month it happened in. */
  month?: string;
  workspace?: string;
  boundary?: string;
  heading: string;
  text: string;
  /** Present when the text is cut around the words that matched. */
  shortened?: true;
  /** The place of the passage that holds in place of this one. */
  replacedBy?: string;
}

export interface FindAnswer {
  passages: Passage[];
  /** Said when no passage bears on the question. */
  message?: string;
  /** The folders to look in when no passage bears on the question. */
  lookIn?: string[];
}

export interface FindInput {
  question: string;
  project?: string;
  budget?: number;
}

/** What a kind of record weighs: what was settled goes before what was planned, tried or told. */
const KIND_WEIGHT: Readonly<Record<PassageKind, number>> = {
  decision: 1.3,
  knowledge: 1.3,
  convention: 1.15,
  memory: 1.1,
  area: 1.1,
  project: 1.1,
  roadmap: 1,
  spec: 0.95,
  skill: 0.9,
  todo: 0.85,
  summary: 0.85,
  research: 0.8,
  note: 0.75,
  rule: 1.1,
  guide: 0.9,
  now: 1.3,
  later: 0.6,
  history: 0.6,
};

/** The words in bold that open a decision or a bullet are its title. */
const LEADING_BOLD = /^(?:\d+\.|[-*])?\s*(?:\[[ x]\]\s*)?\*\*(.+?)\*\*/;
const NEAR_HEADING_WEIGHT = 2;
const FAR_HEADING_WEIGHT = 0.8;
/** A relative, such as approval for approve, says less than the word itself. */
const RELATIVE_WEIGHT = 0.5;
const REPEAT_LIMIT = 1.2;
const LENGTH_SHARE = 0.4;
const USUAL_LENGTH = 700;
const LONGEST_COUNTED = 12;
const NAMED_PROJECT_WEIGHT = 1.5;
/** Below this share of what was asked, by weight, a passage only happens to hold a word of it. */
const LEAST_SHARE = 0.3;
/** From this share on a passage holds most of what was asked. */
const MOST_SHARE = 0.66;
/** A passage this far behind the best one would only fill the answer up. */
const LEAST_OF_BEST = 0.45;

export interface ScoredPassage {
  passage: CutPassage;
  score: number;
  /** The share of the question's weight that the passage holds, from 0 to 1. */
  share: number;
  found: FoundWord[];
  /** The words its own heading or opening title holds. */
  titled: ReadonlySet<number>;
  /** The share of the question's weight that these hold, from 0 to 1. */
  titledShare: number;
  replaced?: Replaced;
}

interface Matched {
  passage: CutPassage;
  /** How often each asked word stands in the passage, the headings weighed in. */
  counts: number[];
  found: FoundWord[];
  titled: ReadonlySet<number>;
}

const amount = (found: FoundWord): number => (found.isSame ? 1 : RELATIVE_WEIGHT);

type Finder = (folded: string) => FoundWord[];

/** The passages of a section share their headings, so what these hold is looked for once. */
function headingFinder(finder: Finder): Finder {
  const known = new Map<string, FoundWord[]>();
  return (headings) => {
    let found = known.get(headings);
    if (found === undefined) known.set(headings, (found = finder(foldInPlace(headings))));
    return found;
  };
}

function matchPassage(passage: CutPassage, words: number, finder: Finder, inHeadings: Finder): Matched | undefined {
  const counts = new Array<number>(words).fill(0);
  const found = finder(foldInPlace(passage.text));
  for (const one of found) counts[one.word] += amount(one);
  const far = [...passage.headings.slice(0, -1), ...passage.record.file.split("/").slice(-1)];
  const near = [...passage.headings.slice(-1), ...passage.aliases, LEADING_BOLD.exec(passage.text)?.[1] ?? ""].filter((heading) => heading !== "");
  const titled = new Set<number>();
  // A word that a heading says twice, or two headings say, counts once.
  for (const [headings, weight] of [[near, NEAR_HEADING_WEIGHT], [far, FAR_HEADING_WEIGHT]] as const) {
    const best = new Map<number, number>();
    for (const one of inHeadings(headings.join(" / "))) best.set(one.word, Math.max(best.get(one.word) ?? 0, amount(one)));
    for (const [word, value] of best) counts[word] += value * weight;
    if (headings === near) for (const word of best.keys()) titled.add(word);
  }
  return counts.some((count) => count > 0) ? { passage, counts, found, titled } : undefined;
}

/** The words of a project's name, which a question that names the project need not find in the text. */
function namedProjects(question: string, projects: ReadonlySet<string>): { projects: Set<string>; words: Set<string> } {
  const asked = ` ${foldInPlace(question).replace(/[^a-z0-9]+/g, " ")} `;
  const named = [...projects].filter((project) => asked.includes(` ${project.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `));
  return { projects: new Set(named), words: new Set(named.flatMap((project) => askedWords(project).map(({ root }) => root))) };
}

const isPast = ({ passage }: ScoredPassage): boolean => passage.record.kind === "history" || passage.record.kind === "later";

const isDecision = ({ passage }: ScoredPassage): boolean => passage.record.kind === "decision";

/** What ships with Duncan: its rules, guides and skills, and its own words in the README it makes among a workspace's areas. */
function isOfDuncan({ rootDir, engineDir, workspaces }: FindPlaces, passage: CutPassage): boolean {
  const { kind, file } = passage.record;
  if (isOfEngine(passage)) return true;
  if (kind === "skill") return engineDir !== undefined && file.startsWith(`${fromRoot(rootDir, join(engineDir, "domains"))}/`);
  const own = workspaces?.length ? workspaces.map(({ personalDir }) => personalDir) : [join(rootDir, "assistant")];
  const isMadeReadme = kind === "area" && own.some((folder) => folder !== undefined && file === fromRoot(rootDir, join(folder, "areas", "README.md")));
  return isMadeReadme && SKELETON_FILES["areas/README.md"].includes(passage.text);
}

/** Whether a question names Duncan, one of its things or commands, or one of its skills. */
function namesDuncan(places: FindPlaces, scored: readonly ScoredPassage[], question: string): boolean {
  if (OF_DUNCAN.test(question) || /\bduncan\b/i.test(question)) return true;
  return scored.some(({ passage }) => passage.record.kind === "skill" && isOfDuncan(places, passage) && new RegExp(`\\b${passage.headings[0].replace(/-/g, "[- ]")}\\b`, "i").test(question));
}

/** Every passage of the records with its weight for the question, best first. */
export async function scoredPassages(places: FindPlaces, searched: readonly SearchedPlace[], question: string): Promise<{ words: AskedWord[]; scored: ScoredPassage[]; replaced: Map<CutPassage, Replaced>; hasRecords: boolean }> {
  const named = namedProjects(question, new Set(searched.flatMap(({ project }) => (project === undefined ? [] : [project]))));
  const all = askedWords(question);
  const rest = all.filter(({ root }) => !named.words.has(root));
  // A question that is nothing but a project's name still asks for that project.
  const words = rest.length === 0 ? all : rest;
  if (words.length === 0) return { words, scored: [], replaced: new Map(), hasRecords: true };

  const finder = wordFinder(words);
  const inHeadings = headingFinder(finder);
  const matched: Matched[] = [];
  let passages = 0;
  const holding = new Array<number>(words.length).fill(0);
  const decisions: CutPassage[] = [];
  let hasRecords = false;
  const take = (passage: CutPassage): void => {
    hasRecords ||= !isOfDuncan(places, passage);
    const isRecord = !isOfEngine(passage);
    if (isRecord) passages += 1;
    if (passage.record.kind === "decision") decisions.push(passage);
    const match = matchPassage(passage, words.length, finder, inHeadings);
    if (match === undefined) return;
    matched.push(match);
    // The engine's texts are the same on every install, so they do not say how rare a word is in the records.
    if (isRecord) match.counts.forEach((count, word) => (holding[word] += count > 0 ? 1 : 0));
  };
  for (const record of recordsAt(places.rootDir, searched)) for (const passage of cutRecord(record)) take(passage);
  for (const skill of (await places.skills?.()) ?? []) take(skillPassage(skill));

  const rarity = holding.map((count) => Math.log(1 + (passages - count + 0.5) / (count + 0.5)));
  const whole = rarity.reduce((sum, value) => sum + value, 0);
  const scored = matched.map(({ passage, counts, found, titled }): ScoredPassage => {
    const share = counts.reduce((sum, count, word) => sum + rarity[word] * Math.min(count, 1), 0) / whole;
    const length = 1 - LENGTH_SHARE + LENGTH_SHARE * Math.min(LONGEST_COUNTED, passage.text.length / USUAL_LENGTH);
    const weight = counts.reduce((sum, count, word) => sum + (rarity[word] * count * (REPEAT_LIMIT + 1)) / (count + REPEAT_LIMIT * length), 0);
    const ofNamed = passage.record.project !== undefined && named.projects.has(passage.record.project) ? NAMED_PROJECT_WEIGHT : 1;
    const titledShare = [...titled].reduce((sum, word) => sum + rarity[word], 0) / whole;
    return { passage, share, found, titled, titledShare, score: weight * (0.4 + 0.6 * share) * KIND_WEIGHT[passage.record.kind] * ofNamed };
  });
  scored.sort((a, b) => b.score - a.score || a.passage.record.file.localeCompare(b.passage.record.file) || a.passage.line - b.passage.line);
  return { words, scored: endedFirst(scored, rarity, whole), replaced: replacedPassages(decisions), hasRecords };
}

/** A sentence that says something no longer holds answers a question about it when it holds this share of what was asked. */
const ENDED_SHARE = 0.5;

/** Raise the newest decision that says of the very thing asked for that it no longer holds, since older passages know nothing of it. */
function endedFirst(scored: readonly ScoredPassage[], rarity: readonly number[], whole: number): ScoredPassage[] {
  const ending = scored
    .filter(isDecision)
    .filter(({ passage, found }) =>
      sentencesThatEnd(passage.text).some(([from, to]) => {
        const held = new Set(found.filter(({ at, isSame }) => isSame && at >= from && at < to).map(({ word }) => word));
        return [...held].reduce((sum, word) => sum + rarity[word], 0) / whole >= ENDED_SHARE;
      }),
    )
    .sort((a, b) => (b.passage.date ?? "").localeCompare(a.passage.date ?? ""))[0];
  if (ending === undefined) return [...scored];
  const before = scored.slice(0, scored.indexOf(ending));
  if (before.some((one) => isDecision(one) && (one.passage.date ?? "") > (ending.passage.date ?? ""))) return [...scored];
  return [{ ...ending, score: Math.max(ending.score, scored[0].score) }, ...scored.filter((one) => one !== ending)];
}

/** Passages within this share of the best of them bear on the question about equally. */
const ABOUT_EQUAL = 0.88;

/** Among passages about equal in weight, a decision before the others and a newer one before an older. */
function newestFirst(ranked: readonly ScoredPassage[]): ScoredPassage[] {
  const ordered: ScoredPassage[] = [];
  let rest = [...ranked];
  while (rest.length > 0) {
    const equal = rest.filter(({ score }) => score >= rest[0].score * ABOUT_EQUAL);
    rest = rest.slice(equal.length);
    ordered.push(...equal.sort((a, b) => Number(isPast(a)) - Number(isPast(b)) || Number(isDecision(b)) - Number(isDecision(a)) || (b.passage.date ?? "").localeCompare(a.passage.date ?? "")));
  }
  return ordered;
}

/** The order an answer gives: each replaced passage after the one that holds in its place, which comes with it when it did not match by itself. */
export function whatHoldsFirst(ranked: readonly ScoredPassage[], replaced: ReadonlyMap<CutPassage, Replaced>): ScoredPassage[] {
  const ordered = new Map<CutPassage, ScoredPassage>();
  const own = new Map(ranked.map((one) => [one.passage, one]));
  const give = (one: ScoredPassage): void => {
    const mark = replaced.get(one.passage);
    if (!ordered.has(one.passage)) ordered.set(one.passage, { ...one, ...(mark === undefined ? {} : { replaced: mark }) });
  };
  for (const one of newestFirst(ranked)) {
    const mark = replaced.get(one.passage);
    if (mark?.by !== undefined) {
      const holds = mark.by;
      give(own.get(holds) ?? { ...one, passage: holds, found: [], titled: new Set(), titledShare: 0 });
      const chain = ranked.filter(({ passage }) => replaced.get(passage)?.by === holds && !replaced.get(passage)?.isInPart);
      if (!mark.isInPart) chain.sort((a, b) => (b.passage.date ?? "").localeCompare(a.passage.date ?? "")).forEach(give);
    }
    give(one);
  }
  return [...ordered.values()];
}

/** History and later ideas after every passage of today that holds as much of the question, so that they lead only where they answer more. */
function todayFirst(ordered: readonly ScoredPassage[]): ScoredPassage[] {
  if (!ordered.some(isPast)) return [...ordered];
  const given: ScoredPassage[] = [];
  const held: ScoredPassage[] = [];
  const today = ordered.filter((one) => !isPast(one));
  for (const one of ordered) {
    if (isPast(one)) held.push(one);
    else given.push(one);
    while (held.length > 0 && !today.some((other) => !given.includes(other) && other.share >= held[0].share)) given.push(held.shift()!);
  }
  return [...given, ...held];
}

/** The passages that bear on the question: enough of it, and not far behind the best. */
export function bearing(scored: readonly ScoredPassage[]): ScoredPassage[] {
  const enough = scored.filter(({ share }) => share >= LEAST_SHARE);
  return enough.filter(({ score }) => score >= enough[0].score * LEAST_OF_BEST);
}

/** The product's own things and commands: a question that names one asks how Duncan works. */
const OF_DUNCAN = new RegExp(`\\b(?:skills?|playbooks?|hooks?|sub-?agents?|workspaces?|milestones?|postures?|checkpoints?|wrappers?|personas?|heavy jobs?|how (?:do|does|can|should) (?:i|we )?.*\\bduncan|${Object.values(COMMANDS).flat().filter((command) => command.includes("-")).join("|")})\\b`, "i");

/** The rules and guides of the engine beside the records: among them for a question about Duncan's own working, else after them and only when they hold most of what was asked. */
function withEngine(own: readonly ScoredPassage[], engine: readonly ScoredPassage[], question: string): ScoredPassage[] {
  if (!OF_DUNCAN.test(question)) return [...own, ...engine.filter(({ share }) => share >= MOST_SHARE)];
  const mixed = [...own];
  for (const one of engine) {
    // Set in by weight, since the records keep the order of what holds now.
    const at = mixed.findIndex(({ score }) => score < one.score);
    mixed.splice(at === -1 ? mixed.length : at, 0, one);
  }
  const best = Math.max(...mixed.map(({ score }) => score));
  return mixed.filter(({ score, replaced }) => replaced !== undefined || score >= best * LEAST_OF_BEST);
}

const CUT = " … ";
const LEAD = 180;
/** A cut shorter than this says nothing. */
const LEAST_TEXT = 60;

/** The start of a word at or after a place. */
const wordStart = (text: string, at: number): number => (at <= 0 ? 0 : text.indexOf(" ", at) === -1 ? at : text.indexOf(" ", at) + 1);

/** A long text cut to its first words and the stretch that holds the most of what was asked. */
export function shorten(text: string, found: readonly FoundWord[], room: number): string {
  if (text.length <= room) return text;
  const lead = Math.min(LEAD, Math.floor(room / 3));
  const stretch = room - lead - 2 * CUT.length;
  const held = (from: number): number => new Set(found.filter(({ at }) => at >= from && at < from + stretch).map(({ word }) => word)).size;
  let best = 0;
  let bestHeld = held(0);
  for (const { at } of found) {
    const from = Math.max(0, at - Math.floor(stretch / 4));
    if (held(from) > bestHeld) [best, bestHeld] = [from, held(from)];
  }
  const tidyEnd = (part: string): string => part.replace(/\s+\S*$/, "");
  if (best <= lead) return `${tidyEnd(text.slice(0, room - CUT.length))}${CUT.trimEnd()}`;
  const from = Math.min(wordStart(text, best), text.length - stretch);
  const end = from + stretch;
  return `${tidyEnd(text.slice(0, lead))}${CUT}${end >= text.length ? text.slice(from) : `${tidyEnd(text.slice(from, end))}${CUT.trimEnd()}`}`;
}

export function printedPassage({ passage, found, replaced }: Pick<ScoredPassage, "passage" | "found" | "replaced">, room: number): Passage {
  const { record, line, headings, date } = passage;
  const month = record.kind === "history" ? /(\d{4}-\d{2})\.md$/.exec(record.file)?.[1] : undefined;
  const text = shorten(passage.text, found, room);
  return {
    file: record.file,
    line,
    kind: record.kind,
    ...(date === undefined ? {} : { date }),
    ...(month === undefined ? {} : { month }),
    ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
    ...(record.boundary === undefined ? {} : { boundary: record.boundary }),
    heading: headings.join(" › "),
    text,
    ...(text === passage.text ? {} : { shortened: true }),
    ...(replaced === undefined ? {} : { replacedBy: replacedMark(replaced) }),
  };
}

/** The most of the answer the best passage takes, and each of the others. */
const BEST_PART = 0.35;
const OTHER_PART = 0.17;
const REPLACED_PART = 0.1;

function fit(bearingOnes: readonly ScoredPassage[], budget: number): FindAnswer {
  const passages: Passage[] = [];
  const size = (more: Passage): number => JSON.stringify({ passages: [...passages, more] } satisfies FindAnswer).length;
  for (const one of bearingOnes) {
    const isReplaced = one.replaced !== undefined && !one.replaced.isInPart;
    let room = Math.floor(budget * (passages.length === 0 ? BEST_PART : isReplaced ? REPLACED_PART : OTHER_PART));
    let printed = printedPassage(one, room);
    while (size(printed) > budget && room > LEAST_TEXT) {
      room = Math.max(LEAST_TEXT, room - (size(printed) - budget));
      printed = printedPassage(one, room);
    }
    if (size(printed) > budget && passages.length > 0) {
      if (isReplaced) continue;
      break;
    }
    passages.push(printed);
  }
  return { passages };
}

function askedProject(places: FindPlaces, asked: string): { project: string; projectsDir: string } {
  const { project, holders } = projectAmong(asked, places.projectsDir, places.workspaces);
  if (holders.length > 1) throw new ProjectConflictError(project, holders.map(({ workspace }) => workspace ?? "main"));
  if (holders.length === 0) throw new Error(projectNotFound(asked, places.workspaces?.length ? places.workspaces : [places]));
  return { project, projectsDir: holders[0].projectsDir };
}

export const NOTHING_BEARS = "Nothing in the records bears on this question. Ask it in other words, or look in these folders.";
export const NO_RECORDS = "There are no records yet that could answer this.";
export const HELD_BACK = "Texts of Duncan were held back: if you ask about Duncan, name it in the question.";

/** The places a question is asked of: every record, or one project's with what holds for its workspace. */
export function placesAsked(places: FindPlaces, project?: string): SearchedPlace[] {
  return searchedPlaces(places, project === undefined ? undefined : askedProject(places, project));
}

export async function find(places: FindPlaces, { question, project, budget = DEFAULT_FIND_BUDGET }: FindInput): Promise<FindAnswer> {
  if (typeof question !== "string" || question.trim() === "") throw new Error("Missing required: question");
  if (!Number.isInteger(budget) || budget < 1) throw new Error("Invalid budget: expected a positive whole number of characters");
  const searched = placesAsked(places, project);
  const all = await scoredPassages(places, [...searched, ...enginePlaces(places.engineDir)], question);
  const { replaced, hasRecords } = all;
  // A question about other work gets a text of Duncan only where its title says it is about that.
  const asksOfDuncan = namesDuncan(places, all.scored, question);
  const isGiven = (one: ScoredPassage): boolean => asksOfDuncan || one.titledShare >= TITLED_SHARE || !isOfDuncan(places, one.passage);
  const isOwn = (one: ScoredPassage): boolean => !isOfEngine(one.passage);
  const answering = (some: ScoredPassage[]): ScoredPassage[] => withEngine(todayFirst(whatHoldsFirst(bearing(some.filter(isOwn)), replaced)), bearing(some.filter((one) => !isOwn(one))), question);
  const bearingOnes = answering(all.scored.filter(isGiven));
  if (bearingOnes.length > 0) return fit(bearingOnes, budget);
  const held = answering(all.scored.filter((one) => !isGiven(one))).length > 0 ? ` ${HELD_BACK}` : "";
  // A question of one project says nothing of what the others hold.
  if (!hasRecords && project === undefined) return { passages: [], message: `${NO_RECORDS}${held}` };
  const lookIn = searched.filter(({ path }) => existsSync(path)).map(({ path }) => `${fromRoot(places.rootDir, path)}${path.endsWith(".md") ? "" : "/"}`);
  return { passages: [], message: `${NOTHING_BEARS}${held}`, lookIn };
}
