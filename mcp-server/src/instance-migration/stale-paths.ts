import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { ENGINE_FOLDER } from "../config-root.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { type StaleMention, type StaleRecords, TEXT_FILE, LARGEST_FILE, recordFolder, type LivedRoot, type FoundMention, findMentionsInLine } from "../workspaces/moved-mentions.js";
import { listTree } from "./inventory.js";
import type { MigrationPlan } from "./plan.js";

/**
 * Files that are copied unchanged can name paths that resolved from the old root and do not from the
 * new one. This reports each such mention with the path that resolves now, and rewrites nothing:
 * records keep what they said, so they are only counted. Reads only.
 */

export interface StaleFile {
  /** A path of the new install. */
  file: string;
  mentions: StaleMention[];
}

/** Why a mention is not listed: how many of each. */
export interface NotListed {
  /** Its path resolves from the folder of the file that holds it, or from that file's project folder. */
  resolvesInPlace: number;
  /** It names an engine file the release does not hold. */
  engineFileNotReleased: number;
  /** It holds a placeholder such as a brace pair or a star, so it is no path. */
  pattern: number;
  /** Its proposed path would not exist after the apply for another reason. */
  wouldNotExist: number;
}

export interface StalePaths {
  scanned: number;
  files: StaleFile[];
  records: StaleRecords[];
  notListed: NotListed;
}

const ENGINE_COMMAND = /(?:node\s+)?(?:\S*\/)?mcp-server\/dist\/cli\.js/g;

/** Old path to the path that resolves now, for every file and folder that moved or now sits in the engine folder. */
export function movedPaths(plan: Pick<MigrationPlan, "table" | "files" | "version">): Map<string, string> {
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
  for (const file of plan.files.filter((entry) => entry.answer === "engine" || entry.answer === "changed-engine" || entry.answer === "left-by-release-rule")) {
    moved.set(file.path, `${ENGINE_FOLDER}/${plan.version}/${file.path}`);
  }
  return moved;
}

/** The lived-at root of a plan as its files may name it; the home folder is the given one or the environment's. */
export function livedRootOf(plan: { livedAt: string; keepName: boolean; newRoot: string; homeFolder?: string }): LivedRoot {
  return { root: plan.livedAt, ...(plan.keepName ? { newRoot: plan.newRoot } : {}), homeFolder: plan.homeFolder ?? process.env.HOME };
}

function mentionsIn(text: string, moved: Map<string, string>, oldRoot: string, lived: LivedRoot): { line: number; found: FoundMention | undefined; mention: StaleMention }[] {
  const found: { line: number; found: FoundMention | undefined; mention: StaleMention }[] = [];
  text.split("\n").forEach((line, index) => {
    const commands = [...line.matchAll(ENGINE_COMMAND)];
    for (const match of commands) found.push({ line: index + 1, found: undefined, mention: { line: index + 1, mention: match[0], now: `./${LAUNCHER_FILE}` } });
    const reserved = commands.map((command) => ({ start: command.index!, end: command.index! + command[0].length }));
    for (const mention of findMentionsInLine(line, moved, { rootPrefix: oldRoot, reserved, lived })) found.push({ line: index + 1, found: mention, mention: { line: index + 1, mention: mention.mention, now: mention.now } });
  });
  return found;
}

const ancestorsOf = (path: string): string[] => path.split("/").slice(0, -1).map((_, index, parents) => parents.slice(0, index + 1).join("/"));

/**
 * Whether a path of the new install will exist after the apply: a destination of the plan, a file or
 * folder under or over one, a file the install lays down, or a file of the engine folder by its release
 * record. Strict, a file under a copied tree also has to be a file of the source.
 */
function installJudge(plan: Pick<MigrationPlan, "oldRoot" | "table" | "files" | "version">, released: ReadonlySet<string>): (path: string, strict?: boolean) => boolean {
  const enginePrefix = `${ENGINE_FOLDER}/${plan.version}`;
  const releasedFolders = new Set([...released].flatMap(ancestorsOf));
  const fixed = new Set([...plan.table.map((item) => item.to), ...plan.files.filter((file) => file.answer === "generated").map((file) => file.path)]);
  const fixedFolders = new Set([...fixed].flatMap(ancestorsOf));
  return (path, strict = false) => {
    if (path === "") return true;
    if (path === enginePrefix || path.startsWith(`${enginePrefix}/`)) {
      const rest = path.slice(enginePrefix.length + 1);
      return rest === "" || released.has(rest) || releasedFolders.has(rest);
    }
    if (fixed.has(path) || fixedFolders.has(path)) return true;
    return plan.table.some((item) => {
      if (item.tree !== true || !path.startsWith(`${item.to}/`)) return false;
      const rest = path.slice(item.to.length + 1);
      const left = (item.exclude ?? []).some((skipped) => `${item.from}/${rest}` === skipped || `${item.from}/${rest}`.startsWith(`${skipped}/`));
      return !strict || (!left && existsSync(join(plan.oldRoot, item.from, rest)));
    });
  };
}

/** The folder of the project a file of the new install belongs to: the folder directly under a projects folder. */
function projectFolderOf(file: string): string | undefined {
  const segments = file.split("/");
  const index = segments.findIndex((segment, position) => segment === "projects" && position + 2 < segments.length);
  return index === -1 ? undefined : segments.slice(0, index + 2).join("/");
}

/** Scan the live text files of the workspaces, the host's project memory and the root's own files; count what lies in records. */
export async function findStalePaths(plan: Pick<MigrationPlan, "oldRoot" | "livedAt" | "keepName" | "newRoot" | "table" | "files" | "trees" | "version"> & { released: ReadonlySet<string>; homeFolder?: string }): Promise<StalePaths> {
  const moved = movedPaths(plan);
  const lived = livedRootOf(plan);
  const willExist = installJudge(plan, plan.released);
  const enginePrefix = `${ENGINE_FOLDER}/${plan.version}/`;
  const result: StalePaths = { scanned: 0, files: [], records: [], notListed: { resolvesInPlace: 0, engineFileNotReleased: 0, pattern: 0, wouldNotExist: 0 } };
  const counted = new Map<string, StaleRecords>();

  // The reason a mention is left out of the list, or undefined when it is listed.
  const reasonNotListed = (found: FoundMention, destination: string): keyof NotListed | undefined => {
    if (found.pattern) return "pattern";
    if (!found.absolute && !found.mention.startsWith("/")) {
      const folders = [posix.dirname(destination), projectFolderOf(destination)].filter((folder): folder is string => folder !== undefined);
      if (folders.some((folder) => !posix.normalize(posix.join(folder, found.mention)).startsWith("..") && willExist(posix.normalize(posix.join(folder, found.mention)), true))) return "resolvesInPlace";
    }
    if (willExist(found.proposed)) return undefined;
    return found.proposed.startsWith(enginePrefix) ? "engineFileNotReleased" : "wouldNotExist";
  };

  const scan = async (path: string, destination: string): Promise<void> => {
    if (!TEXT_FILE.test(path) || path.split("/").includes(".git") || path.split("/").includes("node_modules")) return;
    const absolute = join(plan.oldRoot, path);
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.size > LARGEST_FILE) return;
    result.scanned += 1;
    const mentions: StaleMention[] = [];
    for (const { found, mention } of mentionsIn(await readFile(absolute, "utf-8"), moved, plan.oldRoot, lived)) {
      const reason = found === undefined ? undefined : reasonNotListed(found, destination);
      if (reason === undefined) mentions.push(mention);
      else result.notListed[reason] += 1;
    }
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
