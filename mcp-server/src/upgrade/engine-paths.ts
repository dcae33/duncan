import { existsSync } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_FOLDER } from "../config-root.js";
import { LARGEST_FILE, TEXT_FILE, type StaleMention, type StaleRecords } from "../instance-migration/stale-paths.js";
import { loadInstance } from "../workspaces/instance.js";
import type { LiveMentions } from "../workspaces/mount.js";
import { isVersion } from "./registry.js";
import { readEngineState } from "./state.js";

/**
 * Correcting the pointers a workspace's memory holds into an engine folder that is no longer in use.
 * The upgrade lists them and writes none; this command shows them as a dry run and, applied, rewrites
 * those whose target exists in the engine folder in use. Records, the root's files and the engine
 * folders are never written. Config-free: the root and the domain arrive as arguments.
 */

export interface EnginePathsInput {
  rootDir: string;
  domain: string;
  /** Whether the engine sits in an engine folder of the root; where it is the root there is nothing to correct. */
  installed: boolean;
  /** Default true: show what would change and write nothing. */
  dryRun?: boolean;
}

export interface LeftMention {
  file: string;
  line: number;
  mention: string;
  reason: string;
}

export interface EnginePathsReport {
  status: "nothing" | "pending" | "applied";
  dryRun: boolean;
  message: string;
  /** The files with a mention that is, or in an applied run was, corrected. */
  files: LiveMentions[];
  /** Mentions that stay because the path does not exist in the engine folder in use. */
  left: LeftMention[];
  /** Mentions in record folders, counted and never rewritten. */
  records: StaleRecords[];
}

const ENGINE_VERSION_MENTION = new RegExp(`(?<![\\w.@-])${ENGINE_FOLDER}/([\\w.+-]+)`, "g");

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The versions of the engine folders other than the one in use that the files name by a path. */
async function versionsMentioned(files: readonly string[], inUse: string): Promise<Set<string>> {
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
  return line.replace(new RegExp(`(?<![\\w.@-])${escapeForPattern(mention)}(?![\\w@-]|/[\\w.@-]|\\.[\\w@-])`, "g"), now);
}

const emptyReport = (dryRun: boolean, message: string): EnginePathsReport => ({ status: "nothing", dryRun, message, files: [], left: [], records: [] });

export async function correctEnginePaths(input: EnginePathsInput): Promise<EnginePathsReport> {
  const dryRun = input.dryRun ?? true;
  if (!input.installed) return emptyReport(dryRun, "The engine is the root of this tree, so no pointer names another engine folder. Nothing to correct.");

  // Loaded here: the reader reaches the configuration through the generators, which this command itself does not need.
  const { memoryAndTopFiles, recordFiles, scanForMovedPaths } = await import("../workspaces/mount.js");
  const inUse = readEngineState(input.rootDir).version;
  const workspaces = loadInstance(input.rootDir, input.domain).workspaces;
  const files = workspaces.flatMap((workspace) => [...memoryAndTopFiles(workspace), ...recordFiles(workspace, input.rootDir)]);
  const others = await versionsMentioned(files, inUse);
  const table = new Map([...others].map((version) => [`${ENGINE_FOLDER}/${version}`, `${ENGINE_FOLDER}/${inUse}`]));
  const scan = await scanForMovedPaths(input.rootDir, table, table.size === 0 ? [] : files);

  const corrected: LiveMentions[] = [];
  const left: LeftMention[] = [];
  for (const live of scan.files) {
    const rewritable: StaleMention[] = [];
    for (const mention of live.mentions) {
      if (existsSync(join(input.rootDir, mention.now))) rewritable.push(mention);
      else left.push({ file: live.file, line: mention.line, mention: mention.mention, reason: `${mention.now} does not exist in ${ENGINE_FOLDER}/${inUse}` });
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
  const base = { dryRun, files: corrected, left, records: scan.records };
  if (count === 0) return { ...base, status: "nothing", message: `No pointer can be corrected: none names another engine folder with a target in ${ENGINE_FOLDER}/${inUse}.` };
  if (dryRun) return { ...base, status: "pending", message: `Dry run: ${count} pointer${count === 1 ? "" : "s"} in ${corrected.length} file${corrected.length === 1 ? "" : "s"} would change to ${ENGINE_FOLDER}/${inUse}. Nothing was written. Run again with dryRun false to apply, on the operator's word.` };
  return { ...base, status: "applied", message: `Corrected ${count} pointer${count === 1 ? "" : "s"} in ${corrected.length} file${corrected.length === 1 ? "" : "s"} to ${ENGINE_FOLDER}/${inUse}. No record, root file or engine file was changed.` };
}
