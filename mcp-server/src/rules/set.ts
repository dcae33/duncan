import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isSeq, parseDocument, type Document } from "yaml";
import { loadRules, type RulesPlaces } from "./load.js";
import type { AllowanceChange } from "../hand-over/allowed.js";
import { readRulesSettings, RULES_SETTINGS_FILE, type RulesSettings } from "./settings.js";
import { SHEET_FILE, writeSheet } from "./sheet.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The command rules-set: one change of the owner's settings, a rule off or on again. It says the
 * setting before and after and writes it, keeping every other line of a file a person wrote. What holds the rules themselves is no
 * rule and cannot be turned off here.
 */

export const SET_ACTIONS = ["off", "on"] as const;
export type SetAction = (typeof SET_ACTIONS)[number];

export interface SetInput {
  action: SetAction;
  rule: string;
}

export class RulesSetRefusal extends Error {}

/** What cannot be turned off by this command, with the reason the refusal gives. */
const NEVER_OFF: Record<string, string> = {
  "rules-settings": `the guard of ${RULES_SETTINGS_FILE} is in the code and is no rule: no agent writes the file, whatever is off`,
  sandbox: "the sandbox is no rule: every session Duncan starts runs in it, and it cannot be turned off here",
  "session-sandbox": "the sandbox is no rule: every session Duncan starts runs in it, and it cannot be turned off here",
  secrets: "the protection of secrets is no rule: its hook and the settings' denials keep secrets out of reach and cannot be turned off here",
  "secrets-guard": "the protection of secrets is no rule: its hook and the settings' denials keep secrets out of reach and cannot be turned off here",
};

const FIELD = "off";
const ALLOWED_FIELD = "hand-over-allowed";
const SETTING = "the rules that are off";

export interface SetAnswer {
  setting: string;
  before: string[];
  after: string[];
  changed: boolean;
  file: string;
  said: string;
}

/** Check an input from the command line, naming each field that is wrong. */
export function parseSetInput(data: unknown): SetInput {
  const input = (data ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(input).filter((key) => !["action", "rule"].includes(key));
  if (unknown.length > 0) throw new RulesSetRefusal(`Invalid rules-set input: unknown field ${unknown.join(", ")} (allowed: action, rule)`);
  if (typeof input.action !== "string" || !(SET_ACTIONS as readonly string[]).includes(input.action)) throw new RulesSetRefusal(`Invalid rules-set input: action must be one of ${SET_ACTIONS.join(", ")}`);
  const action = input.action as SetAction;
  if (typeof input.rule !== "string" || input.rule.trim() === "") throw new RulesSetRefusal(`Invalid rules-set input: ${action} needs rule`);
  return { action, rule: input.rule.trim() };
}

/** The list a field holds as written, so that a change is shown as the person reads it. */
function listOfDocument(document: Document, field: string): string[] {
  const value = document.get(field);
  return isSeq(value) ? value.items.map((item) => String((item as { value?: unknown }).value ?? item)) : [];
}

export interface SetOptions {
  /** False to say what the change would be and write nothing, as the question before it does. */
  write?: boolean;
  /** The names of the rules, when the caller has them loaded already. */
  ruleNames?: string[];
}

export function rulesSet(input: SetInput, places: RulesPlaces, options: SetOptions = {}): SetAnswer {
  const path = join(places.rootDir, RULES_SETTINGS_FILE);
  const text = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const document = parseDocument(text);
  if (document.errors.length > 0) throw new RulesSetRefusal(`${RULES_SETTINGS_FILE} is not YAML (${document.errors[0].message.split("\n")[0]}); mend it by hand first, since a change here would lose what it holds. Nothing was written.`);
  const settings: RulesSettings = readRulesSettings(places.rootDir);
  if (settings.faults.length > 0) throw new RulesSetRefusal(`${RULES_SETTINGS_FILE} cannot be read: ${settings.faults.join("; ")}. Mend it by hand first. Nothing was written.`);

  const before = listOfDocument(document, FIELD);
  const name = input.rule;
  if (NEVER_OFF[name] !== undefined) throw new RulesSetRefusal(`${name} cannot be turned ${input.action}: ${NEVER_OFF[name]}. Nothing was written.`);
  const names = new Set(options.ruleNames ?? loadRules(places).rules.map((rule) => rule.name));
  if (input.action === "off" && !names.has(name)) throw new RulesSetRefusal(`No rule is named ${name}; rules-status lists the rules. Nothing was written.`);

  const adds = input.action === "off";
  const present = before.includes(name);
  let after = before;
  if (adds && !present) after = [...before, name];
  if (!adds && present) after = before.filter((written) => written !== name);
  const changed = after.length !== before.length;
  let sheetFault: string | undefined;
  if (changed && options.write !== false) {
    const existing = document.get(FIELD);
    if (adds && isSeq(existing)) existing.add(document.createNode(name));
    else if (!adds && isSeq(existing)) existing.items = existing.items.filter((item) => String((item as { value?: unknown }).value ?? item) !== name);
    else document.set(FIELD, document.createNode(after));
    writePlain(path, document.toString());
    sheetFault = remakeSheet(places);
  }
  const shown = (list: string[]): string => (list.length === 0 ? "none" : list.join(", "));
  return {
    setting: SETTING,
    before,
    after,
    changed,
    file: path,
    said: changed ? `${SETTING}: before ${shown(before)}; after ${shown(after)}.${sheetFault === undefined ? "" : ` ${sheetFault}`}` : `${SETTING} stay as they were: ${shown(before)}. Nothing was written.`,
  };
}

/** A rule off or on again changes the sheet of the rules always present; a fault to write it is said and undoes nothing. */
function remakeSheet(places: RulesPlaces): string | undefined {
  try {
    writeSheet(places);
    return undefined;
  } catch (error) {
    return `${SHEET_FILE} could not be made again (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); the next start of a session makes it.`;
  }
}

/** Write or take away the entries that allow one receiver for one workspace, keeping every other line of the file. */
export function changeAllowance({ action, workspace, receiver, folders }: AllowanceChange, rootDir: string): { said: string; file: string } {
  const path = join(rootDir, RULES_SETTINGS_FILE);
  const document = parseDocument(existsSync(path) ? readFileSync(path, "utf-8") : "");
  const settings = readRulesSettings(rootDir);
  if (document.errors.length > 0 || settings.faults.length > 0) throw new RulesSetRefusal(`${RULES_SETTINGS_FILE} cannot be read: mend it by hand first. Nothing was written.`);
  const others = (settings.allowed ?? []).filter((entry) => entry.workspace !== workspace || entry.receiver !== receiver);
  const after = action === "allow" ? [...others, ...folders.map((folder) => ({ workspace, receiver, folder }))] : others;
  if (after.length === 0) document.delete(ALLOWED_FIELD);
  else document.set(ALLOWED_FIELD, document.createNode(after));
  writePlain(path, document.toString());
  return { said: action === "allow" ? `${receiver} is allowed for the workspace ${workspace}.` : `${receiver} is no longer allowed for the workspace ${workspace}.`, file: path };
}
