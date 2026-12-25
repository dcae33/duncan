import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runProgram, type Runner } from "../release/archive.js";
import type { LoadedInstance } from "./instance.js";
import { defaultWorkspace, workspaceByName, type MountedWorkspace } from "./resolve.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The packages of workspace tools: a package file at the top of a workspace, the package manager that
 * ships with Node run there on the operator's word, and the rule that keeps node_modules out of the
 * workspace's repository. Config-free: the loaded instance arrives as an argument, and the package
 * manager is started through a runner a test can replace.
 */

export const PACKAGE_FILE = "package.json";
export const LOCK_FILE = "package-lock.json";
export const IGNORE_FILE = ".gitignore";
export const IGNORE_RULE = "node_modules/";

/** A refusal or failure of the command, with the lines that explain it when there are any. */
export class ToolPackagesError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ToolPackagesError";
  }
}

// A registry name with an optional scope, and an optional version or range after a single @.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9.\-^~<>=]+)?$/;

const IGNORING_LINES = new Set(["node_modules", "node_modules/", "/node_modules", "/node_modules/", "**/node_modules", "**/node_modules/"]);

export type IgnoreState = "present" | "would-add" | "would-create";
export type IgnoreResult = "present" | "added" | "created";

export interface ToolPackagesInput {
  /** The default workspace when absent. */
  workspace?: string;
  add?: string[];
}

export interface ToolPackagesPlan {
  status: "dry-run";
  workspace: string;
  dir: string;
  packageFile: { path: string; exists: boolean };
  /** The lock file the package manager keeps beside the package file; this command never writes or removes it. */
  lockFile: { path: string; exists: boolean };
  declared: Record<string, string>;
  adding: string[];
  command: string[];
  cwd: string;
  ignore: IgnoreState;
}

export interface InstalledPackage {
  name: string;
  version: string | null;
}

export interface ToolPackagesApplied extends Omit<ToolPackagesPlan, "status" | "ignore"> {
  status: "installed";
  ignore: IgnoreResult;
  installed: InstalledPackage[];
}

export interface ToolPackagesDeps {
  run?: Runner;
}

/** The last lines of what a program wrote, for the message of a failure. */
export function lastLines(text: string): string {
  return text.trim().split("\n").slice(-15).join("\n");
}

export function checkPackageName(name: unknown): string {
  if (typeof name !== "string" || !PACKAGE_NAME.test(name)) {
    throw new ToolPackagesError(
      `Refused package name ${JSON.stringify(name)}: expected a registry name (lower-case letters, digits, dots, hyphens and underscores, with an optional @scope/ and an optional @version or range), never an option, a path or an address`,
    );
  }
  return name;
}

export function workspaceOf(instance: LoadedInstance, name: string | undefined): MountedWorkspace {
  return name === undefined ? defaultWorkspace(instance) : workspaceByName(instance, name);
}

function readDeclared(packageFile: string): Record<string, string> {
  if (!existsSync(packageFile)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(packageFile, "utf-8"));
  } catch (error) {
    throw new ToolPackagesError(`${packageFile} is not valid JSON (${(error as Error).message}); the command does not rewrite it`);
  }
  const dependencies = (parsed as { dependencies?: unknown } | null)?.dependencies;
  return dependencies !== null && typeof dependencies === "object" ? { ...(dependencies as Record<string, string>) } : {};
}

function ignoreState(ignoreFile: string): IgnoreState {
  if (!existsSync(ignoreFile)) return "would-create";
  const lines = readFileSync(ignoreFile, "utf-8").split(/\r?\n/);
  return lines.some((line) => IGNORING_LINES.has(line.trim())) ? "present" : "would-add";
}

function packageManagerArguments(adding: string[]): string[] {
  return ["install", ...(adding.length > 0 ? ["--save", ...adding] : []), "--no-audit", "--no-fund"];
}

/** What the apply would do, worked out without writing or running anything. */
export function planToolPackages(instance: LoadedInstance, input: ToolPackagesInput): ToolPackagesPlan {
  const adding = (input.add ?? []).map(checkPackageName);
  const workspace = workspaceOf(instance, input.workspace);
  const packageFile = join(workspace.dir, PACKAGE_FILE);
  const lockFile = join(workspace.dir, LOCK_FILE);
  return {
    status: "dry-run",
    workspace: workspace.name,
    dir: workspace.dir,
    packageFile: { path: packageFile, exists: existsSync(packageFile) },
    lockFile: { path: lockFile, exists: existsSync(lockFile) },
    declared: readDeclared(packageFile),
    adding,
    command: ["npm", ...packageManagerArguments(adding)],
    cwd: workspace.dir,
    ignore: ignoreState(join(workspace.dir, IGNORE_FILE)),
  };
}

function installedVersion(dir: string, name: string): string | null {
  try {
    return (JSON.parse(readFileSync(join(dir, "node_modules", name, PACKAGE_FILE), "utf-8")) as { version?: string }).version ?? null;
  } catch {
    // A package that is declared but not installed has no version to report.
    return null;
  }
}

/** Make the package file when absent and the ignore rule, run the package manager once in the workspace and read back what is installed. */
export async function applyToolPackages(instance: LoadedInstance, input: ToolPackagesInput, deps: ToolPackagesDeps = {}): Promise<ToolPackagesApplied> {
  const plan = planToolPackages(instance, input);
  const run = deps.run ?? runProgram;

  if (!plan.packageFile.exists) {
    const initial = { name: `${plan.workspace}-tools`, private: true, dependencies: {} };
    writePlain(plan.packageFile.path, `${JSON.stringify(initial, null, 2)}\n`);
  }

  const ignoreFile = join(plan.dir, IGNORE_FILE);
  let ignore: IgnoreResult = "present";
  if (plan.ignore === "would-create") {
    writePlain(ignoreFile, `${IGNORE_RULE}\n`);
    ignore = "created";
  } else if (plan.ignore === "would-add") {
    const text = await readFile(ignoreFile, "utf-8");
    writePlain(ignoreFile, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${IGNORE_RULE}\n`);
    ignore = "added";
  }

  const [program, ...args] = plan.command;
  const result = run(program, args, { cwd: plan.dir });
  if (result.status === null) throw new ToolPackagesError(`${program} could not be started or was stopped.\n${lastLines(result.stderr)}`.trim());
  if (result.status !== 0) throw new ToolPackagesError(`${plan.command.join(" ")} failed.\n${lastLines(result.stderr || result.stdout)}`);

  const declared = readDeclared(plan.packageFile.path);
  return {
    ...plan,
    status: "installed",
    packageFile: { path: plan.packageFile.path, exists: true },
    lockFile: { path: plan.lockFile.path, exists: existsSync(plan.lockFile.path) },
    declared,
    ignore,
    installed: Object.keys(declared).map((name) => ({ name, version: installedVersion(plan.dir, name) })),
  };
}
