import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { git, resolveCommit } from "../knowledge/git.js";
import { findRepositories, mappedRepositories, type TestsForContext } from "../tests-for/command.js";
import { type Copies, inCopy } from "../tests-for/copies.js";

/**
 * The files of a project's repositories as they were when a task was claimed, so that its close can run
 * the proof on the code from before the work. Each repository's files, with what is not committed yet,
 * by this task or another, and without what git ignores, are written into git as one tree object through
 * an index of their own in a temporary folder. No commit, ref, branch or stash is made, the repository's
 * own index is only read, and no file of the person's is touched. Nothing refers to the tree, so git
 * lets it go by itself once the task's record no longer names it. The same trees tell a close whether
 * anything changed since the claim, by the rule of the same tree that tests-for/change.ts states.
 */

export interface KeptRepository {
  /** The repository's folder, from the codebases folder. */
  path: string;
  /** The working copy its files were read in, from the codebases folder, when that was not the repository. */
  copy?: string;
  tree: string;
  /** The commit it stood on, or null in a repository with none. */
  commit: string | null;
}

/** What a claim kept: the repositories, or why the proof of the task can be tried once only. */
export type ClaimedState = { at: string; repositories: KeptRepository[] } | { at: string; once: string; noCodebase?: true };

/** What a repository recorded inside another stands on, written into the index; false when git cannot write it. */
async function recordInner(repository: string, path: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const folder = join(repository, path);
  if ((await stat(folder).catch(() => null)) === null) return (await git(repository, ["update-index", "--force-remove", "--", path], env)) !== null;
  // A folder with no repository of its own keeps what is recorded; git would answer for the outer one there.
  if ((await stat(join(folder, ".git")).catch(() => null)) === null) return true;
  const head = (await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD"]))?.trim();
  return head !== undefined && (await git(repository, ["update-index", "--cacheinfo", `160000,${head},${path}`], env)) !== null;
}

/** One repository's files as a tree, or null when git cannot write it. */
export async function treeOfFiles(repository: string): Promise<string | null> {
  const folder = await mkdtemp(join(tmpdir(), "duncan-claim-"));
  try {
    const index = join(folder, "index");
    const own = (await git(repository, ["rev-parse", "--path-format=absolute", "--git-path", "index"]))?.trim();
    // The repository's index is copied, never written, so that the files git already hashed are not read again. The copy
    // keeps the time of the original, or git would trust an entry written in the same second as a change of its file.
    const original = own === undefined ? null : await stat(own).catch(() => null);
    if (own !== undefined && original?.isFile()) {
      await copyFile(own, index);
      await utimes(index, original.atime, original.mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    // add runs git inside a repository that is recorded in this one, and no option stops it: each is left out by
    // path, and the commit it stands on is written into the index instead.
    const listed = await git(repository, ["ls-files", "-s", "-z"], env);
    if (listed === null) return null;
    const inner = [...new Set(listed.split("\0").filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1)))];
    if ((await git(repository, ["add", "--all", "--", ".", ...inner.map((path) => `:(exclude,literal)${path}`)], env)) === null) return null;
    for (const path of inner) if (!(await recordInner(repository, path, env))) return null;
    return (await git(repository, ["write-tree"], env))?.trim() || null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The folder a kept repository's files were read in. */
export const keptFolder = (codebasesDir: string, kept: KeptRepository): string => resolve(codebasesDir, kept.copy ?? kept.path);

/** Keep the state of a project's repositories, each read in its working copy where one is given. */
export async function keepClaimedState(codebasesDir: string, project: string, now: Date = new Date(), copies?: Copies): Promise<ClaimedState> {
  const at = now.toISOString();
  const codebase = join(codebasesDir, project);
  if (!(await stat(codebase).then((entry) => entry.isDirectory(), () => false))) return { at, once: `the project has no codebase at codebases/${project}`, noCodebase: true };
  const found = await findRepositories(codebase).catch(() => []);
  if (found.length === 0) return { at, once: `codebases/${project} holds no git repository` };
  const repositories: KeptRepository[] = [];
  for (const repository of found) {
    const folder = inCopy(repository, copies);
    const tree = await treeOfFiles(folder);
    if (tree === null) return { at, once: `the files of ${relative(codebasesDir, folder)} could not be read into git` };
    const copy = folder === repository ? {} : { copy: relative(codebasesDir, folder) };
    repositories.push({ path: relative(codebasesDir, resolve(repository)), ...copy, tree, commit: await resolveCommit(folder, "HEAD") });
  }
  return { at, repositories };
}

/** Settings under which git takes two different files for one, or does not look at a file again. */
const HIDING_SETTINGS: [key: string, hides: RegExp][] = [
  ["core.fileMode", /^(false|no|off|0)$/i],
  ["core.symlinks", /^(false|no|off|0)$/i],
  ["core.trustctime", /^(false|no|off|0)$/i],
  ["core.checkStat", /^minimal$/i],
  ["core.autocrlf", /^(?!(false|no|off|0)?$)/i],
];
const CONVERTING_ATTRIBUTES = ["text", "eol", "crlf", "filter", "ident", "working-tree-encoding"];
const PATHS_AT_ONCE = 1000;

/** Whether git's tree of a repository shows every difference of the rule: the executable bit, links, and the bytes of each file as they lie on disk. */
async function treeShowsEveryDifference(repository: string): Promise<boolean> {
  for (const [key, hides] of HIDING_SETTINGS) {
    const value = await git(repository, ["config", "--get", key]);
    if (value !== null && hides.test(value.trim())) return false;
  }
  const listing = await git(repository, ["ls-files", "-z", "-v", "--cached", "--others", "--exclude-standard"]);
  if (listing === null) return false;
  const entries = listing.split("\0").filter((entry) => entry !== "");
  // A small letter marks a file git was told to take as unchanged, S one it was told to leave out of the folder.
  if (entries.some((entry) => /^[a-zS] /.test(entry))) return false;
  const paths = [...new Set(entries.map((entry) => entry.slice(2)))];
  for (let start = 0; start < paths.length; start += PATHS_AT_ONCE) {
    const answer = await git(repository, ["check-attr", "-z", ...CONVERTING_ATTRIBUTES, "--", ...paths.slice(start, start + PATHS_AT_ONCE)]);
    if (answer === null) return false;
    const values = answer.split("\0").filter((_part, at) => at % 3 === 2);
    if (values.some((value) => value !== "unspecified" && value !== "unset")) return false;
  }
  return true;
}

/**
 * Whether it is certain that nothing in a project's repositories changed since a claim: the claim kept a
 * tree for each of them, each is the tree of now, and git's trees show every difference there. A
 * repository nested in one is left out, as the rule leaves it out, unless the tests of the project run in
 * it: the claim kept no tree of that one, so nothing is certain.
 */
export async function unchangedSinceClaim(claimed: ClaimedState | undefined, context: Pick<TestsForContext, "codebasesDir" | "projectDir" | "copies">, project: string): Promise<boolean> {
  if (claimed === undefined || "once" in claimed || claimed.repositories.length === 0) return false;
  const { codebasesDir } = context;
  const found = await findRepositories(join(codebasesDir, project)).catch(() => []);
  const paths = found.map((repository) => relative(codebasesDir, resolve(repository))).sort();
  if (paths.join("\0") !== claimed.repositories.map((kept) => kept.path).sort().join("\0")) return false;
  const tested = await mappedRepositories(project, context).catch(() => null);
  if (tested === null || tested.some((repository) => !paths.includes(relative(codebasesDir, repository)))) return false;
  for (const kept of claimed.repositories) {
    const repository = keptFolder(codebasesDir, kept);
    // A claim read in another folder than the work is in says nothing of the work.
    if (repository !== resolve(inCopy(join(codebasesDir, kept.path), context.copies))) return false;
    if (!(await treeShowsEveryDifference(repository))) return false;
    const now = await treeOfFiles(repository);
    if (now === null || (await git(repository, ["diff-tree", "-r", "--quiet", "--ignore-submodules=all", kept.tree, now])) === null) return false;
  }
  return true;
}

/**
 * The line a claim gives when the proof can be tried once only. A project with no codebase says nothing here, since it
 * would say the same at every claim; the answer that closes its plan names its tasks as proven once only.
 */
export const triedOnceOnly = (state: ClaimedState): string | null => ("once" in state && state.noCodebase !== true ? `the proof of this task will be tried once only: ${state.once}` : null);
