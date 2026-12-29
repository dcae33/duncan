import { createHash } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { join, posix } from "node:path";
import { treeOfFiles } from "../tasks/claimed-state.js";
import { notObeyed, unobeyedFilters } from "../utils/own-git.js";
import { commitsTouching, git, mergeBases, textAt, type PathCommit } from "./git.js";
import { FINGERPRINT_PART, parsePage, type KnowledgePage } from "./page.js";
import { SHARED_FOLDER } from "./place.js";

/**
 * When a page that lies beside its code counts as checked: while the sources it names are the ones it
 * was checked against, told by git's own name for what each file and folder holds. How they came onto
 * the default branch plays no part. In doubt, and where git cannot be asked, never.
 */

export const fingerprintOf = (names: readonly string[]): string => names.map((name) => name.slice(0, FINGERPRINT_PART)).join("-");

const bare = (path: string): string => path.replace(/\/+$/, "");

/** Writing a page changes what lies in the folder of the shared pages, so nothing that holds it can be named. */
const isOfSharedFolder = (path: string): boolean => bare(path) === SHARED_FOLDER || bare(path).startsWith(`${SHARED_FOLDER}/`) || SHARED_FOLDER.startsWith(`${bare(path)}/`);

interface Entry {
  mode: string;
  name: string;
}

const LINK = "120000";
const INNER = "160000";
const FOLDER = "040000";

/** What a commit or tree holds at a path, null for nothing, undefined when git cannot be asked. */
async function entryAt(dir: string, revision: string, path: string): Promise<Entry | null | undefined> {
  const listed = await git(dir, ["ls-tree", "-z", revision, "--", bare(path)]);
  if (listed === null) return undefined;
  const found = listed.split("\0").find((line) => line.slice(line.indexOf("\t") + 1) === bare(path));
  if (found === undefined) return null;
  const [mode, , name] = found.slice(0, found.indexOf("\t")).split(" ");
  return { mode, name };
}

/** Why an entry is none that a fingerprint can name, or undefined. */
function unnameable(path: string, { mode }: Entry): string | undefined {
  if (mode === LINK) return "is a link";
  if (mode === INNER) return "is a repository inside this one";
  return path.endsWith("/") && mode !== FOLDER ? "is a file and no folder" : undefined;
}

/** git's name of each path at a commit or tree, null where it has none; null as a whole when git cannot be asked. */
export async function namesAt(dir: string, revision: string, paths: readonly string[]): Promise<(string | null)[] | null> {
  const entries = await Promise.all(paths.map(async (path) => (isOfSharedFolder(path) ? null : entryAt(dir, revision, path))));
  if (entries.some((entry) => entry === undefined)) return null;
  return entries.map((entry, at) => (entry == null || unnameable(paths[at], entry) !== undefined ? null : entry.name));
}

export interface Without {
  reason: string;
  /** A mark or a filter, which is mended in the working copy and takes no source off a page. */
  mended?: true;
}

export interface SourcesRead {
  names: Map<string, string>;
  none: Map<string, Without>;
}

/** The first file among the paths that git was told not to look at again, or to leave out of the folder. */
async function marked(root: string, path: string): Promise<Without | undefined | null> {
  const listed = await git(root, ["ls-files", "-v", "-z", "--", `:(literal)${bare(path)}`]);
  if (listed === null) return null;
  // A small letter marks a file git was told to take as unchanged, S one it was told to leave out of the folder.
  const found = listed.split("\0").find((entry) => /^([a-z]|S) /.test(entry));
  if (found === undefined) return undefined;
  const file = found.slice(2);
  const [said, undo] = found.startsWith("S") || found.startsWith("s") ? ["leave out of the folder", "--no-skip-worktree"] : ["take as unchanged", "--no-assume-unchanged"];
  return { reason: `is or holds ${file}, which git was told to ${said}, so the disk may hold what git does not see; in ${root} run "git update-index ${undo} -- ${file}"`, mended: true };
}

/** What git keeps or would take under a path, as the disk has it; a repository git does not record ends in a slash. */
async function filesUnder(root: string, path: string): Promise<string[] | null> {
  const listed = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", `:(literal)${bare(path)}`]);
  return listed === null ? null : [...new Set(listed.split("\0").filter((file) => file !== ""))];
}

async function filtered(root: string, files: readonly string[], isUnobeyed: (driver: string) => boolean): Promise<Without | undefined | null> {
  for (let start = 0; start < files.length; start += 1000) {
    const answer = await git(root, ["check-attr", "-z", "filter", "--", ...files.slice(start, start + 1000)]);
    if (answer === null) return null;
    const parts = answer.split("\0");
    for (let at = 0; at + 2 < parts.length; at += 3) {
      const [file, , driver] = parts.slice(at, at + 3);
      if (["unspecified", "unset", "set"].includes(driver) || !isUnobeyed(driver)) continue;
      const said = await notObeyed(root);
      return { reason: `is or holds ${file}, which is under the filter ${driver} that Duncan's git does not obey in ${root}; allow it there or take it off the file in .gitattributes${said === undefined ? "" : `. ${said}`}`, mended: true };
    }
  }
  return undefined;
}

const AT_ONCE = 500;

/** git's name for each file as it lies on the disk, with its line ends and filters unless told to take the bytes. */
async function hashed(root: string, files: readonly string[], ...options: string[]): Promise<string[] | null> {
  const names: string[] = [];
  for (let start = 0; start < files.length; start += AT_ONCE) {
    const answer = await git(root, ["hash-object", ...options, "--", ...files.slice(start, start + AT_ONCE)]);
    if (answer === null) return null;
    names.push(...answer.trim().split("\n"));
  }
  return names;
}

const nameOfLink = async (file: string, like: string): Promise<string> => {
  const target = await readlink(file, { encoding: "buffer" });
  return createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${target.length}\0`).update(target).digest("hex");
};

/**
 * Why what lies on the disk under a path is not what git's tree of the copy holds there. git does not
 * see every file or every edit, so each is read again: what was read has to be what the fingerprint names.
 */
async function apartFromDisk(root: string, tree: string, path: string, files: readonly string[]): Promise<Without | undefined | null> {
  const listed = await git(root, ["ls-tree", "-r", "-z", tree, "--", bare(path)]);
  if (listed === null) return null;
  const held = new Map(
    listed.split("\0").filter((line) => line !== "").map((line) => {
      const [mode, , name] = line.slice(0, line.indexOf("\t")).split(" ");
      return [line.slice(line.indexOf("\t") + 1), { mode, name }] as const;
    }),
  );
  const repository = (folder: string): Without => ({ reason: `is or holds ${folder}, which is a repository inside this one, whose edits the fingerprint would not see` });
  const differs = (file: string, how: string): Without => ({
    reason: `is or holds ${file}, ${how}, so what was read there is not what would be checked; in ${root} take the whole source into the sparse checkout if there is one, or save the file again, and propose again`,
    mended: true,
  });
  const found = new Map<string, Awaited<ReturnType<typeof lstat>> | null>();
  const look = async (file: string): Promise<Awaited<ReturnType<typeof lstat>> | null> => {
    let entry = found.get(file);
    if (entry === undefined) found.set(file, (entry = await lstat(join(root, file)).catch(() => null)));
    return entry;
  };
  const plain: [string, string][] = [];
  for (const listedAs of new Set([...files, ...held.keys()])) {
    const inTree = held.get(listedAs);
    if (inTree?.mode === INNER) return repository(listedAs);
    let isThroughLink = false;
    for (let folder = posix.dirname(listedAs); folder !== "."; folder = posix.dirname(folder)) {
      if ((await look(folder))?.isSymbolicLink()) isThroughLink = true;
      else if ((await look(`${folder}/.git`)) !== null) return repository(folder);
    }
    const onDisk = isThroughLink ? null : await look(listedAs);
    if (onDisk === null || onDisk.isDirectory()) {
      if (inTree !== undefined) return differs(listedAs, "which git would commit and the disk does not hold");
    } else if (inTree === undefined) {
      return differs(listedAs, "which lies on the disk and is not ignored, and which git leaves out of what it would commit");
    } else if (onDisk.isSymbolicLink()) {
      if (inTree.mode !== LINK || (await nameOfLink(join(root, listedAs), inTree.name)) !== inTree.name) return differs(listedAs, "which on the disk is a link that git would not commit as it is");
    } else {
      plain.push([listedAs, inTree.name]);
    }
  }
  const names = await hashed(root, plain.map(([file]) => file));
  if (names === null) return null;
  const other = plain.filter(([, name], at) => names[at] !== name);
  // git may keep a file with the very bytes the disk has, though it would change them in one it takes anew.
  const bytes = await hashed(root, other.map(([file]) => file), "--no-filters");
  if (bytes === null) return null;
  const apart = other.find(([, name], at) => bytes[at] !== name);
  return apart === undefined ? undefined : differs(apart[0], "whose content on the disk is not what git would commit");
}

export const NOTHING_KEPT = "holds nothing git keeps";

/** Why a path the tree does not hold is not in it. */
async function absence(root: string, path: string): Promise<string> {
  const steps = bare(path).split("/");
  for (let at = 1; at <= steps.length; at++) {
    const step = join(root, ...steps.slice(0, at));
    const found = await lstat(step).catch(() => null);
    if (found === null) return "is not held by the copy";
    if (at === steps.length) break;
    if (found.isSymbolicLink()) return "is reached through a link";
    if ((await lstat(join(step, ".git")).catch(() => null)) !== null) return "lies in a repository inside this one";
  }
  return (await git(root, ["check-ignore", "-q", "--", bare(path)])) === null ? NOTHING_KEPT : "is one git ignores";
}

/** Each source as a working copy has it in the tree of its files, or why it can have no fingerprint; null when git cannot be asked. */
export async function readSources(root: string, tree: string, paths: readonly string[]): Promise<SourcesRead | null> {
  const isUnobeyed = await unobeyedFilters(root);
  const read: SourcesRead = { names: new Map(), none: new Map() };
  for (const path of paths) {
    if (isOfSharedFolder(path)) {
      read.none.set(path, { reason: `is, holds or lies in ${SHARED_FOLDER}/, which writing a page changes` });
      continue;
    }
    const mark = await marked(root, path);
    const entry = await entryAt(root, tree, path);
    if (mark === null || entry === undefined) return null;
    const unnamed = entry === null ? await absence(root, path) : unnameable(path, entry);
    let found: Without | undefined | null;
    // A path the tree lacks may still hold files on the disk that git leaves out.
    if (mark === undefined && (unnamed === undefined || unnamed === NOTHING_KEPT)) {
      const files = await filesUnder(root, path);
      if (files === null) return null;
      found = unnamed === undefined ? await filtered(root, files, isUnobeyed) : undefined;
      if (found === undefined) found = await apartFromDisk(root, tree, path, files);
      if (found === null) return null;
    }
    const without = mark ?? found ?? (unnamed === undefined ? undefined : { reason: unnamed });
    if (without === undefined) read.names.set(path, (entry as Entry).name);
    else read.none.set(path, without);
  }
  return read;
}

/** A working copy as it would be committed whole now, with what it has in common with the default branch. */
export interface CopyView {
  root: string;
  tree: string;
  /** The newest commits the copy's HEAD and the default branch have in common, several where git names several. */
  bases: string[];
}

export async function copyView(root: string, tip: string): Promise<CopyView | null> {
  const [tree, bases] = [await treeOfFiles(root), await mergeBases(root, "HEAD", tip)];
  return tree === null || bases.length === 0 ? null : { root, tree, bases };
}

/** The default branch's page where the copy has not changed it since what both have in common, else null: the copy's counts. */
export async function pageAfterMerge({ root, tree, bases }: CopyView, tip: string, path: string, stem: string): Promise<KnowledgePage | null> {
  const ours = await entryAt(root, tree, path);
  for (const base of bases) if (ours == null || (await entryAt(root, base, path))?.name !== ours.name) return null;
  const text = await textAt(root, tip, path);
  return text === null ? null : parsePage(text, stem, true).page;
}

export type Judged = { unknown: string } | { changed: string[]; changedInCopy: string[] };

/**
 * Which sources are not as the fingerprint has them: without a copy at the default branch's tip, with one
 * in what merging the copy would give by git's plainest rule, the side that alone changed a source.
 */
export async function judgeSources(dir: string, tip: string, paths: readonly string[], fingerprint: string, view?: CopyView): Promise<Judged> {
  const parts = fingerprint.split("-");
  const cannot = { unknown: "git cannot give the names of the page's sources, so it is not known whether they are as they were checked." };
  const theirs = await namesAt(dir, tip, paths);
  if (theirs === null) return cannot;
  const isAsStamped = (name: string | null, at: number): boolean => name !== null && name.startsWith(parts[at]);
  if (view === undefined) return { changed: paths.filter((_, at) => !isAsStamped(theirs[at], at)), changedInCopy: [] };

  const read = await readSources(view.root, view.tree, paths);
  if (read === null) return cannot;
  for (const [path, { reason, mended }] of read.none) if (mended) return { unknown: `The source ${path} ${reason}.` };
  const ours = paths.map((path) => read.names.get(path) ?? null);
  const bases: (string | null)[][] = [];
  for (const base of view.bases) {
    const names = await namesAt(dir, base, paths);
    if (names === null) return cannot;
    bases.push(names);
  }
  // Undefined for two sides that each changed a source, or that git's several common commits do not settle.
  const merged = paths.map((_, at) => {
    const results = new Set(bases.map((base) => (ours[at] === base[at] ? theirs[at] : theirs[at] === base[at] || ours[at] === theirs[at] ? ours[at] : undefined)));
    return results.size === 1 ? [...results][0] : undefined;
  });
  return {
    changed: paths.filter((_, at) => merged[at] === undefined || !isAsStamped(merged[at] as string | null, at)),
    changedInCopy: paths.filter((_, at) => bases.every((base) => base[at] !== ours[at]) && !isAsStamped(ours[at], at)),
  };
}

/** The steps of the default branch that changed a source since it last stood as the fingerprint has it, newest first. */
export async function stepsSince(dir: string, stamped: string, tip: string, paths: readonly string[], fingerprint: string, changed: readonly string[]): Promise<PathCommit[]> {
  const all = await commitsTouching(dir, stamped, tip, [...changed], true);
  const wanted = new Set<string>();
  for (const path of changed) {
    const part = fingerprint.split("-")[paths.indexOf(path)];
    for (const { sha } of (await commitsTouching(dir, stamped, tip, [path], true)) ?? []) {
      if ((await namesAt(dir, sha, [path]))?.[0]?.startsWith(part)) break;
      wanted.add(sha);
    }
  }
  return (all ?? []).filter(({ sha }) => wanted.has(sha));
}
