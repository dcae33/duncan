import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { GitWithheld, ownGit } from "../utils/own-git.js";

/**
 * The read-only git access knowledge drift needs, and nothing else.
 *
 * git runs through utils/own-git.ts, and only read commands (rev-parse, cat-file, merge-base, log,
 * rev-list, ls-tree, ls-files, check-attr, check-ignore, and hash-object without writing) are issued here. A failure comes back as null or false rather than an exception,
 * so a missing repository or an unknown commit is a status in the report, never a crash.
 */

export interface PathCommit {
  sha: string;
  /** Committer date, YYYY-MM-DD. */
  date: string;
  subject: string;
  /** Files the commit touched among the paths asked about, repository-relative. */
  files: string[];
}

/** A command that was not run is thrown and never answered as null, which a caller would read as nothing found. */
export async function git(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string | null> {
  try {
    return await ownGit(dir, ["-c", "core.quotepath=off", ...args], { env, maxBuffer: 16 * 1024 * 1024, timeout: 30_000 });
  } catch (error) {
    if (error instanceof GitWithheld) throw error;
    return null;
  }
}

/** Whether the directory is the top level of its own work tree, not a folder inside another one. */
export async function isRepositoryTopLevel(dir: string): Promise<boolean> {
  const top = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (top === null) return false;
  try {
    return (await realpath(top.trim())) === (await realpath(dir));
  } catch {
    return false;
  }
}

/** The full sha a revision names when it resolves to a commit, else null. */
export async function resolveCommit(dir: string, revision: string): Promise<string | null> {
  if (!/^[0-9a-f]{4,40}$/i.test(revision) && revision !== "HEAD") return null;
  if ((await git(dir, ["cat-file", "-e", `${revision}^{commit}`])) === null) return null;
  const sha = await git(dir, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]);
  return sha === null ? null : sha.trim();
}

export interface DefaultBranch {
  /** The ref as a reader names it: origin/main, main, master, or HEAD. */
  ref: string;
  sha: string;
}

async function refCommit(dir: string, ref: string): Promise<string | null> {
  const sha = await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return sha === null ? null : sha.trim();
}

/**
 * The branch drift measures against: the one origin/HEAD points to when the clone knows it, else a
 * local main, else master, else HEAD as a last resort. Measuring against HEAD alone would make a
 * page's status depend on whichever branch happens to be checked out.
 */
export async function defaultBranch(dir: string): Promise<DefaultBranch | null> {
  const remote = await git(dir, ["rev-parse", "--symbolic-full-name", "refs/remotes/origin/HEAD"]);
  const candidates = remote !== null && remote.trim().startsWith("refs/remotes/") ? [remote.trim()] : [];
  candidates.push("refs/heads/main", "refs/heads/master", "HEAD");
  for (const full of candidates) {
    const sha = await refCommit(dir, full);
    if (sha !== null) return { ref: full.replace(/^refs\/(remotes|heads)\//, ""), sha };
  }
  return null;
}

/**
 * The paths a commit does not hold, in the order given. A path ending in a slash must be a directory
 * (a tree) there; any other path may be any entry.
 */
export async function pathsMissingAt(dir: string, commit: string, paths: string[]): Promise<string[]> {
  const found = await Promise.all(
    paths.map(async (path) =>
      path.endsWith("/")
        ? (await git(dir, ["cat-file", "-t", `${commit}:${path.slice(0, -1)}`]))?.trim() === "tree"
        : (await git(dir, ["cat-file", "-e", `${commit}:${path}`])) !== null,
    ),
  );
  return paths.filter((_, at) => !found[at]);
}

/** Whether `ancestor` is reachable from `descendant` (a commit is its own ancestor). */
export async function isAncestor(dir: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await git(dir, ["merge-base", "--is-ancestor", ancestor, descendant])) !== null;
}

const RECORD = "\x1e";
const FIELD = "\x1f";

/**
 * The commits after `from` up to `to` that touched any of the paths, newest first. A path ending in
 * a slash covers everything under it. Paths are literal pathspecs, so a name with a wildcard
 * character is never read as a pattern, and file names come back NUL-separated, so a name with a
 * quote, a tab or a newline is read as written rather than C-quoted.
 *
 * Merges: git's default history simplification lists a merge only when it differs on these paths
 * from every parent (a conflict resolution, or two lines that both touched them); a merge that took
 * one side whole is skipped and that side's own commits are listed instead. A listed merge reports
 * the files among the paths it changed relative to its first parent, which is what it brought onto
 * the branch.
 *
 * By steps: only the commits along first parents, each against its first parent, so that what a
 * merge brought counts once, as that merge.
 */
export async function commitsTouching(dir: string, from: string, to: string, paths: string[], bySteps = false): Promise<PathCommit[] | null> {
  if (paths.length === 0) return [];
  const pathspecs = paths.map((path) => `:(literal)${path}`);
  const along = bySteps ? ["--first-parent"] : [];
  const output = await git(dir, [
    "log",
    ...along,
    "-z",
    `--format=${RECORD}%H${FIELD}%cs${FIELD}%s`,
    "--name-only",
    "--diff-merges=first-parent",
    `${from}..${to}`,
    "--",
    ...pathspecs,
  ]);
  // --diff-merges=first-parent also lists the merges simplification skips, so rev-list decides which commits count.
  const simplified = await git(dir, ["rev-list", ...along, `${from}..${to}`, "--", ...pathspecs]);
  if (output === null || simplified === null) return null;
  const listed = new Set(simplified.split("\n"));
  return output
    .split(RECORD)
    .filter((record) => record.trim() !== "")
    .map((record) => {
      // -z ends the header with a NUL and each file name with one; git puts a newline before the first name.
      const [header, ...names] = record.split("\0");
      const [sha, date, subject] = header.split(FIELD);
      if (names.length > 0 && names[0].startsWith("\n")) names[0] = names[0].slice(1);
      return { sha, date, subject, files: names.filter((name) => name !== "") };
    })
    .filter((commit) => listed.has(commit.sha));
}

export const realOf = async (path: string): Promise<string> => realpath(path).catch(() => resolve(path));

/** The top folder of the working copy a directory lies in, or null. */
export async function repositoryTop(directory: string): Promise<string | null> {
  const top = await git(directory, ["rev-parse", "--show-toplevel"]);
  return top === null ? null : top.trim();
}

/** git's common folder, which a repository and each of its worktrees share. */
export async function sharedGitDir(directory: string): Promise<string | null> {
  const found = await git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return found === null ? null : realOf(found.trim());
}

/** The newest commit two revisions have in common, the first where git names several, or null. */
export async function mergeBase(dir: string, one: string, other: string): Promise<string | null> {
  const found = await git(dir, ["merge-base", one, other]);
  return found === null ? null : found.trim().split("\n")[0] || null;
}

/** Every newest commit two revisions have in common; none where git names none or cannot be asked. */
export async function mergeBases(dir: string, one: string, other: string): Promise<string[]> {
  const found = await git(dir, ["merge-base", "--all", one, other]);
  return found === null ? [] : found.split("\n").filter((base) => base !== "");
}

/** What a file holds at a commit, or null when the commit has no such file. */
export async function textAt(dir: string, revision: string, path: string): Promise<string | null> {
  return git(dir, ["cat-file", "blob", `${revision}:${path}`]);
}

/** Every file git keeps in a working copy, staged ones counted, or null when it cannot be asked. */
export async function keptFiles(dir: string): Promise<string[] | null> {
  try {
    const found = await git(dir, ["ls-files", "-z"]);
    return found === null ? null : found.split("\0").filter((name) => name !== "");
  } catch (error) {
    if (error instanceof GitWithheld) return null;
    throw error;
  }
}
