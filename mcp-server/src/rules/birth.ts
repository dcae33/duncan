import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parse as parseYaml, stringify } from "yaml";
import { levelSeenIn, type LevelSeen } from "../memory/scan.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { writeTarget } from "../workspaces/personal.js";
import { ENGINE_PLACE, loadRules, RULES_FOLDER, type LoadedRule, type RulesPlaces } from "./load.js";
import { readRule, type Rule, type RuleFault, type RuleLevel } from "./record.js";
import { CORE_FILE, likeness, sheetOf } from "./sheet.js";

/**
 * How what an agent proposes becomes the record of a rule: the text of its file, made and read back by
 * the reader of records, with the place it belongs to. Nothing is written here. A rule proposed at a
 * weaker level than code can see for it needs a sentence that says why, which the person is shown, and
 * so does one much like a rule that is there, which is better proposed as a change of that rule.
 */

/** The fields of a proposal beside those of a record. */
export const OWN_FIELDS = ["reason", "workspace", "project", "why-not-stronger", "how-it-differs"] as const;
/** The fields of a record, in the order a file holds them. */
export const RECORD_FIELDS = ["name", "rule", "level", "for", "applies", "when", "check", "acts", "instead", "lets-through", "sources", "given-by", "given-on"] as const;
/** The fields that belong to one level alone, which a change of the level leaves behind. */
const LEVEL_FIELDS = ["for", "when", "check", "acts"] as const;
/** From here on two lines are much alike, as the sheet takes one line for another changed. */
const ALIKE_FROM = 0.5;
const STRENGTH: Record<RuleLevel, number> = { always: 0, moment: 1, checked: 2 };

export interface BirthPlaces extends RulesPlaces {
  instance: LoadedInstance;
}

/** A line already kept that is much like the one proposed. */
export interface AlikeRule {
  /** The rule's name; a line of a file of core rules has none. */
  name?: string;
  line: string;
  place: string;
  file: string;
}

export interface BornRule {
  rule: Rule;
  /** The workspace it goes to. */
  place: string;
  /** Its file, from the root. */
  file: string;
  /** The whole text of the file. */
  text: string;
  /** Why it has no stronger level, where code sees one. */
  whyNotStronger?: string;
  /** What is much alike already, and how this one differs. */
  alike: AlikeRule[];
  howItDiffers?: string;
}

export interface FieldChange {
  field: string;
  /** The value as the file holds it; absent where the field is new or goes. */
  before?: unknown;
  after?: unknown;
}

/** A change of a rule that is there, in both versions. */
export interface ChangedRule {
  before: LoadedRule;
  /** Absent when the rule is taken away. */
  after?: Rule;
  place: string;
  file: string;
  /** The whole text of the file now. */
  was: string;
  /** The whole text of the file after the change; absent when it is taken away. */
  text?: string;
  fields: FieldChange[];
  /** What the change loosens, in words; empty when code sees nothing looser. */
  loosens: string[];
  reason: string;
  whyNotStronger?: string;
}

/** Why a proposal makes no rule, each fault with its field, as for a file. */
export class BirthRefusal extends Error {
  constructor(readonly faults: RuleFault[]) {
    super(`The rule cannot be proposed: ${faults.map(({ field, reason }) => `${field} ${reason}`).join("; ")}.`);
  }
}

/** The stronger level code sees for a line than the one proposed. */
export function strongerLevel(line: string, level: RuleLevel): LevelSeen | undefined {
  const seen = levelSeenIn(line);
  return seen !== undefined && STRENGTH[seen.could] > STRENGTH[level] ? seen : undefined;
}

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isBlank = (value: unknown): boolean => value === undefined || (typeof value === "string" && value.trim() === "");

const HISTORY = "## History";

/** The text of a rule's file: its record in one order, and what stands below it. */
function fileText(fields: Record<string, unknown>, below: string): string {
  // A field the reader does not know stays, so that the reader names it.
  const inOrder = [...RECORD_FIELDS, ...Object.keys(fields).filter((field) => !(RECORD_FIELDS as readonly string[]).includes(field))];
  const record = Object.fromEntries(inOrder.filter((field) => fields[field] !== undefined).map((field) => [field, fields[field]]));
  return `---\n${stringify(record, { lineWidth: 0 })}---\n\n${below.trim()}\n`;
}

function placeFor({ workspace, project }: Record<string, unknown>, places: BirthPlaces): { place: string; folder: string } | RuleFault {
  if (workspace === ENGINE_PLACE) return { field: "workspace", reason: "is the engine, whose rules come with the product: the owner turns one off with a saved change of the settings, and a rule of their own goes to a workspace" };
  try {
    const { locations } = writeTarget(places.instance, { ...(typeof workspace === "string" ? { workspace } : {}), ...(typeof project === "string" ? { project } : {}) });
    return { place: locations.workspace, folder: join(locations.memoryDir, RULES_FOLDER) };
  } catch (error) {
    return { field: "workspace", reason: `cannot be used: ${(error as Error).message}` };
  }
}

/** The rule a proposal makes, read back by the reader of records; every fault is named with its field. */
export function bornRule(data: unknown, places: BirthPlaces): BornRule {
  if (!isFields(data)) throw new BirthRefusal([{ field: "proposal", reason: "is not a JSON object with the fields of a rule" }]);
  const faults: RuleFault[] = OWN_FIELDS.filter((field) => data[field] !== undefined && typeof data[field] !== "string").map((field) => ({ field, reason: "is a value of the wrong kind: string expected" }));
  const given = Object.fromEntries(Object.entries(data).filter(([field]) => !(OWN_FIELDS as readonly string[]).includes(field)));
  const reason = typeof data.reason === "string" ? data.reason.trim() : "";
  const text = fileText(given, reason === "" ? "" : `${reason}\n\n${HISTORY}\n\n- ${String(data["given-on"])}: given by ${String(data["given-by"])}.`);
  const reading = readRule(text);
  if ("faults" in reading) faults.push(...reading.faults);
  const target = placeFor(data, places);
  if ("field" in target) faults.push(target);
  if (faults.length > 0 || "faults" in reading || "field" in target) throw new BirthRefusal(faults);

  const { rule } = reading;
  const whyNotStronger = sentenceOf(data, "why-not-stronger");
  checkLevel(rule, whyNotStronger);
  const file = relative(places.rootDir, join(target.folder, `${rule.name}.md`));
  const loaded = loadRules(places);
  const holder = [...loaded.rules.map((each) => each.source), ...loaded.faults].find((source) => source.file === file) ?? loaded.rules.find((each) => each.name === rule.name && each.source.place === target.place)?.source;
  if (holder !== undefined) throw new BirthRefusal([{ field: "name", reason: `"${rule.name}" is held by ${holder.file}: propose a change of that rule with changes: "${rule.name}", or take another name` }]);
  const alike = alikeTo(rule.rule, places, loaded.rules);
  checkBoundary(target.place, alike, places);
  const howItDiffers = sentenceOf(data, "how-it-differs");
  if (alike.length > 0 && howItDiffers === undefined) {
    const shown = alike.map(({ name, line, file: held, place }) => `${name === undefined ? "a core rule" : name} ("${line}", ${held}${place === ENGINE_PLACE ? ", of the product, which the owner can only turn off" : ""})`);
    throw new BirthRefusal([{ field: "rule", reason: `is much like what is kept already: ${shown.join("; ")}. Propose a change of that rule with changes: "<its name>" and the fields that change, or say in how-it-differs, in a sentence the person is shown, how this one differs` }]);
  }
  return { rule, place: target.place, file, text, alike, ...(whyNotStronger === undefined ? {} : { whyNotStronger }), ...(howItDiffers === undefined ? {} : { howItDiffers }) };
}

const sentenceOf = (data: Record<string, unknown>, field: (typeof OWN_FIELDS)[number]): string | undefined => (isBlank(data[field]) ? undefined : String(data[field]).trim());

function checkLevel(rule: Rule, whyNotStronger: string | undefined): void {
  const stronger = strongerLevel(rule.rule, rule.level);
  if (stronger === undefined || whyNotStronger !== undefined) return;
  throw new BirthRefusal([{ field: "level", reason: `is ${rule.level}, and the level ${stronger.could} looks possible: ${stronger.why}. Propose it so, or say in why-not-stronger, in a sentence the person is shown, why this rule cannot have it` }]);
}

/** The rules of every place, and the core rules a workspace still keeps, whose line is much like this one; the most alike first. */
export function alikeTo(line: string, places: RulesPlaces, rules: LoadedRule[]): AlikeRule[] {
  const kept: AlikeRule[] = rules.map((rule) => ({ name: rule.name, line: rule.rule, ...rule.source }));
  for (const { place, lines, sources } of sheetOf(places).places) {
    for (const [index, core] of lines.entries()) if (basename(sources[index] ?? "") === CORE_FILE && !core.startsWith("#")) kept.push({ line: core.replace(/^[-*]\s+/, ""), place, file: sources[index] });
  }
  const measured = kept.map((rule) => ({ rule, alike: likeness(line, rule.line) })).filter(({ alike }) => alike >= ALIKE_FROM);
  return measured.sort((first, second) => second.alike - first.alike).map(({ rule }) => rule);
}

/** A rule of a workspace that never leaves the machine is not copied, by its line, into one that may. */
function checkBoundary(place: string, alike: AlikeRule[], places: BirthPlaces): void {
  const boundaryOf = (name: string): string | undefined => places.instance.workspaces.find((workspace) => workspace.name === name)?.boundary;
  if (boundaryOf(place) !== "may-sync") return;
  const kept = alike.find((rule) => boundaryOf(rule.place) === "never-leaves");
  if (kept !== undefined) throw new BirthRefusal([{ field: "workspace", reason: `is ${place}, which may leave this machine, and the line is much like a rule of ${kept.place}, which never does (${kept.file}): no such rule is copied over` }]);
}

/** The rule a change names, among the workspaces' own. */
function ruleToChange(name: string, workspace: unknown, rules: LoadedRule[]): LoadedRule {
  const named = rules.filter((rule) => rule.name === name);
  const own = named.filter((rule) => rule.source.place !== ENGINE_PLACE && (workspace === undefined || rule.source.place === workspace));
  if (own.length === 1) return own[0];
  if (own.length > 1) throw new BirthRefusal([{ field: "workspace", reason: `is missing: ${name} is a rule of ${own.map((rule) => rule.source.place).join(" and ")}` }]);
  if (named.some((rule) => rule.source.place === ENGINE_PLACE)) {
    throw new BirthRefusal([{ field: "changes", reason: `names ${name}, a rule of the product, which is not changed here: the owner turns it off with a saved change of the settings (proposal-save, kind rules-settings, action off, rule ${name})` }]);
  }
  throw new BirthRefusal([{ field: "changes", reason: `names ${name}, and no workspace${typeof workspace === "string" ? ` named ${workspace}` : ""} holds a rule of that name` }]);
}

function loosenedBy(before: Rule, after: Rule): string[] {
  const more = after.letsThrough.filter((value) => !before.letsThrough.includes(value));
  return [
    ...(STRENGTH[after.level] < STRENGTH[before.level] ? [`the level goes down from ${before.level} to ${after.level}`] : []),
    ...(before.acts === "refuse" && after.acts === "ask" ? ["what was refused is asked"] : []),
    ...(after.for !== undefined && before.for === undefined ? ["it no longer reaches a subagent"] : []),
    ...(more.length > 0 ? [`it lets more through: ${more.join(", ")}`] : []),
  ];
}

/**
 * A change of a rule that is there: `changes` names it, and the proposal gives the fields that change,
 * null for one that goes, or `taken-away: true`. Who gives the change, when and why is a line of the
 * rule's history; the record keeps who gave the rule.
 */
export function changedRule(data: unknown, places: BirthPlaces): ChangedRule {
  if (!isFields(data) || typeof data.changes !== "string") throw new BirthRefusal([{ field: "changes", reason: "is missing: it names the rule that changes" }]);
  const { changes, "taken-away": isTakenAway, "given-by": givenBy, "given-on": givenOn, ...rest } = data;
  const missing = ([["reason", data.reason], ["given-by", givenBy], ["given-on", givenOn]] as const).filter(([, value]) => typeof value !== "string" || value.trim() === "");
  if (missing.length > 0) throw new BirthRefusal(missing.map(([field]) => ({ field, reason: "is missing: a change says who gives it, when and why" })));
  const reason = String(data.reason).trim();
  const { rules } = loadRules(places);
  const before = ruleToChange(changes, data.workspace, rules);
  const { place, file } = before.source;
  const was = readFileSync(join(places.rootDir, file), "utf-8");
  const given = Object.fromEntries(Object.entries(rest).filter(([field]) => !(OWN_FIELDS as readonly string[]).includes(field)));
  if (isTakenAway === true) {
    if (Object.keys(given).length > 0) throw new BirthRefusal([{ field: "taken-away", reason: `goes with no other change, and ${Object.keys(given).join(", ")} is given` }]);
    return { before, place, file, was, fields: [], loosens: ["the rule is taken away"], reason };
  }
  if (given.name !== undefined && given.name !== before.name) throw new BirthRefusal([{ field: "name", reason: "does not change: take the rule away and propose another" }]);

  const [, head, below] = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(was) ?? [];
  const old = parseYaml(head) as Record<string, unknown>;
  const left = given.level === undefined || given.level === old.level ? old : Object.fromEntries(Object.entries(old).filter(([field]) => !(LEVEL_FIELDS as readonly string[]).includes(field)));
  const now = Object.fromEntries(Object.entries({ ...left, ...given }).filter(([, value]) => value !== null));
  const fields = [...new Set([...Object.keys(old), ...Object.keys(now)])]
    .filter((field) => JSON.stringify(old[field]) !== JSON.stringify(now[field]))
    .map((field) => ({ field, ...(old[field] === undefined ? {} : { before: old[field] }), ...(now[field] === undefined ? {} : { after: now[field] }) }));
  if (fields.length === 0) throw new BirthRefusal([{ field: "changes", reason: `names ${changes}, and nothing given differs from what it says` }]);

  const history = `${below.includes(HISTORY) ? "" : `\n\n${HISTORY}\n`}\n- ${String(givenOn)}: ${fields.map(({ field }) => field).join(", ")} changed by ${String(givenBy)}: ${reason}`;
  const text = fileText(now, `${below.trim()}${history}`);
  const reading = readRule(text);
  if ("faults" in reading) throw new BirthRefusal(reading.faults);
  const after = reading.rule;
  const whyNotStronger = sentenceOf(data, "why-not-stronger");
  if (after.rule !== before.rule || after.level !== before.level) checkLevel(after, whyNotStronger);
  if (after.rule !== before.rule) checkBoundary(place, alikeTo(after.rule, places, rules.filter((rule) => rule !== before)), places);
  return { before, after, place, file, was, text, fields, loosens: loosenedBy(before, after), reason, ...(whyNotStronger === undefined ? {} : { whyNotStronger }) };
}
