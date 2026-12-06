import { existsSync, statSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { StaleRecords } from "../instance-migration/stale-paths.js";
import { WorkspaceRefusal, filesUnder, memoryAndTopFiles, rootOwnFiles, scanForMovedPaths, type LiveMentions } from "./mount.js";
import { loadInstance, type LoadedWorkspace } from "./instance.js";
import { isProjectName } from "./resolve.js";

/**
 * Moving a project to another workspace: its folder goes from one workspace's projects folder to
 * another's, as one move inside the root, and nothing else is written. Without apply it only reports.
 * It never runs git and deletes nothing: the answer carries the lines for the operator to run in the two
 * workspace repositories. The files that still name the old path are listed or counted, never rewritten.
 * Content of a never-leaves workspace never moves into a may-sync one, and no input allows it.
 */

export interface ProjectMoveInput {
  project: string;
  /** The name of a mounted workspace. */
  to: string;
  /** Default false: report only. */
  apply?: boolean;
}

export interface ProjectMoveResult {
  project: string;
  from: string;
  to: string;
  applied: boolean;
  /** Files in the project's folder. */
  files: number;
  /** Live files that name the old path, each with the path that resolves now. */
  stale: LiveMentions[];
  /** Mentions in record folders, counted and never listed. */
  records: StaleRecords[];
  /** The lines to run in the two workspace repositories, in the order to run them. */
  git: string[];
  warnings: string[];
}

const fromRoot = (rootDir: string, path: string): string => relative(rootDir, path).split(sep).join("/");

const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

const quoted = (text: string): string => (/\s/.test(text) ? `"${text}"` : text);

const gitAdd = (workspace: LoadedWorkspace, rootDir: string, projectPath: string): string => `git -C ${quoted(fromRoot(rootDir, workspace.dir))} add -A ${quoted(projectPath)}`;

export async function moveProject(rootDir: string, input: ProjectMoveInput, options: { domain: string }): Promise<ProjectMoveResult> {
  const instance = loadInstance(rootDir, options.domain);
  const holders = isProjectName(input.project) ? instance.workspaces.filter((workspace) => isDirectory(join(workspace.projectsDir, input.project))) : [];
  if (holders.length === 0) throw new WorkspaceRefusal("not found", `project "${input.project}" is in no mounted workspace`);
  const target = instance.workspaces.find((workspace) => workspace.name === input.to);
  if (holders.length > 1) {
    if (holders.length === 2 && target !== undefined && holders.includes(target)) {
      throw new WorkspaceRefusal("name taken in target", `workspace "${target.name}" already holds a project named "${input.project}"`);
    }
    throw new WorkspaceRefusal("held by two workspaces", `project "${input.project}" is held by ${holders.map((workspace) => `"${workspace.name}"`).join(" and ")}; a name held by two has no clear home, so nothing moves`);
  }
  if (target === undefined) throw new WorkspaceRefusal("target not mounted", `"${input.to}" is not a mounted workspace (mounted: ${instance.workspaces.map((workspace) => workspace.name).join(", ")})`);
  const source = holders[0];
  if (source === target) throw new WorkspaceRefusal("same workspace", `project "${input.project}" is already in workspace "${target.name}"`);
  const oldDir = join(source.projectsDir, input.project);
  const newDir = join(target.projectsDir, input.project);
  if (existsSync(newDir)) throw new WorkspaceRefusal("name taken in target", `"${fromRoot(rootDir, newDir)}" already exists`);
  if (source.boundary === "never-leaves" && target.boundary === "may-sync") {
    throw new WorkspaceRefusal("never-leaves into may-sync", `"${source.name}" never leaves this machine and "${target.name}" may be copied to another; the boundary rule has no override`);
  }

  const files = filesUnder(oldDir).length;
  const applied = input.apply === true;
  if (applied) {
    await mkdir(dirname(newDir), { recursive: true });
    await rename(oldDir, newDir);
  }

  const oldPath = fromRoot(rootDir, oldDir);
  const newPath = fromRoot(rootDir, newDir);
  const scan = await scanForMovedPaths(rootDir, new Map([[oldPath, newPath]]), [
    ...filesUnder(applied ? newDir : oldDir),
    ...instance.workspaces.flatMap((workspace) => memoryAndTopFiles(workspace)),
    ...rootOwnFiles(rootDir),
  ]);
  const warnings: string[] = [];
  if (scan.files.length > 0) warnings.push(`${scan.files.length} live file(s) still name ${oldPath}; nothing was rewritten`);
  return {
    project: input.project,
    from: source.name,
    to: target.name,
    applied,
    files,
    stale: scan.files,
    records: scan.records,
    git: [gitAdd(source, rootDir, fromRoot(source.dir, oldDir)), gitAdd(target, rootDir, fromRoot(target.dir, newDir))],
    warnings,
  };
}
