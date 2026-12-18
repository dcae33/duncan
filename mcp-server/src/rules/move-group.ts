import { basename } from "node:path";
import { z } from "zod";
import { ruleInWords } from "./in-words.js";
import { readRule, zodFaults, type Rule, type RuleLevel } from "./record.js";

/**
 * One group of the plan of a move, as it is saved for the person's yes, and the text they read. It
 * holds all that the keeping writes, so that what is kept is what was shown; nothing here reads a file.
 */

/** What the plan's author notes of a rule; kept and not judged, but that a doubtful one is asked alone. */
export const MOVE_MARKS = ["doubtful", "one-place-only", "no-way-to-recognise"] as const;

/** The parts of a workspace whose uncommitted changes are committed before a group is kept. */
export const SNAPSHOT_PARTS = { memory: "the memory", "conventions.md": "the learned conventions" } as const;
export const SNAPSHOT_MESSAGE = "Snapshot memory before a move of its rules";
export const keepMessage = (group: string): string => `Move the rules of the group ${group} to records`;
export const backMessage = (group: string): string => `Take back the rules of the group ${group}`;

const groupRuleSchema = z.strictObject({
  /** Where it stands today, from the workspace's folder. */
  file: z.string().min(1),
  /** What states it: a line of the core rules, a memory file's reminder, or a statement of a memory file or the conventions. */
  origin: z.enum(["core", "reminder", "statement"]),
  line: z.string().min(1),
  /** When a reminder is said today, in words. */
  said: z.string().min(1).optional(),
  /** The whole text of each record it becomes. */
  records: z.array(z.string().min(1)).min(1).optional(),
  stays: z.string().min(1).optional(),
  /** The rule that says the same, in words, and the records of the plan that hold it. */
  same: z.strictObject({ words: z.string().min(1), records: z.array(z.string()) }).optional(),
  /** Why the person lets it go, with nothing in its place. */
  gone: z.string().min(1).optional(),
  marks: z.array(z.enum(MOVE_MARKS)),
});
const uncommittedSchema = z.array(z.enum(Object.keys(SNAPSHOT_PARTS) as [keyof typeof SNAPSHOT_PARTS]));
/** The files a keeping changes, with a mark of what each held when it was saved. */
const filesSchema = z.array(z.strictObject({ file: z.string().min(1), mark: z.string().min(1) }));
const groupSchema = z.strictObject({
  workspace: z.string().min(1),
  group: z.string().min(1),
  /** The plan's file and a mark of its text, so that a plan changed after the saving is seen. */
  plan: z.string().min(1),
  planMark: z.string().min(1),
  rules: z.array(groupRuleSchema).min(1),
  files: filesSchema,
  uncommitted: uncommittedSchema,
});
/** The taking back of a kept group, or of a move that stopped halfway, which has no report and puts every file back. */
const backSchema = z.strictObject({
  workspace: z.string().min(1),
  group: z.string().min(1),
  stopped: z.literal(true).optional(),
  report: z.string().min(1).optional(),
  day: z.string().min(1).optional(),
  rules: z.array(z.strictObject({ line: z.string().min(1), stood: z.string().min(1), records: z.array(z.string()), stayed: z.boolean() })),
  files: filesSchema,
  uncommitted: uncommittedSchema,
});

export type GroupRule = z.infer<typeof groupRuleSchema>;
export type MoveGroup = z.infer<typeof groupSchema>;
export type MoveBack = z.infer<typeof backSchema>;

/** A saved group as its file holds it, or the faults by field. */
export function readMoveGroup(data: unknown): { group: MoveGroup } | { faults: string[] } {
  const read = groupSchema.safeParse(data);
  if (!read.success) return { faults: zodFaults(read.error, data).map(({ field, reason }) => `${field} ${reason}`) };
  const faults = read.data.rules.flatMap(({ records = [] }) => records.flatMap((text) => {
    const reading = readRule(text);
    return "faults" in reading ? reading.faults.map(({ field, reason }) => `${field} ${reason}`) : [];
  }));
  return faults.length > 0 ? { faults } : { group: read.data };
}

/** A saved taking back as its file holds it, or the faults by field. */
export function readMoveBack(data: unknown): { back: MoveBack } | { faults: string[] } {
  const read = backSchema.safeParse(data);
  return read.success ? { back: read.data } : { faults: zodFaults(read.error, data).map(({ field, reason }) => `${field} ${reason}`) };
}

/** A record's text as its rule; only for a text that was read once already. */
export function ruleOf(text: string): Rule {
  const reading = readRule(text);
  if ("faults" in reading) throw new Error(`A record of the group cannot be read: ${reading.faults.map(({ field, reason }) => `${field} ${reason}`).join("; ")}.`);
  return reading.rule;
}

/** The longest text one question holds: the host gives an agent a hook's text whole up to 10,000 characters, and the command stands below it. */
export const QUESTION_LIMIT = 9_000;

const numbered = (count: number, one: string, several: string): string => `${count} ${count === 1 ? one : several}`;
const indented = (text: string): string => text.split("\n").join("\n   ");

const GOES: Record<RuleLevel, (count: number) => string> = {
  checked: (count) => `${numbered(count, "is", "are")} checked by code`,
  moment: (count) => `${numbered(count, "is", "are")} said when ${count === 1 ? "it applies" : "they apply"}`,
  always: (count) => `${numbered(count, "is", "are")} always present`,
};

/** Where the rules of a group go, counted: each record once, and what is parted said so. */
function countsLine(rules: GroupRule[]): string {
  const levels = rules.flatMap(({ records = [] }) => records.map((text) => ruleOf(text).level));
  const parted = rules.filter(({ records = [] }) => records.length > 1);
  const [stays, same, gone] = (["stays", "same", "gone"] as const).map((field) => rules.filter((rule) => rule[field] !== undefined).length);
  const goes = [
    ...(["checked", "moment", "always"] as const).flatMap((level) => {
      const count = levels.filter((each) => each === level).length;
      return count === 0 ? [] : [GOES[level](count)];
    }),
    ...(stays === 0 ? [] : [`${numbered(stays, "stays where it is", "stay where they are")}`]),
    ...(same === 0 ? [] : [`${numbered(same, "goes", "go")}, since another rule says the same`]),
    ...(gone === 0 ? [] : [`${numbered(gone, "goes", "go")}, with nothing in ${gone === 1 ? "its" : "their"} place`]),
  ];
  const parts = parted.reduce((sum, { records = [] }) => sum + records.length, 0);
  return `From now on: ${goes.join("; ")}.${parted.length === 0 ? "" : ` ${numbered(parted.length, "rule is", "rules are")} parted into ${parts}.`}`;
}

/** Where a rule stands before the move, as a person reads it. */
export function standsToday({ origin, file, said }: Pick<GroupRule, "origin" | "file" | "said">): string {
  if (origin === "core") return "a core rule, which every session is given at its start";
  if (origin === "reminder") return `the reminder of the memory file ${basename(file)}, said ${said}`;
  return file === "conventions.md" ? "a learned convention, read before code is written" : `a line of the memory file ${basename(file)}, read when an agent looks it up`;
}

const MARKS_IN_WORDS: Record<(typeof MOVE_MARKS)[number], string> = {
  doubtful: "In doubt: its level, its meaning or its place could be another, so it is asked alone.",
  "one-place-only": "It speaks of one place of work only.",
  "no-way-to-recognise": "It names no way to recognise what it speaks of.",
};

/** What a record holds, with the words that stand below its fields. */
const recordLines = (rule: Rule): string[] => [...[...ruleInWords(rule)].slice(1).map(([heading, words]) => `${heading}: ${words}`), `Its name: ${rule.name}`, `Noted with it: ${rule.reason}`];

function ruleBlock(each: GroupRule, number: number): string {
  const { line, records = [], stays, same, gone, marks, origin, file } = each;
  const rules = records.map(ruleOf);
  const isReworded = rules.length > 1 || (rules.length === 1 && rules[0].rule !== line);
  const isInMemoryFile = origin !== "core" && file !== "conventions.md" && stays === undefined;
  return [
    `${number}. ${isReworded ? `Until now: ${line}` : line}`,
    `Today: ${standsToday(each)}.`,
    ...rules.flatMap((rule, index) => [...(isReworded ? [`From now on${rules.length > 1 ? ` (${index + 1} of ${rules.length})` : ""}: ${rule.rule}`] : []), ...recordLines(rule)]),
    ...(stays === undefined ? [] : [`It stays where it is: ${stays}`]),
    ...(same === undefined ? [] : [`It goes, since this says the same: ${same.words}`]),
    ...(gone === undefined ? [] : [`It goes, and no rule holds it from now on: ${gone}`, ...(isInMemoryFile ? [] : ["Its words stay in the report of this move."])]),
    ...(isInMemoryFile ? [origin === "reminder" ? "That file stays, without its trigger." : "The line stays in that file as a note."] : []),
    ...marks.map((mark) => MARKS_IN_WORDS[mark]),
  ]
    .map(indented)
    .join("\n   ");
}

/** A group in which nothing changes and that is too long to show rule by rule, counted by file. */
function staysByFile(rules: GroupRule[]): string {
  const files = [...new Set(rules.map(({ file }) => file))];
  return [
    "Nothing changes in them. They are counted here by file; each one with its reason stands in the plan of the move:",
    ...files.map((file) => `- ${basename(file)}: ${rules.filter((rule) => rule.file === file).length}`),
  ].join("\n");
}

/** What the keeping does besides writing the rules: the commits, with the report's in words. */
function besides(uncommitted: MoveGroup["uncommitted"], report: string): string {
  const parts = uncommitted.map((part) => SNAPSHOT_PARTS[part]);
  return [
    "With your yes, besides:",
    ...(parts.length === 0 ? [] : [`- What is not committed yet in ${parts.join(" and ")} is committed first, by itself, in the workspace's own repository: "${SNAPSHOT_MESSAGE}".`]),
    `- ${report}.`,
  ].join("\n");
}

/** The group as the person reads it, whole. */
export function moveGroupText(group: MoveGroup): string {
  const { workspace, rules } = group;
  const changesNothing = rules.every(({ stays }) => stays !== undefined);
  const report = `A report of what went where${changesNothing ? "" : ", with the change itself,"} is committed in the workspace's own repository: "${keepMessage(group.group)}"`;
  const textWith = (body: string): string => [`Move the group ${group.group} of the workspace ${workspace}: ${numbered(rules.length, "rule", "rules")}.\n${countsLine(rules)}`, body, besides(group.uncommitted, report)].join("\n\n");
  const whole = textWith(rules.map((rule, index) => ruleBlock(rule, index + 1)).join("\n\n"));
  return whole.length > QUESTION_LIMIT && changesNothing ? textWith(staysByFile(rules)) : whole;
}

/** The taking back as the person reads it, whole. */
export function moveBackText({ workspace, group, stopped, day, rules, uncommitted }: MoveBack): string {
  if (stopped === true) return `Put the group ${group} of the workspace ${workspace} back as it was: its last move stopped halfway.\nEvery file that move had changed is again as it was before it began, so each rule stands in one place alone. Nothing is committed.`;
  const moved = rules.filter(({ stayed }) => !stayed);
  const stayed = rules.length - moved.length;
  const blocks = moved.map(({ line, stood, records }, index) => [`${index + 1}. ${line}`, `It stands again as it did: ${stood}.`, ...(records.length === 0 ? [] : [`What goes: the ${records.length === 1 ? "rule" : "rules"} ${records.join(", ")}.`])].join("\n   "));
  return [
    `Take back the group ${group} of the workspace ${workspace}, kept on ${day}: ${numbered(rules.length, "rule", "rules")}.`,
    ...blocks,
    ...(stayed === 0 ? [] : [`${numbered(stayed, "rule stayed where it was and is", "rules stayed where they were and are")} not touched.`]),
    besides(uncommitted, `A report${moved.length === 0 ? "" : ", with the change itself,"} is committed in the workspace's own repository: "${backMessage(group)}"`),
  ].join("\n\n");
}
