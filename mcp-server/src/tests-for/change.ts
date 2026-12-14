import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { git } from "../knowledge/git.js";
import type { FileState } from "./passed.js";

/**
 * What changed in a repository: the difference of its files from the state that last passed, or from
 * the last commit when none did, or the files or the commit that were named. Git is only read, so
 * neither the index nor any file is touched; ignored files do not count.
 */

export interface Change {
  added: string[];
  changed: string[];
  removed: string[];
  basis: "passed" | "commit" | "named-commit" | "named-files";
}

export interface ChangeRequest {
  /** The state that passed, when there is one. */
  passed?: FileState;
  files?: string[];
  since?: string;
  /** The state of the files as already read, so that it is read once. */
  current?: FileState;
}

export class ChangeError extends Error {}

const READ_AT_ONCE = 32;

/** A file's fingerprint, or null when it is not a file git would track (a folder, a submodule, a nested repository). */
export async function fingerprint(path: string): Promise<string | null> {
  try {
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) return `link:${await readlink(path)}`;
    if (!entry.isFile()) return null;
    return createHash("sha1").update(await readFile(path)).digest("hex");
  } catch {
    return null;
  }
}

const splitNul = (text: string): string[] => text.split("\0").filter((entry) => entry !== "");

/** The paths git tracks or sees as new and does not ignore, from the repository's top. */
async function listedFiles(repository: string): Promise<string[]> {
  const listing = await git(repository, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listing === null) throw new ChangeError(`${repository} is not a git repository`);
  return [...new Set(splitNul(listing))].filter((path) => !path.endsWith("/"));
}

/** The state of the files of a repository: the hash of each file git tracks or sees as new and does not ignore. */
export async function readState(repository: string): Promise<FileState> {
  const paths = await listedFiles(repository);
  const state: FileState = {};
  for (let start = 0; start < paths.length; start += READ_AT_ONCE) {
    const batch = paths.slice(start, start + READ_AT_ONCE);
    const hashes = await Promise.all(batch.map((path) => fingerprint(join(repository, path))));
    batch.forEach((path, at) => {
      const hash = hashes[at];
      if (hash !== null) state[path] = hash;
    });
  }
  return state;
}

/** The files that differ between two states. */
export function diffStates(before: FileState, after: FileState): Omit<Change, "basis"> {
  const added = Object.keys(after).filter((path) => !(path in before));
  const removed = Object.keys(before).filter((path) => !(path in after));
  const changed = Object.keys(after).filter((path) => path in before && before[path] !== after[path]);
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

async function isFileOnDisk(repository: string, path: string): Promise<boolean> {
  return (await fingerprint(join(repository, path))) !== null;
}

/** What differs from a commit: tracked files by git's own comparison, new files by the listing. */
async function differencesFromCommit(repository: string, commit: string | null): Promise<Omit<Change, "basis">> {
  const added = new Set<string>();
  const changed = new Set<string>();
  const removed = new Set<string>();
  if (commit !== null) {
    const diff = await git(repository, ["diff", "--name-status", "--no-renames", "-z", commit, "--"]);
    if (diff === null) throw new ChangeError(`${commit} cannot be compared in ${repository}`);
    const parts = splitNul(diff);
    for (let at = 0; at + 1 < parts.length; at += 2) {
      const [status, path] = [parts[at], parts[at + 1]];
      if (status === "D") removed.add(path);
      else if (!(await isFileOnDisk(repository, path))) continue;
      else if (status === "A") added.add(path);
      else changed.add(path);
    }
  }
  const listed = await listedFiles(repository);
  const tracked = commit === null ? new Set<string>() : new Set(splitNul((await git(repository, ["ls-tree", "-r", "-z", "--name-only", commit])) ?? ""));
  for (const path of listed) {
    if (!tracked.has(path) && !added.has(path) && !changed.has(path) && (await isFileOnDisk(repository, path))) added.add(path);
  }
  return { added: [...added].sort(), changed: [...changed].sort(), removed: [...removed].sort() };
}

/** A path as the repository names it, from a path given from the repository's top or absolute. */
function fromTop(repository: string, path: string): string {
  const relativePath = isAbsolute(path) ? relative(repository, path) : path.replace(/^\.\//, "");
  return relativePath.split("\\").join("/");
}

/** The change a request asks for in a repository. */
export async function readChange(repository: string, request: ChangeRequest = {}): Promise<Change> {
  if (request.files !== undefined) {
    const named = [...new Set(request.files.map((path) => fromTop(repository, path)))];
    const changed: string[] = [];
    const removed: string[] = [];
    for (const path of named) {
      if (path.startsWith("../")) throw new ChangeError(`${path} is outside the repository ${repository}`);
      (await isFileOnDisk(repository, path) ? changed : removed).push(path);
    }
    return { added: [], changed: changed.sort(), removed: removed.sort(), basis: "named-files" };
  }
  if (request.since !== undefined) {
    const sha = await git(repository, ["rev-parse", "--verify", "--quiet", `${request.since}^{commit}`]);
    if (sha === null) throw new ChangeError(`${request.since} is not a commit of ${repository}`);
    return { ...(await differencesFromCommit(repository, sha.trim())), basis: "named-commit" };
  }
  if (request.passed !== undefined) return { ...diffStates(request.passed, request.current ?? (await readState(repository))), basis: "passed" };
  const head = await git(repository, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  return { ...(await differencesFromCommit(repository, head === null ? null : head.trim())), basis: "commit" };
}

/** Every path of a change, in one list. */
export const changedPaths = (change: Change): string[] => [...change.added, ...change.changed, ...change.removed];
