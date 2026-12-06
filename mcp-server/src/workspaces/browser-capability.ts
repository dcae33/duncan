import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runProgram, type Runner } from "../release/archive.js";
import type { LoadedInstance } from "./instance.js";
import { lastLines, workspaceOf } from "./tool-packages.js";

/**
 * The browser capability: one supported driver, installed in the workspace by tools-install, and the
 * browser builds that exact version asks for. The builds are learned from the driver's own installer
 * run as a dry run, so the answer follows whatever version is installed. Config-free like the
 * modules beside it; the driver's installer is started through a runner a test can replace.
 */

export const DRIVER = "playwright-core";

/** A refusal or failure of a browser command. */
export class BrowserCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserCapabilityError";
  }
}

export interface BrowserBuild {
  name: string;
  location: string;
  present: boolean;
}

export interface BrowserCheck {
  workspace: string;
  driver: { name: string; installed: boolean; version?: string };
  builds: BrowserBuild[];
  ready: boolean;
  next: string[];
}

export interface BrowserInstallPlan {
  status: "dry-run";
  workspace: string;
  driver: BrowserCheck["driver"];
  builds: BrowserBuild[];
  command: string[];
  cwd: string;
}

export interface BrowserInstalled extends BrowserCheck {
  status: "installed";
}

export interface BrowserDeps {
  run?: Runner;
}

function toolsInstallLine(workspace: string): string {
  return `./duncan tools-install '${JSON.stringify({ workspace, add: [DRIVER], dryRun: false })}'`;
}

function browserInstallLine(workspace: string): string {
  return `./duncan browser-install '${JSON.stringify({ workspace, dryRun: false })}'`;
}

interface Driver {
  dir: string;
  version: string;
  commandFile: string;
}

function findDriver(workspaceDir: string): Driver | null {
  const dir = join(workspaceDir, "node_modules", DRIVER);
  let manifest: { version?: string; bin?: string | Record<string, string> };
  try {
    manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
  } catch {
    // No readable package file means the driver is not installed here.
    return null;
  }
  const bin = typeof manifest.bin === "string" ? manifest.bin : (manifest.bin?.[DRIVER] ?? Object.values(manifest.bin ?? {})[0]);
  if (bin === undefined || manifest.version === undefined) return null;
  return { dir, version: manifest.version, commandFile: join(dir, bin) };
}

/** Each block of the dry run names a build on its first line and its folder on the line Install location; a build shown twice counts once. */
export function parseBuilds(output: string): BrowserBuild[] {
  const builds: BrowserBuild[] = [];
  for (const block of output.split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
    const location = lines.map((line) => /^Install location:\s*(.+)$/.exec(line)?.[1]).find((found) => found !== undefined);
    if (lines.length === 0 || location === undefined || builds.some((build) => build.location === location)) continue;
    builds.push({ name: lines[0], location, present: existsSync(location) });
  }
  return builds;
}

function dryRunBuilds(driver: Driver, cwd: string, run: Runner): BrowserBuild[] {
  const result = run("node", [driver.commandFile, "install", "--dry-run", "chromium"], { cwd });
  return result.status === 0 ? parseBuilds(result.stdout) : [];
}

function checkOf(workspace: string, cwd: string, driver: Driver | null, run: Runner): BrowserCheck {
  if (driver === null) {
    return { workspace, driver: { name: DRIVER, installed: false }, builds: [], ready: false, next: [toolsInstallLine(workspace)] };
  }
  const builds = dryRunBuilds(driver, cwd, run);
  // A dry run that names no build is never ready: nothing says what would start.
  const ready = builds.length > 0 && builds.every((build) => build.present);
  return { workspace, driver: { name: DRIVER, installed: true, version: driver.version }, builds, ready, next: ready ? [] : [browserInstallLine(workspace)] };
}

/** Whether a browser will start in the workspace, and what makes it ready; reads only. */
export function checkBrowser(instance: LoadedInstance, input: { workspace?: string }, deps: BrowserDeps = {}): BrowserCheck {
  const workspace = workspaceOf(instance, input.workspace);
  return checkOf(workspace.name, workspace.dir, findDriver(workspace.dir), deps.run ?? runProgram);
}

function requireDriver(workspaceName: string, driver: Driver | null): Driver {
  if (driver === null) {
    throw new BrowserCapabilityError(`${DRIVER} is not installed in workspace "${workspaceName}". Install it first: ${toolsInstallLine(workspaceName)}`);
  }
  return driver;
}

/** What the apply would start, without starting the installer. */
export function planBrowserInstall(instance: LoadedInstance, input: { workspace?: string }, deps: BrowserDeps = {}): BrowserInstallPlan {
  const workspace = workspaceOf(instance, input.workspace);
  const driver = requireDriver(workspace.name, findDriver(workspace.dir));
  const check = checkOf(workspace.name, workspace.dir, driver, deps.run ?? runProgram);
  return { status: "dry-run", workspace: workspace.name, driver: check.driver, builds: check.builds, command: ["node", driver.commandFile, "install", "chromium"], cwd: workspace.dir };
}

/** Start the driver's own installer once from the workspace's copy of the driver, then answer as the check does. */
export function applyBrowserInstall(instance: LoadedInstance, input: { workspace?: string }, deps: BrowserDeps = {}): BrowserInstalled {
  const workspace = workspaceOf(instance, input.workspace);
  const driver = requireDriver(workspace.name, findDriver(workspace.dir));
  const run = deps.run ?? runProgram;
  const result = run("node", [driver.commandFile, "install", "chromium"], { cwd: workspace.dir });
  if (result.status === null) throw new BrowserCapabilityError(`The installer of ${DRIVER} could not be started or was stopped.\n${lastLines(result.stderr)}`.trim());
  if (result.status !== 0) throw new BrowserCapabilityError(`The installer of ${DRIVER} failed.\n${lastLines(result.stderr || result.stdout)}`);
  return { status: "installed", ...checkOf(workspace.name, workspace.dir, driver, run) };
}
