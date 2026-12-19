import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { refuseUnsafeRepository, statusOf } from "../memory/compact.js";
import { memoryFileNames } from "../memory/scan.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";
import { levelInWords, momentInWords } from "./in-words.js";
import { ENGINE_PLACE, loadMemoryMoments, loadRules, type LoadedRule, type MemoryMoment, type RulesPlaces } from "./load.js";
import { changesOf, CONVENTIONS, CORE_PATH, isBullet, MEMORY, MoveFault, plainLine, textMark, underwayMove } from "./move-changes.js";
import { MOVE_MARKS, moveGroupText, QUESTION_LIMIT, SNAPSHOT_PARTS, standsToday, type GroupRule, type MoveGroup } from "./move-group.js";
import { keptGroups, type InForce } from "./move-report.js";
import { readRule, RULE_LEVELS, zodFaults, type Moment, type Rule, type RuleLevel } from "./record.js";
import { readRulesSettings } from "./settings.js";
import { CORE_FILE } from "./sheet.js";
import { trialText, tryRule, type TrialOptions } from "./trial.js";

/**
 * The move of the rules a workspace keeps today into records. Its plan lists every one of them once
 * with where it goes, and is checked against the workspace before anything is written: a rule left out,
 * or a line whose words change unseen, refuses the whole plan. The check reads and writes nothing.
 */

const entrySchema = z.strictObject({
  /** Where the rule stands today: a line of CORE.md, of a memory file or of the conventions, or, with no line, a memory file's reminder. */
  from: z.strictObject({ file: z.string().min(1), line: z.string().min(1).optional() }),
  group: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "is not a name of lower-case words joined by dashes"),
  /** The whole text of each record it becomes. */
  records: z.array(z.string().min(1)).min(1, "names no record").optional(),
  /** Why it stays where it is. */
  stays: z.string().min(1).optional(),
  /** The rule that says the same: its name, or the line another entry moves or keeps. */
  "same-as": z.string().min(1).optional(),
  /** Why it goes with nothing in its place. */
  "let-go": z.string().min(1).optional(),
  /** Both versions, where a record's line is not the line it comes from. */
  rewording: z.strictObject({ from: z.string().min(1), to: z.array(z.string().min(1)).min(1) }).optional(),
  marks: z.array(z.enum(MOVE_MARKS)).default([]),
});
const planSchema = z.strictObject({ workspace: z.string().min(1), rules: z.array(entrySchema).min(1, "lists no rule") });

export type MoveEntry = z.infer<typeof entrySchema>;
export type MovePlan = z.infer<typeof planSchema>;

/** Why a plan of a move is refused, every fault with the line it speaks of. */
export class MoveRefusal extends Error {
  constructor(readonly refusals: string[]) {
    super(`The plan of the move is refused:\n${refusals.map((refusal) => `- ${refusal}`).join("\n")}`);
  }
}

/** A rule of today with what becomes of it. */
export interface MovedRule {
  entry: MoveEntry;
  origin: GroupRule["origin"];
  /** Its words, without the mark of a list. */
  line: string;
  /** When a reminder is said. */
  when?: Moment;
  rules: { rule: Rule; text: string }[];
  /** What holds it, where the plan calls it the same as another. */
  holder?: Holder;
  /** The day its group was kept, for one that is moved already. */
  kept?: string;
}

/** The rule another is the same as: in force already, or one of the plan with those of its records that say it. */
type Holder = { inForce: LoadedRule } | { by: MovedRule; records: Rule[] };

export interface CheckedMove {
  plan: MovePlan;
  moved: MovedRule[];
}

export interface MoveAnswer {
  workspace: string;
  groups: { group: string; rules: number; marks: string[]; kept?: string }[];
  before: Record<MovedRule["origin"], number> & { all: number };
  /** A line parted into several is one before and its records after. */
  after: { stays: number; same: number; gone: number; records: Record<RuleLevel, number>; all: number };
  parted: { line: string; into: number }[];
  /** Bullets of the memory and the conventions that the plan lists nowhere: a reason or a detail, or a rule passed over. */
  unlisted: { file: string; line: string }[];
  /** What each record that a check holds would have done in the past weeks. */
  trials: { rule: string; trial: string }[];
}

function linesOf(path: string): string[] {
  try {
    return readFileSync(path, "utf-8").split(/\r?\n/);
  } catch {
    return [];
  }
}

/** The text below a memory file's frontmatter, line by line. */
function bodyLines(path: string): string[] {
  const lines = linesOf(path);
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  return lines.slice(end + 1);
}

/** The plan of a move in a file, as YAML or JSON; a fault names its field. */
export function readMovePlan(path: string): MovePlan {
  let data: unknown;
  try {
    data = parseYaml(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new MoveRefusal([`The file ${path} cannot be read as a plan: ${(error as Error).message.split("\n")[0]}`]);
  }
  const read = planSchema.safeParse(data);
  if (!read.success) throw new MoveRefusal(zodFaults(read.error, data).map(({ field, reason }) => `${field} ${reason}`));
  return read.data;
}

export function workspaceOf(name: string, instance: LoadedInstance): LoadedWorkspace {
  const workspace = instance.workspaces.find((each) => each.name === name);
  if (workspace === undefined) throw new MoveRefusal([`No workspace is named ${name}: the mounted ones are ${instance.workspaces.map((each) => each.name).join(", ")}.`]);
  return workspace;
}

/** What a workspace states as a rule today, whatever a plan says. */
interface Today {
  /** The workspace's folder. */
  folder: string;
  core: string[];
  /** Each memory file with a reminder, from the workspace's folder. */
  reminders: Map<string, MemoryMoment>;
  /** The bullets of the memory files and of the conventions. */
  bullets: { file: string; line: string }[];
}

function todayOf(workspace: LoadedWorkspace, rootDir: string): Today {
  const folder = workspace.personalDir;
  const memoryDir = join(folder, MEMORY);
  const files = [...memoryFileNames(memoryDir).map((name) => join(MEMORY, name)), CONVENTIONS];
  return {
    folder,
    core: linesOf(join(memoryDir, CORE_FILE)).filter((line) => line.trim() !== "" && !line.startsWith("#")).map(plainLine),
    reminders: new Map(loadMemoryMoments(rootDir).filter(({ place }) => place === workspace.name).map((moment) => [relative(folder, join(rootDir, moment.file)), moment])),
    bullets: files.flatMap((file) => bodyLines(join(folder, file)).filter(isBullet).map((line) => ({ file, line: plainLine(line) }))),
  };
}

const shown = ({ file, line }: MoveEntry["from"]): string => (line === undefined ? `the reminder of ${file}` : `"${plainLine(line)}" (${file})`);

/** Where a plan's rule stands today, with its words, or why it is none. */
function originOf(from: MoveEntry["from"], today: Today): Pick<MovedRule, "origin" | "line" | "when"> | string {
  const path = resolve(today.folder, from.file);
  const file = relative(today.folder, path);
  if (file.startsWith("..") || file !== from.file) return `${shown(from)} names a file that is not one of this workspace, written from its folder.`;
  if (from.line === undefined) {
    const reminder = today.reminders.get(file);
    return reminder === undefined ? `${shown(from)} is none: that file has no trigger.` : { origin: "reminder", line: reminder.rule, when: reminder.when };
  }
  const line = plainLine(from.line);
  if (file === CORE_PATH) return today.core.includes(line) ? { origin: "core", line } : `${shown(from)} does not stand in the file.`;
  const isKept = file === CONVENTIONS || (file.startsWith(`${MEMORY}/`) && file.split("/").length === 2);
  if (!isKept) return `${shown(from)} names a file that holds no rule of today: only ${MEMORY}/*.md and ${CONVENTIONS} do.`;
  return linesOf(path).some((each) => plainLine(each) === line) ? { origin: "statement", line } : `${shown(from)} does not stand in the file.`;
}

const DESTINATIONS = ["records", "stays", "same-as", "let-go"] as const;

/** The faults of one rule's destination, and the records it becomes. */
function destinationOf(entry: MoveEntry, line: string, refusals: string[]): MovedRule["rules"] {
  const says = (fault: string): number => refusals.push(`${shown(entry.from)} ${fault}`);
  const named = DESTINATIONS.filter((field) => entry[field] !== undefined);
  if (named.length !== 1) says(named.length === 0 ? "goes nowhere: give it records, stays, same-as or let-go." : `goes to ${named.join(" and ")}: it can go to one alone.`);
  const rules = (entry.records ?? []).flatMap((text, index) => {
    const reading = readRule(text);
    if ("rule" in reading) return [{ rule: reading.rule, text }];
    says(`has a record${entry.records?.length === 1 ? "" : ` (number ${index + 1})`} that does not read: ${reading.faults.map(({ field, reason }) => `${field} ${reason}`).join("; ")}.`);
    return [];
  });
  if (rules.length !== (entry.records ?? []).length) return rules;
  const lines = rules.map(({ rule }) => rule.rule);
  const { rewording } = entry;
  const isReworded = lines.length > 1 || (lines.length === 1 && lines[0] !== line);
  if (isReworded && rewording === undefined) says(`${lines.length > 1 ? `is parted into ${lines.length} records` : `becomes "${lines[0]}"`} and the plan does not give both versions as a rewording.`);
  if (rewording !== undefined && (!isReworded || rewording.from !== line || rewording.to.join("\n") !== lines.join("\n"))) says("has a rewording that is not the line as it stands and the lines of its records.");
  return rules;
}

/** Check a plan against the workspace as it is now; every fault is named at once. */
export function checkedMove(plan: MovePlan, instance: LoadedInstance, places: RulesPlaces & { now?: Date }): CheckedMove {
  const stopped = underwayMove(places.rootDir, places.now);
  if (stopped !== undefined) throw new MoveRefusal([`The move of the group ${stopped.group} of ${stopped.workspace} stopped halfway: some of its rules stand at their old place and their new one, and none is lost. Run its keep command again, which puts every file back first, or save its taking back with rules-move-back.`]);
  const today = todayOf(workspaceOf(plan.workspace, instance), places.rootDir);
  const keptBefore = new Map(keptGroups(today.folder).map((kept) => [kept.group, kept]));
  const refusals: string[] = [];
  const moved: MovedRule[] = [];
  for (const entry of plan.rules) {
    const kept = keptBefore.get(entry.group);
    if (kept !== undefined) {
      const line = entry.from.line === undefined ? undefined : plainLine(entry.from.line);
      const was = kept.rules.find((rule) => rule.file === entry.from.file && (line === undefined ? rule.origin === "reminder" : rule.origin !== "reminder" && rule.line === line));
      if (was === undefined) refusals.push(`${shown(entry.from)} is in the group ${entry.group}, which was kept on ${kept.day} without it: give it another group.`);
      else moved.push({ entry, origin: was.origin, line: was.line, rules: destinationOf(entry, was.line, refusals), kept: kept.day });
      continue;
    }
    const found = originOf(entry.from, today);
    if (typeof found === "string") refusals.push(found);
    else moved.push({ entry, ...found, rules: destinationOf(entry, found.line, refusals) });
  }

  const keyOf = ({ origin, entry, line }: MovedRule): string => (origin === "reminder" ? entry.from.file : `${entry.from.file} ${line}`);
  const listed = new Map<string, number>();
  for (const rule of moved) listed.set(keyOf(rule), (listed.get(keyOf(rule)) ?? 0) + 1);
  for (const line of new Set(today.core)) if (!listed.has(`${CORE_PATH} ${line}`)) refusals.push(`"${line}" (${CORE_PATH}) is not listed.`);
  for (const file of today.reminders.keys()) if (!listed.has(file)) refusals.push(`the reminder of ${file} is not listed.`);
  for (const rule of moved.filter((each, index) => moved.findIndex((other) => keyOf(other) === keyOf(each)) === index)) if ((listed.get(keyOf(rule)) ?? 0) > 1) refusals.push(`${shown(rule.entry.from)} is listed ${listed.get(keyOf(rule))} times.`);

  const { rules: inForce } = loadRules(places);
  const holders = new Map(inForce.map((rule) => [rule.name, rule.source.file]));
  for (const { entry, rules, kept } of moved) {
    if (kept !== undefined) continue;
    for (const { rule } of rules) {
      const holder = holders.get(rule.name);
      if (holder !== undefined) refusals.push(`${shown(entry.from)} would take the name ${rule.name}, which ${holder} has already.`);
      else holders.set(rule.name, `the record for ${shown(entry.from)}`);
    }
  }
  const { off } = readRulesSettings(places.rootDir, inForce.map((rule) => rule.name));
  for (const rule of moved) {
    const { entry } = rule;
    if (entry["same-as"] === undefined) continue;
    rule.holder = holderOf(plainLine(entry["same-as"]), moved, inForce);
    if (rule.holder === undefined) refusals.push(`${shown(entry.from)} is the same as "${entry["same-as"]}", which is no rule that is there and none that the plan moves or keeps.`);
    else if ("inForce" in rule.holder && off.includes(rule.holder.inForce.name)) refusals.push(`${shown(entry.from)} is the same as ${rule.holder.inForce.name}, which is turned off on this install and holds nothing.`);
    else if ("inForce" in rule.holder && leavesWithout(plan.workspace, rule.holder.inForce, instance)) refusals.push(`${shown(entry.from)} is the same as ${rule.holder.inForce.name}, a rule of ${rule.holder.inForce.source.place}: ${plan.workspace} may leave this machine, where that rule is not, and nothing of it is copied over.`);
    else if (rule.origin !== "statement" && "by" in rule.holder && rule.holder.by.origin === "statement" && rule.holder.records.length === 0) refusals.push(`${shown(entry.from)} is the same as "${rule.holder.by.line}", which stays a line that no session is given: the rule would hold nowhere.`);
  }

  for (const { entry, origin } of moved) if (entry["let-go"] !== undefined && origin === "statement" && entry.from.file !== CONVENTIONS) refusals.push(`${shown(entry.from)} is only a note, which no session is given, so there is nothing to let go: give it stays.`);

  for (const { entry } of moved) if (entry.marks.includes("doubtful") && moved.filter((other) => other.entry.group === entry.group).length > 1) refusals.push(`${shown(entry.from)} is doubtful and shares the group ${entry.group}: a doubtful rule is a group of its own.`);
  if (refusals.length === 0) for (const rule of moved) if (rule.kept === undefined) refusals.push(...faultsOfChange(rule, today.folder));
  if (refusals.length > 0) throw new MoveRefusal(refusals);
  return { plan, moved };
}

/** Whether a workspace that may be copied to another machine would be left without a rule that another one holds. */
function leavesWithout(workspace: string, holder: LoadedRule, instance: LoadedInstance): boolean {
  const { place } = holder.source;
  return place !== workspace && place !== ENGINE_PLACE && instance.workspaces.find(({ name }) => name === workspace)?.boundary === "may-sync";
}

function holderOf(named: string, moved: MovedRule[], inForce: LoadedRule[]): Holder | undefined {
  const rule = inForce.find(({ name }) => name === named);
  if (rule !== undefined) return { inForce: rule };
  const by = moved.find(({ entry, line, rules }) => entry["same-as"] === undefined && entry["let-go"] === undefined && (line === named || rules.some((record) => record.rule.name === named)));
  return by === undefined ? undefined : { by, records: by.rules.map((record) => record.rule).filter(({ name }) => by.line === named || name === named) };
}

/** Why a rule could not be taken out of its file, or a record of it not be written. */
function faultsOfChange(rule: MovedRule, folder: string): string[] {
  try {
    changesOf([groupRule(rule)], folder);
    return [];
  } catch (error) {
    if (error instanceof MoveFault) return [error.message];
    throw error;
  }
}

/** What holds a rule that goes, in words: where it stands, or the record it is in. */
function holderInWords(holder: Holder): string {
  const recordInWords = (rule: Rule, place = ""): string => `the rule ${rule.name}${place}: ${rule.rule} ${levelInWords(rule)}`;
  if ("inForce" in holder) return recordInWords(holder.inForce, ` of ${holder.inForce.source.place}`);
  const { by, records } = holder;
  return records.length === 0 ? `"${by.line}", ${standsToday(groupRule(by))}` : records.map((rule) => recordInWords(rule)).join("\n");
}

/** A rule of the plan as the group that is saved holds it. */
function groupRule({ entry, origin, line, when, rules, holder }: MovedRule): GroupRule {
  return {
    file: entry.from.file,
    origin,
    line,
    ...(when === undefined ? {} : { said: momentInWords(when) }),
    ...(rules.length === 0 ? {} : { records: rules.map(({ text }) => text) }),
    ...(entry.stays === undefined ? {} : { stays: entry.stays }),
    ...(entry["let-go"] === undefined ? {} : { gone: entry["let-go"] }),
    ...(holder === undefined ? {} : { same: { words: holderInWords(holder), records: "by" in holder ? holder.records.map(({ name }) => name) : [holder.inForce.name] } }),
    marks: entry.marks,
  };
}

/** Which of the memory and the conventions hold changes that are not committed yet. */
export async function uncommittedIn(folder: string): Promise<MoveGroup["uncommitted"]> {
  const parts = Object.keys(SNAPSHOT_PARTS) as MoveGroup["uncommitted"];
  const states = await Promise.all(parts.map((part) => statusOf(folder, part)));
  return parts.filter((_part, index) => states[index] !== "");
}

/** The rules of a workspace that hold now, by what holds them. */
export function inForceIn(workspace: string, { instance, ...places }: RulesPlaces & { instance: LoadedInstance }): InForce {
  const { core, reminders } = todayOf(workspaceOf(workspace, instance), places.rootDir);
  const levels = loadRules(places).rules.filter((rule) => rule.source.place === workspace).map((rule) => rule.level);
  const held = (level: RuleLevel): number => levels.filter((each) => each === level).length;
  return { core: new Set(core).size, reminders: reminders.size, always: held("always"), moment: held("moment"), checked: held("checked") };
}

/**
 * One group of the plan in a file, checked with the whole plan against the workspace as it is now, with
 * all that its keeping writes. Made at the saving and again at the keeping, which compares the two.
 */
export async function moveGroupOf(path: string, name: string, instance: LoadedInstance, places: RulesPlaces): Promise<MoveGroup> {
  const move = checkedMove(readMovePlan(path), instance, places);
  const members = move.moved.filter(({ entry }) => entry.group === name);
  const kept = members.find((rule) => rule.kept !== undefined)?.kept;
  if (kept !== undefined) throw new MoveRefusal([`The group ${name} was kept on ${kept}: take it back with rules-move-back before it is kept in another form.`]);
  if (members.length === 0) throw new MoveRefusal([`The plan has no group ${name}: its groups are ${[...new Set(move.moved.map(({ entry }) => entry.group))].join(", ")}.`]);
  const inForce = new Set(loadRules(places).rules.map((rule) => rule.name));
  const early = members.flatMap(({ entry, holder }) => (holder !== undefined && "by" in holder && holder.by.entry.group !== name && holder.records.some((rule) => !inForce.has(rule.name)) ? [{ from: entry.from, group: holder.by.entry.group }] : []));
  if (early.length > 0) throw new MoveRefusal(early.map(({ from, group }) => `${shown(from)} goes because a rule of the group ${group} says the same, and that rule is not kept yet: keep ${group} first, or put both into one group.`));

  const folder = workspaceOf(move.plan.workspace, instance).personalDir;
  const rules = members.map(groupRule);
  const changes = changesOf(rules, folder);
  await refuseUnsafeRepository(folder);
  const group: MoveGroup = {
    workspace: move.plan.workspace,
    group: name,
    plan: path,
    planMark: textMark(readFileSync(path, "utf-8")),
    rules,
    files: changes.flatMap(({ file, was }) => (was === undefined ? [] : [{ file, mark: textMark(was) }])),
    uncommitted: await uncommittedIn(folder),
  };
  const { length } = moveGroupText(group);
  if (length > QUESTION_LIMIT) throw new MoveRefusal([`The group ${name} is ${length} characters as a text, and one question holds ${QUESTION_LIMIT}: part it into smaller groups in the plan. Nothing of it is cut.`]);
  return group;
}

/** What a checked plan does, counted, with every bullet it lists nowhere. */
export function moveCounts({ plan, moved }: CheckedMove, instance: LoadedInstance, rootDir: string): Omit<MoveAnswer, "trials"> {
  const from = (origin: MovedRule["origin"]): number => moved.filter((rule) => rule.origin === origin).length;
  const records = moved.flatMap(({ rules }) => rules);
  const going = (field: "stays" | "same-as" | "let-go"): number => moved.filter(({ entry }) => entry[field] !== undefined).length;
  const listed = new Set(moved.map(({ entry, line }) => `${entry.from.file} ${line}`));
  const groups = [...new Set(moved.map(({ entry }) => entry.group))].map((group) => {
    const members = moved.filter(({ entry }) => entry.group === group);
    const kept = members.find((rule) => rule.kept !== undefined)?.kept;
    return { group, rules: members.length, marks: [...new Set(members.flatMap(({ entry }) => entry.marks))], ...(kept === undefined ? {} : { kept }) };
  });
  return {
    workspace: plan.workspace,
    groups,
    before: { core: from("core"), reminder: from("reminder"), statement: from("statement"), all: moved.length },
    after: {
      stays: going("stays"),
      same: going("same-as"),
      gone: going("let-go"),
      records: Object.fromEntries(RULE_LEVELS.map((level) => [level, records.filter(({ rule }) => rule.level === level).length])) as Record<RuleLevel, number>,
      all: going("stays") + records.length,
    },
    parted: moved.filter(({ rules }) => rules.length > 1).map(({ line, rules }) => ({ line, into: rules.length })),
    unlisted: todayOf(workspaceOf(plan.workspace, instance), rootDir).bullets.filter(({ file, line }) => !listed.has(`${file} ${line}`)),
  };
}

/** Check the plan in a file and say what it would do; nothing is written. */
export async function moveCheck(path: string, instance: LoadedInstance, options: TrialOptions): Promise<MoveAnswer> {
  const move = checkedMove(readMovePlan(path), instance, options);
  const trials: MoveAnswer["trials"] = [];
  for (const { rule } of move.moved.flatMap(({ rules }) => rules)) if (rule.level === "checked") trials.push({ rule: rule.name, trial: trialText(await tryRule(rule, options)) });
  return { ...moveCounts(move, instance, options.rootDir), trials };
}
