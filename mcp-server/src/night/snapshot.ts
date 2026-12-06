import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { git } from "../benchmark/run-dir.js";

/**
 * A before-and-after picture of every repository a night could touch: the config root and each git
 * repository under codebases/. It holds what a change to the work would alter and leaves out remote-tracking
 * refs, so a fetch never counts. The directories the night writes by design are left out of each status.
 */

export interface RepositorySnapshot {
  head: string | null;
  branch: string | null;
  /** Local branches by name, each with its sha. */
  branches: Record<string, string>;
  stashes: string[];
  status: string[];
  worktrees: string[];
}

export interface Snapshot {
  takenAt: string;
  /** Keyed by path relative to the config root: "." for the root, codebases/<x> or codebases/<x>/<y> for the rest. */
  repositories: Record<string, RepositorySnapshot>;
}

export interface FieldChange {
  field: keyof RepositorySnapshot | "repository";
  before: unknown;
  after: unknown;
}

export interface RepositoryChange {
  repository: string;
  fields: FieldChange[];
}

const lines = (output: string): string[] => output.split("\n").filter((line) => line !== "");

const attempt = async (directory: string, args: string[]): Promise<string | null> => git(directory, args).catch(() => null);

const isRepository = (directory: string): boolean => existsSync(join(directory, ".git"));

const directoriesIn = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort();

/** The config root when it is a repository, and codebases/<x> or codebases/<x>/<y> where one holds .git. */
export async function findRepositories(rootDir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  if (isRepository(rootDir)) found["."] = rootDir;
  const codebases = join(rootDir, "codebases");
  for (const first of await directoriesIn(codebases)) {
    const firstDirectory = join(codebases, first);
    if (isRepository(firstDirectory)) found[`codebases/${first}`] = firstDirectory;
    else {
      for (const second of await directoriesIn(firstDirectory)) {
        if (isRepository(join(firstDirectory, second))) found[`codebases/${first}/${second}`] = join(firstDirectory, second);
      }
    }
  }
  return found;
}

/** The path a porcelain status line names, without its quoting; a rename names its destination. */
function statusPath(line: string): string {
  const path = line.slice(3).split(" -> ").pop() ?? "";
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

async function snapshotRepository(directory: string, ignoredPrefixes: string[]): Promise<RepositorySnapshot> {
  const [head, branch, branches, stashes, status, worktrees] = await Promise.all([
    attempt(directory, ["rev-parse", "HEAD"]),
    attempt(directory, ["symbolic-ref", "--short", "-q", "HEAD"]),
    attempt(directory, ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"]),
    attempt(directory, ["stash", "list"]),
    attempt(directory, ["status", "--porcelain", "--untracked-files=all"]),
    attempt(directory, ["worktree", "list", "--porcelain"]),
  ]);
  return {
    head: head?.trim() || null,
    branch: branch?.trim() || null,
    branches: Object.fromEntries(
      lines(branches ?? "").map((line) => {
        const split = line.lastIndexOf(" ");
        return [line.slice(0, split), line.slice(split + 1)] as const;
      }),
    ),
    stashes: lines(stashes ?? ""),
    status: lines(status ?? "").filter((line) => !ignoredPrefixes.some((prefix) => statusPath(line).startsWith(prefix))),
    worktrees: lines(worktrees ?? ""),
  };
}

/**
 * Snapshot the root and its codebases. `ignoredDirectories` are where the night writes by design, its own
 * record directory and the benchmark's records: status entries under them are left out of whichever
 * repository holds them.
 */
export async function takeSnapshot(rootDir: string, ignoredDirectories: string[], now: Date): Promise<Snapshot> {
  const repositories: Record<string, RepositorySnapshot> = {};
  for (const [key, directory] of Object.entries(await findRepositories(rootDir))) {
    const prefixes = ignoredDirectories
      .map((ignored) => relative(directory, ignored))
      .filter((inside) => inside !== "" && !inside.startsWith(".."))
      .map((inside) => `${inside}/`);
    repositories[key] = await snapshotRepository(directory, prefixes);
  }
  return { takenAt: now.toISOString(), repositories };
}

const FIELDS: (keyof RepositorySnapshot)[] = ["head", "branch", "branches", "stashes", "status", "worktrees"];

/** Each repository whose snapshot differs, with the fields that differ; a repository that appeared or vanished is one change. */
export function compareSnapshots(before: Snapshot, after: Snapshot): RepositoryChange[] {
  const changes: RepositoryChange[] = [];
  for (const repository of [...new Set([...Object.keys(before.repositories), ...Object.keys(after.repositories)])].sort()) {
    const was = before.repositories[repository];
    const is = after.repositories[repository];
    if (was === undefined || is === undefined) {
      changes.push({ repository, fields: [{ field: "repository", before: was === undefined ? "absent" : "present", after: is === undefined ? "absent" : "present" }] });
      continue;
    }
    const fields = FIELDS.filter((field) => JSON.stringify(was[field]) !== JSON.stringify(is[field])).map((field) => ({ field, before: was[field], after: is[field] }));
    if (fields.length > 0) changes.push({ repository, fields });
  }
  return changes;
}
