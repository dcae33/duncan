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

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The project folder names directly under a projects folder, sorted; a missing folder holds none. */
function projectNamesIn(projectsDir: string): string[] {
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

/** The workspace holding a project's folder, or null when none does. Throws ProjectConflictError when more than one does. */
export function findProject(instance: LoadedInstance, name: string): ProjectRef | null {
  if (!isProjectName(name)) return null;
  const holders = instance.workspaces.filter((workspace) => isDirectory(join(workspace.projectsDir, name)));
  if (holders.length > 1) throw new ProjectConflictError(name, holders.map((workspace) => workspace.name));
  if (holders.length === 0) return null;
  const holder = holders[0];
  return {
    project: name,
    workspace: holder.name,
    boundary: holder.boundary,
    projectsDir: holder.projectsDir,
    dir: join(holder.projectsDir, name),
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
  if (workspaces === undefined || workspaces.length === 0 || !isProjectName(project)) return fallback;
  return workspaces.find((workspace) => isDirectory(join(workspace.projectsDir, project)))?.projectsDir ?? fallback;
}
