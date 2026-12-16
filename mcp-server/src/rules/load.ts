import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { momentOfTriggers, readRule, type Moment, type Rule, type RuleFault } from "./record.js";

/**
 * The rules in force on a root: the engine's first, then each mounted workspace's in the instance's
 * order. A hook reads them on every step, so this reads only the instance's list of workspaces and the
 * rules folders, and one file it cannot take is named beside the rules and never silences another.
 */

export const RULES_FOLDER = "rules";
/** The place of the rules the product ships. */
export const ENGINE_PLACE = "engine";
const LEGACY_PLACE = "main";

export interface RuleSource {
  /** "engine", or the workspace's name. */
  place: string;
  /** The file, from the root. */
  file: string;
}

export interface LoadedRule extends Rule {
  source: RuleSource;
}

export interface RuleFileFault extends RuleSource {
  faults: RuleFault[];
}

export interface LoadedRules {
  rules: LoadedRule[];
  faults: RuleFileFault[];
}

export interface RulesPlaces {
  rootDir: string;
  /** The engine folder: the root itself in a single-root layout, engine/{version} in an install. */
  engineDir: string;
  domain?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Each mounted workspace's folder, from the instance's list; with no instance file, the legacy root's personal folder. */
export function workspaceFolders(rootDir: string): { place: string; dir: string; legacy: boolean }[] {
  let text: string;
  try {
    text = readFileSync(join(rootDir, "instance.yaml"), "utf-8");
  } catch {
    return [{ place: LEGACY_PLACE, dir: join(rootDir, "assistant"), legacy: true }];
  }
  let rows: unknown;
  try {
    rows = record(parseYaml(text))?.workspaces;
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const name = record(row)?.name;
    const path = record(row)?.path;
    if (typeof name !== "string" || typeof path !== "string" || path.startsWith("/") || path.split("/").includes("..")) return [];
    return [{ place: name, dir: join(rootDir, path), legacy: false }];
  });
}

/** The rules folder of each mounted workspace, or of the legacy root's memory. */
export function workspaceRulesFolders(rootDir: string): { place: string; folder: string }[] {
  return workspaceFolders(rootDir).map(({ place, dir }) => ({ place, folder: join(dir, "memory", RULES_FOLDER) }));
}

export function engineRulesFolder(places: RulesPlaces): string {
  return join(places.engineDir, "domains", places.domain ?? "it", RULES_FOLDER);
}

function readPlace(rootDir: string, place: string, folder: string, loaded: LoadedRules): void {
  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return;
  }
  const byName = new Map<string, string>();
  for (const name of names) {
    const file = relative(rootDir, join(folder, name));
    let text: string;
    try {
      text = readFileSync(join(folder, name), "utf-8");
    } catch (error) {
      loaded.faults.push({ place, file, faults: [{ field: "file", reason: `cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})` }] });
      continue;
    }
    const reading = readRule(text);
    if ("faults" in reading) {
      loaded.faults.push({ place, file, faults: reading.faults });
      continue;
    }
    const earlier = byName.get(reading.rule.name);
    if (earlier !== undefined) {
      loaded.faults.push({ place, file, faults: [{ field: "name", reason: `"${reading.rule.name}" is held by ${earlier} too: a name is one rule's in one place` }] });
      continue;
    }
    byName.set(reading.rule.name, file);
    loaded.rules.push({ ...reading.rule, source: { place, file } });
  }
}

export function loadRules(places: RulesPlaces): LoadedRules {
  const loaded: LoadedRules = { rules: [], faults: [] };
  readPlace(places.rootDir, ENGINE_PLACE, engineRulesFolder(places), loaded);
  for (const { place, folder } of workspaceRulesFolders(places.rootDir)) readPlace(places.rootDir, place, folder, loaded);
  return loaded;
}

/** A memory file of today that carries a trigger, read as a moment until it is moved to a rule's record. */
export interface MemoryMoment {
  place: string;
  /** The memory file, from the root. */
  file: string;
  rule: string;
  when: Moment;
}

const NOT_MEMORIES = new Set(["MEMORY.md", "CORE.md"]);

/** The memory files of each mounted workspace that say a rule and when it applies; one that cannot be read is none. */
export function loadMemoryMoments(rootDir: string): MemoryMoment[] {
  const found: MemoryMoment[] = [];
  for (const { place, dir } of workspaceFolders(rootDir)) {
    const folder = join(dir, "memory");
    let names: string[];
    try {
      names = readdirSync(folder).filter((name) => name.endsWith(".md") && !NOT_MEMORIES.has(name)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(folder, name), "utf-8"));
        const metadata = record(record(head === null ? null : parseYaml(head[1]))?.metadata);
        const rule = metadata?.rule;
        const when = momentOfTriggers(metadata?.triggers);
        if (typeof rule === "string" && rule.trim() !== "" && when !== null) found.push({ place, file: relative(rootDir, join(folder, name)), rule: rule.trim(), when });
      } catch {
        // A memory that cannot be read says no rule.
      }
    }
  }
  return found;
}
