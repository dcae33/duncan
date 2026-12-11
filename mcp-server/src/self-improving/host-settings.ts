import { dirname, join } from "node:path";
import { ensureDir, fileExists, readMarkdown, writeMarkdown } from "../utils/files.js";
import { enginePathFromRoot } from "./paths.js";

/**
 * The host's settings file (.claude/settings.json for Claude Code), generated from the engine's
 * template with every hook command and the status line pointing at the hook scripts in the engine
 * folder. What an install adds of its own belongs in the host's local settings file, which the host
 * merges itself and which is never read or written here.
 */

/** The template, relative to the engine folder. */
export const HOST_SETTINGS_TEMPLATE = "mcp-server/templates/product/settings.json";

/** The generated file, relative to the root. */
export const HOST_SETTINGS_FILE = ".claude/settings.json";

const HOOKS_FOLDER = ".claude/hooks/";

export interface HostSettingsResult {
  file: string;
  written: boolean;
  /** Entries the existing file holds that the template does not, so it was left as it is; they wait for the migration. */
  waitingForMigration?: string[];
  /** Only when asked without writing: the file would be generated or rewritten by a real run. */
  wouldWrite?: true;
  /** Why nothing was generated, when the engine ships no template. */
  skipped?: string;
}

type Json = Record<string, unknown>;

/** The template with each hook command's script path read from the engine folder. */
function pointIntoEngine(settings: Json, rootDir: string, engineDir: string): Json {
  const engineHooks = enginePathFromRoot(rootDir, engineDir, HOOKS_FOLDER);
  return JSON.parse(JSON.stringify(settings), (key, value) =>
    key === "command" && typeof value === "string" ? value.replaceAll(`/${HOOKS_FOLDER}`, `/${engineHooks}`) : value,
  );
}

// A hook group naming a script of the hooks folder is the template's, whichever engine folder it points into.
const isGeneratedHook = (entry: string): boolean => entry.includes(HOOKS_FOLDER);

// Entries an earlier release shipped and this one does not: the file of an install still holds them, and they are the engine's, not the person's.
const RETIRED_ENTRIES = new Set(['permissions.allow: "Bash(curl:*)"', 'permissions.allow: "Bash(wget:*)"']);

export interface SettingsEntry {
  /** One line: the dotted path and the JSON of the value, as the reports print it and a placement names it. */
  text: string;
  path: string[];
  value: unknown;
  /** True for an item of a list, which is added to the list; false for a leaf value. */
  item: boolean;
}

/** One entry per leaf of a settings file and per item of a list, a hook group being one item. */
export function entriesOf(value: unknown, path: string[] = []): SettingsEntry[] {
  const text = (child: unknown): string => `${path.join(".")}: ${JSON.stringify(child)}`;
  if (Array.isArray(value)) return value.map((item) => ({ text: text(item), path, value: item, item: true }));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([key, child]) => entriesOf(child, [...path, key]));
  return [{ text: text(value), path, value, item: false }];
}

/** The template's text for an install: the template with each hook path read from the engine folder. */
export function renderHostSettings(templateText: string, rootDir: string, engineDir: string): string {
  return `${JSON.stringify(pointIntoEngine(JSON.parse(templateText), rootDir, engineDir), null, 2)}\n`;
}

/** The entries of an existing settings file that the generated text does not hold; null when the file is not valid JSON. */
export function ownEntries(existing: string, generated: string): SettingsEntry[] | null {
  let existingEntries: SettingsEntry[];
  try {
    existingEntries = entriesOf(JSON.parse(existing));
  } catch {
    return null;
  }
  const template = new Set(entriesOf(JSON.parse(generated)).map((entry) => entry.text));
  return existingEntries.filter((entry) => !template.has(entry.text) && !isGeneratedHook(entry.text) && !RETIRED_ENTRIES.has(entry.text));
}

/** With dryRun the same comparison is made and the answer says what a real run would write, and nothing is written. */
export async function generateHostSettings(rootDir: string, engineDir: string = rootDir, options: { dryRun?: boolean } = {}): Promise<HostSettingsResult> {
  const file = join(rootDir, HOST_SETTINGS_FILE);
  const templatePath = join(engineDir, HOST_SETTINGS_TEMPLATE);
  if (!(await fileExists(templatePath))) return { file, written: false, skipped: `the engine ships no ${HOST_SETTINGS_TEMPLATE}` };

  const generated = renderHostSettings(await readMarkdown(templatePath), rootDir, engineDir);
  if (await fileExists(file)) {
    const existing = await readMarkdown(file);
    if (existing === generated) return { file, written: false };
    const own = ownEntries(existing, generated);
    if (own === null) return { file, written: false, waitingForMigration: ["the file is not valid JSON"] };
    if (own.length > 0) return { file, written: false, waitingForMigration: own.map((entry) => entry.text) };
  }
  if (options.dryRun === true) return { file, written: false, wouldWrite: true };
  await ensureDir(dirname(file));
  await writeMarkdown(file, generated);
  return { file, written: true };
}
