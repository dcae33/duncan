import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { git, isAncestor } from "../knowledge/git.js";
import { detectRunner } from "../tests-for/pick.js";
import { type CopiesContext, findRepositories, isWithin, workingCopyOf } from "../tests-for/copies.js";

/**
 * Where the work of a review with marks lies and where its change starts: the one folder that the plan's
 * files name, and the point where the main branch parts from it, read without asking the network.
 */

/** For each repository under the project's codebase that the files name, the folders it is worked in: itself, or working copies. */
export async function foldersNamed(project: string, files: readonly string[], context: CopiesContext): Promise<Map<string, Set<string>>> {
  const codebase = join(context.codebasesDir, project);
  const repositories = await findRepositories(codebase);
  const known = new Map<string, Awaited<ReturnType<typeof workingCopyOf>>>();
  const named = new Map<string, Set<string>>();
  const add = (repository: string, folder: string): void => void named.set(repository, (named.get(repository) ?? new Set()).add(folder));
  for (const file of files) {
    const path = resolve(context.rootDir, file);
    const parent = dirname(path);
    if (!known.has(parent)) known.set(parent, await workingCopyOf(parent, context, project));
    const copy = known.get(parent);
    if (copy) add(copy.repository, copy.copy);
    else if (isWithin(codebase, path)) {
      const holding = repositories.filter((repository) => isWithin(repository, path)).sort((first, second) => second.length - first.length)[0];
      if (holding !== undefined) add(holding, holding);
    }
  }
  return named;
}

export interface MainParting {
  /** The commit where the folder's commit and the main branch part, or null when no main branch is known. */
  point: string | null;
  /** The point comes from a main branch of this machine, since origin has none. */
  isLocal: boolean;
  /** Whether the folder stands on the main branch itself, where nothing is taken in from another. */
  onMain: boolean;
}

const MAIN_NAMES = ["main", "master"];

/**
 * The main branch as this machine holds it: what origin names as its head, and origin's main or master as
 * last fetched. Only where origin has none, the local main or master, which anyone here can move. Of the
 * points where HEAD parts from them the latest is taken.
 */
export async function mainParting(folder: string): Promise<MainParting> {
  const current = (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() ?? "";
  const originHead = (await git(folder, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]))?.trim();
  const onMain = MAIN_NAMES.includes(current) || originHead === `refs/remotes/origin/${current}`;
  const latestParting = async (names: (string | undefined)[]): Promise<string | null> => {
    let point: string | null = null;
    for (const name of new Set(names)) {
      if (name === undefined || name === `refs/heads/${current}`) continue;
      const parted = (await git(folder, ["merge-base", "HEAD", name]))?.trim();
      if (parted && (point === null || (await isAncestor(folder, point, parted)))) point = parted;
    }
    return point;
  };
  const fromOrigin = await latestParting([originHead, ...MAIN_NAMES.map((name) => `refs/remotes/origin/${name}`)]);
  const point = fromOrigin ?? (await latestParting(MAIN_NAMES.map((name) => `refs/heads/${name}`)));
  return { point, onMain, isLocal: fromOrigin === null && point !== null };
}

const NAMED_AT_MOST = 10;

export interface LeftOut {
  commits: number;
  /** The newest of them, each with its short id and subject. */
  first: string[];
}

/** The commits made since the plan's first claim that a start leaves out, or null when it leaves out none. */
export async function leftOutBy(folder: string, claimedAt: string, start: string): Promise<LeftOut | null> {
  const listing = await git(folder, ["log", "--format=%h %s", `${claimedAt}..${start}`, "--"]);
  const lines = (listing ?? "").split("\n").filter((line) => line !== "");
  return lines.length === 0 ? null : { commits: lines.length, first: lines.slice(0, NAMED_AT_MOST) };
}

export const shortCommit = (commit: string): string => commit.slice(0, 12);

/** Whether a test runner that Duncan runs is known for any of the changed files, by the nearest package above each. */
export function knowsRunner(folder: string, paths: readonly string[]): boolean {
  return paths.some((path) => {
    let at = dirname(join(folder, path));
    while (at !== folder && at.startsWith(folder) && !existsSync(join(at, "package.json"))) at = dirname(at);
    return detectRunner(at) === "jest";
  });
}
