import { markMoved, placesAsked, printedPassage, scoredPassages, whatHoldsFirst, withSharedPlaces, type FindPlaces, type ScoredPassage } from "../find/find.js";
import type { PassageKind } from "../find/passages.js";
import type { LoadedInstance } from "../workspaces/instance.js";

/** Which facts and which skills bear on a task, by the weighing of find and no other, for the text of a subagent and for the claim of a task. */

/** The parts of the configuration that say where the records and the skills lie. */
export interface BriefPlaces {
  rootDir: string;
  engineDir: string;
  projectsDir: string;
  instance: LoadedInstance;
}

/** Where find looks on an install, with the skills in force by name, description and place. */
export async function findPlacesOf({ rootDir, engineDir, projectsDir, instance }: BriefPlaces): Promise<FindPlaces> {
  const { workspaceContext } = await import("../workspaces/commands.js");
  return {
    rootDir,
    projectsDir,
    engineDir,
    ...workspaceContext(instance),
    skills: async () => {
      const { resolveNamedItems } = await import("../workspaces/layers.js");
      const { buildLayeredSkillsMap } = await import("../self-improving/skills-map.js");
      const { rootRelative } = await import("../workspaces/personal.js");
      const entries = await buildLayeredSkillsMap(resolveNamedItems(instance, engineDir, "skills"));
      return entries.map(({ name, description, file }) => ({ name, description, file: rootRelative(instance, file) }));
    },
  };
}

export interface TaskAsked {
  /** What the task is about, in a few words: its name and what it carries out. */
  words: string;
  project?: string;
  /** Records the agent is pointed to anyway, from the root. */
  known?: readonly string[];
}

export interface Bearing {
  facts: ScoredPassage[];
  skills: ScoredPassage[];
}

/** What is settled or known; plans, lists and logs of work tell a builder nothing he may rely on. */
const SETTLED: ReadonlySet<PassageKind> = new Set(["decision", "knowledge", "memory", "convention", "area"]);
/** A fact that holds less than half of the task's words, by weight, only touches it, and what is handed over is taken for true. */
const PART_FOR_A_FACT = 0.5;
/** A skill is one line of text, so it holds fewer of the words; the agent decides by the line itself. */
const PART_FOR_A_SKILL = 0.35;
/** The title says what a fact is about. */
const PART_IN_THE_TITLE = 0.3;
const WORDS_IN_COMMON = 2;
/** Past this distance from the best one a passage is about something beside the task. */
const NEAR_THE_BEST = 0.6;
const MOST_FACTS = 4;
const MOST_SKILLS = 3;

const wordsHeld = ({ found, titled }: ScoredPassage): number => new Set([...found.filter(({ isSame }) => isSame).map(({ word }) => word), ...titled]).size;

/** The facts and skills that bear on a task, best first; both empty when none does. */
export async function bearsOn(places: FindPlaces, { words, project, known = [] }: TaskAsked): Promise<Bearing> {
  const searched = (await withSharedPlaces(places, placesAsked(places, project), project)).searched.filter(({ kind }) => SETTLED.has(kind));
  const { scored, replaced } = await scoredPassages(places, searched, words);
  const near = (ones: ScoredPassage[], part: number): ScoredPassage[] => {
    const enough = ones.filter((one) => one.share >= part && wordsHeld(one) >= WORDS_IN_COMMON);
    return enough.filter(({ score }) => score >= enough[0].score * NEAR_THE_BEST);
  };
  const isSkill = ({ passage }: ScoredPassage): boolean => passage.record.kind === "skill";
  const facts = near(scored.filter((one) => !isSkill(one) && one.titledShare >= PART_IN_THE_TITLE && !known.includes(one.passage.record.file)), PART_FOR_A_FACT);
  const chosen = whatHoldsFirst(facts, replaced).filter((one) => one.replaced === undefined || one.replaced.isInPart).slice(0, MOST_FACTS);
  // A fact handed over is taken for true, so a page whose code has moved on says so.
  await markMoved(places, chosen, new Map());
  return {
    facts: chosen,
    skills: near(scored.filter(isSkill), PART_FOR_A_SKILL).slice(0, MOST_SKILLS),
  };
}

/** A fact on one line, with its place, kind and day. */
export function factLine(one: ScoredPassage, room: number): string {
  const { file, line, kind, date, text, replacedBy, moved } = printedPassage(one, room);
  return `${file}:${line} (${[kind, ...(date === undefined ? [] : [date])].join(", ")}${moved === undefined ? "" : `; ${moved}`}${replacedBy === undefined ? "" : `; replaced by ${replacedBy}`}): ${text.replace(/\s+/g, " ")}`;
}

export const skillLine = ({ passage }: ScoredPassage): string => `${passage.headings[0]} (${passage.record.file}): ${passage.text}`;
