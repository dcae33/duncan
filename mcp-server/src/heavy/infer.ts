import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { programName, systemPaths } from "../utils/windows.js";
import type { HeavyKind } from "./registry.js";
import { DEFAULT_HEAVY_JOB_ESTIMATES, type HeavyJobEstimates } from "./settings.js";
import { shellCommands } from "./shell.js";

/**
 * What a command line is, seen from the memory it will take: which heavy tool it ends up running
 * (directly, through npx, or through a package script) and whether the heavy-job runner can split
 * it into shards. Scripts are read from the package.json of the directory the command runs in.
 */

export type HeavyTool = "jest" | "vitest" | "tsc" | "ng-build" | "ng-test" | "ng-lint" | "nest-build" | "eslint" | "script";
export type Launcher = "direct" | "npx" | "npm" | "yarn" | "pnpm";

export interface HeavyJobShape {
  kind: HeavyKind;
  tool: HeavyTool;
  launcher: Launcher;
  /** The test runner when the command runs one Jest or Vitest and nothing else; null otherwise. */
  shardableRunner: "jest" | "vitest" | null;
  /** The arguments the command line itself gives the tool or script, "--" left out. */
  runnerArgs: string[];
  /** Where those arguments start in the command's argv. */
  argsFrom: number;
  /** Whether those arguments name test files or patterns. */
  hasExplicitTests: boolean;
  /** The worker count those arguments set for a test runner (--runInBand, --maxWorkers), or null. */
  requestedWorkers: number | null;
  /** For a package script: its name. */
  script: string | null;
  /** When all the command runs is one Jest: the folder it runs in and every argument it gets, a script's own among them. */
  jest: { folder: string; args: string[] } | null;
}

export type PackageReader = (directory: string) => Record<string, string> | null;

const HEAVY_SCRIPT_NAMES: Record<string, HeavyKind> = { test: "test", build: "build", lint: "lint", typecheck: "typecheck" };
const MAX_SCRIPT_DEPTH = 4;

/** Jest and Vitest options that take a separate value, so the value is not read as a test path. */
const VALUE_OPTIONS = new Set([
  "-c", "--config", "-t", "--testNamePattern", "-w", "--maxWorkers", "--shard", "--testPathPattern",
  "--testPathIgnorePatterns", "--reporters", "--reporter", "--outputFile", "--coverageDirectory",
  "--selectProjects", "--testTimeout", "--seed", "--rootDir", "--roots", "--project", "--dir", "--environment",
  "--pool", "--root",
]);

export const defaultPackageReader: PackageReader = (directory) => {
  try {
    const parsed = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf-8")) as { scripts?: unknown };
    if (typeof parsed.scripts !== "object" || parsed.scripts === null) return {};
    return Object.fromEntries(
      Object.entries(parsed.scripts as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return null;
  }
};

/** Jest's default worker count outside watch mode, and close to Vitest's: one per core less one. */
export function defaultWorkerCount(): number {
  return Math.max(1, availableParallelism() - 1);
}

const PREFIX_COMMANDS = new Set(["env", "time", "nohup", "command", "exec", "nice", "timeout"]);

/** Drop environment assignments and wrappers (env, time, timeout 600, nice -n 5) in front of the command. */
export function stripCommandPrefix(argv: string[]): string[] {
  let index = 0;
  while (index < argv.length) {
    const word = argv[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      index++;
      continue;
    }
    if (PREFIX_COMMANDS.has(programName(word))) {
      index++;
      while (index < argv.length && argv[index].startsWith("-")) {
        index += argv[index] === "-n" ? 2 : 1;
      }
      if (programName(word) === "timeout" && index < argv.length && /^\d/.test(argv[index])) index++;
      continue;
    }
    break;
  }
  return argv.slice(index);
}

/** The workers a Jest or Vitest command line asks for; a percentage is of the cores. */
export function requestedWorkerCount(args: string[]): number | null {
  let workers: number | null = null;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--runInBand" || arg === "-i" || arg === "--no-file-parallelism") {
      workers = 1;
      continue;
    }
    const value =
      arg.startsWith("--maxWorkers=") ? arg.slice("--maxWorkers=".length)
      : arg === "--maxWorkers" || arg === "-w" ? args[index + 1]
      : undefined;
    if (value === undefined) continue;
    const parsed = value.endsWith("%")
      ? Math.floor((availableParallelism() * Number(value.slice(0, -1))) / 100)
      : Number(value);
    if (Number.isFinite(parsed)) workers = Math.max(1, Math.floor(parsed));
  }
  return workers;
}

function positionalArgs(args: string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") continue;
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && VALUE_OPTIONS.has(arg)) index++;
      continue;
    }
    positionals.push(arg);
  }
  return positionals;
}

/** The tool a program word and its arguments run, or null when it is not a heavy one. */
function toolFor(program: string, args: string[]): { tool: HeavyTool; kind: HeavyKind } | null {
  const name = programName(program);
  const asks = (flag: string): boolean => args.includes(flag);
  const informational = asks("--version") || asks("-v") || asks("--help") || asks("-h");
  switch (name) {
    case "jest":
      return informational || asks("--listTests") || asks("--showConfig") ? null : { tool: "jest", kind: "test" };
    case "vitest":
      if (informational || args[0] === "list") return null;
      return { tool: "vitest", kind: "test" };
    case "tsc":
      if (informational) return null;
      return { tool: "tsc", kind: asks("--noEmit") || asks("-noEmit") ? "typecheck" : "build" };
    case "eslint":
      return informational ? null : { tool: "eslint", kind: "lint" };
    case "ng":
      if (args[0] === "build" || args[0] === "b") return { tool: "ng-build", kind: "build" };
      if (args[0] === "test" || args[0] === "t") return { tool: "ng-test", kind: "test" };
      if (args[0] === "lint") return { tool: "ng-lint", kind: "lint" };
      return null;
    case "nest":
      return args[0] === "build" ? { tool: "nest-build", kind: "build" } : null;
    default:
      return null;
  }
}

interface Resolution {
  tool: HeavyTool;
  kind: HeavyKind;
  /** Set only when the whole resolution is one Jest or Vitest run. */
  runner: "jest" | "vitest" | null;
  /** Estimated peak in MB, used to pick the biggest of a chain. */
  weight: number;
  /** As the shape's, set with the runner. */
  jest?: HeavyJobShape["jest"];
}


/** Resolve a package script's body: the heaviest of its commands, shardable only if it is one test run. */
function resolveScript(
  name: string,
  directory: string,
  readPackage: PackageReader,
  depth: number,
): Resolution | null {
  const scripts = readPackage(directory);
  const body = scripts?.[name];
  const byName = HEAVY_SCRIPT_NAMES[name];
  if (body === undefined || depth >= MAX_SCRIPT_DEPTH) {
    return byName === undefined ? null : { tool: "script", kind: byName, runner: null, weight: DEFAULT_HEAVY_JOB_ESTIMATES.otherMb };
  }
  const commands = shellCommands(body) ?? [];
  const resolutions = commands
    .map((argv) => resolveArgv(stripCommandPrefix(argv), directory, readPackage, depth + 1))
    .filter((resolution): resolution is Resolution => resolution !== null);
  if (resolutions.length === 0) {
    return byName === undefined ? null : { tool: "script", kind: byName, runner: null, weight: DEFAULT_HEAVY_JOB_ESTIMATES.otherMb };
  }
  const heaviest = resolutions.reduce((left, right) => (right.weight > left.weight ? right : left));
  const single = commands.length === 1 && resolutions.length === 1;
  return { ...heaviest, runner: single ? heaviest.runner : null, jest: single ? heaviest.jest : null };
}

function resolveTool(program: string, args: string[], folder: string): Resolution | null {
  const found = toolFor(program, args);
  if (found === null) return null;
  const runner = found.tool === "jest" || found.tool === "vitest" ? found.tool : null;
  return { ...found, runner, weight: estimateFor(found.kind, found.tool, DEFAULT_HEAVY_JOB_ESTIMATES, 1), jest: runner === "jest" ? { folder, args } : null };
}

/** Skip a package manager's own options before its subcommand, following a directory option. */
function managerSubcommand(args: string[], directory: string): { rest: string[]; directory: string } {
  let index = 0;
  let current = directory;
  while (index < args.length && args[index].startsWith("-")) {
    const option = args[index];
    const [flag, inline] = option.split("=", 2);
    const takesValue = ["--prefix", "--cwd", "-C", "--dir", "--filter", "-F", "-w", "--workspace"].includes(flag);
    const value = inline ?? (takesValue ? args[index + 1] : undefined);
    if ((flag === "--prefix" || flag === "--cwd" || flag === "-C" || flag === "--dir") && value !== undefined) {
      current = systemPaths().resolve(directory, value);
    }
    index += takesValue && inline === undefined ? 2 : 1;
  }
  return { rest: args.slice(index), directory: current };
}

function resolveArgv(argv: string[], directory: string, readPackage: PackageReader, depth: number): Resolution | null {
  const shape = shapeOf(argv, directory, readPackage, depth);
  return shape === null ? null : shape.resolution;
}

interface Shape {
  resolution: Resolution;
  launcher: Launcher;
  /** The arguments after the tool or script name: always a suffix of the argv. */
  tail: string[];
  script: string | null;
}

function scriptShape(
  launcher: Launcher,
  name: string,
  extra: string[],
  directory: string,
  readPackage: PackageReader,
  depth: number,
): Shape | null {
  const resolution = resolveScript(name, directory, readPackage, depth);
  if (resolution === null) return null;
  const jest = resolution.jest == null ? resolution.jest : { ...resolution.jest, args: [...resolution.jest.args, ...extra] };
  return { resolution: { ...resolution, jest }, launcher, tail: extra, script: name };
}

function shapeOf(argv: string[], directory: string, readPackage: PackageReader, depth: number): Shape | null {
  if (argv.length === 0) return null;
  const program = programName(argv[0]);
  const args = argv.slice(1);

  if (program === "npx" || program === "bunx") {
    let index = 0;
    while (index < args.length && args[index].startsWith("-")) {
      index += args[index] === "-p" || args[index] === "--package" ? 2 : 1;
    }
    if (index >= args.length) return null;
    const resolution = resolveTool(args[index], args.slice(index + 1), directory);
    return resolution === null ? null : { resolution, launcher: "npx", tail: args.slice(index + 1), script: null };
  }

  if (program === "npm" || program === "yarn" || program === "pnpm") {
    const launcher = program;
    const { rest, directory: scriptDirectory } = managerSubcommand(args, directory);
    const [subcommand, ...after] = rest;
    if (subcommand === undefined) return null;
    if (["test", "t", "tst"].includes(subcommand)) {
      return scriptShape(launcher, "test", after, scriptDirectory, readPackage, depth);
    }
    if (["run", "run-script", "rum", "urn"].includes(subcommand)) {
      const named = managerSubcommand(after, scriptDirectory);
      const [name, ...extra] = named.rest;
      return name === undefined ? null : scriptShape(launcher, name, extra, named.directory, readPackage, depth);
    }
    if (subcommand === "exec" || (program !== "npm" && subcommand === "dlx")) {
      const tool = after[0] === "--" ? after.slice(1) : after;
      if (tool.length === 0) return null;
      const resolution = resolveTool(tool[0], tool.slice(1), directory);
      return resolution === null ? null : { resolution, launcher: "npx", tail: tool.slice(1), script: null };
    }
    if (program !== "npm") {
      // yarn and pnpm run a script, or failing that a binary, named as the subcommand.
      const scripts = readPackage(scriptDirectory);
      if (scripts !== null && scripts[subcommand] !== undefined) {
        return scriptShape(launcher, subcommand, after, scriptDirectory, readPackage, depth);
      }
      const resolution = resolveTool(subcommand, after, scriptDirectory);
      return resolution === null ? null : { resolution, launcher: "npx", tail: after, script: null };
    }
    return null;
  }

  const resolution = resolveTool(argv[0], args, directory);
  return resolution === null ? null : { resolution, launcher: "direct", tail: args, script: null };
}

/** What a command is, or null when it is not a heavy job. */
export function inferHeavyJob(
  argv: string[],
  cwd: string,
  readPackage: PackageReader = defaultPackageReader,
): HeavyJobShape | null {
  const shape = shapeOf(stripCommandPrefix(argv), cwd, readPackage, 0);
  if (shape === null) return null;
  const { resolution, launcher, tail, script } = shape;
  const runnerArgs = tail.filter((arg) => arg !== "--");
  const watching = runnerArgs.some((arg) => arg === "--watch" || arg === "--watchAll" || arg.startsWith("--shard"));
  return {
    kind: resolution.kind,
    tool: resolution.tool,
    launcher,
    shardableRunner: watching ? null : resolution.runner,
    runnerArgs,
    argsFrom: argv.length - tail.length,
    requestedWorkers: resolution.runner === null ? null : requestedWorkerCount(runnerArgs),
    hasExplicitTests: positionalArgs(runnerArgs).filter((arg) => !(resolution.tool === "vitest" && arg === "run")).length > 0,
    script,
    jest: resolution.jest ?? null,
  };
}

function estimateFor(kind: HeavyKind, tool: HeavyTool, estimates: HeavyJobEstimates, workers: number): number {
  switch (tool) {
    case "jest":
    case "vitest":
      return workers <= 1 ? estimates.testInBandMb : Math.max(estimates.testInBandMb, workers * estimates.testWorkerMb);
    case "tsc":
    case "nest-build":
      return estimates.typecheckMb;
    case "ng-build":
    case "ng-test":
      return estimates.buildMb;
    case "eslint":
    case "ng-lint":
      return estimates.lintMb;
    default:
      return kind === "typecheck" ? estimates.typecheckMb
        : kind === "lint" ? estimates.lintMb
        : kind === "build" ? estimates.buildMb
        : estimates.otherMb;
  }
}

/**
 * The estimated peak of a job in MB. A test run is sized by its workers: in band it is one process,
 * with workers each one counts. A run whose worker count is not set is sized at the default count.
 */
export function estimatePeakMb(job: Pick<HeavyJobShape, "kind" | "tool">, estimates: HeavyJobEstimates, workers?: number): number {
  return estimateFor(job.kind, job.tool, estimates, workers ?? defaultWorkerCount());
}
