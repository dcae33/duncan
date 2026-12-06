import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProgram, unpackArchive, type Runner } from "./archive.js";

/**
 * The smoke step: an archive is unpacked into the engine folder of a temporary install outside any
 * checkout and used once, from nothing but itself. The commands run from inside the engine folder with
 * no root override, and the step ends with engine-verify, which must find the folder unchanged.
 */

export class SmokeError extends Error {
  constructor(
    readonly command: string,
    message: string,
  ) {
    super(message);
  }
}

export interface SmokeReport {
  /** Whether the commands ran without a network, and why not when they did not. */
  network: "off" | "on";
  networkNote?: string;
  /** The commands that ran, in order. */
  commands: string[];
}

export interface SmokeOptions {
  archivePath: string;
  version: string;
  run?: Runner;
}

const WITHOUT_NETWORK = ["unshare", "--user", "--map-root-user", "--net"];

interface SmokeCommand {
  name: string;
  /** Run through the launcher at the root instead of the command inside the engine folder. */
  viaLauncher?: boolean;
  args: string[];
}

const json = (value: unknown): string => JSON.stringify(value);

const COMMANDS: SmokeCommand[] = [
  { name: "install-init", args: ["install-init", json({ name: "main", sphere: "main", boundary: "never-leaves" })] },
  { name: "workspaces", args: ["workspaces", "{}"] },
  { name: "setup complete", args: ["setup", json({ action: "complete" })] },
  { name: "init", args: ["init", json({ name: "smoke-project", vision: "Show that the archive runs.", stack: "Node.js" })] },
  { name: "gen-init-files", args: ["gen-init-files", "{}"] },
  { name: "sync-wrappers", args: ["sync-wrappers", "{}"] },
  { name: "launcher workspaces", viaLauncher: true, args: ["workspaces", "{}"] },
  { name: "night-shift-run dry run", args: ["night-shift-run", json({ dryRun: true })] },
];

/** Unpack the archive into a temporary install, use it once, and check the engine folder against its record. */
export async function smokeArchive(options: SmokeOptions): Promise<SmokeReport> {
  const run = options.run ?? runProgram;
  const base = await mkdtemp(join(tmpdir(), "duncan-smoke-"));
  const root = join(base, "install");
  const engineDir = join(root, "engine", options.version);
  const cli = join(engineDir, "mcp-server", "dist", "cli.js");
  // Nothing of the maintainer's own: no root override, no module path, no settings, a home of its own.
  const environment: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: join(base, "home"), XDG_CACHE_HOME: join(base, "cache"), NODE_OPTIONS: "" };

  const offline = run(WITHOUT_NETWORK[0], [...WITHOUT_NETWORK.slice(1), "true"]).status === 0;
  const start = (command: string, args: string[]): ReturnType<Runner> =>
    run(offline ? WITHOUT_NETWORK[0] : command, offline ? [...WITHOUT_NETWORK.slice(1), command, ...args] : args, { cwd: base, env: environment });

  try {
    await mkdir(join(base, "home"), { recursive: true });
    await unpackArchive(options.archivePath, engineDir, run);
    for (const command of COMMANDS) {
      const result = command.viaLauncher ? start(join(root, "duncan"), command.args) : start(process.execPath, [cli, ...command.args]);
      if (result.status !== 0) throw new SmokeError(command.name, `${command.name} failed with ${result.status}: ${(result.stderr || result.stdout).trim().slice(-1500)}`);
    }
    const verified = start(process.execPath, [cli, "engine-verify", "{}"]);
    if (verified.status !== 0) throw new SmokeError("engine-verify", `engine-verify found the engine folder changed by the commands: ${(verified.stderr || verified.stdout).trim().slice(-1500)}`);
  } catch (error) {
    if (error instanceof SmokeError) throw new SmokeError(error.command, `${error.message}\nThe temporary install ${base} was kept.`);
    throw error;
  }
  await rm(base, { recursive: true, force: true });
  return {
    network: offline ? "off" : "on",
    ...(offline ? {} : { networkNote: "unshare is not available here, so the commands ran with the machine's network, though none of them uses it" }),
    commands: [...COMMANDS.map((command) => command.name), "engine-verify"],
  };
}
