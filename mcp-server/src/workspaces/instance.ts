import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { readSettledClashes, type SettledClash } from "./settings.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The instance and its workspaces.
 *
 * An instance file (instance.yaml at the repository root) lists the mounted workspaces in order, the
 * default one for new data, and optionally the engine version the instance last upgraded to. Each
 * workspace folder carries a workspace.yaml naming its sphere (a free label such as work or life) and
 * its boundary: never-leaves (stays on this machine) or may-sync (may be copied to another machine).
 *
 * With no instance.yaml the engine is in legacy mode: one implicit workspace named main whose
 * projects are domains/{domain}/projects and whose personal files are under assistant/, boundary
 * never-leaves. That is exactly the layout of an install that has not upgraded, so nothing changes
 * for it.
 *
 * Config-free like the other path modules: the root and the domain arrive as arguments, so every
 * function here runs against a temp tree. Synchronous on purpose, because the path helpers that sit
 * on top of it are synchronous. Nothing here writes.
 */

export const INSTANCE_FILE = "instance.yaml";
export const WORKSPACE_FILE = "workspace.yaml";
/** The apply of a migration keeps this file in the new folder while its run is unfinished. */
export const RECEIPT_FILE = "migration-receipt.yaml";
/** The one implicit workspace of a root with no instance file. */
export const LEGACY_WORKSPACE_NAME = "main";
export const BOUNDARIES = ["never-leaves", "may-sync"] as const;
export type Boundary = (typeof BOUNDARIES)[number];

/** A refused file. `issues` holds one line per problem, each naming the field it is about. */
export class InstanceError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(issues.join("; "));
    this.name = "InstanceError";
    this.issues = issues;
  }
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const nameField = z.string().regex(KEBAB, "must be kebab-case (lowercase letters, digits and single hyphens)");

const instanceSchema = z.strictObject({
  version: z.literal(1, { error: "must be 1" }),
  default: nameField,
  workspaces: z
    .array(
      z.strictObject({
        name: nameField,
        path: z.string().min(1, "must not be empty"),
      }),
    )
    .min(1, "must list at least one workspace"),
  engine: z
    .strictObject({
      version: z.string().min(1).optional(),
      migrations: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});

const workspaceSchema = z.strictObject({
  name: nameField,
  sphere: z.string().regex(/^\S(?:.*\S)?$/, "must be a non-empty label without surrounding spaces"),
  boundary: z.enum(BOUNDARIES, { error: `must be one of: ${BOUNDARIES.join(", ")}` }),
  description: z
    .string()
    .regex(/^[^\r\n]*$/, "must be a single line")
    .optional(),
});

export type InstanceFile = z.infer<typeof instanceSchema>;
export type WorkspaceFile = z.infer<typeof workspaceSchema>;

/** One workspace as the engine uses it: where it is, where its projects and personal files are, how far its data may travel. */
export interface LoadedWorkspace {
  name: string;
  sphere: string;
  boundary: Boundary;
  description?: string;
  /** The path as written in instance.yaml (forward slashes); "." for the legacy workspace. */
  path: string;
  /** Absolute folder. */
  dir: string;
  /** Absolute projects folder: {dir}/projects, or domains/{domain}/projects in legacy mode. */
  projectsDir: string;
  /** Absolute folder of the personal files (memory, profile, decisions, ...): {dir}, or assistant/ in legacy mode. */
  personalDir: string;
}

export interface LoadedInstance {
  /** "instance" when instance.yaml exists, "legacy" when it does not. */
  mode: "instance" | "legacy";
  rootDir: string;
  /** The name of the workspace new data goes to. */
  default: string;
  workspaces: LoadedWorkspace[];
  /** The engine block of instance.yaml, when it has one. */
  engine?: { version?: string; migrations?: string[] };
  /** The operator's choices for names two workspaces hold, from the root's settings file; absent when there are none. */
  settledClashes?: SettledClash[];
}

function issueLines(file: string, error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    if (issue.code === "unrecognized_keys") {
      return `${file}: ${where}unknown field ${issue.keys.map((key) => `"${key}"`).join(", ")}`;
    }
    if (issue.code === "invalid_type" && /received undefined/.test(issue.message)) {
      return `${file}: ${where}is required`;
    }
    return `${file}: ${where}${issue.message}`;
  });
}

function parseFile(file: string, text: string): unknown {
  try {
    return parseYaml(text);
  } catch (error) {
    throw new InstanceError([`${file}: not valid YAML (${(error as Error).message.split("\n")[0]})`]);
  }
}

/** Validate instance.yaml text. Names are unique, the default is listed, and every path stays inside the root. */
export function parseInstanceFile(text: string, file: string = INSTANCE_FILE): InstanceFile {
  const checked = instanceSchema.safeParse(parseFile(file, text));
  if (!checked.success) throw new InstanceError(issueLines(file, checked.error));
  const issues: string[] = [];
  const names = new Set<string>();
  const paths = new Set<string>();
  checked.data.workspaces.forEach((entry, index) => {
    if (names.has(entry.name)) issues.push(`${file}: workspaces.${index}.name: workspace "${entry.name}" is listed twice`);
    names.add(entry.name);
    if (isAbsolute(entry.path) || /^[A-Za-z]:/.test(entry.path)) {
      issues.push(`${file}: workspaces.${index}.path: "${entry.path}" must be relative to the root`);
      return;
    }
    const normal = relative("/r", resolve("/r", entry.path)).split(sep).join("/");
    if (normal === "" || normal === ".." || normal.startsWith("../")) {
      issues.push(`${file}: workspaces.${index}.path: "${entry.path}" must be a folder inside the root`);
      return;
    }
    if (paths.has(normal)) issues.push(`${file}: workspaces.${index}.path: "${entry.path}" is already used by another workspace`);
    paths.add(normal);
  });
  if (!names.has(checked.data.default)) {
    issues.push(`${file}: default: "${checked.data.default}" names no listed workspace (listed: ${[...names].join(", ")})`);
  }
  if (issues.length > 0) throw new InstanceError(issues);
  return checked.data;
}

/** Validate workspace.yaml text. */
export function parseWorkspaceFile(text: string, file: string = WORKSPACE_FILE): WorkspaceFile {
  const checked = workspaceSchema.safeParse(parseFile(file, text));
  if (!checked.success) throw new InstanceError(issueLines(file, checked.error));
  return checked.data;
}

/** The text of instance.yaml for an instance file value. */
export function serializeInstanceFile(instance: InstanceFile): string {
  return stringifyYaml(instance, { indent: 2 });
}

/** The text of workspace.yaml for a workspace file value. */
export function serializeWorkspaceFile(workspace: WorkspaceFile): string {
  return stringifyYaml(workspace, { indent: 2 });
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The implicit single workspace of a root with no instance file; `projectsDir` overrides the derived projects folder (for callers handed only that). */
export function legacyInstance(rootDir: string, domain: string, projectsDir?: string): LoadedInstance {
  return {
    mode: "legacy",
    rootDir,
    default: LEGACY_WORKSPACE_NAME,
    workspaces: [
      {
        name: LEGACY_WORKSPACE_NAME,
        sphere: LEGACY_WORKSPACE_NAME,
        boundary: "never-leaves",
        path: ".",
        dir: rootDir,
        projectsDir: projectsDir ?? join(rootDir, "domains", domain, "projects"),
        personalDir: join(rootDir, "assistant"),
      },
    ],
  };
}

/**
 * Load the instance at `rootDir`. No instance.yaml is legacy mode. A present file must be valid: an
 * unreadable, invalid or inconsistent instance throws an InstanceError naming each field at fault,
 * because falling back to legacy mode would read the wrong tree and write new data into it.
 */
export function loadInstance(rootDir: string, domain: string): LoadedInstance {
  const instancePath = join(rootDir, INSTANCE_FILE);
  if (!existsSync(instancePath)) return legacyInstance(rootDir, domain);

  let text: string;
  try {
    text = readFileSync(instancePath, "utf-8");
  } catch (error) {
    throw new InstanceError([`${INSTANCE_FILE}: cannot be read (${(error as Error).message})`]);
  }
  const file = parseInstanceFile(text);

  const issues: string[] = [];
  const workspaces: LoadedWorkspace[] = [];
  file.workspaces.forEach((entry, index) => {
    const label = `${INSTANCE_FILE}: workspaces.${index}`;
    const dir = resolve(rootDir, entry.path);
    if (!isDirectory(dir)) {
      issues.push(`${label}.path: "${entry.path}" (workspace "${entry.name}") is not a folder under the root`);
      return;
    }
    const metaPath = join(dir, WORKSPACE_FILE);
    if (!existsSync(metaPath)) {
      issues.push(`${label}.path: "${entry.path}" (workspace "${entry.name}") has no ${WORKSPACE_FILE}`);
      return;
    }
    let meta: WorkspaceFile;
    try {
      meta = parseWorkspaceFile(readInstallText(metaPath), `${entry.path}/${WORKSPACE_FILE}`);
    } catch (error) {
      if (error instanceof InstanceError) issues.push(...error.issues);
      else issues.push(`${entry.path}/${WORKSPACE_FILE}: cannot be read (${(error as Error).message})`);
      return;
    }
    if (meta.name !== entry.name) {
      issues.push(`${entry.path}/${WORKSPACE_FILE}: name: "${meta.name}" must equal the ${INSTANCE_FILE} entry "${entry.name}"`);
      return;
    }
    workspaces.push({
      name: entry.name,
      sphere: meta.sphere,
      boundary: meta.boundary,
      ...(meta.description === undefined ? {} : { description: meta.description }),
      path: entry.path.replace(/\\/g, "/"),
      dir,
      projectsDir: join(dir, "projects"),
      personalDir: dir,
    });
  });
  if (issues.length > 0) throw new InstanceError(issues);

  const settledClashes = readSettledClashes(rootDir);
  return {
    mode: "instance",
    rootDir,
    default: file.default,
    workspaces,
    ...(file.engine === undefined ? {} : { engine: file.engine }),
    ...(settledClashes.length === 0 ? {} : { settledClashes }),
  };
}
