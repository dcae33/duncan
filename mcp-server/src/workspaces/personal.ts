import { relative, join, sep } from "node:path";
import { scopeOf, GLOBAL_SCOPE } from "../recall.js";
import type { Boundary, LoadedInstance, LoadedWorkspace } from "./instance.js";
import { ProjectConflictError, defaultWorkspace, findProject, listProjects, workspaceByName } from "./resolve.js";

/**
 * Where the personal files of each workspace live, and where a new fact is written.
 *
 * The personal layer is memory, profile, decisions, growth, tasks, inbox, journal and reports. In
 * workspace mode each workspace folder holds its own set; in legacy mode the one implicit workspace
 * holds them under assistant/, so every name below resolves to the path it always had. Operational
 * data (activity log, metrics, annotations, graph index, night shift, self-improving telemetry, eval
 * baselines, dashboard, screenshots) is per instance, stays under assistant/, and is not described
 * here: no path in this module points at it.
 *
 * Config-free like the modules beneath: the loaded instance arrives as an argument, nothing here
 * writes.
 */

/** The names of the personal files inside a workspace's personal folder. */
export const PERSONAL_NAMES = {
  memory: "memory",
  memoryIndex: "MEMORY.md",
  profile: "profile.md",
  decisions: "decisions",
  goals: join("growth", "goals.md"),
  tasks: "tasks.md",
  inbox: "inbox",
  journal: "journal",
  reports: "reports",
} as const;

/** One workspace's personal files, absolute. */
export interface PersonalLocations {
  workspace: string;
  boundary: Boundary;
  /** The personal folder: the workspace folder, or assistant/ in legacy mode. */
  dir: string;
  memoryDir: string;
  /** memory/MEMORY.md */
  memoryIndex: string;
  profile: string;
  /** The operator's own decisions (not a project's decisions folder). */
  decisionsDir: string;
  /** growth/goals.md */
  goals: string;
  tasks: string;
  inboxDir: string;
  journalDir: string;
  reportsDir: string;
}

/** The personal files of one workspace. */
export function personalLocations(workspace: Pick<LoadedWorkspace, "name" | "boundary" | "personalDir">): PersonalLocations {
  const dir = workspace.personalDir;
  const memoryDir = join(dir, PERSONAL_NAMES.memory);
  return {
    workspace: workspace.name,
    boundary: workspace.boundary,
    dir,
    memoryDir,
    memoryIndex: join(memoryDir, PERSONAL_NAMES.memoryIndex),
    profile: join(dir, PERSONAL_NAMES.profile),
    decisionsDir: join(dir, PERSONAL_NAMES.decisions),
    goals: join(dir, PERSONAL_NAMES.goals),
    tasks: join(dir, PERSONAL_NAMES.tasks),
    inboxDir: join(dir, PERSONAL_NAMES.inbox),
    journalDir: join(dir, PERSONAL_NAMES.journal),
    reportsDir: join(dir, PERSONAL_NAMES.reports),
  };
}

/** Every mounted workspace's personal files, in instance order: what a read covers. */
export function allPersonalLocations(instance: LoadedInstance): PersonalLocations[] {
  return instance.workspaces.map((workspace) => personalLocations(workspace));
}

/** The personal files of a named workspace. An unlisted name throws UnknownWorkspaceError. */
export function personalLocationsOf(instance: LoadedInstance, workspace: string): PersonalLocations {
  return personalLocations(workspaceByName(instance, workspace));
}

/** Why a write went where it did. Only "default-*" and "workspace" are choices the caller did not make by project. */
export type WriteReason =
  /** The caller named the workspace. */
  | "workspace"
  /** The fact is scoped to a project and exactly one workspace holds that project. */
  | "project"
  /** The fact is scoped to nothing. */
  | "default-unscoped"
  /** The fact names a project no workspace holds. */
  | "default-unresolved"
  /** The fact names a project that more than one workspace holds, so no workspace is clear. */
  | "default-conflict"
  /** The item being changed already sits in that workspace. */
  | "held";

export interface WriteTarget {
  locations: PersonalLocations;
  reason: WriteReason;
  /** The project the fact was scoped to, when it had one. */
  project?: string;
}

export interface WriteScope {
  /** A workspace the caller chose. Wins over the project; an unlisted name throws. */
  workspace?: string;
  /** The project the fact is about. */
  project?: string;
}

/**
 * Where a new personal fact is written: the named workspace, else the workspace of the project the
 * fact is scoped to when that project resolves, else the instance default. The default is the
 * fail-closed answer for anything with no clear workspace, and on the operator's laptop it is the
 * workspace that never leaves, so an unclear fact can never end up in one that may sync. A project
 * name two workspaces hold is not clear either, so it goes to the default and the reason says so.
 */
export function writeTarget(instance: LoadedInstance, scope: WriteScope = {}): WriteTarget {
  if (scope.workspace !== undefined && scope.workspace !== "") {
    return { locations: personalLocationsOf(instance, scope.workspace), reason: "workspace" };
  }
  const fallback = (reason: WriteReason): WriteTarget => ({
    locations: personalLocations(defaultWorkspace(instance)),
    reason,
    ...(scope.project === undefined || scope.project === "" ? {} : { project: scope.project }),
  });
  if (scope.project === undefined || scope.project === "") return fallback("default-unscoped");
  // Legacy mode has one workspace: nothing to look up.
  if (instance.mode === "legacy") return { locations: personalLocations(defaultWorkspace(instance)), reason: "project", project: scope.project };
  try {
    const found = findProject(instance, scope.project);
    if (found === null) return fallback("default-unresolved");
    return { locations: personalLocationsOf(instance, found.workspace), reason: "project", project: scope.project };
  } catch (error) {
    if (error instanceof ProjectConflictError) return fallback("default-conflict");
    throw error;
  }
}

/** The project names of every workspace, each once, sorted: the slugs a memory file name is scoped against. */
export function projectSlugs(instance: LoadedInstance): string[] {
  return [...new Set(listProjects(instance).map((ref) => ref.project))].sort();
}

/**
 * The project a memory file name scopes to, by the rule recall uses to select it (the name contains
 * one project's slug), or undefined when the name is global. Writing a fact where recall will look
 * for it keeps the two in step.
 */
export function memoryScopeOf(instance: LoadedInstance, fileName: string): string | undefined {
  const scope = scopeOf(fileName, projectSlugs(instance));
  return scope === GLOBAL_SCOPE ? undefined : scope;
}

/** A path relative to the root with forward slashes, for output and citations. */
export function rootRelative(instance: LoadedInstance, path: string): string {
  return relative(instance.rootDir, path).split(sep).join("/");
}
