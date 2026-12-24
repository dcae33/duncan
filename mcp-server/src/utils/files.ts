import { readFile, writeFile, rename, mkdir, access, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { config } from "../config.js";
import { lockDeadline, releaseLock, tryLock } from "../heavy/registry.js";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance.js";
import { UnknownWorkspaceError, defaultWorkspace, findProject, projectsDirOf, workspaceByName, type ProjectRef } from "../workspaces/resolve.js";

/**
 * Read a markdown (or any text) file and return its content.
 */
export async function readMarkdown(filePath: string): Promise<string> {
  return readFile(filePath, "utf-8");
}

/**
 * Write content to a file using atomic write (write to .tmp, then rename).
 */
export async function writeMarkdown(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, content, "utf-8");
  await rename(tmpPath, filePath);
}

/**
 * Read and parse a YAML file, returning typed data.
 */
export async function readYaml<T>(filePath: string): Promise<T> {
  const content = await readFile(filePath, "utf-8");
  return parseYaml(content) as T;
}

/**
 * Serialize data to YAML and write it atomically.
 */
export async function writeYaml(filePath: string, data: unknown): Promise<void> {
  const content = stringifyYaml(data, { indent: 2 });
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, content, "utf-8");
  await rename(tmpPath, filePath);
}

/**
 * Run a read, change and write of a file under a lock beside it, so that two commands at once cannot
 * lose each other's change. The lock is the heavy-job registry's kind: one left by a stopped command
 * is taken over. Hold it only for the reading and the writing, never while tests run.
 */
export async function withFileLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
  const lock = `${filePath}.lock`;
  const deadline = lockDeadline();
  while (!tryLock(lock, deadline)) await new Promise((wake) => setTimeout(wake, 20));
  try {
    return await action();
  } finally {
    releaseLock(lock);
  }
}

/**
 * Create a directory recursively if it does not exist.
 */
export async function ensureDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true });
}

/**
 * The loaded instance the helpers resolve through. A config without one (a test double that supplies
 * only the legacy directories) is legacy mode over its projectsDir, so the helpers behave as they
 * always did for it.
 */
export function currentInstance(): LoadedInstance {
  return config.instance ?? legacyInstance(config.rootDir, config.domain, config.projectsDir);
}

/**
 * The projects folder a project's files are under: the folder of the workspace that holds it, or the
 * default workspace's for a project that does not exist yet (so init still creates in the default).
 * Throws ProjectConflictError for a name present in more than one workspace. In legacy mode this is
 * config.projectsDir, without touching the disk.
 */
export function projectsDirFor(project: string): string {
  return config.instance === undefined ? config.projectsDir : projectsDirOf(config.instance, project);
}

/** Whether an instance.yaml is mounted (workspace mode), as against legacy mode. */
export function isWorkspaceMode(): boolean {
  return config.instance?.mode === "instance";
}

/**
 * Where a new project is created: the default workspace, or the named one. A config with no
 * instance is legacy mode, whose one workspace is named main. Throws UnknownWorkspaceError for a
 * name that is not mounted.
 */
export function newProjectTarget(workspace?: string): { workspace: string; projectsDir: string } {
  if (config.instance === undefined) {
    if (workspace !== undefined && workspace !== "main") throw new UnknownWorkspaceError(workspace, ["main"]);
    return { workspace: "main", projectsDir: config.projectsDir };
  }
  const target = workspace === undefined ? defaultWorkspace(config.instance) : workspaceByName(config.instance, workspace);
  return { workspace: target.name, projectsDir: target.projectsDir };
}

/** The workspace holding a project's folder, or null when none does (always null for a config with no instance). Throws ProjectConflictError when two do. */
export function projectWorkspace(project: string): ProjectRef | null {
  return config.instance === undefined ? null : findProject(config.instance, project);
}

/** The folder name an asked project name means; a name no workspace holds stays as it was written. */
function folderNameOf(project: string): string {
  return projectWorkspace(project)?.project ?? project;
}

/**
 * Resolve a path within a project's context directory, in whichever workspace holds the project.
 * E.g. projectPath("my-app", "specs", "auth.md") -> {projects folder of my-app's workspace}/my-app/specs/auth.md
 * (legacy mode: {projectsDir}/my-app/specs/auth.md).
 */
export function projectPath(project: string, ...segments: string[]): string {
  return join(projectsDirFor(project), folderNameOf(project), ...segments);
}

/**
 * Resolve a path within the codebases directory.
 * E.g. codebasePath("my-app", "src") -> {codebasesDir}/my-app/src
 * Codebases stay at the instance root, cloned per machine, and are never part of a workspace, so
 * there is no workspace to resolve here.
 */
export function codebasePath(project: string, ...segments: string[]): string {
  return join(config.codebasesDir, project, ...segments);
}

/**
 * Check whether a file exists at the given path.
 */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a spec's absolute path from an operator-supplied specRef, tolerating
 * the two forms seen in practice: a bare name ('v1-scope' / 'v1-scope.md') and
 * the stored/displayed form ('specs/v1-scope.md'). Strips a leading 'specs/'
 * segment and a trailing '.md' before joining specs/{name}.md, so all three
 * forms resolve to the same file. Returns { normalized, path }; the caller
 * decides whether the file exists. `normalized` is the bare name (no 'specs/',
 * no '.md') for re-deriving the canonical stored form.
 */
export function resolveSpecRef(
  project: string,
  specRef: string,
): { normalized: string; path: string } {
  const normalized = specRef.replace(/^specs\//, "").replace(/\.md$/, "");
  return { normalized, path: projectPath(project, "specs", `${normalized}.md`) };
}

/**
 * Resolve the plan filename a milestone belongs to, using the canonical mapping:
 * an explicit plan ref (with or without .md) if given and it exists, otherwise a
 * plan file in plans/ whose name matches the milestone (exact `{milestone}.md`
 * first, then any plan filename containing the milestone name — which covers the
 * `{YYYYMMDD}-{name}.md` date prefix). Returns the filename (not a full path), or
 * null when no plan can be resolved.
 */
export async function resolvePlanRef(
  project: string,
  milestone: string,
  explicitPlan?: string,
): Promise<string | null> {
  const plansDir = projectPath(project, "plans");

  if (explicitPlan) {
    const candidates = explicitPlan.endsWith(".md")
      ? [explicitPlan]
      : [explicitPlan, `${explicitPlan}.md`];
    for (const candidate of candidates) {
      if (await fileExists(join(plansDir, candidate))) return candidate;
    }
    return null;
  }

  try {
    const entries = await readdir(plansDir);
    const exact = entries.find((entry) => entry === `${milestone}.md`);
    if (exact) return exact;
    const partial = entries.find((entry) => entry.endsWith(".md") && entry.includes(milestone));
    if (partial) return partial;
  } catch {
    // plans directory doesn't exist
  }
  return null;
}
