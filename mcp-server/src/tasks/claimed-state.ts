import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { git, resolveCommit } from "../knowledge/git.js";
import { findRepositories } from "../tests-for/command.js";

/**
 * The files of a project's repositories as they were when a task was claimed, so that its close can run
 * the proof on the code from before the work. Each repository's files, with what is not committed yet,
 * by this task or another, and without what git ignores, are written into git as one tree object through
 * an index of their own in a temporary folder. No commit, ref, branch or stash is made, the repository's
 * own index is only read, and no file of the person's is touched. Nothing refers to the tree, so git
 * lets it go by itself once the task's record no longer names it.
 */

export interface KeptRepository {
  /** The repository's folder, from the codebases folder. */
  path: string;
  tree: string;
  /** The commit it stood on, or null in a repository with none. */
  commit: string | null;
}

/** What a claim kept: the repositories, or why the proof of the task can be tried once only. */
export type ClaimedState = { at: string; repositories: KeptRepository[] } | { at: string; once: string; noCodebase?: true };

/** One repository's files as a tree, or null when git cannot write it. */
export async function treeOfFiles(repository: string): Promise<string | null> {
  const folder = await mkdtemp(join(tmpdir(), "duncan-claim-"));
  try {
    const index = join(folder, "index");
    const own = (await git(repository, ["rev-parse", "--path-format=absolute", "--git-path", "index"]))?.trim();
    // The repository's index is copied, never written, so that the files git already hashed are not read again. The copy
    // keeps the time of the original, or git would trust an entry written in the same second as a change of its file.
    const original = own === undefined ? null : await stat(own).catch(() => null);
    if (own !== undefined && original !== null) {
      await copyFile(own, index);
      await utimes(index, original.atime, original.mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    if ((await git(repository, ["add", "--all", "--", "."], env)) === null) return null;
    return (await git(repository, ["write-tree"], env))?.trim() || null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Keep the state of a project's repositories under the codebases folder. */
export async function keepClaimedState(codebasesDir: string, project: string, now: Date = new Date()): Promise<ClaimedState> {
  const at = now.toISOString();
  const codebase = join(codebasesDir, project);
  if (!(await stat(codebase).then((entry) => entry.isDirectory(), () => false))) return { at, once: `the project has no codebase at codebases/${project}`, noCodebase: true };
  const found = await findRepositories(codebase).catch(() => []);
  if (found.length === 0) return { at, once: `codebases/${project} holds no git repository` };
  const repositories: KeptRepository[] = [];
  for (const repository of found) {
    const tree = await treeOfFiles(repository);
    if (tree === null) return { at, once: `the files of ${relative(codebasesDir, repository)} could not be read into git` };
    repositories.push({ path: relative(codebasesDir, resolve(repository)), tree, commit: await resolveCommit(repository, "HEAD") });
  }
  return { at, repositories };
}

/**
 * The line a claim gives when the proof can be tried once only. A project with no codebase says nothing here, since it
 * would say the same at every claim; the answer that closes its plan names its tasks as proven once only.
 */
export const triedOnceOnly = (state: ClaimedState): string | null => ("once" in state && state.noCodebase !== true ? `the proof of this task will be tried once only: ${state.once}` : null);
