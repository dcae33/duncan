import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { accessOf, findProgram, realPathOf, type SandboxDescription } from "./rules.js";

/**
 * A description applied with bubblewrap: a view of files built up from an empty root, the session's
 * own process numbers, no network of its own, and an end with the starter's. Every option used is in
 * bubblewrap 0.9.0. The check beside it says whether this machine can build a sandbox, and why not.
 */

export const BUBBLEWRAP_PROGRAM = "bwrap";

/** The line that installs bubblewrap on a Debian or Ubuntu system. */
export const INSTALL_LINE = "sudo apt install bubblewrap";

/** The oldest version with every option used here; --disable-userns came in 0.8.0. */
const OLDEST_VERSION = [0, 8, 0];

export interface SandboxCheck {
  available: boolean;
  program?: string;
  version?: string;
  /** The oldest version that would do, where the one found is older. */
  versionNeeded?: string;
  /** Why this machine cannot build a sandbox, in plain words. */
  reason?: string;
  installLine: string;
}

/**
 * Own namespaces of every kind, the user's included, and none made inside: a session cannot build a
 * namespace of its own to undo what is laid. A session of its own, so it cannot type into the
 * starter's terminal. Ended when the starter ends.
 */
const ISOLATION = ["--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session"];

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** Where outside the file is that a session sees at a path. */
function outsideOf(description: SandboxDescription, path: string): string | undefined {
  const holder = [...description.paths].reverse().find((entry) => isWithin(path, entry.path));
  return holder === undefined ? undefined : join(holder.from ?? holder.path, relative(holder.path, path));
}

/** Where inside a session sees a file outside, if it does. */
function insideOf(description: SandboxDescription, outside: string): string | undefined {
  const holder = [...description.paths].reverse().find((entry) => isWithin(outside, entry.from ?? entry.path));
  if (holder === undefined) return undefined;
  const inside = join(holder.path, relative(holder.from ?? holder.path, outside));
  return outsideOf(description, inside) === outside ? inside : undefined;
}

/**
 * The paths to lay the empty file over. A hidden link cannot be laid over, since bubblewrap follows it:
 * what it leads to is hidden instead where a session sees it, and a link to what it does not see leads nowhere.
 */
function hiddenTargets(description: SandboxDescription): string[] {
  const targets = description.hidden.flatMap((path) => {
    const outside = outsideOf(description, path);
    if (outside === undefined) return [];
    try {
      if (!lstatSync(outside).isSymbolicLink()) return [path];
    } catch {
      return [];
    }
    const target = insideOf(description, realPathOf(outside));
    return target === undefined || accessOf({ ...description, hidden: [] }, target) === "absent" ? [] : [target];
  });
  return [...new Set(targets)];
}

export interface BubblewrapCommand {
  argv: string[];
  /** The environment bubblewrap is started with, and no other: it passes it in whole. */
  environment: Record<string, string>;
}

/**
 * The command that runs a program inside. The environment is not put on the command line, where every
 * user of the machine could read a pass; the starter gives it to the process it starts.
 */
export function bubblewrapCommand(description: SandboxDescription, command: readonly string[], options: { program: string; emptyFile: string }): BubblewrapCommand {
  const links = description.links.flatMap((link) => ["--symlink", link.target, link.path]);
  const paths = description.paths.flatMap((entry) => [entry.access === "writable" ? "--bind" : "--ro-bind", entry.from ?? entry.path, entry.path]);
  // A door's socket alone, not the folder it is kept in.
  const doors = description.doors.flatMap((door) => ["--ro-bind", door.socket, door.socket]);
  const hidden = hiddenTargets(description).flatMap((path) => ["--ro-bind", options.emptyFile, path]);
  return {
    argv: [
      options.program,
      ...ISOLATION,
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      ...links,
      ...paths,
      ...doors,
      // Last, so that nothing laid after could show the file again.
      ...hidden,
      "--chdir",
      description.workingFolder,
      // The empty root and the folders made to reach a path are read-only: a write lands only where a path says writable.
      "--remount-ro",
      "/",
      "--",
      ...command,
    ],
    environment: { ...description.environment },
  };
}

/** The file a hidden file reads as: empty and read-only, a regular file, since a device bubblewrap lays reads as refused. */
export function makeEmptyFile(folder: string): string {
  const path = join(folder, "hidden-file");
  if (!existsSync(path)) writeFileSync(path, "");
  chmodSync(path, 0o444);
  return path;
}

const versionOf = (text: string): number[] | undefined => text.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);

const isOlder = (version: number[], than: number[]): boolean => {
  const at = version.findIndex((part, index) => part !== than[index]);
  return at >= 0 && version[at] < than[at];
};

/** The first line bubblewrap printed of its failure, without its own name. */
const firstLine = (text: string): string => text.trim().split("\n")[0]?.replace(/^bwrap: /, "") ?? "";

/** Whether this machine can build a sandbox: bubblewrap on the path, recent enough, and a kernel that lets an ordinary user build one. */
export function checkSandbox(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): SandboxCheck {
  const refused = (reason: string, found: Partial<SandboxCheck> = {}): SandboxCheck => ({ available: false, ...found, reason, installLine: INSTALL_LINE });
  if (platform !== "linux") return refused(`this system is not Linux, and bubblewrap builds a sandbox on Linux only`);
  const program = findProgram(BUBBLEWRAP_PROGRAM, environment.PATH)?.foundAt;
  if (program === undefined) return refused(`bubblewrap is not installed: there is no ${BUBBLEWRAP_PROGRAM} on the path`);

  const asked = spawnSync(program, ["--version"], { encoding: "utf-8", timeout: 10_000 });
  const version = versionOf(asked.stdout ?? "");
  if (version === undefined) return refused(`${program} did not say its version${asked.error === undefined ? "" : ` (${asked.error.message})`}`, { program });
  const found = { program, version: version.join(".") };
  if (isOlder(version, OLDEST_VERSION)) return refused(`bubblewrap ${found.version} is older than ${OLDEST_VERSION.join(".")}, the first that can stop a session from building a namespace of its own`, { ...found, versionNeeded: OLDEST_VERSION.join(".") });

  const trueProgram = ["/usr/bin/true", "/bin/true"].find((path) => existsSync(path)) ?? "true";
  const system = ["/usr", "/bin", "/lib", "/lib64", "/sbin"].filter((path) => existsSync(path)).flatMap((path) => (lstatSync(path).isSymbolicLink() ? [] : ["--ro-bind", path, path]));
  const links = ["/bin", "/lib", "/lib64", "/sbin"].filter((path) => existsSync(path) && lstatSync(path).isSymbolicLink()).flatMap((path) => ["--symlink", realPathOf(path), path]);
  const trial = spawnSync(program, [...ISOLATION, "--proc", "/proc", "--dev", "/dev", ...system, ...links, "--remount-ro", "/", "--", trueProgram], { encoding: "utf-8", timeout: 10_000 });
  if (trial.status !== 0) {
    const said = firstLine(trial.stderr ?? "") || trial.error?.message || `it ended with ${trial.status ?? trial.signal}`;
    return refused(`the kernel does not let an ordinary user build a sandbox here: ${said}`, found);
  }
  return { available: true, ...found, installLine: INSTALL_LINE };
}
