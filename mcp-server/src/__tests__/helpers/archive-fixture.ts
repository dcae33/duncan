import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packArchive, runProgram, unpackArchive } from "../../release/archive";
import { stageTree } from "../../release/stage";
import { builtCommand } from "./built-command";
import { AMBIENT_VARIABLES, treeRoot, version } from "./install-fixture";

/**
 * An archive made of this checkout without the package feed: the built command and the packages are
 * taken from the checkout, and which packages are production is read from its lock file. It needs the
 * checkout to be built (npm run build).
 */

export interface CheckoutArchive {
  base: string;
  /** The staged folder before packing, so a test can change it first. */
  stageDir: string;
  version: string;
  /** Pack the staged folder, as it is now, into a folder of its own and return the archive's path. */
  pack: (name?: string) => Promise<string>;
  cleanup: () => Promise<void>;
}

export async function stageCheckout(prefix: string): Promise<CheckoutArchive> {
  builtCommand();
  const base = await mkdtemp(join(tmpdir(), prefix));
  const stageDir = join(base, "stage");
  await stageTree(treeRoot, stageDir);
  return {
    base,
    stageDir,
    version,
    pack: async (name = "archive") => {
      const details = { version, commit: "checkout", node: "20.0.0", trial: true, suite: { tests: 1, passed: 1, skipped: 0 }, scan: { findings: 0 } };
      return (await packArchive(stageDir, join(base, name), details, runProgram)).archivePath;
    },
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

export interface ArchiveInstall {
  /** The folder that holds the install, the archive's checkout stage and the home of the commands. */
  base: string;
  /** The folder made an install by install-init: empty but for engine/{version}/ before it runs. */
  root: string;
  /** The unpacked archive. */
  engineDir: string;
  version: string;
  environment: () => NodeJS.ProcessEnv;
  /** The command inside the engine folder, with no root override, expected to succeed. */
  run: (command: string, input?: unknown) => any;
  /** The same, returning the raw result. */
  runRaw: (command: string, input?: unknown) => SpawnSyncReturns<string>;
  cleanup: () => Promise<void>;
}

/** An archive of this checkout unpacked into engine/{version}/ of an empty folder; install-init is left to the test. */
export async function makeArchiveInstall(prefix: string): Promise<ArchiveInstall> {
  const checkout = await stageCheckout(`${prefix}stage-`);
  const base = await mkdtemp(join(tmpdir(), prefix));
  const root = join(base, "install");
  const engineDir = join(root, "engine", version);
  await mkdir(join(base, "home"), { recursive: true });
  try {
    await unpackArchive(await checkout.pack(), engineDir);
  } finally {
    await checkout.cleanup();
  }

  const environment = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(base, "home"), XDG_CACHE_HOME: join(base, "cache"), NODE_OPTIONS: "" };
    for (const name of AMBIENT_VARIABLES) delete env[name];
    return env;
  };
  const runRaw = (command: string, input: unknown = {}): SpawnSyncReturns<string> =>
    spawnSync("node", [join(engineDir, "mcp-server", "dist", "cli.js"), command, JSON.stringify(input)], { cwd: tmpdir(), encoding: "utf-8", env: environment(), timeout: 90_000 });
  const run = (command: string, input: unknown = {}): any => {
    const result = runRaw(command, input);
    expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
    return JSON.parse(result.stdout);
  };
  return { base, root, engineDir, version, environment, run, runRaw, cleanup: () => rm(base, { recursive: true, force: true }) };
}
