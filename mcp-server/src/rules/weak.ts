import { relative } from "node:path";
import type { Act, CheckContext } from "./checks.js";
import { HOOK_TEXT_LIMIT } from "./moments.js";
import { findPattern, proseOf } from "./patterns.js";
import { countForbidden, forbiddenBy, forbiddenShown, writtenTexts, type TextValues } from "./text-checks.js";

/**
 * The signs of a text that mean something only when several stand together in one section. They refuse
 * nothing: from a rule's number on they are told to the agent, to weigh before the work is called
 * finished. A text is counted on what a change adds, by section, so that its length alone never
 * reaches the number; code and quoted lines are not counted.
 */

export type WeakSigns = NonNullable<TextValues["weak"]>;

/** How often each weak sign of a rule stands in one section, in the order the rule names them. */
interface SectionCounts {
  /** Undefined for what stands before the first heading. */
  heading?: string;
  counts: number[];
}

/** A section in which enough weak signs stand together. */
export interface WeakSection {
  heading?: string;
  found: { shown: string; times: number }[];
}

interface Section {
  heading?: string;
  text: string;
}

/** A text's sections, from one heading to the next; a text with no heading is one. */
function sectionsOf(text: string): Section[] {
  const prose = proseOf(text).split("\n");
  const sections: { heading?: string; lines: string[] }[] = [{ lines: [] }];
  for (const [index, line] of text.split("\n").entries()) {
    const heading = /^ {0,3}#{1,6}\s+(\S.*)$/.exec(prose[index])?.[1];
    if (heading === undefined) sections[sections.length - 1].lines.push(line);
    else sections.push({ heading: line.replace(/^\s*#+\s+/, "").trim(), lines: [line] });
  }
  return sections.map(({ heading, lines }) => ({ ...(heading === undefined ? {} : { heading }), text: lines.join("\n") }));
}

function countIn(weak: WeakSigns, sections: Section[]): SectionCounts[] {
  const signs = forbiddenBy(weak);
  return sections.map(({ heading, text }) => {
    const prose = proseOf(text);
    return { ...(heading === undefined ? {} : { heading }), counts: signs.map((sign) => countForbidden(prose, sign)) };
  });
}

/** How often each weak sign stands in each section of a text. */
export const countWeak = (weak: WeakSigns, text: string): SectionCounts[] => countIn(weak, sectionsOf(text));

/** The sections to which the rule's number of weak signs was added, with the words a pattern was found by. */
function addedIn(weak: WeakSigns, sections: Section[], before: SectionCounts[]): WeakSection[] {
  const signs = forbiddenBy(weak);
  const now = countIn(weak, sections);
  const sumOf = (sections: SectionCounts[], index: number): number => sections.reduce((sum, { counts }) => sum + counts[index], 0);
  // What only moved to another section, or whose heading changed, was not added.
  const addedInAll = signs.map((_sign, index) => sumOf(now, index) - sumOf(before, index));
  return now.flatMap(({ heading, counts }, at) => {
    const same = before.filter((section) => section.heading === heading);
    const found = signs.flatMap((sign, index) => {
      const times = Math.min(counts[index] - sumOf(same, index), addedInAll[index]);
      if (times < (weak.times?.[sign.text] ?? 1)) return [];
      const words = sign.kind === "pattern" ? ` (${findPattern(sign.text, sections[at].text)[0]})` : "";
      return [{ shown: `${forbiddenShown(sign)}${words}`, times }];
    });
    return found.length < weak.together ? [] : [{ ...(heading === undefined ? {} : { heading }), found }];
  });
}

/** The sections of a text to which the rule's number of weak signs was added since it was counted. */
export const weakAdded = (weak: WeakSigns, text: string, before: SectionCounts[]): WeakSection[] => addedIn(weak, sectionsOf(text), before);

/** The same between two texts; a section that stands in both is not counted, so a small edit of a long page costs little. */
export function weakBetween(weak: WeakSigns, before: string, now: string): WeakSection[] {
  const [old, left] = [sectionsOf(before), sectionsOf(now)];
  const [oldTexts, leftTexts] = [old, left].map((sections) => new Set(sections.map(({ text }) => text)));
  return addedIn(weak, left.filter(({ text }) => !oldTexts.has(text)), countIn(weak, old.filter(({ text }) => !leftTexts.has(text))));
}

/** The weak signs that stand together in a section of a message, with no word of the message. */
export function weakTogether(weak: WeakSigns, message: string): { shown: string; times: number }[] {
  const together = new Map<string, number>();
  for (const { counts } of countWeak(weak, message)) {
    const found = forbiddenBy(weak).flatMap((sign, index) => (counts[index] < (weak.times?.[sign.text] ?? 1) ? [] : [{ shown: forbiddenShown(sign), times: counts[index] }]));
    if (found.length >= weak.together) for (const { shown, times } of found) together.set(shown, (together.get(shown) ?? 0) + times);
  }
  return [...together].map(([shown, times]) => ({ shown, times }));
}

/** The same in a message to the person; none for a rule on files alone. */
export const weakInMessage = ({ conversation, weak }: TextValues, message: string): { shown: string; times: number }[] => (conversation !== true || weak === undefined ? [] : weakTogether(weak, message));

/** A file in which weak signs stand together, with the rule that names them. */
export interface WeakFile {
  line: string;
  rule: string;
  place: string;
  file: string;
  sections: WeakSection[];
}

/** The files a step writes, as far as its text is given, in which it puts enough weak signs together. */
export function weakInAct(check: TextValues, act: Act, context: CheckContext): { file: string; sections: WeakSection[] }[] {
  const { weak } = check;
  if (weak === undefined) return [];
  return writtenTexts(check, act, context).texts.flatMap(({ path, whole }) => {
    const { now, before } = whole();
    const sections = weakBetween(weak, before, now);
    return sections.length === 0 ? [] : [{ file: path, sections }];
  });
}

export const WEAK_HEADER = "Signs that mean something only together stand together in what this step writes. Nothing is refused for them and one alone may well be meant; read the text again before you call the work finished, and write plainly what they stand in for:";

/** What the agent is told of the weak signs of a step, within what a hook's text carries. */
export function weakText(files: WeakFile[], rootDir: string): string {
  if (files.length === 0) return "";
  const lines = [WEAK_HEADER];
  const all = files.flatMap(({ sections, ...file }) => sections.map((section) => ({ ...file, ...section })));
  for (const [index, { line, rule, file, heading, found }] of all.entries()) {
    const shown = relative(rootDir, file).startsWith("..") ? file : relative(rootDir, file);
    const where = `${shown}${heading === undefined ? "" : `, under "${heading}"`}`;
    const said = `- ${line} (${rule}) In ${where}: ${found.map((sign) => `${sign.shown} ${sign.times === 1 ? "once" : `${sign.times} times`}`).join(", ")}.`;
    const rest = all.length - index;
    const closing = `- and ${rest} more ${rest === 1 ? "section" : "sections"} of the files written; read them whole.`;
    if ([...lines, said].join("\n").length + (rest === 1 ? 0 : closing.length + 1) > HOOK_TEXT_LIMIT / 2) {
      lines.push(closing);
      break;
    }
    lines.push(said);
  }
  return lines.join("\n");
}
