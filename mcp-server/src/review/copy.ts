import { existsSync, constants, type Dirent } from "node:fs";
import { chmod, copyFile, lstat, mkdir, open, readdir, readlink, realpath, rm, symlink, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { releaseLock, tryLock } from "../heavy/registry.js";
import { git } from "../knowledge/git.js";
import { removeTree } from "../utils/remove-tree.js";
import { fingerprint, readState } from "../tests-for/change.js";
import { linkInstalled } from "../tests-for/judge.js";
import type { FileState } from "../tests-for/passed.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The reviewer's copy: a folder of the review's own that holds the repository's files as they are now
 * and is the session's working folder. It is not a clone, so no worktree entry or ref is added to the
 * repository. The installed packages are linked in, not copied, and the files git ignores are left out.
 */

export class ReviewCopyError extends Error {}

const INSTALLED = "node_modules";

export const COPY_FOLDER_PREFIX = "duncan-review-";

export interface ReviewerCopy {
  folder: string;
  /** The repository the copy was made from, whose ignore rules say what a build leaves behind. */
  repositoryDir: string;
  /** The files as they were copied, which the end of the session is compared with. */
  state: FileState;
}

const isUnder = (folder: string, holder: string): boolean => folder === holder || folder.startsWith(`${holder}${sep}`);

/** The folders at the install's top that hold work and no record of the install: its codebases, its engine and, inside .ai, the scratch folder with the worktrees. */
const WORK_FOLDERS: readonly string[] = ["codebases", "engine", join(".ai", "scratch")];

/** Whether a folder a link leads to is installed packages and nothing that must stay out of the reviewer's view. */
function mayBeShown(real: string, held: readonly string[], install: string): boolean {
  if (basename(real) !== INSTALLED || real.split(sep).includes(".git")) return false;
  if (held.some((folder) => isUnder(folder, real))) return false;
  return !isUnder(real, install) || WORK_FOLDERS.some((folder) => isUnder(real, join(install, folder)));
}

/**
 * For a session that is not shown the repository: each link to installed packages points at the folder
 * itself, and those folders are answered, to be shown to it. A link that may not be shown is taken out.
 */
export async function installedPackages(copy: ReviewerCopy, rootDir: string): Promise<string[]> {
  const held = await Promise.all([copy.repositoryDir, rootDir].map((folder) => realpath(folder)));
  const found: string[] = [];
  for (const path of Object.keys(copy.state).filter((file) => basename(file) === "package.json")) {
    const link = join(copy.folder, dirname(path), INSTALLED);
    if (!(await lstat(link).then((entry) => entry.isSymbolicLink(), () => false))) continue;
    const real = await realpath(link).catch(() => null);
    await unlink(link);
    if (real === null || !mayBeShown(real, held, held[1])) continue;
    await symlink(real, link);
    found.push(real);
  }
  return found;
}

/** What a session without the install is given to read beside its copy: the text of the change and copies of the documents, in a folder of the review's own. */
export async function makeGivenFolder(folder: string, changeText: string, documents: readonly string[]): Promise<{ changeFile: string; documents: string[] }> {
  await mkdir(folder);
  // What marks a folder as a root, for the commands the session runs.
  await mkdir(join(folder, ".ai"));
  const changeFile = join(folder, "change.diff");
  writePlain(changeFile, changeText, { within: folder });
  const copies: string[] = [];
  for (const document of documents) {
    // Under the name of its folder, since a spec and a plan may be named alike.
    const copy = join(folder, basename(dirname(document)), basename(document));
    await mkdir(dirname(copy), { recursive: true });
    await copyFile(document, copy);
    copies.push(copy);
  }
  return { changeFile, documents: copies };
}

/** What of the engine a session without the install is shown: what the line for tests runs, and every file the guard on heavy commands loads. */
export function engineFiles(engineDir: string, cliPath: string): string[] {
  const builtPackage = dirname(dirname(cliPath));
  return [join(builtPackage, "dist"), join(builtPackage, "node_modules"), join(builtPackage, "package.json"), join(engineDir, "mcp-server", "dist-hooks"), join(engineDir, "mcp-server", "dist"), join(engineDir, ".claude", "hooks")].filter((path) => existsSync(path));
}

/** Held in the folder a review keeps under the install, for as long as its session and its copies are there. */
export const RUNNING_LOCK = "running.lock";

/**
 * Take away the copies of this install's reviews that run no more. A copy is this install's when the
 * install holds a folder of its name, and its review runs while the lock in that folder is held.
 */
export async function clearAbandonedCopies(reviews: string, copies: string): Promise<void> {
  for (const name of await readdir(reviews).catch(() => [] as string[])) {
    const copy = join(copies, `${COPY_FOLDER_PREFIX}${name}`);
    const left = [copy, `${copy}-given`].filter((folder) => existsSync(folder));
    const lock = join(reviews, name, RUNNING_LOCK);
    if (left.length === 0 || !tryLock(lock, Number.POSITIVE_INFINITY)) continue;
    try {
      for (const folder of left) await removeTree(folder).catch(() => undefined);
    } finally {
      releaseLock(lock);
    }
  }
}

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

/** A path that could not be read or kept, and why. */
type Passed = [path: string, error: unknown];

interface Entry {
  path: string;
  isFile: boolean;
}

/** Every entry of a folder from its top that is no folder, the linked packages left out. A link is never followed, and a folder that cannot be read is passed over into `unread`. */
async function filesUnder(folder: string, unread: Passed[], from = ""): Promise<Entry[]> {
  const found: Entry[] = [];
  const here = join(folder, from);
  let entries: Dirent[];
  try {
    // The copy is the review's own: a folder the session closed is opened, so that what it wrote there is read and can be removed.
    const { mode } = await lstat(here);
    if ((mode & 0o700) !== 0o700) await chmod(here, mode | 0o700);
    entries = await readdir(here, { withFileTypes: true });
  } catch (error) {
    unread.push([from, error]);
    return found;
  }
  for (const entry of entries) {
    const path = from === "" ? entry.name : `${from}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(folder, unread, path)));
    else if (!(entry.isSymbolicLink() && entry.name === INSTALLED)) found.push({ path, isFile: entry.isFile() });
  }
  return found;
}

const NAMED_CHARS = 150;

/** The line of the kept list for what was not kept, short also where the path is long. */
function notKeptLine([path, error]: Passed): string {
  const { code, message } = error as NodeJS.ErrnoException;
  const why = code === "ENAMETOOLONG" ? "it is nested deeper than a path can name" : message;
  return `${path.length > NAMED_CHARS ? `${path.slice(0, NAMED_CHARS)}...` : path} (not kept: ${why})`;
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

const isOwn = (path: string): boolean => !path.split("/").includes(INSTALLED);

/** What the reviewer added or changed in its copy, from the top and in order, leaving out what the repository ignores. */
async function writtenEntries(copy: ReviewerCopy, unread: Passed[]): Promise<Entry[]> {
  const written: Entry[] = [];
  for (const entry of await filesUnder(copy.folder, unread)) {
    const before = copy.state[entry.path];
    // A pipe or a device has no fingerprint, and is written by the session when it had none before either.
    if (before === undefined || before !== (await fingerprint(join(copy.folder, entry.path)))) written.push(entry);
  }
  const asked = [...written.map(({ path }) => path).filter((path) => copy.state[path] === undefined), ...unread.map(([path]) => path).filter((path) => path !== "")];
  const ignored = await ignoredBy(copy.repositoryDir, asked);
  unread.splice(0, unread.length, ...unread.filter(([path]) => !ignored.has(path) && isOwn(path)));
  return written.filter(({ path }) => !ignored.has(path) && isOwn(path)).sort((first, second) => (first.path < second.path ? -1 : 1));
}

/** The files the reviewer added or changed in its copy; what is no file, such as a link or a pipe, is not one. */
export async function writtenFiles(copy: ReviewerCopy): Promise<string[]> {
  return (await writtenEntries(copy, [])).filter(({ isFile }) => isFile).map(({ path }) => path);
}

/** What is kept of one written path: the content of a plain file, and otherwise a line that says what stood there. Nothing is followed. */
async function readWritten(path: string): Promise<{ content: string | Uint8Array; mode?: number }> {
  const NOT_PLAIN = { content: "This was no plain file, so it was not read.\n" };
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const found = await file.stat();
    return found.isFile() ? { content: await file.readFile(), mode: found.mode & 0o777 } : NOT_PLAIN;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === "ELOOP") return { content: `This was a link to ${(await readlink(path)).replace(/[\r\n]+/g, " ")}, which was not followed.\n` };
    return code === "ENXIO" ? NOT_PLAIN : { content: `This could not be read: ${message}.\n` };
  } finally {
    await file?.close();
  }
}

/**
 * Keep the files the reviewer wrote, with their paths, in a folder of the review's own, and remove the
 * copy. Answers the kept paths. What is no file is named in `noFile`, with a line kept in its place.
 */
export async function keepWrittenAndClear(copy: ReviewerCopy, keepFolder: string, noFile: string[] = []): Promise<string[]> {
  try {
    const kept: string[] = [];
    const unread: Passed[] = [];
    const written = await writtenEntries(copy, unread);
    noFile.push(...written.filter(({ isFile }) => !isFile).map(({ path }) => path));
    // A folder that cannot be made fails the keeping as a whole, which the caller puts on the record.
    if (written.length > 0) await mkdir(keepFolder, { recursive: true });
    for (const { path } of written) {
      try {
        const { content, mode } = await readWritten(join(copy.folder, path));
        await mkdir(dirname(join(keepFolder, path)), { recursive: true });
        writePlain(join(keepFolder, path), content, mode === undefined ? {} : { mode });
        kept.push(path);
      } catch (error) {
        // Named and passed over: the answer of a session that was paid for stands.
        kept.push(notKeptLine([path, error]));
      }
    }
    return [...kept, ...unread.map(notKeptLine)];
  } finally {
    // What cannot be removed now is left for the next review to take away.
    await removeTree(copy.folder).catch(() => undefined);
  }
}
