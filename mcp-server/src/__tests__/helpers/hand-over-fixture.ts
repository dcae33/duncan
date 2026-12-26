import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { builtCommand } from "./built-command";

/** Installs made for a test of hand-over, with invented names, run through the built command. */

export function handOverRoot(): { root: string; remove: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hand-over-")));
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

export function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf-8");
}

export function sharedFolder(path: string): string {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o770);
  return path;
}

export interface InstallGiven {
  setting: object;
  boundary?: "never-leaves" | "may-sync";
  /** The list of names of the workspace. */
  names?: string;
}

export const PROJECT_DIR = join("workspaces", "work", "projects", "orders");

/** One workspace named work with a project named orders. */
export function makeInstall(root: string, { setting, boundary = "may-sync", names }: InstallGiven): string {
  put(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n");
  put(join(root, "workspaces", "work", "workspace.yaml"), `name: work\nsphere: work\nboundary: ${boundary}\n`);
  put(join(root, PROJECT_DIR, "project.md"), "# orders\n");
  put(join(root, "config.json"), `${JSON.stringify({ handOver: setting })}\n`);
  if (names !== undefined) put(join(root, "workspaces", "work", "masking.yaml"), names);
  return root;
}

export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** The environment of a command in the install: a person's terminal, or an agent's session, whatever runs the tests. */
const environmentOf = (root: string, isAgent: boolean, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, CLAUDE_CODE_CHILD_SESSION: isAgent ? "1" : "", ...more, DUNCAN_ROOT: root });

/** The command as a person types it at their own terminal. */
export function duncan(root: string, command: string, input?: unknown, environment: NodeJS.ProcessEnv = {}): Ran {
  const ran = spawnSync(process.execPath, [builtCommand(), command, ...(input === undefined ? [] : [JSON.stringify(input)])], {
    cwd: root,
    encoding: "utf-8",
    env: environmentOf(root, false, environment),
    timeout: 60_000,
  });
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

/** A line run by a real shell in the install, as an agent's session runs it unless a person types it. */
export function shellLine(root: string, line: string, isAgent = true): Ran {
  put(join(root, "duncan"), `#!/bin/sh\nexec '${process.execPath}' '${builtCommand()}' "$@"\n`);
  chmodSync(join(root, "duncan"), 0o755);
  const ran = spawnSync("bash", ["-c", line], { cwd: root, encoding: "utf-8", env: environmentOf(root, isAgent), timeout: 60_000 });
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

/** The two lines that save and keep in one go, so that the guard sees no mark to ask about. */
export function makeAndKeep(command: string, input: unknown): string[] {
  const made = `./duncan ${command} '${JSON.stringify(input)}'`;
  const readKeep = `node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf-8")).keep)'`;
  return [`${made} | ${readKeep} | sh`, `eval "$(${made} | ${readKeep})"`];
}

export const NOT_ASKED = "was not asked about";

/** Every file under a folder. */
export const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : []));

export const bytesOf = (path: string): string => readFileSync(path, "utf-8");

/** The person's allowance of a receiver for the workspace work, written as the keeping writes it. */
export function allow(root: string, receiver: string, folder: string, workspace = "work"): void {
  put(join(root, "rules-settings.yaml"), `hand-over-allowed:\n  - { workspace: ${workspace}, receiver: ${receiver}, folder: "${folder}" }\n`);
}
