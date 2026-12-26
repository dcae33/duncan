import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { checkCommandPaths, checkWritePath, throughLinks, type Act, type CheckAnswer } from "./checks.js";
import { readCommand } from "./command.js";
import { systemPaths } from "../utils/windows.js";
import { workspaceFolders } from "../workspaces/folders.js";

/**
 * What the owner of an install decides about its rules, in one file at the root: the rules that are
 * off, and the receivers a workspace marked never-leaves may hand text to. It holds for this install alone.
 * A file that cannot be read turns nothing off and allows nobody.
 */

export const RULES_SETTINGS_FILE = "rules-settings.yaml";

const FIELDS = { off: "off", allowed: "hand-over-allowed" } as const;

/** One receiver a workspace marked never-leaves may hand text to, in one folder: the names and folders of receivers stand in a file an agent may write. */
export interface Allowed {
  workspace: string;
  receiver: string;
  folder: string;
}

export interface RulesSettings {
  /** The rules that are off, by name; only names that fit a rule. */
  off: string[];
  /** Absent where nobody is allowed. */
  allowed?: Allowed[];
  /** What could not be taken, each said in a sentence. */
  faults: string[];
}

const NOTHING: Omit<RulesSettings, "faults"> = { off: [] };

const isAllowed = (entry: unknown): entry is Allowed =>
  typeof entry === "object" && entry !== null && Object.keys(entry).length === 3 && ["workspace", "receiver", "folder"].every((key) => typeof (entry as Record<string, unknown>)[key] === "string");

function listOf(data: Record<string, unknown>, field: string, faults: string[]): string[] | undefined {
  const value = data[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string" && entry.trim() !== "")) {
    faults.push(`${RULES_SETTINGS_FILE}: ${field} is not a list of names`);
    return undefined;
  }
  return value.map((entry) => entry.trim());
}

/** Read the owner's settings; with the names of the rules known, a name that fits none is reported and left out. */
export function readRulesSettings(rootDir: string, ruleNames?: string[]): RulesSettings {
  let text: string;
  try {
    text = readFileSync(join(rootDir, RULES_SETTINGS_FILE), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...NOTHING, faults: [] };
    return { ...NOTHING, faults: [`${RULES_SETTINGS_FILE} could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"}), so no rule is off`] };
  }
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (error) {
    return { ...NOTHING, faults: [`${RULES_SETTINGS_FILE} is not YAML (${(error as Error).message.split("\n")[0]}), so no rule is off`] };
  }
  if (data === null || data === undefined) return { ...NOTHING, faults: [] };
  if (typeof data !== "object" || Array.isArray(data)) return { ...NOTHING, faults: [`${RULES_SETTINGS_FILE} is not a set of fields, so no rule is off`] };
  const record = data as Record<string, unknown>;
  const faults: string[] = [];
  const known = new Set<string>(Object.values(FIELDS));
  for (const field of Object.keys(record)) if (!known.has(field)) faults.push(`${RULES_SETTINGS_FILE}: the field ${field} is not known`);
  const off = listOf(record, FIELDS.off, faults);
  const allowed = record[FIELDS.allowed] ?? [];
  if (!Array.isArray(allowed) || !allowed.every(isAllowed)) faults.push(`${RULES_SETTINGS_FILE}: ${FIELDS.allowed} is not a list of workspace, receiver and folder`);
  if (faults.length > 0 || off === undefined) return { ...NOTHING, faults: [...faults, `so ${RULES_SETTINGS_FILE} turns no rule off`] };

  const names = ruleNames === undefined ? undefined : new Set(ruleNames);
  const unknown = names === undefined ? [] : off.filter((name) => !names.has(name));
  return {
    off: [...new Set(off.filter((name) => !unknown.includes(name)))],
    ...((allowed as Allowed[]).length === 0 ? {} : { allowed: allowed as Allowed[] }),
    faults: unknown.map((name) => `${RULES_SETTINGS_FILE}: no rule is named ${name}, so nothing is turned off by it`),
  };
}

export const SETTINGS_REFUSAL =
  `${RULES_SETTINGS_FILE} holds what the owner decides about the rules on this install, and no agent writes it. ` +
  "Instead: tell the person what you would change and why; the command rules-set changes it, on their yes.";

export const MARK_REFUSAL = "Tell the person what you would change in workspace.yaml or instance.yaml and why; the person changes it.";

/** Whether an act writes the file that marks a mounted workspace, which would let an agent allow itself. */
export function writesWorkspaceMark(act: Act, rootDir: string, home: string = homedir(), platform?: NodeJS.Platform): CheckAnswer {
  const marks = workspaceFolders(rootDir).map(({ dir }) => join(dir, "workspace.yaml"));
  return writesAny(act, rootDir, marks, home, platform);
}

/** Whether an act writes the owner's settings. This is the code's own and no rule, so it cannot be turned off. */
export function writesRulesSettings(act: Act, rootDir: string, home: string = homedir(), platform?: NodeJS.Platform): CheckAnswer {
  return writesAny(act, rootDir, [join(rootDir, RULES_SETTINGS_FILE)], home, platform);
}

function writesAny(act: Act, rootDir: string, files: string[], home: string, platform?: NodeJS.Platform): CheckAnswer {
  const guarded = { patterns: throughLinks(rootDir, files), paths: systemPaths(platform) };
  if (act.kind === "write") return checkWritePath(act, guarded);
  if (act.kind !== "command") return { answer: "clear" };
  const answer = checkCommandPaths(readCommand(act.command, act.cwd, home, platform), act.cwd, guarded, home);
  return answer.answer === "cannot-judge" ? { answer: "clear" } : answer;
}
