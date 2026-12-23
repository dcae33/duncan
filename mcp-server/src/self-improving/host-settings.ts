import { dirname, join } from "node:path";
import { loadSettings } from "../config-root.js";
import { SANDBOX_SETTING_DENIALS } from "../secrets/vendor-files.js";
import { ensureDir, fileExists, readMarkdown, writeMarkdown } from "../utils/files.js";
import { secretDenials } from "../secrets/list.js";
import { HOST_SETTINGS_FILE } from "./host-folders.js";
import { enginePathFromRoot } from "./paths.js";

/**
 * The host's settings file (.claude/settings.json for Claude Code), generated from the engine's
 * template with every hook command and the status line pointing at the hook scripts in the engine
 * folder. What an install adds of its own belongs in the host's local settings file, which the host
 * merges itself and which is never read or written here.
 */

/** The template, relative to the engine folder. */
export const HOST_SETTINGS_TEMPLATE = "mcp-server/templates/product/settings.json";

export { HOST_SETTINGS_FILE };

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
  /** Shipped entries the install's settings file lists under withoutShipped, which the generated file leaves out. */
  leftOut?: string[];
  /** Of those, the denials: kept off the file, and so named in the answers. */
  denialsLeftOut?: string[];
  /** Entries under withoutShipped that the engine does not ship. */
  notShipped?: string[];
  /** Set when withoutShipped is not a list of entries, so that nothing was left out. */
  withoutShippedProblem?: string;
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
// The host never matched a file rule in its Write form and warned of each at every start; the Edit form beside it stays.
const RETIRED_WRITE_DENIALS = ["spending-limit.yaml", "assistant/models/**", "assistant/reviews/**", "assistant/host/**"].map((file) => `Write(**/${file})`);
const RETIRED_ENTRIES = new Set([
  'permissions.allow: "Bash(curl:*)"',
  'permissions.allow: "Bash(wget:*)"',
  ...[...SANDBOX_SETTING_DENIALS, ...RETIRED_WRITE_DENIALS].map((rule) => `permissions.deny: ${JSON.stringify(rule)}`),
]);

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

/** The settings without the entries named, each as the reports print it. */
function withoutEntries(settings: Json, without: ReadonlySet<string>): Json {
  if (without.size === 0) return settings;
  const drop = (value: unknown, path: string[]): unknown => {
    const entryText = (child: unknown): string => `${path.join(".")}: ${JSON.stringify(child)}`;
    if (Array.isArray(value)) return value.filter((item) => !without.has(entryText(item)));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key, child]) => Array.isArray(child) || (typeof child === "object" && child !== null) || !without.has(`${[...path, key].join(".")}: ${JSON.stringify(child)}`))
          .map(([key, child]) => [key, drop(child, [...path, key])]),
      );
    }
    return value;
  };
  return drop(settings, []) as Json;
}

/** The template's text for an install: the template with each hook path read from the engine folder, less the entries the install leaves out. */
export function renderHostSettings(templateText: string, rootDir: string, engineDir: string, without: ReadonlySet<string> = new Set()): string {
  return `${JSON.stringify(withoutEntries(withSecretDenials(pointIntoEngine(JSON.parse(templateText), rootDir, engineDir), rootDir), without), null, 2)}\n`;
}

/** The denials of the list of secrets files, with the install's credential file by its real path, added to the template's own. */
function withSecretDenials(settings: Json, rootDir: string): Json {
  const permissions = (settings.permissions ?? {}) as { deny?: string[] };
  return { ...settings, permissions: { ...permissions, deny: [...new Set([...(permissions.deny ?? []), ...secretDenials(rootDir)])] } };
}

export const WITHOUT_SHIPPED_KEY = "withoutShipped";

/** The entries the install's settings file lists as shipped ones it does not want; a list that is not one of entries leaves out nothing. */
export function readWithoutShipped(rootDir: string): { entries: string[]; problem?: string } {
  const listed = loadSettings(rootDir)[WITHOUT_SHIPPED_KEY];
  if (listed === undefined) return { entries: [] };
  if (!Array.isArray(listed) || listed.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    return { entries: [], problem: `${WITHOUT_SHIPPED_KEY} in config.json must be a list of entries as the generator prints them, such as permissions.allow: "Bash(ls:*)"; nothing was left out` };
  }
  return { entries: [...new Set(listed as string[])] };
}

/** What the list leaves out of this template's settings, and what it names that is not shipped. */
function applyWithoutShipped(rendered: string, rootDir: string): { without: Set<string>; notes: Pick<HostSettingsResult, "leftOut" | "denialsLeftOut" | "notShipped" | "withoutShippedProblem"> } {
  const { entries, problem } = readWithoutShipped(rootDir);
  const shipped = entriesOf(JSON.parse(rendered));
  const left = shipped.filter((entry) => entries.includes(entry.text));
  const notShipped = entries.filter((text) => !left.some((entry) => entry.text === text));
  const denials = left.filter((entry) => entry.path.join(".") === "permissions.deny").map((entry) => entry.text);
  return {
    without: new Set(left.map((entry) => entry.text)),
    notes: {
      ...(left.length > 0 ? { leftOut: left.map((entry) => entry.text) } : {}),
      ...(denials.length > 0 ? { denialsLeftOut: denials } : {}),
      ...(notShipped.length > 0 ? { notShipped } : {}),
      ...(problem === undefined ? {} : { withoutShippedProblem: problem }),
    },
  };
}

/** The plain lines for what the list did, for the answers of the generator and of the upgrade. */
export function settingsNotes(result: HostSettingsResult): string[] {
  return [
    ...(result.denialsLeftOut ?? []).map((entry) => `${entry} is left out of ${HOST_SETTINGS_FILE}, as withoutShipped in config.json says: Duncan ships that denial and it stays off until it is taken from the list.`),
    ...(result.notShipped ?? []).map((entry) => `withoutShipped in config.json names ${entry}, which Duncan does not ship: nothing was left out for it.`),
    ...(result.withoutShippedProblem === undefined ? [] : [result.withoutShippedProblem]),
  ];
}

/** The entries of an existing settings file that the generated text does not hold; null when the file is not valid JSON. Entries the install leaves out are not its own. */
export function ownEntries(existing: string, generated: string, leftOut: ReadonlySet<string> = new Set()): SettingsEntry[] | null {
  let existingEntries: SettingsEntry[];
  try {
    existingEntries = entriesOf(JSON.parse(existing));
  } catch {
    return null;
  }
  const template = new Set(entriesOf(JSON.parse(generated)).map((entry) => entry.text));
  return existingEntries.filter((entry) => !template.has(entry.text) && !isGeneratedHook(entry.text) && !RETIRED_ENTRIES.has(entry.text) && !leftOut.has(entry.text));
}

/** With dryRun the same comparison is made and the answer says what a real run would write, and nothing is written. */
export async function generateHostSettings(rootDir: string, engineDir: string = rootDir, options: { dryRun?: boolean } = {}): Promise<HostSettingsResult> {
  const file = join(rootDir, HOST_SETTINGS_FILE);
  const templatePath = join(engineDir, HOST_SETTINGS_TEMPLATE);
  if (!(await fileExists(templatePath))) return { file, written: false, skipped: `the engine ships no ${HOST_SETTINGS_TEMPLATE}` };

  const template = await readMarkdown(templatePath);
  const { without, notes } = applyWithoutShipped(renderHostSettings(template, rootDir, engineDir), rootDir);
  const generated = renderHostSettings(template, rootDir, engineDir, without);
  if (await fileExists(file)) {
    const existing = await readMarkdown(file);
    if (existing === generated) return { file, written: false, ...notes };
    const own = ownEntries(existing, generated, without);
    if (own === null) return { file, written: false, waitingForMigration: ["the file is not valid JSON"], ...notes };
    if (own.length > 0) return { file, written: false, waitingForMigration: own.map((entry) => entry.text), ...notes };
  }
  if (options.dryRun === true) return { file, written: false, wouldWrite: true, ...notes };
  await ensureDir(dirname(file));
  await writeMarkdown(file, generated);
  return { file, written: true, ...notes };
}
