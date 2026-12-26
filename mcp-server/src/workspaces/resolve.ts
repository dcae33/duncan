import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import type { Boundary, LoadedInstance, LoadedWorkspace } from "./instance.js";

/**
 * Finding projects across the mounted workspaces.
 *
 * Project names are unique across workspaces, so a project is found by name in whichever workspace
 * holds its folder. A name present in more than one workspace is a conflict and is never resolved by
 * picking one: the resolver throws, naming both workspaces. A project that does not exist yet goes
 * to the default workspace (or to a named one, for init).
 *
 * Synchronous and file-system only, because the path helpers that sit on top of it are synchronous.
 * Config-free: the loaded instance arrives as an argument. In legacy mode there is one workspace and
 * every function reduces to today's single projects folder.
 */

/** A workspace as mounted: its folders and boundary, and whether new data goes there by default. */
export interface MountedWorkspace extends LoadedWorkspace {
  isDefault: boolean;
}

/** A project and the workspace that holds it. */
export interface ProjectRef {
  project: string;
  workspace: string;
  boundary: Boundary;
  /** The projects folder the project sits in. */
  projectsDir: string;
  /** The project's own folder. */
  dir: string;
}

export interface ProjectConflict {
  project: string;
  workspaces: string[];
}

/** Thrown for a project name that exists in more than one workspace. */
export class ProjectConflictError extends Error {
  readonly project: string;
  readonly workspaces: string[];
  constructor(project: string, workspaces: string[]) {
    super(
      `Project "${project}" exists in more than one workspace (${workspaces.join(", ")}). ` +
        `Project names are unique across workspaces and the engine never picks one: rename or move one of them.`,
    );
    this.name = "ProjectConflictError";
    this.project = project;
    this.workspaces = workspaces;
  }
}

/** Thrown for a way of writing a name that two projects answer to. */
export class AmbiguousProjectError extends Error {
  constructor(asked: string, projects: string[]) {
    super(`Project "${asked}" could be ${projects.map((project) => `"${project}"`).join(" or ")}. Write the name exactly as its folder is called.`);
    this.name = "AmbiguousProjectError";
  }
}

/** Whether an error refuses a project's name, so that a command answers with its message. */
export const isProjectNameRefusal = (error: unknown): error is Error => error instanceof ProjectConflictError || error instanceof AmbiguousProjectError;

/** Thrown for a workspace name the instance does not list. */
export class UnknownWorkspaceError extends Error {
  constructor(workspace: string, listed: string[]) {
    super(`Unknown workspace "${workspace}" (mounted: ${listed.join(", ")})`);
    this.name = "UnknownWorkspaceError";
  }
}

/** The mounted workspaces in instance order. */
export function mountedWorkspaces(instance: LoadedInstance): MountedWorkspace[] {
  return instance.workspaces.map((workspace) => ({ ...workspace, isDefault: workspace.name === instance.default }));
}

export function workspaceByName(instance: LoadedInstance, name: string): MountedWorkspace {
  const found = mountedWorkspaces(instance).find((workspace) => workspace.name === name);
  if (!found) throw new UnknownWorkspaceError(name, instance.workspaces.map((workspace) => workspace.name));
  return found;
}

export function defaultWorkspace(instance: LoadedInstance): MountedWorkspace {
  return workspaceByName(instance, instance.default);
}

/** Every mounted workspace's projects folder, in instance order. */
export function projectsDirs(instance: LoadedInstance): string[] {
  return instance.workspaces.map((workspace) => workspace.projectsDir);
}

/** A name that can be a folder directly under a projects folder: no separators, not hidden. */
export function isProjectName(name: string): boolean {
  return typeof name === "string" && name !== "" && !name.includes("/") && !name.includes("\\") && !name.startsWith(".");
}

function isDirectoryEntry(dir: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(dir, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

/** The project folder names directly under a projects folder, sorted; a missing folder holds none. */
export function projectNamesIn(projectsDir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => isProjectName(entry.name) && isDirectoryEntry(projectsDir, entry))
    .map((entry) => entry.name)
    .sort();
}

/** A project's name as it is compared: small letters, with a space, a dash and an underscore alike. */
export function foldProjectName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

/** The exact name wins, and two names that fold to the asked one are refused, so that none is picked by chance. */
function folderNamed<Folder extends { projectsDir: string }>(folders: readonly Folder[], asked: string): { project: string; holders: Folder[] } {
  if (!isProjectName(asked)) return { project: asked, holders: [] };
  // Read from the folder's list: on Windows and on a Mac a folder is found under any case of its name.
  const holding = (project: string): Folder[] => folders.filter((folder) => projectNamesIn(folder.projectsDir).includes(project));
  const exact = holding(asked);
  if (exact.length > 0) return { project: asked, holders: exact };
  const wanted = foldProjectName(asked);
  const alike = [...new Set(folders.flatMap((folder) => projectNamesIn(folder.projectsDir)))].filter((project) => foldProjectName(project) === wanted).sort();
  if (alike.length > 1) throw new AmbiguousProjectError(asked, alike);
  return alike.length === 0 ? { project: asked, holders: [] } : { project: alike[0], holders: holding(alike[0]) };
}

/** How many letters have to change to make one name of the other. */
function lettersApart(from: string, to: string): number {
  let row = Array.from({ length: to.length + 1 }, (_, at) => at);
  for (let at = 1; at <= from.length; at += 1) {
    const next = [at];
    for (let other = 1; other <= to.length; other += 1) {
      next.push(Math.min(row[other] + 1, next[other - 1] + 1, row[other - 1] + (from[at - 1] === to[other - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[to.length];
}

const NEAREST_SHOWN = 3;

/** The few of the names that are nearest to the one asked for, the nearest first. */
export function nearestNames(asked: string, names: readonly string[]): string[] {
  const wanted = foldProjectName(asked);
  const distance = (name: string): number => {
    const folded = foldProjectName(name);
    const isPart = wanted !== "" && (folded.includes(wanted) || wanted.includes(folded));
    return isPart ? 0 : lettersApart(wanted, folded) / Math.max(wanted.length, folded.length);
  };
  return names
    .map((name) => ({ name, distance: distance(name) }))
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, NEAREST_SHOWN)
    .map(({ name }) => name);
}

/** What is said of a project no folder holds: that it was not found, and the nearest names there are. */
export function projectNotFound(asked: string, folders: readonly { projectsDir: string }[]): string {
  const nearest = nearestNames(asked, [...new Set(folders.flatMap((folder) => projectNamesIn(folder.projectsDir)))]);
  return `Project "${asked}" not found${nearest.length === 0 ? "" : `. The nearest names: ${nearest.join(", ")}`}`;
}

/** Every project of every workspace, workspace by workspace in instance order, each sorted by name. A conflicted name appears once per workspace holding it. */
export function listProjects(instance: LoadedInstance): ProjectRef[] {
  const refs: ProjectRef[] = [];
  for (const workspace of instance.workspaces) {
    for (const project of projectNamesIn(workspace.projectsDir)) {
      refs.push({
        project,
        workspace: workspace.name,
        boundary: workspace.boundary,
        projectsDir: workspace.projectsDir,
        dir: join(workspace.projectsDir, project),
      });
    }
  }
  return refs;
}

/** Names present in more than one workspace, with the workspaces holding each, sorted by name. */
export function findConflicts(instance: LoadedInstance): ProjectConflict[] {
  const holders = new Map<string, string[]>();
  for (const ref of listProjects(instance)) holders.set(ref.project, [...(holders.get(ref.project) ?? []), ref.workspace]);
  return [...holders.entries()]
    .filter(([, workspaces]) => workspaces.length > 1)
    .map(([project, workspaces]) => ({ project, workspaces }))
    .sort((a, b) => a.project.localeCompare(b.project));
}

/** The project an asked name means, or null when no workspace holds it. Throws a refusal (isProjectNameRefusal) where it could be two. */
export function findProject(instance: LoadedInstance, name: string): ProjectRef | null {
  const { project, holders } = folderNamed(instance.workspaces, name);
  if (holders.length > 1) throw new ProjectConflictError(project, holders.map((workspace) => workspace.name));
  if (holders.length === 0) return null;
  const holder = holders[0];
  return {
    project,
    workspace: holder.name,
    boundary: holder.boundary,
    projectsDir: holder.projectsDir,
    dir: join(holder.projectsDir, project),
  };
}

/** The projects folder new projects are created in: the default workspace's, or the named workspace's. */
export function projectsDirForNew(instance: LoadedInstance, workspace?: string): string {
  return (workspace === undefined ? defaultWorkspace(instance) : workspaceByName(instance, workspace)).projectsDir;
}

/**
 * The projects folder a project's path is built from: the holder's, or the default workspace's for
 * a project that does not exist yet (so creating one still lands in the default). Legacy mode answers
 * without touching the disk.
 */
export function projectsDirOf(instance: LoadedInstance, project: string): string {
  if (instance.mode === "legacy") return instance.workspaces[0].projectsDir;
  return findProject(instance, project)?.projectsDir ?? defaultWorkspace(instance).projectsDir;
}

/**
 * The workspaces as the config-free subsystems receive them: a name and a projects folder. Present
 * only in workspace mode; absent means legacy mode, where the one projects folder they were handed
 * is the whole story and nothing is tagged.
 */
export interface WorkspaceFolder {
  readonly name: string;
  readonly projectsDir: string;
  /**
   * The workspace's personal folder (memory, profile, decisions, ...), for the subsystems that read the
   * personal layer. Optional so a caller that only lists projects can leave it out.
   */
  readonly personalDir?: string;
  /** How far the workspace's data may travel; recall labels each workspace's memory with it. */
  readonly boundary?: Boundary;
}

/** A project's folder as an enumerating subsystem walks it, with the workspace tag in workspace mode only. */
export interface ProjectFolder {
  readonly project: string;
  /** The projects folder the project sits in. */
  readonly projectsDir: string;
  /** The workspace that holds it; absent in legacy mode. */
  readonly workspace?: string;
}

/**
 * The projects folders to walk: every workspace's in workspace mode, the one folder handed over in
 * legacy mode (an absent or empty workspace list).
 */
export function foldersToWalk(projectsDir: string, workspaces?: readonly WorkspaceFolder[]): { projectsDir: string; workspace?: string }[] {
  if (workspaces === undefined || workspaces.length === 0) return [{ projectsDir }];
  return workspaces.map((workspace) => ({ projectsDir: workspace.projectsDir, workspace: workspace.name }));
}

/**
 * The folder a project's files are under for a caller handed a workspace list: the first workspace
 * holding the project's folder, else the fallback (legacy mode, or a project nobody holds yet).
 * The config-free counterpart of projectsDirOf.
 */
export function projectsDirAmong(project: string, fallback: string, workspaces?: readonly WorkspaceFolder[]): string {
  return folderNamed(workspaces ?? [], project).holders[0]?.projectsDir ?? fallback;
}

/** The project an asked name means among folders handed over, and every folder that holds it. The config-free counterpart of findProject. */
export function projectAmong(asked: string, projectsDir: string, workspaces?: readonly WorkspaceFolder[]): { project: string; holders: { projectsDir: string; workspace?: string }[] } {
  return folderNamed(foldersToWalk(projectsDir, workspaces), asked);
}
