import { existsSync, readdirSync } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_FOLDER } from "../config-root.js";
import { LARGEST_FILE, PATH_START, TEXT_FILE, type StaleMention, type StaleRecords } from "../instance-migration/stale-paths.js";
import { loadInstance } from "../workspaces/instance.js";
import { compareVersions, isVersion } from "./registry.js";
import { readEngineState } from "./state.js";

/**
 * Correcting the pointers the live files hold into an engine folder that is no longer in use: every
 * file of each mounted workspace and the operator's own agent files. The upgrade lists them and writes
 * none; this command shows them as a dry run and, applied, rewrites those whose target exists in the
 * engine folder in use. Records, files in a research folder and files with a date in their name among them, the root's own files and the engine folders
 * are never written. Config-free: the root and the domain arrive as arguments.
 */

export interface EnginePathsInput {
  rootDir: string;
  domain: string;
  /** Whether the engine sits in an engine folder of the root; where it is the root there is nothing to correct. */
  installed: boolean;
  /** Default true: show what would change and write nothing. */
  dryRun?: boolean;
  /** Files from the root that this run does not rewrite; each has to hold a mention. */
  leave?: readonly string[];
}

/** A mention with the line it stands on, so the person who gives the word sees what the line says. */
export interface ShownMention extends StaleMention {
  text: string;
}

export interface ShownFile {
  file: string;
  mentions: ShownMention[];
}

export interface LeftMention {
  file: string;
  line: number;
  mention: string;
  text: string;
  reason: string;
}

/** An engine folder that is not in use, with the live mentions that name it. */
export interface EngineFolderState {
  path: string;
  /** Live mentions that name the folder: before any correction in a dry run, after it in an applied run. Records are never counted. */
  mentions: number;
  /** The mentions of the folder that this command cannot correct (already in left, counted per folder). */
  left: number;
  /** No live file names the folder. */
  free: boolean;
}

export interface EnginePathsReport {
  status: "nothing" | "pending" | "applied";
  dryRun: boolean;
  message: string;
  /** The files with a mention that is, or in an applied run was, corrected. */
  files: ShownFile[];
  /** Mentions that stay: the path does not exist in the engine folder in use, the mention names the folder alone, or the person left the file. */
  left: LeftMention[];
  /** Mentions in record folders, counted and never rewritten. */
  records: StaleRecords[];
  /** For each engine folder of the root that is not in use, whether a live file still names it. */
  folders: EngineFolderState[];
}

const ENGINE_VERSION_MENTION = new RegExp(`${PATH_START}${ENGINE_FOLDER}/([\\w.+-]+)`, "g");

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The versions of the engine folders other than the one in use that the files name by a path. */
export async function versionsMentioned(files: readonly string[], inUse: string): Promise<Set<string>> {
  const versions = new Set<string>();
  for (const path of files) {
    if (!TEXT_FILE.test(path) || (await lstat(path)).size > LARGEST_FILE) continue;
    for (const match of (await readFile(path, "utf-8")).matchAll(ENGINE_VERSION_MENTION)) {
      const version = match[1].replace(/\.+$/, "");
      if (isVersion(version) && version !== inUse) versions.add(version);
    }
  }
  return versions;
}

/** One line with the mention replaced where it stands as a whole path, never inside a longer one. */
function replaceMention(line: string, mention: string, now: string): string {
  return line.replace(new RegExp(`${PATH_START}${escapeForPattern(mention)}(?![\\w@-]|/[\\w.@-]|\\.[\\w@-])`, "g"), now);
}

/** The longest text of a line shown with a mention. */
const MOST_TEXT = 200;

/** The line a mention stands on, cut to at most MOST_TEXT characters so that the mention is always inside the cut. */
export function lineAround(line: string, mention: string): string {
  if (line.length <= MOST_TEXT) return line;
  const at = Math.max(0, line.indexOf(mention));
  const start = Math.min(Math.max(0, at - Math.floor((MOST_TEXT - mention.length) / 2)), line.length - MOST_TEXT);
  return line.slice(start, start + MOST_TEXT);
}

const emptyReport = (dryRun: boolean, message: string): EnginePathsReport => ({ status: "nothing", dryRun, message, files: [], left: [], records: [], folders: [] });

/** The folders under the root's engine folder that are named like a version and are not the one in use. */
function foldersNotInUse(rootDir: string, inUse: string): string[] {
  const engine = join(rootDir, ENGINE_FOLDER);
  if (!existsSync(engine)) return [];
  return readdirSync(engine, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isVersion(entry.name) && entry.name !== inUse)
    .map((entry) => entry.name)
    .sort(compareVersions);
}

const namesFolder = (mention: string, folder: string): boolean => mention === folder || mention.startsWith(`${folder}/`);

function folderSentence(folders: readonly EngineFolderState[], dryRun: boolean): string {
  if (folders.length === 0) return "";
  const parts = folders.map((folder) =>
    folder.free ? `${folder.path} is named by no live file and is free` : `${folder.path} is ${dryRun ? "named" : "still named"} by ${folder.mentions} live mention${folder.mentions === 1 ? "" : "s"}, ${folder.left} of them left as they are`,
  );
  return ` ${parts.join("; ")}.`;
}

export async function correctEnginePaths(input: EnginePathsInput): Promise<EnginePathsReport> {
  const dryRun = input.dryRun ?? true;
  if (!input.installed) return emptyReport(dryRun, "The engine is the root of this tree, so no pointer names another engine folder. Nothing to correct.");

  // Loaded here: the reader reaches the configuration through the generators, which this command itself does not need.
  const { liveFiles, scanForMovedPaths } = await import("../workspaces/mount.js");
  const inUse = readEngineState(input.rootDir).version;
  const workspaces = loadInstance(input.rootDir, input.domain).workspaces;
  const files = liveFiles(input.rootDir, workspaces);
  const others = await versionsMentioned(files, inUse);
  const table = new Map([...others].map((version) => [`${ENGINE_FOLDER}/${version}`, `${ENGINE_FOLDER}/${inUse}`]));
  const scan = await scanForMovedPaths(input.rootDir, table, table.size === 0 ? [] : files, { dated: true });

  const leave = new Set(input.leave ?? []);
  const withMention = new Set(scan.files.map((live) => live.file));
  const unknown = [...leave].filter((file) => !withMention.has(file));
  if (unknown.length > 0) {
    throw new Error(`leave names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is no file" : "are no files"} with a mention of another engine folder. Nothing was written.`);
  }

  const corrected: ShownFile[] = [];
  const left: LeftMention[] = [];
  for (const live of scan.files) {
    const lines = (await readFile(join(input.rootDir, live.file), "utf-8")).split("\n");
    const rewritable: ShownMention[] = [];
    for (const mention of live.mentions) {
      const shown = { ...mention, text: lineAround(lines[mention.line - 1] ?? "", mention.mention) };
      // A bare folder name speaks about a version and points at nothing an agent opens.
      const reason = leave.has(live.file)
        ? "the person left it"
        : table.has(mention.mention.replace(/\/+$/, ""))
          ? "it names the engine folder and not a file in it"
          : existsSync(join(input.rootDir, mention.now))
            ? undefined
            : `${mention.now} does not exist in ${ENGINE_FOLDER}/${inUse}`;
      if (reason === undefined) rewritable.push(shown);
      else left.push({ file: live.file, line: mention.line, mention: mention.mention, text: shown.text, reason });
    }
    if (rewritable.length > 0) corrected.push({ file: live.file, mentions: rewritable });
  }

  if (!dryRun) {
    for (const live of corrected) {
      const path = join(input.rootDir, live.file);
      const lines = (await readFile(path, "utf-8")).split("\n");
      for (const mention of live.mentions) lines[mention.line - 1] = replaceMention(lines[mention.line - 1], mention.mention, mention.now);
      await writeFile(path, lines.join("\n"), "utf-8");
    }
  }

  const count = corrected.reduce((total, live) => total + live.mentions.length, 0);
  const folders = foldersNotInUse(input.rootDir, inUse).map((name): EngineFolderState => {
    const path = `${ENGINE_FOLDER}/${name}`;
    const named = (mentions: readonly { mention: string }[]) => mentions.filter((entry) => namesFolder(entry.mention, path)).length;
    const leftCount = named(left);
    const mentions = leftCount + (dryRun ? corrected.reduce((total, live) => total + named(live.mentions), 0) : 0);
    return { path, mentions, left: leftCount, free: mentions === 0 };
  });
  const base = { dryRun, files: corrected, left, records: scan.records, folders };
  const about = folderSentence(folders, dryRun);
  if (count === 0) return { ...base, status: "nothing", message: `No pointer can be corrected: no live file of the workspaces or agent file of your own names another engine folder with a target in ${ENGINE_FOLDER}/${inUse}.${about}` };
  if (dryRun) return { ...base, status: "pending", message: `Dry run: ${count} pointer${count === 1 ? "" : "s"} in ${corrected.length} file${corrected.length === 1 ? "" : "s"} would change to ${ENGINE_FOLDER}/${inUse}. Nothing was written.${about} Run again with dryRun false to apply, on the operator's word.` };
  return { ...base, status: "applied", message: `Corrected ${count} pointer${count === 1 ? "" : "s"} in ${corrected.length} file${corrected.length === 1 ? "" : "s"} to ${ENGINE_FOLDER}/${inUse}. No record, root file or engine file was changed.${about} No command removes an engine folder.` };
}
