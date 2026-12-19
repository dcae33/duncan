import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, posix, sep } from "node:path";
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

export const TEXT_FILE = /\.(?:md|ya?ml|json|txt|toml|sh|mjs|cjs|js|ts|py|html)$/;
export const LARGEST_FILE = 1024 * 1024;
const RECORD_FOLDERS = new Set(["plans", "decisions", "journal", "reports", "specs", "state", "growth", "inbox", "observations"]);
const RECORD_FILES = new Set(["todos.md", "summary.md", "roadmap.md"]);
const ENGINE_COMMAND = /(?:node\s+)?(?:\S*\/)?mcp-server\/dist\/cli\.js/g;
const PATH_TOKEN = /(?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+/g;
/** The sign a host puts in front of the path of a file it imports. */
export const IMPORT_MARK = "@";
/** Where a path may start: after nothing that belongs to a longer path, an import mark of its own aside. */
export const PATH_START = "(?<![\\w.-])(?<![\\w.@-]@)";

/** A date written as year, month and day in a file's name. */
const DATED_NAME = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/;

/** The kinds of record a reader counts beyond the shared ones. */
export interface RecordKinds {
  /** A file in a folder named research, and a file whose name holds a date: what was read or said on a day, which engine-paths and the upgrade's list leave as written. */
  dated?: boolean;
}

/** The folder a record file is counted under: up to its record folder, else its own folder. */
export function recordFolder(file: string, kinds: RecordKinds = {}): string | undefined {
  const segments = file.split("/");
  const name = segments[segments.length - 1];
  const isRecordFolder = (segment: string): boolean => RECORD_FOLDERS.has(segment) || (kinds.dated === true && segment === "research");
  const inFolder = segments.findIndex((segment, index) => index < segments.length - 1 && isRecordFolder(segment));
  if (inFolder !== -1) return segments.slice(0, inFolder + 1).join("/");
  return RECORD_FILES.has(name) || (kinds.dated === true && DATED_NAME.test(name)) ? segments.slice(0, -1).join("/") : undefined;
}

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

/** The folder the instance lived at, as the lines of its files may name it. */
export interface LivedRoot {
  /** Its absolute path. */
  root: string;
  /** The folder the instance lived under, when the root lies under it: the root may then be written from there with a tilde. */
  homeFolder?: string;
  /** With keepName: the new folder. Every line that names the root by its absolute or home path is then stale, moved path or not. */
  newRoot?: string;
}

/** The lived-at root of a plan as its files may name it; the home folder is the given one or the environment's. */
export function livedRootOf(plan: { livedAt: string; keepName: boolean; newRoot: string; homeFolder?: string }): LivedRoot {
  return { root: plan.livedAt, ...(plan.keepName ? { newRoot: plan.newRoot } : {}), homeFolder: plan.homeFolder ?? process.env.HOME };
}

export interface MovedPathOptions {
  lived?: LivedRoot;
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

/** What a token names below the lived-at root, by its absolute path or from the home folder; "" is the root itself. */
function belowLivedRoot(token: string, lived: LivedRoot): string | undefined {
  const spellings = [lived.root];
  if (lived.homeFolder !== undefined && lived.root.startsWith(lived.homeFolder + sep)) spellings.push(`~${lived.root.slice(lived.homeFolder.length)}`);
  for (const spelling of spellings) {
    if (token === spelling) return "";
    if (token.startsWith(`${spelling}/`)) return token.slice(spelling.length + 1);
  }
  return undefined;
}

interface FoundMention {
  mention: string;
  now: string;
  /** Written from the root by its absolute path or from the home folder, so it does not resolve from the folder of its file. */
  absolute: boolean;
  /** Whether the path is written next to a placeholder. */
  pattern: boolean;
  /** The path of the new install the proposal stands for, relative to its root. */
  proposed: string;
}

const PLACEHOLDER_IN_PATH = /YYYY|MMDD/;
const PLACEHOLDER_AFTER = /^\/?(?:[{<$]|\*(?!\*))/;

/** Whether the path is written next to a placeholder, such as a brace pair, a star or a date mask, so it names no one path. */
function isPattern(line: string, start: number, token: string): boolean {
  return PLACEHOLDER_IN_PATH.test(token) || PLACEHOLDER_AFTER.test(line.slice(start + token.length)) || "}>$".includes(line[start - 1] ?? " ");
}

/** The mentions in one line of a path that moved, or of a file under a folder that moved, each with the path that resolves now. */
function findMentionsInLine(line: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): FoundMention[] {
  const found: FoundMention[] = [];
  for (const match of line.matchAll(PATH_TOKEN)) {
    const start = match.index!;
    if ((options.reserved ?? []).some((range) => range.start <= start && start < range.end)) continue;
    const pattern = isPattern(line, start, match[0]);
    const whole = match[0].replace(/^\.\//, "");
    const read = (written: string): FoundMention | undefined => {
      // The pattern does not take a tilde, so a path from the home folder starts at its slash.
      const spelled = (line[start - 1] === "~" && written.startsWith("/") ? "~" : "") + written;
      const below = options.lived === undefined ? undefined : belowLivedRoot(spelled.replace(/[.]+$/, ""), options.lived);
      if (below !== undefined) {
        const now = below === "" ? undefined : resolveMoved(below, moved);
        const newRoot = options.lived!.newRoot;
        if (newRoot !== undefined) return { mention: below === "" ? options.lived!.root : below, now: below === "" ? newRoot : join(newRoot, now ?? below), absolute: true, pattern, proposed: now ?? below };
        return now === undefined ? undefined : { mention: below, now, absolute: true, pattern, proposed: now };
      }
      const token = (options.rootPrefix === undefined ? written : written.replace(`${options.rootPrefix}/`, "")).replace(/[.]+$/, "");
      const now = resolveMoved(token, moved);
      return now === undefined ? undefined : { mention: token, now, absolute: token !== written.replace(/[.]+$/, ""), pattern, proposed: now };
    };
    // A host imports a file by its path behind an at sign, which the pattern takes as part of the path.
    const mention = read(whole) ?? (whole.startsWith(IMPORT_MARK) ? read(whole.slice(IMPORT_MARK.length)) : undefined);
    if (mention !== undefined) found.push(mention);
  }
  return found;
}

/** The mentions in a text of the paths in a table of moved paths, each with its line; the project move and the migration both read with it. */
export function findMovedMentions(text: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): StaleMention[] {
  return text.split("\n").flatMap((line, index) => findMentionsInLine(line, moved, options).map(({ mention, now }) => ({ line: index + 1, mention, now })));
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
