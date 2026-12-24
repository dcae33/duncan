import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { parse } from "yaml";
import { shellQuote } from "../heavy/shell.js";
import { bashStart } from "../utils/windows.js";
import { runProgram, unpackArchive } from "./archive.js";
import { RELEASE_FILE } from "./record.js";
import { HOOK_STEPS } from "./walk-hooks.js";
import { CLAIM_STEPS, CLOSE_STEPS, INSTALL_STEPS, LAST_STEPS, PLAN_STEPS, PROJECT_STEPS } from "./walk-newcomer.js";
import { startProgram, takeSteps, type StepResult, type Walk, type WalkStep } from "./walk-step.js";
import { AFTER_THE_END_STEPS, BEFORE_SETUP_STEPS, BEFORE_THE_CLOSE_STEPS, MISSING_PROGRAM_STEPS, NAME_STEPS } from "./walk-wrong-use.js";

/**
 * The walk: an archive is unpacked into a temporary install and used once as a newcomer would, from
 * nothing but itself. A wrong step is kept and the walk goes on; a step that could not be tried says
 * why and never counts as right. It starts no model.
 */

export interface WalkReport {
  archive: string;
  version?: string;
  system: NodeJS.Platform;
  /** Whether the commands ran without a network, and why not when they did not. */
  network: "off" | "on";
  networkNote?: string;
  right: number;
  /** The names of the steps that went wrong, and of those not tried. */
  wrong: string[];
  notTried: string[];
  steps: StepResult[];
  seconds: number;
  /** The temporary folder, when it was asked to be kept. */
  kept?: string;
}

export interface WalkOptions {
  archivePath: string;
  /** Keep the temporary install, to look at it. */
  keep?: boolean;
  steps?: WalkStep[];
}

/** The one list of the walk. A fault that use finds becomes a step here. */
export const WALK_STEPS: WalkStep[] = [
  ...INSTALL_STEPS,
  ...BEFORE_SETUP_STEPS,
  ...PROJECT_STEPS,
  ...NAME_STEPS,
  ...PLAN_STEPS,
  ...MISSING_PROGRAM_STEPS,
  ...CLAIM_STEPS,
  ...BEFORE_THE_CLOSE_STEPS,
  ...CLOSE_STEPS,
  ...AFTER_THE_END_STEPS,
  ...HOOK_STEPS,
  ...LAST_STEPS,
];

const WITHOUT_NETWORK = ["unshare", "--user", "--map-root-user", "--net"];

/** What a program of Windows needs of the system to start at all. */
const OF_WINDOWS = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"];

/** The environment of a person who has just come: no setting of the maintainer, a home and a register of heavy jobs of its own. */
function newcomerEnvironment(base: string, home: string): NodeJS.ProcessEnv {
  const own = { XDG_CACHE_HOME: join(base, "cache"), AI_HEAVY_JOBS_DIR: join(base, "heavy-jobs"), NODE_OPTIONS: "", npm_config_update_notifier: "false" };
  if (process.platform !== "win32") return { PATH: process.env.PATH, HOME: home, ...own };
  const kept = Object.fromEntries(OF_WINDOWS.map((name) => [name, process.env[name]]));
  const local = join(home, "AppData", "Local");
  // The folder of this Node comes first, since a Node that was only unpacked is not on the PATH.
  return { ...kept, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: local, TEMP: base, TMP: base, ...own };
}

/** The PATH without one program: on Windows without the folders that hold it, elsewhere a folder of links to every other program. The folders WSL adds from Windows are left out, being slow to read. */
async function pathWithout(base: string, path: string, program: string): Promise<string> {
  const places = path.split(delimiter).filter((entry) => entry !== "" && !entry.startsWith("/mnt/"));
  if (process.platform === "win32") return places.filter((place) => ![".exe", ".cmd"].some((ending) => existsSync(join(place, `${program}${ending}`)))).join(delimiter);
  const folder = join(base, `without-${program}`);
  if (existsSync(folder)) return folder;
  await mkdir(folder);
  const seen = new Set([program]);
  for (const place of places) {
    for (const name of await readdir(place).catch(() => [])) {
      if (seen.has(name)) continue;
      seen.add(name);
      await symlink(join(place, name), join(folder, name));
    }
  }
  return folder;
}

/** Lay the archive into engine/{version}/ of the install, the version being the one its record names. */
async function unpackInto(root: string, base: string, archivePath: string): Promise<{ engineDir: string; version: string }> {
  const unpacked = join(base, "unpacked");
  await unpackArchive(archivePath, unpacked);
  const { version } = parse(readFileSync(join(unpacked, RELEASE_FILE), "utf-8")) as { version: string };
  const engineDir = join(root, "engine", version);
  await mkdir(join(root, "engine"), { recursive: true });
  await rename(unpacked, engineDir);
  return { engineDir, version };
}

/** Unpack an archive into a temporary install, take every step, and remove the install. */
export async function walkArchive(options: WalkOptions): Promise<WalkReport> {
  const startedAt = Date.now();
  if (!existsSync(options.archivePath)) throw new Error(`there is no archive at ${options.archivePath}.`);
  const base = await mkdtemp(join(tmpdir(), "duncan-walk-"));
  const interrupted = (): void => {
    rmSync(base, { recursive: true, force: true });
    process.exit(130);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, interrupted);
  // A space and an accented letter, as in the folder names people have.
  const root = join(base, "my café");
  const home = join(base, "home");
  const environment = newcomerEnvironment(base, home);
  const isOffline = process.platform === "linux" && runProgram(WITHOUT_NETWORK[0], [...WITHOUT_NETWORK.slice(1), "true"]).status === 0;
  const steps = options.steps ?? WALK_STEPS;

  try {
    await mkdir(home, { recursive: true });
    let version: string | undefined;
    let results: StepResult[];
    const unpack = { name: "unpack", expects: "the archive unpacks into engine/{version}/ and names its version" };
    try {
      const place = await unpackInto(root, base, options.archivePath);
      version = place.version;
      const start: Walk["start"] = (command, args, given = {}) =>
        startProgram(isOffline ? WITHOUT_NETWORK[0] : command, isOffline ? [...WITHOUT_NETWORK.slice(1), command, ...args] : args, { cwd: root, env: environment, ...given });
      const shell: Walk["shell"] = (line, given = {}) => {
        const { program, args, environment: env } = bashStart(line, { environment: given.env ?? environment });
        return start(program, args, { ...given, env });
      };
      const words = (command: string, input: unknown): string[] => [command, typeof input === "string" ? input : JSON.stringify(input)];
      const walk: Walk = {
        base,
        root,
        ...place,
        system: process.platform,
        environment,
        start,
        shell,
        engineCommand: (command, input, given) => start(process.execPath, [join(place.engineDir, "mcp-server", "dist", "cli.js"), ...words(command, input)], given),
        duncan: (command, input, given) => shell(["./duncan", ...words(command, input)].map(shellQuote).join(" "), given),
        pathWithout: (program) => pathWithout(base, environment.PATH ?? "", program),
      };
      results = [{ ...unpack, outcome: "right" }, ...(await takeSteps(walk, steps))];
    } catch (error) {
      results = [
        { ...unpack, outcome: "wrong", came: (error as Error).message },
        ...steps.map((step): StepResult => ({ name: step.name, expects: step.expects, outcome: "not-tried", because: "earlier-step", reason: "it needs unpack" })),
      ];
    }
    const named = (outcome: StepResult["outcome"]): string[] => results.filter((result) => result.outcome === outcome).map((result) => result.name);
    return {
      archive: options.archivePath,
      ...(version === undefined ? {} : { version }),
      system: process.platform,
      network: isOffline ? "off" : "on",
      ...(isOffline ? {} : { networkNote: "the network cannot be switched off here, so the commands ran with the machine's network, though none of them uses it" }),
      right: named("right").length,
      wrong: named("wrong"),
      notTried: named("not-tried"),
      steps: results,
      seconds: Math.round((Date.now() - startedAt) / 100) / 10,
      ...(options.keep === true ? { kept: base } : {}),
    };
  } finally {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.removeListener(signal, interrupted);
    if (options.keep !== true) await rm(base, { recursive: true, force: true, maxRetries: 5 });
  }
}
