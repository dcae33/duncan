/**
 * How each runnable frontend starts, written down once.
 *
 * Pointing the proxy at an app takes two long-running processes and four facts — the dev server's
 * command, the directory it runs in, the port it lands on, and the proxy invocation that fronts it.
 * None of them are hard and all of them are forgotten between sessions, which is enough friction to
 * make "look at the app" a thing that does not happen. The registry is where those facts live so
 * that starting any frontend is one lookup rather than one archaeology.
 *
 * It prints and never executes, and that is the whole posture rather than a caution. Both commands
 * are long-running processes that own a terminal and a port; a tool that spawns them decides when
 * they stop, what happens to their output, and what a stale one left behind. The operator keeps all
 * of that.
 *
 * MECHANISM HERE, DATA ELSEWHERE. The registry names the operator's own machine — which checkouts
 * exist, where they sit, which ports are theirs — so it is personal data and it is not this repo's
 * to ship. It lives at assistant/launch-registry.yaml, machine data this repo already ignores, so
 * an operator's registry cannot reach a commit by being forgotten about. What ships is this reader,
 * the refusals, and one sample entry in the documentation.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

/** A registry that cannot answer. Carries what to do about it, since that is the useful half. */
export class LaunchError extends Error {}

/** Where the registry lived, relative to a domain's directory: inside the engine tree, so it is only read while the new home is absent. */
export const LAUNCH_REGISTRY_FILE = join(".personal", "launch-registry.yaml");

/** The registry's old home. */
export function launchRegistryPath(rootDir: string, domain: string): string {
  return join(rootDir, "domains", domain, LAUNCH_REGISTRY_FILE);
}

/** The registry's home: machine data under assistant/ at the root. */
export const LAUNCH_REGISTRY_HOME = join("assistant", "launch-registry.yaml");

/** The registry to read: the new home, else the old file while only it exists; the new home when neither does. */
export function findLaunchRegistry(rootDir: string, domain: string): string {
  const home = join(rootDir, LAUNCH_REGISTRY_HOME);
  const old = launchRegistryPath(rootDir, domain);
  return !existsSync(home) && existsSync(old) ? old : home;
}

/** One runnable frontend, as the operator wrote it down. */
export interface LaunchEntry {
  readonly alias: string;
  /** The dev-server command, run as-is in `cwd`. */
  readonly command: string;
  /** Where to run it, relative to the repo root unless it is already absolute. */
  readonly cwd: string;
  /** The port the dev server lands on, which is what the proxy is pointed at. */
  readonly port: number;
  /**
   * The project this frontend's marks belong to, when it is not the alias itself. One project can
   * run several frontends — a user-facing app and an admin app — and only one of them can be named
   * after the project. The alias stays the lookup key; this is only the stamp. Absent means the
   * alias is the project, which is every registry written before the field existed.
   */
  readonly project: string;
}

export interface LaunchStep {
  readonly step: string;
  readonly in: string;
  readonly run: string;
}

export interface LaunchPlan {
  readonly alias: string;
  readonly registry: string;
  readonly commands: LaunchStep[];
  /** The URL to browse. Not the dev server: marks only happen on the proxy's port. */
  readonly open: string;
  readonly note: string;
}

/**
 * Read the registry, or say where to make one.
 *
 * A missing registry is the ordinary state of a fresh install rather than an error to report as a
 * stack, so the refusal is the setup instruction: the path, and the shape of one entry.
 */
export async function readLaunchRegistry(path: string): Promise<LaunchEntry[]> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch {
    throw new LaunchError(
      `No launch registry at ${path}. Create it with one block per runnable frontend:\n` +
        `\n  my-project:\n    command: npm start\n    cwd: codebases/my-project\n    port: 4200\n` +
        `\nA second frontend of the same project takes its own alias plus a project field naming the stamp:\n` +
        `\n  my-project-admin:\n    command: npm run start:admin\n    cwd: codebases/my-project\n    port: 4300\n    project: my-project\n` +
        `\nIt is personal data — the paths and ports are this machine's — and the directory is gitignored.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new LaunchError(`The launch registry at ${path} is not readable as YAML: ${(error as Error).message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LaunchError(`The launch registry at ${path} must be a block per alias, not ${describeShape(parsed)}.`);
  }

  const entries: LaunchEntry[] = [];
  for (const [alias, raw] of Object.entries(parsed as Record<string, unknown>)) {
    entries.push(readEntry(path, alias, raw));
  }
  return entries;
}

function readEntry(path: string, alias: string, raw: unknown): LaunchEntry {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LaunchError(`The launch registry at ${path} gives "${alias}" ${describeShape(raw)} instead of a block.`);
  }
  const entry = raw as Record<string, unknown>;

  const text = (field: string): string => {
    const value = entry[field];
    if (typeof value !== "string" || value.trim() === "") {
      throw new LaunchError(`"${alias}" in ${path} needs a ${field}. Every entry has a command, a cwd and a port.`);
    }
    return value.trim();
  };

  const port = typeof entry.port === "number" ? entry.port : Number(entry.port);
  if (!Number.isFinite(port)) {
    throw new LaunchError(`"${alias}" in ${path} needs a port — the one its dev server listens on.`);
  }

  const declared = entry.project;
  if (declared !== undefined && (typeof declared !== "string" || declared.trim() === "")) {
    throw new LaunchError(
      `"${alias}" in ${path} declares a project that is not a name. Leave it out to stamp the alias itself.`,
    );
  }

  return { alias, command: text("command"), cwd: text("cwd"), port, project: declared?.trim() ?? alias };
}

function describeShape(value: unknown): string {
  if (value === null || value === undefined) return "nothing";
  if (Array.isArray(value)) return "a list";
  return `a ${typeof value}`;
}

/**
 * The prepared commands for one alias.
 *
 * The proxy invocation is derived rather than stored. It is a restatement of the port and the alias,
 * and a stored copy is a second place for the port to be right — which is a second place for it to
 * be wrong the day the dev server moves.
 */
export function planLaunch(
  entries: LaunchEntry[],
  alias: unknown,
  options: { rootDir: string; registry: string; proxyPort: number },
): LaunchPlan {
  const named = typeof alias === "string" ? alias.trim() : "";
  const known = entries.map((entry) => entry.alias).sort();

  if (named === "") {
    throw new LaunchError(`Missing required: alias — which frontend to start. The registry has: ${nameThem(known)}`);
  }
  const entry = entries.find((candidate) => candidate.alias === named);
  if (!entry) {
    throw new LaunchError(`No launch entry for "${named}". The registry has: ${nameThem(known)}`);
  }

  // Every field spelled out, including the port that happens to be the default: a prepared command
  // is one the operator can paste beside another without wondering which proxy it will collide with.
  const proxyArgs = JSON.stringify({
    target: `http://127.0.0.1:${entry.port}`,
    project: entry.project,
    port: options.proxyPort,
  });

  return {
    alias: entry.alias,
    registry: options.registry,
    commands: [
      { step: "start the dev server", in: resolve(options.rootDir, entry.cwd), run: entry.command },
      {
        step: "front it with the annotation proxy",
        in: options.rootDir,
        run: `node mcp-server/dist/cli.js annotate-proxy '${proxyArgs}'`,
      },
    ],
    open: `http://127.0.0.1:${options.proxyPort}`,
    note: "Printed, not run: both are long-running processes the operator starts and stops.",
  };
}

function nameThem(known: string[]): string {
  return known.length === 0 ? "no entries yet" : known.join(", ");
}

/**
 * What the proxy needs to start, from an alias alone: the registry's port becomes the target, its
 * project the stamp. The long form spells both out; this is the same start with the remembering
 * done by the registry.
 */
export function resolveAliasStart(entries: LaunchEntry[], alias: unknown): { target: string; project: string } {
  const named = typeof alias === "string" ? alias.trim() : "";
  const known = entries.map((entry) => entry.alias).sort();
  const entry = entries.find((candidate) => candidate.alias === named);
  if (!entry) {
    throw new LaunchError(`No launch entry for "${named}". The registry has: ${nameThem(known)}`);
  }
  return { target: `http://127.0.0.1:${entry.port}`, project: entry.project };
}
