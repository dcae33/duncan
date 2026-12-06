import { join } from "node:path";
import type { LoadedInstance } from "../workspaces/instance.js";

/**
 * Where each kind of benchmark data sits, decided in one place.
 *
 * The engine's two files, the pillars file and the shipped configurations, are read from the engine
 * folder. Tasks and plans are built-up data and live in a workspace's benchmarks folder, read from
 * every mounted workspace. Run records, task check records and the instance's own configurations are
 * machine data under assistant/benchmarks at the root. The old folder under the root is one more place
 * read for tasks, plans, records, checks and configurations, and its tasks and plans count as the
 * default workspace's. A single benchmarks folder, as every module took before, is the layout where
 * every kind sits under it: that is legacy mode and what a bare folder argument means.
 *
 * Config-free like the layers module: the loaded instance, the root and the engine folder arrive as
 * arguments. Nothing here writes.
 */

export const BENCHMARKS_HOME = "domains/it/benchmarks";
export const PILLARS_FILE = "pillars.yaml";
export const TASKS_DIR = "tasks";
export const CONFIGS_DIR = "configs";
export const PLANS_DIR = "plans";
export const RUNS_DIR = "runs";
export const CHECKS_DIR = "checks";

/** The machine data's home under the root. */
export const MACHINE_BENCHMARKS_HOME = "assistant/benchmarks";

export interface BenchmarkFolder {
  dir: string;
  /** The workspace the folder's tasks or plans belong to; absent in the single-folder layout. */
  workspace?: string;
}

export interface BenchmarkPlaces {
  /** The engine's pillars file. */
  pillarsFile: string;
  /** Configuration folders in reading order. */
  configs: string[];
  /** Task folders in reading order. */
  tasks: BenchmarkFolder[];
  /** Plan folders in reading order. */
  plans: BenchmarkFolder[];
  /** Run record folders, all read together. */
  runs: string[];
  /** Task check record folders, all read together. */
  checks: string[];
  /** Where a new run record goes. */
  runsWrite: string;
  /** Where a new task check record goes. */
  checksWrite: string;
  /** The benchmarks folder new tasks and plans of a workspace go into; the default workspace's when none is named. */
  home(workspace?: string): string;
}

/** What a benchmark function accepts: the places, or one benchmarks folder holding every kind. */
export type BenchmarkLocation = string | BenchmarkPlaces;

function singleFolder(dir: string): BenchmarkPlaces {
  return {
    pillarsFile: join(dir, PILLARS_FILE),
    configs: [join(dir, CONFIGS_DIR)],
    tasks: [{ dir: join(dir, TASKS_DIR) }],
    plans: [{ dir: join(dir, PLANS_DIR) }],
    runs: [join(dir, RUNS_DIR)],
    checks: [join(dir, CHECKS_DIR)],
    runsWrite: join(dir, RUNS_DIR),
    checksWrite: join(dir, CHECKS_DIR),
    home: () => dir,
  };
}

/** The places of a location: a bare benchmarks folder is the single-folder layout. */
export function placesOf(location: BenchmarkLocation): BenchmarkPlaces {
  return typeof location === "string" ? singleFolder(location) : location;
}

/**
 * The places of an instance. Legacy mode keeps every kind in the domain's one folder, as it always
 * did; with an instance file the kinds are spread as described above.
 */
export function benchmarkPlaces(instance: LoadedInstance, engineDir: string, domain = "it"): BenchmarkPlaces {
  if (instance.mode === "legacy") return singleFolder(join(instance.rootDir, "domains", domain, "benchmarks"));
  const engineHome = join(engineDir, BENCHMARKS_HOME);
  const oldHome = join(instance.rootDir, BENCHMARKS_HOME);
  const machineHome = join(instance.rootDir, MACHINE_BENCHMARKS_HOME);
  const homeOf = (workspace?: string): string => {
    const target = instance.workspaces.find((candidate) => candidate.name === (workspace ?? instance.default));
    if (target === undefined) throw new Error(`Unknown workspace "${workspace}": mounted workspaces are ${instance.workspaces.map((candidate) => candidate.name).join(", ")}`);
    return join(target.dir, "benchmarks");
  };
  const owned = (dirName: string): BenchmarkFolder[] => [
    { dir: join(oldHome, dirName), workspace: instance.default },
    ...instance.workspaces.map((workspace) => ({ dir: join(homeOf(workspace.name), dirName), workspace: workspace.name })),
  ];
  return {
    pillarsFile: join(engineHome, PILLARS_FILE),
    configs: [...new Set([join(engineHome, CONFIGS_DIR), join(oldHome, CONFIGS_DIR), join(machineHome, CONFIGS_DIR)])],
    tasks: owned(TASKS_DIR),
    plans: owned(PLANS_DIR),
    runs: [join(machineHome, RUNS_DIR), join(oldHome, RUNS_DIR)],
    checks: [join(machineHome, CHECKS_DIR), join(oldHome, CHECKS_DIR)],
    runsWrite: join(machineHome, RUNS_DIR),
    checksWrite: join(machineHome, CHECKS_DIR),
    home: homeOf,
  };
}
