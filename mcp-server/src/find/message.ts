import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { givenFile, listenerOf } from "../rules/told.js";
import { isHostPrompt, withoutHostBlocks } from "../utils/claude-transcripts.js";
import type { FindPlaces, Passage, ScoredPassage } from "./find.js";
import type { PassageKind, SearchedPlace } from "./passages.js";
import { writePlain } from "../utils/plain-write.js";
import { TITLED_SHARE, askedWords, foldInPlace } from "./words.js";

/** Up to two passages of find beside a message of the person's, only when they match strongly; it runs on every message, so whatever fails is silence. */

export const MESSAGE_LIMIT = 900;
const MOST_PASSAGES = 2;
/** A message longer than this is read for its questions alone. */
const SHORT_MESSAGE = 300;

/** The first look at a message stops here; its questions are read from all of it. */
const LONGEST_READ = 2000;

/** Two thirds of what was asked, by weight: at half, a passage that shares the everyday words of a question still passes. */
const STRONG_SHARE = 0.66;
/** One word in common, however rare, does not say that the passage answers. */
const STRONG_WORDS = 2;
/** Records of work planned, under way or done hold the words of every question and settle few; find still reads them. */
const TELLS_OF_WORK: ReadonlySet<PassageKind> = new Set(["spec", "note", "todo", "summary", "research", "history", "later"]);
/** About two sentences: words further apart are spoken of in different places. */
const STRETCH = 250;
/** A second passage this far behind the first is not worth its place in the conversation. */
const SECOND_SHARE = 0.75;
/** A passage this near the first that is not sure itself leaves open which of the two decides. */
const RIVAL_SHARE = 0.8;

const HEADER = "From the records, on this message (`find` gives more):";
const ASKS = /^(?:who|what|which|when|where|why|how|is|are|was|were|do|does|did|can|could|should|may|must|will|would|has|have|had)\b/i;
/** Texts the host or another program puts in the person's place, beside those its transcripts mark. */
const NOT_THE_PERSON = /^\s*(?:<[a-z][\w-]*[\s>]|\[SYSTEM NOTIFICATION|Another Claude session|This session is being continued|The user (?:approved|denied|rejected)|Permission\b)/;
const COMMAND = /^\s*[/!#]\S/;

/** What is asked of the assistant, or points at something in the conversation, no record answers. */
const OF_THE_CONVERSATION = /\b(?:(?:can|could|will|would|did|do|have|are|were) you|you(?:'re| are| have|'ve| did)|this|these)\b/i;
/** What every session of work speaks of; with nothing beside it a question asks how that stands now. */
const EVERYDAY_WORK = new Set(
  askedWords("agent answer branch build button change code commit compile deploy diff done error fail file finish fix function install line lint log merge message notes page pass plan problem push ready release report restart result review run save script server session start stop suite task test time turn update wait work write long last next slow fast wrong right again whole new old open close show").map(({ root }) => root),
);
/** Words that ask for a rule, which holds beyond the work in hand. */
const ASKS_FOR_A_RULE = /\b(?:who|may|must|should|allowed|(?:has|have|need|needs) to|(?:do|can|how do|should) we)\b/i;

/** Whether a question can be answered from the records, and not only from the work in hand. */
function asksTheRecords(question: string): boolean {
  if (OF_THE_CONVERSATION.test(question)) return false;
  return ASKS_FOR_A_RULE.test(question) || askedWords(question).some(({ root }) => !EVERYDAY_WORK.has(root));
}

/** Whether a person wrote the message, not to be run, and with enough words to look for. */
const mayAsk = (prompt: string): boolean => askedWords(prompt.slice(0, LONGEST_READ)).length >= STRONG_WORDS && !isHostPrompt(prompt) && !NOT_THE_PERSON.test(prompt) && !COMMAND.test(prompt);

/** The questions of a message, or the message when it is short and names what the records are about; undefined when there is nothing to look for. */
export function askedOf(prompt: string, names: readonly string[]): string | undefined {
  const text = withoutHostBlocks(prompt).replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, "\n").trim();
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.trim()).filter((sentence) => sentence !== "");
  const questions = sentences.filter((sentence) => sentence.endsWith("?") || (sentences.length === 1 && ASKS.test(sentence)));
  if (questions.length > 0) return questions.filter(asksTheRecords).slice(-2).join(" ").slice(-SHORT_MESSAGE) || undefined;
  if (text.length > SHORT_MESSAGE) return undefined;
  const said = ` ${foldInPlace(text).replace(/[^a-z0-9]+/g, " ")} `;
  return names.some((name) => said.includes(` ${foldInPlace(name).replace(/[^a-z0-9]+/g, " ").trim()} `)) ? text : undefined;
}

/** How many different asked words stand together in one stretch of the text. */
function heldTogether({ found }: ScoredPassage): number {
  const same = found.filter(({ isSame }) => isSame);
  return Math.max(0, ...same.map(({ at }) => new Set(same.filter((one) => one.at >= at && one.at < at + STRETCH).map(({ word }) => word)).size));
}

const answers = (one: ScoredPassage): boolean => one.share >= STRONG_SHARE && one.titledShare >= TITLED_SHARE && (one.titled.size >= STRONG_WORDS || heldTogether(one) >= STRONG_WORDS);

/** Passages that answer rather than only touch the message: they hold most of it, are about it by their title, and no other passage bears on it as much without being sure. */
export function strong(scored: readonly ScoredPassage[]): ScoredPassage[] {
  const answering = scored.filter(answers);
  if (answering.length === 0) return [];
  const [{ score, passage }] = answering;
  // Another section of the same record speaks of the same thing; another numbered decision does not.
  const isOfTheSame = (other: ScoredPassage["passage"]): boolean => other.record.file === passage.record.file && other.number === undefined;
  const isRivalled = scored.some((one) => one.score >= score * RIVAL_SHARE && one.share >= STRONG_SHARE && one.passage !== passage && !isOfTheSame(one.passage) && !answers(one));
  return isRivalled ? [] : answering.filter((one) => one.score >= score * SECOND_SHARE);
}

function lineOf({ file, line, kind, date, workspace, boundary, shared, own, moved, text, replacedBy }: Passage): string {
  const about = [kind, date, workspace === undefined ? undefined : `${workspace}, ${boundary}`, shared ? "shared" : own ? "own" : undefined].filter((part) => part !== undefined).join(", ");
  return `- ${file}:${line} (${about}${moved === undefined ? "" : `; ${moved}`}${replacedBy === undefined ? "" : `; replaced by ${replacedBy}`}): ${text.replace(/\s+/g, " ")}`;
}

/** Less of a second passage than this beside its marks says nothing. */
const LEAST_BESIDE = 80;

/** The passages that fit and their text, cut so that all of it stays within the limit; what is said of moved code can leave no room for a second. */
export function textOf(passages: readonly ScoredPassage[], printedPassage: typeof import("./find.js").printedPassage): { given: readonly ScoredPassage[]; text: string } {
  const bare = passages.map((one) => lineOf(printedPassage(one, Number.POSITIVE_INFINITY)).length - one.passage.text.replace(/\s+/g, " ").length);
  const room = MESSAGE_LIMIT - HEADER.length - bare.reduce((sum, length) => sum + length + 1, 0);
  if (passages.length > 1 && room < LEAST_BESIDE * passages.length) return textOf(passages.slice(0, -1), printedPassage);
  return { given: passages, text: [HEADER, ...passages.map((one) => lineOf(printedPassage(one, Math.max(LEAST_BESIDE, Math.floor(room / passages.length)))))].join("\n") };
}

function readGiven(file: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
    return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === "string") : [];
  } catch {
    return [];
  }
}

const keyOf = ({ passage }: ScoredPassage): string => `${passage.record.file}:${passage.text.slice(0, 80)}`;

export interface MessageContext {
  rootDir: string;
  /** Where each conversation's record of what it was given is kept. */
  stateDir?: string;
}

/** The names a message may be about: the projects, and the topics of their knowledge pages. */
async function namesIn(searched: readonly SearchedPlace[]): Promise<string[]> {
  const bases = searched.filter(({ kind, path }) => kind === "knowledge" && existsSync(path));
  const { topicsAt } = await import("../knowledge/layout.js");
  const topics = await Promise.all(bases.map(({ path }) => topicsAt(path)));
  return [...new Set([...searched.flatMap(({ project }) => (project === undefined ? [] : [project])), ...topics.flat()])];
}

async function messageSaying(prompt: string, session: string, context: MessageContext): Promise<string> {
  if (!mayAsk(prompt)) return "";
  // Loaded here, so that a message with nothing to look for costs no more than the start of node.
  const { boundaryOf, workspaceFolders } = await import("../workspaces/folders.js");
  const { markMoved, placesAsked, printedPassage, scoredPassages, whatHoldsFirst, withSharedPlaces } = await import("./find.js");
  const folders = workspaceFolders(context.rootDir);
  const workspaces = folders.filter(({ legacy }) => !legacy).map(({ place, dir }) => ({ name: place, projectsDir: join(dir, "projects"), personalDir: dir, boundary: boundaryOf(dir) }));
  if (folders.length === 0) return "";
  const places: FindPlaces = { rootDir: context.rootDir, projectsDir: workspaces[0]?.projectsDir ?? join(context.rootDir, "domains", "it", "projects"), workspaces };
  const searched = (await withSharedPlaces(places, placesAsked(places))).searched.filter(({ kind }) => !TELLS_OF_WORK.has(kind));
  const asked = askedOf(prompt, await namesIn(searched));
  if (asked === undefined) return "";
  const { scored, replaced } = await scoredPassages(places, searched, asked);
  const file = givenFile(listenerOf(session), context.stateDir);
  const given = readGiven(file);
  const fresh = whatHoldsFirst(strong(scored), replaced).filter((one) => !given.includes(keyOf(one)));
  const chosen = fresh.slice(0, MOST_PASSAGES);
  if (chosen.length === 0) return "";
  await markMoved(places, chosen, new Map());
  const fitting = textOf(chosen, printedPassage);
  if (session !== "") writePlain(file, JSON.stringify([...given, ...fitting.given.map(keyOf)]));
  return fitting.text;
}

const output = (text: string): string => JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } });

/** The hook's whole job: the JSON to print for one message, with an empty text where there is nothing to give. */
export async function runMessageHook(raw: string, context: MessageContext): Promise<string> {
  try {
    const { prompt, session_id: session } = JSON.parse(raw) as { prompt?: unknown; session_id?: unknown };
    return output(typeof prompt === "string" ? await messageSaying(prompt, typeof session === "string" ? session : "", context) : "");
  } catch {
    return output("");
  }
}
