import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  INSTANCE_FILE,
  InstanceError,
  WORKSPACE_FILE,
  parseInstanceFile,
  parseWorkspaceFile,
  serializeInstanceFile,
  serializeWorkspaceFile,
  type Boundary,
  type InstanceFile,
  type WorkspaceFile,
} from "./instance.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Creating a workspace: the skeleton, its workspace.yaml, and its entry in instance.yaml.
 *
 * Config-free: the root arrives as an argument, so the tests run it on a temp tree. It never runs
 * git. It returns the git init command for the operator, because a workspace is its own repository
 * and starting one is the operator's decision. Everything is checked before anything is written, and
 * instance.yaml is written last, so a failure never leaves a workspace registered without its files.
 */

export class WorkspaceInitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceInitError";
  }
}

export interface WorkspaceInitInput {
  name: string;
  sphere: string;
  boundary: Boundary;
  /** Folder relative to the root. Default workspaces/{name}. */
  path?: string;
  /** One line. */
  description?: string;
}

export interface WorkspaceInitResult {
  name: string;
  /** The folder as written in instance.yaml. */
  path: string;
  /** Absolute folder. */
  dir: string;
  /** The default workspace of the instance after this call. */
  default: string;
  /** True when this call created instance.yaml. */
  instanceCreated: boolean;
  /** Every file and folder created, relative to the workspace folder, in creation order. */
  created: string[];
  /** The command for the operator to run: this call does not run it. */
  gitInit: string;
  /** Things the operator should know, such as legacy projects the new instance no longer reads. */
  warnings: string[];
}

/** What a workspace folder holds. A folder ending in a slash is created with a .gitkeep so git keeps it. */
const AREAS_README = [
  "# Areas",
  "",
  "An area is an ongoing part of life or work that has no end date, such as a household, a health routine or a team.",
  "One file per area: areas/{name}.md. Each file says what the area is, the rules that hold in it, and which projects belong to it.",
  "A project names the areas it belongs to in its project.md.",
  "",
].join("\n");

const MEMORY_INDEX = [
  "# Memory index",
  "",
  "One line per fact, each pointing at its own file in this folder, in the form: - [Title](file.md): one-line summary.",
  "",
].join("\n");

const PROFILE = ["# Profile", "", "## Identity", "", "## Role", "", "## Working style", "", "## Current pain points", "", "## Goals", ""].join("\n");

const GOALS = ["# Goals", "", "## Active", "", "## Done", ""].join("\n");

const TASKS = ["# Tasks", "", "Open follow-ups that do not belong to one project's todos.md.", ""].join("\n");

const INBOX_README = [
  "# Inbox",
  "",
  "Raw notes waiting to be processed: paste or export them here, and /inbox turns them into tasks and decisions.",
  "",
].join("\n");

/**
 * The skeleton files that carry fixed text, by path inside the workspace folder. A migration that
 * moves existing files into a new workspace uses it to tell a file still holding the skeleton text
 * (safe to replace) from one a person has edited (never replaced).
 */
export const SKELETON_FILES: Readonly<Record<string, string>> = {
  "areas/README.md": AREAS_README,
  "memory/MEMORY.md": MEMORY_INDEX,
  "profile.md": PROFILE,
  "growth/goals.md": GOALS,
  "tasks.md": TASKS,
  "inbox/README.md": INBOX_README,
};

function normalizedPath(path: string): string {
  return relative("/r", resolve("/r", path)).split(sep).join("/");
}

function isEmptyDirectory(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** The git command for a workspace folder, quoted when the path has spaces. */
export function gitInitCommand(path: string): string {
  return /\s/.test(path) ? `git -C "${path}" init` : `git -C ${path} init`;
}

function issuesToError(error: unknown): never {
  if (error instanceof InstanceError) throw new WorkspaceInitError(error.issues.join("; "));
  throw error;
}

/** Whether the legacy projects folder of the domain holds any project, which a new instance.yaml stops the engine reading. */
function legacyProjects(rootDir: string, domain: string): string[] {
  const dir = join(rootDir, "domains", domain, "projects");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export async function initWorkspace(
  rootDir: string,
  input: WorkspaceInitInput,
  options: {
    domain?: string;
    /**
     * The engine state to record when this call creates instance.yaml: a fresh install is already at
     * the current engine version, so it starts with every migration applied. An existing instance.yaml
     * keeps whatever engine block it has, and so does an install with legacy projects still to move.
     */
    engine?: { version: string; migrations: string[] };
  } = {},
): Promise<WorkspaceInitResult> {
  // The workspace.yaml values are checked by the format's own schema, so a bad name, sphere, boundary
  // or description is refused naming its field.
  const metaValue = {
    name: input.name,
    sphere: input.sphere,
    boundary: input.boundary,
    ...(input.description === undefined ? {} : { description: input.description }),
  };
  let meta: WorkspaceFile;
  try {
    meta = parseWorkspaceFile(serializeWorkspaceFile(metaValue as never), `workspace ${String(input.name)}`);
  } catch (error) {
    issuesToError(error);
  }

  const path = input.path === undefined ? `workspaces/${meta.name}` : input.path.replace(/\\/g, "/");
  if (path.trim() === "" || isAbsolute(path) || /^[A-Za-z]:/.test(path)) {
    throw new WorkspaceInitError(`path: "${path}" must be a folder relative to the root`);
  }
  const normal = normalizedPath(path);
  if (normal === "" || normal === ".." || normal.startsWith("../")) {
    throw new WorkspaceInitError(`path: "${path}" must be a folder inside the root`);
  }

  // The existing instance file, if any, must be valid: adding to a broken one would hide the break.
  const instancePath = join(rootDir, INSTANCE_FILE);
  let existing: InstanceFile | null = null;
  if (existsSync(instancePath)) {
    try {
      existing = parseInstanceFile(readFileSync(instancePath, "utf-8"));
    } catch (error) {
      issuesToError(error);
    }
  }
  if (existing?.workspaces.some((entry) => entry.name === meta.name)) {
    throw new WorkspaceInitError(`Workspace "${meta.name}" is already listed in ${INSTANCE_FILE}`);
  }
  const taken = existing?.workspaces.find((entry) => normalizedPath(entry.path) === normal);
  if (taken) {
    throw new WorkspaceInitError(`path: "${path}" is already the folder of workspace "${taken.name}"`);
  }

  const dir = resolve(rootDir, normal);
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new WorkspaceInitError(`path: "${path}" exists and is not a folder`);
    if (!isEmptyDirectory(dir)) throw new WorkspaceInitError(`path: "${path}" is not empty: a workspace is created in an empty or new folder`);
  }

  const instance: InstanceFile = existing ?? {
    version: 1,
    default: meta.name,
    workspaces: [],
    // Not when legacy projects wait to be moved: the upgrade must still run migration 001 for them.
    ...(options.engine === undefined || legacyProjects(rootDir, options.domain ?? "it").length > 0 ? {} : { engine: { version: options.engine.version, migrations: [...options.engine.migrations] } }),
  };
  const next: InstanceFile = { ...instance, workspaces: [...instance.workspaces, { name: meta.name, path }] };
  try {
    // Last check on the file that will be written: unique names and paths, a listed default.
    parseInstanceFile(serializeInstanceFile(next));
  } catch (error) {
    issuesToError(error);
  }

  const created: string[] = [];
  const makeDir = async (name: string, keep: boolean): Promise<void> => {
    await mkdir(join(dir, name), { recursive: true });
    created.push(`${name}/`);
    if (keep) {
      writePlain(join(dir, name, ".gitkeep"), "");
      created.push(`${name}/.gitkeep`);
    }
  };
  const makeFile = async (name: string, text: string): Promise<void> => {
    await mkdir(join(dir, name, ".."), { recursive: true });
    writePlain(join(dir, name), text);
    created.push(name);
  };

  await mkdir(dir, { recursive: true });
  await makeDir("projects", true);
  await makeDir("areas", false);
  await makeFile("areas/README.md", AREAS_README);
  await makeDir("memory", false);
  await makeFile("memory/MEMORY.md", MEMORY_INDEX);
  await makeFile("profile.md", PROFILE);
  await makeDir("decisions", true);
  await makeDir("growth", false);
  await makeFile("growth/goals.md", GOALS);
  await makeFile("tasks.md", TASKS);
  await makeDir("inbox", false);
  await makeFile("inbox/README.md", INBOX_README);
  await makeDir("journal", true);
  await makeDir("reports", true);
  await makeFile(WORKSPACE_FILE, serializeWorkspaceFile(meta));

  writePlain(instancePath, serializeInstanceFile(next));

  const warnings: string[] = [];
  if (existing === null) {
    const legacy = legacyProjects(rootDir, options.domain ?? "it");
    if (legacy.length > 0) {
      warnings.push(
        `${INSTANCE_FILE} was created, so the engine now reads projects from workspaces only. ` +
          `${legacy.length} project(s) under domains/${options.domain ?? "it"}/projects are in no workspace and are not read until moved: ${legacy.join(", ")}.`,
      );
    }
  }

  return {
    name: meta.name,
    path,
    dir,
    default: next.default,
    instanceCreated: existing === null,
    created,
    gitInit: gitInitCommand(path),
    warnings,
  };
}
