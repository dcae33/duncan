import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_FOLDER } from "../config-root.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { listTree } from "./inventory.js";
import type { MigrationPlan } from "./plan.js";

/**
 * Files that are copied unchanged can name paths that resolved from the old root and do not from the
 * new one. This reports each such mention with the path that resolves now, and rewrites nothing:
 * records keep what they said, so they are only counted. Reads only.
 */

export interface StaleMention {
  line: number;
  mention: string;
  now: string;
}

export interface StaleFile {
  /** A path of the new install. */
  file: string;
  mentions: StaleMention[];
}

export interface StaleRecords {
  folder: string;
  files: number;
  mentions: number;
}

export interface StalePaths {
  scanned: number;
  files: StaleFile[];
  records: StaleRecords[];
}

export const TEXT_FILE = /\.(?:md|ya?ml|json|txt|toml|sh|mjs|html)$/;
export const LARGEST_FILE = 1024 * 1024;
const RECORD_FOLDERS = new Set(["plans", "decisions", "journal", "reports", "specs", "state", "growth", "inbox", "observations"]);
const RECORD_FILES = new Set(["todos.md", "summary.md", "roadmap.md"]);
const ENGINE_COMMAND = /(?:node\s+)?(?:\S*\/)?mcp-server\/dist\/cli\.js/g;
const PATH_TOKEN = /(?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+/g;

/** The folder a record file is counted under: up to its record folder, else its own folder. */
export function recordFolder(file: string): string | undefined {
  const segments = file.split("/");
  const inFolder = segments.findIndex((segment, index) => index < segments.length - 1 && RECORD_FOLDERS.has(segment));
  if (inFolder !== -1) return segments.slice(0, inFolder + 1).join("/");
  return RECORD_FILES.has(segments[segments.length - 1]) ? segments.slice(0, -1).join("/") : undefined;
}

/** Old path to the path that resolves now, for every file and folder that moved or now sits in the engine folder. */
function movedPaths(plan: Pick<MigrationPlan, "table" | "files" | "version">): Map<string, string> {
  const moved = new Map<string, string>();
  for (const item of plan.table.filter((entry) => entry.kind !== "carried" && entry.from !== entry.to)) {
    let from = item.from.split("/");
    let to = item.to.split("/");
    // Each parent folder is a mention of its own, as far up as the two paths end alike.
    while (from.length > 1 && to.length > 1 && from[from.length - 1] === to[to.length - 1]) {
      moved.set(from.join("/"), to.join("/"));
      from = from.slice(0, -1);
      to = to.slice(0, -1);
    }
    moved.set(from.join("/"), to.join("/"));
  }
  for (const file of plan.files.filter((entry) => entry.answer === "engine" || (entry.answer === "changed-engine" && entry.reason === "differs from the released file"))) {
    moved.set(file.path, `${ENGINE_FOLDER}/${plan.version}/${file.path}`);
  }
  return moved;
}

export interface MovedPathOptions {
  /** A prefix a mention may carry that the table's paths do not, such as the root the paths were written against. */
  rootPrefix?: string;
  /** Stretches of the line that another rule already reported, which no path mention is taken from. */
  reserved?: { start: number; end: number }[];
}

/** The path a token resolves to now: the table's entry for its longest moved prefix that ends at a folder boundary, with the rest of the token kept after it. */
function resolveMoved(token: string, moved: ReadonlyMap<string, string>): string | undefined {
  const segments = token.split("/");
  for (let length = segments.length; length > 0; length -= 1) {
    const now = moved.get(segments.slice(0, length).join("/"));
    if (now !== undefined) return [now, ...segments.slice(length)].join("/");
  }
  return undefined;
}

/** The mentions in one line of a path that moved, or of a file under a folder that moved, each with the path that resolves now. */
function findMovedMentionsInLine(line: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): { mention: string; now: string }[] {
  const found: { mention: string; now: string }[] = [];
  for (const match of line.matchAll(PATH_TOKEN)) {
    const written = match[0].replace(/^\.\//, "");
    const token = (options.rootPrefix === undefined ? written : written.replace(`${options.rootPrefix}/`, "")).replace(/[.]+$/, "");
    const now = resolveMoved(token, moved);
    const start = match.index!;
    if (now !== undefined && !(options.reserved ?? []).some((range) => range.start <= start && start < range.end)) found.push({ mention: token, now });
  }
  return found;
}

/** The mentions in a text of the paths in a table of moved paths, each with its line; the project move and the migration both read with it. */
export function findMovedMentions(text: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): StaleMention[] {
  return text.split("\n").flatMap((line, index) => findMovedMentionsInLine(line, moved, options).map((found) => ({ line: index + 1, ...found })));
}

function mentionsIn(text: string, moved: Map<string, string>, oldRoot: string): StaleMention[] {
  const found: StaleMention[] = [];
  text.split("\n").forEach((line, index) => {
    const commands = [...line.matchAll(ENGINE_COMMAND)];
    for (const match of commands) found.push({ line: index + 1, mention: match[0], now: `./${LAUNCHER_FILE}` });
    const reserved = commands.map((command) => ({ start: command.index!, end: command.index! + command[0].length }));
    for (const mention of findMovedMentionsInLine(line, moved, { rootPrefix: oldRoot, reserved })) found.push({ line: index + 1, ...mention });
  });
  return found;
}

/** Scan the live text files of the workspaces, the host's project memory and the root's own files; count what lies in records. */
export async function findStalePaths(plan: Pick<MigrationPlan, "oldRoot" | "table" | "files" | "trees" | "version">): Promise<StalePaths> {
  const moved = movedPaths(plan);
  const result: StalePaths = { scanned: 0, files: [], records: [] };
  const counted = new Map<string, StaleRecords>();

  const scan = async (path: string, destination: string): Promise<void> => {
    if (!TEXT_FILE.test(path) || path.split("/").includes(".git") || path.split("/").includes("node_modules")) return;
    const absolute = join(plan.oldRoot, path);
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.size > LARGEST_FILE) return;
    result.scanned += 1;
    const mentions = mentionsIn(await readFile(absolute, "utf-8"), moved, plan.oldRoot);
    if (mentions.length === 0) return;
    const folder = recordFolder(destination);
    if (folder === undefined) return void result.files.push({ file: destination, mentions });
    const record = counted.get(folder) ?? { folder, files: 0, mentions: 0 };
    record.files += 1;
    record.mentions += mentions.length;
    counted.set(folder, record);
  };

  for (const tree of plan.trees.filter((entry) => (entry.kind === "workspace" || entry.kind === "host-memory") && entry.staysWhereItIs === undefined)) {
    const exclude = tree.exclude ?? [];
    for (const file of await listTree(join(plan.oldRoot, tree.path), (path) => exclude.includes(`${tree.path}/${path}`))) await scan(`${tree.path}/${file.path}`, `${tree.to ?? tree.path}/${file.path}`);
  }
  for (const item of plan.table.filter((entry) => entry.tree !== true && entry.kind !== "carried")) await scan(item.from, item.to);

  result.files.sort((left, right) => (left.file < right.file ? -1 : 1));
  result.records = [...counted.values()].sort((left, right) => (left.folder < right.folder ? -1 : 1));
  return result;
}
