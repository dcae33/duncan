import { relative, sep } from "node:path";
import { CommandError } from "../commands/core.js";
import { readRecord } from "../release/record.js";
import type { Boundary, LoadedInstance } from "./instance.js";
import { ProjectConflictError, findConflicts, findProject, isProjectNameRefusal, listProjects, mountedWorkspaces, projectNotFound, type ProjectConflict, type WorkspaceFolder } from "./resolve.js";

/**
 * The answers of the read-only workspace commands (workspaces, where), as plain functions over a
 * loaded instance. The CLI prints them; the tests call them. Config-free like the modules beneath.
 */

/**
 * The mounted workspaces for a read-only command context (commands/read-only.ts RepoContext) or an
 * eval surface: present in workspace mode, so the cores read each project from its own workspace and
 * tag enumerations; absent in legacy mode, where nothing changes.
 */
export function workspaceContext(instance: LoadedInstance | undefined): { workspaces?: WorkspaceFolder[] } {
  // A config double that carries no instance is legacy mode, as everywhere else.
  return instance?.mode === "instance"
    ? {
        workspaces: instance.workspaces.map((workspace) => ({
          name: workspace.name,
          projectsDir: workspace.projectsDir,
          personalDir: workspace.personalDir,
          boundary: workspace.boundary,
        })),
      }
    : {};
}

export interface WorkspacesReport {
  /** "instance" when instance.yaml is mounted, "legacy" when it is absent (one implicit workspace named main). */
  mode: "instance" | "legacy";
  /** The workspace new data goes to. */
  default: string;
  workspaces: {
    name: string;
    sphere: string;
    boundary: Boundary;
    /** The folder relative to the root, forward slashes; "." for the legacy workspace. */
    path: string;
    /** True for the default workspace. */
    isDefault: boolean;
    /** Number of project folders in the workspace's projects folder. */
    projects: number;
    description?: string;
  }[];
  /** Project names present in more than one workspace; empty when the names are unique, as they must be. */
  conflicts: ProjectConflict[];
  engine: {
    /** The folder the engine's files are read from, absolute. */
    dir: string;
    /** The engine version instance.yaml records, when it records one. */
    version?: string;
    /** "root" when the engine sits at the root (the single-root layout), "own-folder" when it sits in engine/{version}/. */
    layout: "root" | "own-folder";
    /** The release the engine folder's record names, when it carries one. */
    release?: { version: string; commit: string };
  };
}

export function workspacesReport(instance: LoadedInstance, engineDir: string): WorkspacesReport {
  const record = readRecord(engineDir);
  const counts = new Map<string, number>();
  for (const ref of listProjects(instance)) counts.set(ref.workspace, (counts.get(ref.workspace) ?? 0) + 1);
  return {
    mode: instance.mode,
    default: instance.default,
    workspaces: mountedWorkspaces(instance).map((workspace) => ({
      name: workspace.name,
      sphere: workspace.sphere,
      boundary: workspace.boundary,
      path: workspace.path,
      isDefault: workspace.isDefault,
      projects: counts.get(workspace.name) ?? 0,
      ...(workspace.description === undefined ? {} : { description: workspace.description }),
    })),
    conflicts: findConflicts(instance),
    engine: {
      dir: engineDir,
      ...(instance.engine?.version === undefined ? {} : { version: instance.engine.version }),
      layout: engineDir === instance.rootDir ? "root" : "own-folder",
      ...(record === null ? {} : { release: { version: record.version, commit: record.commit } }),
    },
  };
}

export interface WhereReport {
  project: string;
  workspace: string;
  boundary: Boundary;
  /** The project folder relative to the root, forward slashes. */
  path: string;
  /** The project folder, absolute. */
  dir: string;
}

/** A project's folder and workspace. A name no workspace holds, or two do, is a CommandError. */
export function whereReport(instance: LoadedInstance, project: unknown): WhereReport {
  if (typeof project !== "string" || project === "") throw new CommandError("Missing required: project");
  let ref;
  try {
    ref = findProject(instance, project);
  } catch (error) {
    if (isProjectNameRefusal(error)) throw new CommandError(error.message);
    throw error;
  }
  if (ref === null) throw new CommandError(projectNotFound(project, instance.workspaces));
  return {
    project: ref.project,
    workspace: ref.workspace,
    boundary: ref.boundary,
    path: relative(instance.rootDir, ref.dir).split(sep).join("/"),
    dir: ref.dir,
  };
}

/** The commands that work on a project's own files and can do nothing for one that is not there. */
const NEEDS_THE_PROJECT: ReadonlySet<string> = new Set([
  "checkpoint",
  "claim-task",
  "complete",
  "create-plan",
  "create-spec",
  "knowledge-drift",
  "knowledge-place",
  "knowledge-propose",
  "knowledge-scaffold",
  "milestones",
  "next-tasks",
  "quality-gate",
  "resume",
  "review-plan",
  "revert-milestone",
  "sync-history",
  "update-status",
  "validate",
]);

/** A command's input with the project under its folder's own name, so that no command has to turn the name by itself. */
export function withProjectName(instance: LoadedInstance, command: string, data: unknown): unknown {
  const asked = (data as { project?: unknown } | null)?.project;
  if (typeof asked !== "string" || asked === "") return data;
  let found;
  try {
    found = findProject(instance, asked);
  } catch (error) {
    // Each command says a name two workspaces hold in its own words.
    if (error instanceof ProjectConflictError) return data;
    throw isProjectNameRefusal(error) ? new CommandError(error.message) : error;
  }
  if (found === null && NEEDS_THE_PROJECT.has(command)) throw new CommandError(projectNotFound(asked, instance.workspaces));
  return found === null ? data : { ...(data as object), project: found.project };
}
