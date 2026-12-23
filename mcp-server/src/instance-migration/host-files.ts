import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isSeq, parseDocument } from "yaml";
import { parseStanding } from "../night/schema.js";
import { HOST_SETTINGS_FILE, HOST_SETTINGS_TEMPLATE, entriesOf, ownEntries, renderHostSettings, type SettingsEntry } from "../self-improving/host-settings.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { findMovedMentions, type LivedRoot } from "../workspaces/moved-mentions.js";
import { LOCAL_SETTINGS_FILE } from "./inventory.js";

/**
 * The host settings and the night's standing jobs name the engine by paths an install does not have.
 * Each answer is the content to write, so a dry run can show it. Nothing here writes.
 */

export interface LeftEntry {
  entry: string;
  reason: string;
}

export interface HostSettingsCarry {
  /** The generated settings file of the new install, written by the generator's own rule. */
  generated: string;
  /** The local settings file as it will be: the old local file with the own entries joined in; absent when there is neither. */
  localText?: string;
  /** The own entries kept, the ones among them joined in, and those left by the operator with their reasons. */
  kept: string[];
  carried: string[];
  left: LeftEntry[];
  /** Own scalar settings whose value differs from the one the local file holds: the local file's value is kept. */
  conflicts: string[];
}

export const readIfPresent = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

function parseJson(text: string, file: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${file} is not valid JSON.`);
  }
}

/** Put one entry into a settings value: an item joins its list once, a leaf is set unless the file holds another value. Returns false for a conflict. */
function joinEntry(target: Record<string, unknown>, entry: SettingsEntry): boolean {
  let node = target;
  const folders = entry.path.slice(0, -1);
  for (const key of folders) {
    if (typeof node[key] !== "object" || node[key] === null || Array.isArray(node[key])) node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  const last = entry.path[entry.path.length - 1];
  if (entry.item) {
    const list = Array.isArray(node[last]) ? (node[last] as unknown[]) : (node[last] = []);
    if (!list.some((item) => isDeepStrictEqual(item, entry.value))) list.push(entry.value);
    return true;
  }
  if (last in node && !isDeepStrictEqual(node[last], entry.value)) return false;
  node[last] = entry.value;
  return true;
}

/**
 * The generated settings of the new install, and the own entries of the old settings file (those the
 * generator's comparison finds beyond the template) joined once each into the local settings file.
 */
export async function carryHostSettings(oldRoot: string, newRoot: string, engineDir: string, left: LeftEntry[] = []): Promise<HostSettingsCarry> {
  const generated = renderHostSettings(await readFile(join(engineDir, HOST_SETTINGS_TEMPLATE), "utf-8"), newRoot, engineDir);
  const oldText = await readIfPresent(join(oldRoot, HOST_SETTINGS_FILE));
  const own = oldText === undefined ? [] : ownEntries(oldText, generated);
  if (own === null) throw new Error(`${HOST_SETTINGS_FILE} is not valid JSON.`);
  const unknown = left.filter((item) => !own.some((entry) => entry.text === item.entry));
  if (unknown.length > 0) throw new Error(`Placements name settings entries that the old ${HOST_SETTINGS_FILE} does not hold as its own: ${unknown.map((item) => item.entry).join("; ")}`);

  const keep = own.filter((entry) => !left.some((item) => item.entry === entry.text));
  const localText = await readIfPresent(join(oldRoot, LOCAL_SETTINGS_FILE));
  const result: HostSettingsCarry = { generated, kept: keep.map((entry) => entry.text), carried: [], left, conflicts: [] };
  if (keep.length === 0) return { ...result, ...(localText === undefined ? {} : { localText }) };

  const local = localText === undefined ? {} : parseJson(localText, LOCAL_SETTINGS_FILE);
  const held = new Set(entriesOf(local).map((entry) => entry.text));
  for (const entry of keep) {
    if (!joinEntry(local, entry)) result.conflicts.push(entry.text);
    else if (!held.has(entry.text)) result.carried.push(entry.text);
  }
  return { ...result, localText: `${JSON.stringify(local, null, 2)}\n` };
}

/** A kept own settings entry whose text names a path the plan moves, or the lived-at root with keepName. */
export interface FlaggedEntry {
  entry: string;
  mention: string;
  /** The path that resolves now. */
  now: string;
}

export function flagSettingsEntries(kept: string[], moved: ReadonlyMap<string, string>, oldRoot: string, lived: LivedRoot): FlaggedEntry[] {
  return kept.flatMap((entry) => findMovedMentions(entry, moved, { rootPrefix: oldRoot, lived }).map(({ mention, now }) => ({ entry, mention, now })));
}

const ignoreLinesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));

/** The lines of the old ignore file that the install's ignore file does not hold, in the old file's order. */
export function ownIgnoreLines(oldText: string | undefined, installText: string): string[] {
  const held = new Set(ignoreLinesOf(installText));
  return [...new Set(ignoreLinesOf(oldText ?? ""))].filter((line) => !held.has(line));
}

export const OLD_IGNORE_FILE = ".gitignore";

export interface StandingJobsCarry {
  /** The whole standing jobs file as it will be. */
  text: string;
  /** Ids of the jobs whose command now starts the launcher. */
  rewritten: string[];
  /** Jobs left out of the file, with the reason. */
  leftOut: { id: string; reason: string }[];
}

const ENGINE_COMMAND = /(?:^|\/)(?:mcp-server\/)?dist\/cli\.js$/;
const SUITE = /^(?:npm (?:run )?test|npx jest|jest)(?:\s|$)/;

const startsSuite = (argv: unknown): boolean => Array.isArray(argv) && SUITE.test(argv.map(String).join(" "));

/** A job runs the engine's own tests when its argv does, or when a JSON argument names a command that does (heavy-run). */
function runsSuite(argv: string[]): boolean {
  if (startsSuite(argv)) return true;
  return argv.some((argument) => {
    try {
      return startsSuite((JSON.parse(argument) as { command?: unknown }).command);
    } catch {
      return false;
    }
  });
}

/** The launcher as a job at the given working directory (relative to the root) reaches it. */
function launcherFrom(cwd: string): string {
  const up = posix.relative(posix.normalize(cwd), ".");
  return up === "" ? `./${LAUNCHER_FILE}` : `${up}/${LAUNCHER_FILE}`;
}

export const SUITE_REASON = "it runs the engine's own test suite, which an install does not have";

/** The standing jobs with every command that starts the engine's command by its old path rewritten to the launcher; comments are kept. */
export function carryStandingJobs(oldText: string): StandingJobsCarry {
  const document = parseDocument(oldText);
  const jobs = document.get("jobs");
  const result: StandingJobsCarry = { text: oldText, rewritten: [], leftOut: [] };
  if (!isSeq(jobs)) return result;
  jobs.items = jobs.items.filter((job, index) => {
    if (!isMap(job)) return true;
    const command = job.get("command");
    if (!isSeq(command)) return true;
    const argv = command.toJSON() as string[];
    const id = String(job.get("id"));
    if (runsSuite(argv)) {
      result.leftOut.push({ id, reason: SUITE_REASON });
      // The comment above the first job is held by the list, not by the job, so it has to go with it.
      if (index === 0) jobs.commentBefore = undefined;
      return false;
    }
    if (argv[0] === "node" && ENGINE_COMMAND.test(String(argv[1]))) {
      command.items.splice(0, 2, document.createNode(launcherFrom(String(job.get("cwd") ?? "."))));
      result.rewritten.push(id);
    }
    return true;
  });
  if (result.rewritten.length === 0 && result.leftOut.length === 0) return result;
  result.text = document.toString({ flowCollectionPadding: false, lineWidth: 0 });
  const parsed = parseStanding(result.text);
  if (parsed.item === undefined) throw new Error(`The carried standing jobs do not parse: ${parsed.problems.join("; ")}`);
  return result;
}
