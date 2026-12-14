import { copyFile, lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { git } from "../knowledge/git.js";
import { fingerprint, readState } from "../tests-for/change.js";
import { linkInstalled } from "../tests-for/judge.js";
import type { FileState } from "../tests-for/passed.js";

/**
 * The reviewer's copy: a folder of the review's own that holds the repository's files as they are now
 * and is the session's working folder. It is not a clone, so no worktree entry or ref is added to the
 * repository. The installed packages are linked in, not copied, and the files git ignores are left out.
 */

export class ReviewCopyError extends Error {}

export interface ReviewerCopy {
  folder: string;
  /** The repository the copy was made from, whose ignore rules say what a build leaves behind. */
  repositoryDir: string;
  /** The files as they were copied, which the end of the session is compared with. */
  state: FileState;
}

const INSTALLED = "node_modules";

/** Make the copy; one that cannot be made leaves nothing behind. */
export async function makeReviewerCopy(repositoryDir: string, folder: string): Promise<ReviewerCopy> {
  try {
    await mkdir(dirname(folder), { recursive: true });
    await mkdir(folder);
  } catch (error) {
    throw new ReviewCopyError(`The reviewer's copy cannot be made in ${folder}: ${(error as NodeJS.ErrnoException).code === "EEXIST" ? "the folder exists" : (error as Error).message}`);
  }
  try {
    const state = await readState(repositoryDir);
    for (const path of Object.keys(state)) {
      const target = join(folder, path);
      await mkdir(dirname(target), { recursive: true });
      const source = join(repositoryDir, path);
      if ((await lstat(source)).isSymbolicLink()) await symlink(await readlink(source), target);
      else await copyFile(source, target);
    }
    const packageFolders = Object.keys(state).filter((path) => basename(path) === "package.json").map((path) => dirname(path).replace(/^\.$/, ""));
    await linkInstalled(repositoryDir, folder, packageFolders);
    return { folder, repositoryDir, state };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw new ReviewCopyError(`The reviewer's copy cannot be made in ${folder}: ${(error as Error).message}`);
  }
}

/** Every file of a folder from its top, the linked packages left out. */
async function filesUnder(folder: string, from = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(folder, from), { withFileTypes: true })) {
    const path = from === "" ? entry.name : `${from}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(folder, path)));
    else if (!(entry.isSymbolicLink() && entry.name === INSTALLED)) found.push(path);
  }
  return found;
}

const ASKED_AT_ONCE = 200;

/** The paths the repository ignores, such as what a build the reviewer ran left behind. */
async function ignoredBy(repositoryDir: string, paths: string[]): Promise<Set<string>> {
  const ignored = new Set<string>();
  for (let start = 0; start < paths.length; start += ASKED_AT_ONCE) {
    // Git answers with the ignored paths, and with nothing when none of them is.
    const answer = await git(repositoryDir, ["check-ignore", "--no-index", "--", ...paths.slice(start, start + ASKED_AT_ONCE)]);
    for (const path of (answer ?? "").split("\n")) if (path !== "") ignored.add(path);
  }
  return ignored;
}

/** The files the reviewer added or changed in its copy, from the top; a file the repository ignores is not one. */
export async function writtenFiles(copy: ReviewerCopy): Promise<string[]> {
  const written: string[] = [];
  for (const path of await filesUnder(copy.folder)) {
    if (copy.state[path] === undefined || copy.state[path] !== (await fingerprint(join(copy.folder, path)))) written.push(path);
  }
  const ignored = await ignoredBy(copy.repositoryDir, written.filter((path) => copy.state[path] === undefined));
  return written.filter((path) => !ignored.has(path)).sort();
}

/** Keep the files the reviewer wrote, with their paths, in a folder of the review's own, and remove the copy. Answers the kept paths. */
export async function keepWrittenAndClear(copy: ReviewerCopy, keepFolder: string): Promise<string[]> {
  try {
    const kept = (await writtenFiles(copy)).filter((path) => !path.split("/").includes(INSTALLED));
    for (const path of kept) {
      await mkdir(dirname(join(keepFolder, path)), { recursive: true });
      await copyFile(join(copy.folder, path), join(keepFolder, path));
    }
    return kept;
  } finally {
    await rm(copy.folder, { recursive: true, force: true });
  }
}
