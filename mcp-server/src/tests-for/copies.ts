import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { git } from "../knowledge/git.js";

/**
 * Working copies: a git worktree of a repository under codebases/{project} is that project's work too,
 * wherever it lies. Here are the one question git answers about a folder, the copies a plan's tasks
 * name, and the way from a folder under codebases to the same folder of a copy and back.
 */

/** For each repository under codebases that is read in a copy, the copy's top folder. Empty: codebases is read. */
export type Copies = ReadonlyMap<string, string>;

export interface CopiesContext {
  rootDir: string;
  codebasesDir: string;
  projectDir: (project: string) => string | null;
}

export interface WorkingCopy {
  project: string;
  /** The repository's folder under codebases. */
  repository: string;
  /** The copy's top folder. */
  copy: string;
}

export const isWithin = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

const realOf = async (path: string): Promise<string> => realpath(path).catch(() => resolve(path));

async function repositoryTop(directory: string): Promise<string | null> {
  const top = await git(directory, ["rev-parse", "--show-toplevel"]);
  return top === null ? null : top.trim();
}

async function sharedGitDir(directory: string): Promise<string | null> {
  const found = await git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return found === null ? null : realOf(found.trim());
}

/** The repositories under a project's codebases folder: the folder itself when it is one, else the folders in it that are. */
export async function findRepositories(codebase: string): Promise<string[]> {
  const own = await repositoryTop(codebase);
  if (own !== null && resolve(own) === resolve(codebase)) return [codebase];
  const found: string[] = [];
  for (const entry of await readdir(codebase, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const folder = join(codebase, entry.name);
    const top = await repositoryTop(folder);
    if (top !== null && resolve(top) === resolve(folder)) found.push(folder);
  }
  return found;
}

/** The nearest folder at or above a path that exists, so that a file not yet written is placed too. */
async function existingFolder(path: string): Promise<string> {
  let folder = resolve(path);
  while (!(await stat(folder).then((entry) => entry.isDirectory(), () => false)) && dirname(folder) !== folder) folder = dirname(folder);
  return folder;
}

async function projectsWithCode(context: CopiesContext): Promise<string[]> {
  const entries = await readdir(context.codebasesDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && context.projectDir(entry.name) !== null).map((entry) => entry.name);
}

/** The copy a path lies in, of a repository of the project given or of any project; null when it lies in none. */
export async function workingCopyOf(path: string, context: CopiesContext, project?: string): Promise<WorkingCopy | null> {
  const top = await repositoryTop(await existingFolder(path));
  if (top === null) return null;
  const shared = await sharedGitDir(top);
  if (shared === null) return null;
  for (const name of project === undefined ? await projectsWithCode(context) : [project]) {
    for (const repository of await findRepositories(join(context.codebasesDir, name))) {
      if ((await sharedGitDir(repository)) !== shared) continue;
      return (await realOf(repository)) === (await realOf(top)) ? null : { project: name, repository, copy: top };
    }
  }
  return null;
}

/** The same folder in the copy that is read in place of its repository, or the folder itself. */
export function inCopy(folder: string, copies: Copies | undefined): string {
  for (const [repository, copy] of copies ?? []) if (isWithin(repository, folder)) return join(copy, relative(repository, folder));
  return folder;
}

/** What the files a plan's tasks name say of where the work is. */
export interface NamedPlaces {
  /** One entry for each set of copies to read; a single empty one when codebases is read. */
  sets: Copies[];
  /** Whether a file of the project's codebases folder is named. */
  codebase: boolean;
}

export async function namedPlaces(project: string, files: readonly string[], context: CopiesContext): Promise<NamedPlaces> {
  const counts = new Map<string, Map<string, number>>();
  const known = new Map<string, WorkingCopy | null>();
  let codebase = false;
  for (const file of files) {
    const path = resolve(context.rootDir, file);
    const folder = await existingFolder(path);
    if (!known.has(folder)) known.set(folder, await workingCopyOf(folder, context, project));
    const found = known.get(folder);
    if (!found) {
      codebase ||= isWithin(join(context.codebasesDir, project), path);
      continue;
    }
    const copies = counts.get(found.repository) ?? new Map<string, number>();
    counts.set(found.repository, copies.set(found.copy, (copies.get(found.copy) ?? 0) + 1));
  }
  const ordered = [...counts].map(([repository, copies]) => ({ repository, copies: [...copies].sort((a, b) => b[1] - a[1]).map(([copy]) => copy) }));
  const length = Math.max(1, ...ordered.map((entry) => entry.copies.length));
  const sets = Array.from({ length }, (_unused, at) => new Map(ordered.map(({ repository, copies }) => [repository, copies[at] ?? copies[0]])));
  return { sets, codebase };
}

/** The places of a task: what its own files name, else, when they name no code at all, what the plan's files name. */
export async function placesOfTask(project: string, own: readonly string[], plan: readonly string[], context: CopiesContext): Promise<Copies[]> {
  const found = await namedPlaces(project, own, context);
  if (found.codebase || found.sets.some((copies) => copies.size > 0)) return found.sets;
  return (await namedPlaces(project, plan, context)).sets;
}

/** The places of the tasks in progress of a project's plans; codebases alone when none names a copy. */
export async function openPlaces(project: string, context: CopiesContext): Promise<Copies[]> {
  const projectDir = context.projectDir(project);
  const folder = projectDir === null ? null : join(projectDir, "state", "milestones");
  const found = new Map<string, Copies>();
  for (const name of folder === null ? [] : (await readdir(folder).catch(() => [] as string[])).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const state = await readFile(join(folder as string, name), "utf-8").then((text) => parseYaml(text) as { plan?: unknown; tasks?: Record<string, { status?: string }> }, () => null).catch(() => null);
    const open = Object.entries(state?.tasks ?? {}).filter(([, task]) => task?.status === "in_progress").map(([id]) => id);
    if (open.length === 0 || typeof state?.plan !== "string") continue;
    const planFile = join(projectDir as string, "plans", state.plan.endsWith(".md") ? state.plan : `${state.plan}.md`);
    const text = await readFile(planFile, "utf-8").catch(() => null);
    if (text === null) continue;
    const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
    const tasks = parsePlanTasks(text);
    const all = tasks.flatMap((task) => task.files ?? []);
    for (const id of open) {
      for (const copies of await placesOfTask(project, tasks.find((task) => task.task === id)?.files ?? [], all, context)) {
        found.set(JSON.stringify([...copies]), copies);
      }
    }
  }
  return found.size === 0 ? [new Map()] : [...found.values()];
}
