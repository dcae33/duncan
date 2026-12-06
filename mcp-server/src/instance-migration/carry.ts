import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadManifest } from "../product/manifest.js";
import { sectionNames, splitSections } from "../product/export.js";
import { CONVENTIONS_FILE } from "../self-improving/paths.js";
import { SETTINGS_FILE } from "../workspaces/settings.js";

/**
 * The two files of the old root that hold both the engine's content and the instance's: only the
 * instance's part moves. Each answer is the content to write, so a dry run can show it. Nothing
 * here writes.
 */

const CONFIG_TEMPLATE = "mcp-server/templates/product/config.json";
const OLD_SETTINGS_FILE = "mcp-server/config.json";
/** The key that names the root: an install finds its root from where it sits, so it is never carried. */
const ROOT_KEY = "rootDir";

export interface ConventionsCarry {
  /** The conventions file of the default workspace, relative to the new root. */
  path: string;
  /** Headings of the sections appended, skipped because the same text was already there, and in conflict. */
  added: string[];
  skipped: string[];
  conflicts: string[];
  /** The whole new content of the file; absent when nothing is appended. */
  text?: string;
}

export interface SettingsCarry {
  path: string;
  /** The keys whose value differs from the template's. */
  keys: string[];
  /** The whole content of config.json; absent when no key differs. */
  text?: string;
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const normalized = (text: string): string => text.replace(/\r\n/g, "\n").trim();

/**
 * The learned sections of the old conventions file, every section the manifest lists for removal at
 * export, appended once to the default workspace's conventions file as the old root holds it.
 */
export async function carryConventions(oldRoot: string, conventionsFile: string): Promise<ConventionsCarry> {
  const result: ConventionsCarry = { path: conventionsFile, added: [], skipped: [], conflicts: [] };
  const manifest = await loadManifest(oldRoot);
  const entry = manifest.neutralized.find((candidate) => candidate.path === CONVENTIONS_FILE);
  const old = await readIfPresent(join(oldRoot, CONVENTIONS_FILE));
  if (entry === undefined || old === undefined) return result;

  const existing = (await readIfPresent(join(oldRoot, conventionsFile))) ?? "";
  const appended: string[] = [];
  for (const section of splitSections(old, sectionNames(entry)).sections) {
    const held = splitSections(existing, [section.heading]).sections.find((candidate) => candidate.heading === section.heading);
    if (held === undefined) {
      result.added.push(section.heading);
      appended.push(section.text.trimEnd());
    } else if (normalized(held.text) === normalized(section.text)) result.skipped.push(section.heading);
    else result.conflicts.push(section.heading);
  }
  if (appended.length > 0) result.text = `${[existing.trimEnd(), ...appended].filter((part) => part !== "").join("\n\n")}\n`;
  return result;
}

/** The keys of the old settings file that differ from the shipped template, as the install's config.json. */
export async function carrySettings(oldRoot: string, engineDir: string): Promise<SettingsCarry> {
  const result: SettingsCarry = { path: SETTINGS_FILE, keys: [] };
  const oldText = await readIfPresent(join(oldRoot, OLD_SETTINGS_FILE));
  if (oldText === undefined) return result;
  const parse = (text: string, file: string): Record<string, unknown> => {
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`${file} is not valid JSON.`);
    }
  };
  const template = parse(await readFile(join(engineDir, CONFIG_TEMPLATE), "utf-8"), CONFIG_TEMPLATE);
  const old = parse(oldText, OLD_SETTINGS_FILE);
  const differing = Object.entries(old).filter(([key, value]) => key !== ROOT_KEY && !isDeepStrictEqual(value, template[key]));
  if (differing.length === 0) return result;
  const { [ROOT_KEY]: _root, ...shipped } = template;
  result.keys = differing.map(([key]) => key);
  result.text = `${JSON.stringify({ ...shipped, ...Object.fromEntries(differing) }, null, 2)}\n`;
  return result;
}
