import { homedir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTEXT_BUDGET_WARNING_ENV,
  CONTEXT_SOFT_CAP_ENV,
  type ContextBudgetWarning,
  resolveContextBudgetWarning,
  resolveContextSoftCap,
} from "./governor/budget.js";
import {
  ROOT_OVERRIDE_ENV,
  detectRootDir,
  instanceDirs,
  loadSettings,
  resolveEngineDir,
  resolveRootDir,
  rootDirs,
} from "./config-root.js";
import { loadInstance, type LoadedInstance } from "./workspaces/instance.js";
import {
  BENCHMARK_RUNS_DIR_ENV,
  resolveBenchmarkRunsDir,
  BENCHMARK_ROUND_BUDGET_ENV,
  resolveBenchmarkRoundBudget,
  NIGHT_SHIFT_DIR_ENV,
  NIGHT_WORK_DIR_ENV,
  resolveNightShiftDir,
  resolveNightWorkDir,
  resolveHostNetwork, type HostNetwork, resolveHostProgram, type HostProgram, resolveHostPerson, type HostPerson, resolveSessionClasses,
  resolveSessionsAtOnce,
  type SessionClassesSetting,
  type SessionsAtOnce,
} from "./workspaces/part-settings.js";
import { SETTINGS_FILE, readSettingsFile } from "./workspaces/settings.js";
import type { MountedWorkspace } from "./workspaces/resolve.js";
import {
  HEAVY_HEADROOM_ENV,
  HEAVY_JOBS_DIR_ENV,
  type HeavyJobEstimates,
  resolveHeavyHeadroomMb,
  resolveHeavyJobEstimates,
  resolveHeavyJobsDir,
} from "./heavy/settings.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

interface Config {
  /** Absolute path to the Duncan repository root */
  rootDir: string;
  /** Where the engine's shipped files are read from: the root itself, or engine/{version}/ in an install; reading it throws when neither holds the engine (see config-root.ts) */
  engineDir: string;
  /** Active domain (default: "it") */
  domain: string;
  /**
   * Where new projects are created: the default workspace's projects folder. In legacy mode (no
   * instance.yaml) this is domains/{domain}/projects, as it always was. A named project's folder is
   * found through `instance` / `workspaces`, not from this.
   */
  projectsDir: string;
  /** The loaded instance: workspace mode, or legacy mode with one implicit workspace (see workspaces/instance.ts) */
  instance: LoadedInstance;
  /** The mounted workspaces in instance order (see workspaces/resolve.ts) */
  workspaces: MountedWorkspace[];
  /** Computed path to codebases directory */
  codebasesDir: string;
  /** The context governor's soft cap in tokens (see governor/budget.ts) */
  contextSoftCap: number;
  /** Who sees the context-budget warning: off (default), subagents or on (see governor/budget.ts) */
  contextBudgetWarning: ContextBudgetWarning;
  /** Where benchmark run directories are built: outside every repository (see workspaces/part-settings.ts) */
  benchmarkRunsDir: string;
  /** The tokens one benchmark round is expected to stay within, or null when no budget is set (see workspaces/part-settings.ts) */
  benchmarkRoundBudgetTokens: number | null;
  /** Where the night shift keeps its queue, standing jobs and records (see workspaces/part-settings.ts) */
  nightShiftDir: string;
  /** Where night job working directories are built: outside every repository (see workspaces/part-settings.ts) */
  nightShiftWorkDir: string;
  /** The machine-wide registry of running heavy jobs: outside every repository (see heavy/settings.ts) */
  heavyJobsDir: string;
  /** The memory the heavy-job runner keeps free, in MB (see heavy/settings.ts) */
  heavyHeadroomMb: number;
  /** The estimated peak of each kind of heavy job, in MB (see heavy/settings.ts) */
  heavyJobEstimates: HeavyJobEstimates;
  /** How many sessions the host runs at once, or what is wrong with the setting, which the host refuses to start on (see workspaces/part-settings.ts) */
  hostSessionsAtOnce: SessionsAtOnce;
  /** The default class of the console's sessions, for the install and for single projects, or what is wrong with them, which the host refuses to start on (see workspaces/part-settings.ts) */
  hostSessionClasses: SessionClassesSetting;
  /** The setting that opens the host to other devices, or what is wrong with it (see workspaces/part-settings.ts) */
  hostNetwork: HostNetwork;
  /** The setting that says another program runs the host, or what is wrong with it (see workspaces/part-settings.ts) */
  hostProgram: HostProgram;
  hostPerson: HostPerson;
}

interface ConfigOverrides {
  domain?: string;
  contextSoftCap?: unknown;
  contextBudgetWarning?: unknown;
  benchmarkRunsDir?: unknown;
  benchmarkRoundBudgetTokens?: unknown;
  nightShiftDir?: unknown;
  nightShiftWorkDir?: unknown;
  heavyJobsDir?: unknown;
  heavyHeadroomMb?: unknown;
  heavyJobEstimates?: unknown;
  hostSessionsAtOnce?: unknown;
  hostSessionClass?: unknown;
  hostProjectClasses?: unknown;
  hostNetwork?: unknown;
  hostProgram?: unknown;
  hostPerson?: unknown;
}

function buildConfig(): Config {
  const engineFile = readSettingsFile(resolve(__dirname, "..", SETTINGS_FILE));
  const rootDir = resolveRootDir(process.env[ROOT_OVERRIDE_ENV], engineFile.rootDir as string | null | undefined, () =>
    detectRootDir(resolve(__dirname, "..")),
  );
  const overrides = loadSettings(rootDir) as ConfigOverrides;
  const domain = overrides.domain ?? "it";
  // An invalid instance.yaml throws here, naming each field: reading the legacy paths instead
  // would put new data into the wrong tree.
  const instance = loadInstance(rootDir, domain);

  return {
    rootDir,
    // Resolved on use, so a command that reads no engine file runs on a root that holds none.
    get engineDir() {
      return resolveEngineDir(instance);
    },
    domain,
    ...rootDirs(rootDir, domain),
    ...instanceDirs(instance),
    contextSoftCap: resolveContextSoftCap(
      overrides.contextSoftCap,
      process.env[CONTEXT_SOFT_CAP_ENV],
    ),
    contextBudgetWarning: resolveContextBudgetWarning(
      overrides.contextBudgetWarning,
      process.env[CONTEXT_BUDGET_WARNING_ENV],
    ),
    benchmarkRunsDir: resolveBenchmarkRunsDir(
      overrides.benchmarkRunsDir,
      process.env[BENCHMARK_RUNS_DIR_ENV],
      process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    ),
    benchmarkRoundBudgetTokens: resolveBenchmarkRoundBudget(
      overrides.benchmarkRoundBudgetTokens,
      process.env[BENCHMARK_ROUND_BUDGET_ENV],
    ),
    nightShiftDir: resolveNightShiftDir(overrides.nightShiftDir, process.env[NIGHT_SHIFT_DIR_ENV], rootDir),
    nightShiftWorkDir: resolveNightWorkDir(
      overrides.nightShiftWorkDir,
      process.env[NIGHT_WORK_DIR_ENV],
      process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    ),
    heavyJobsDir: resolveHeavyJobsDir(
      overrides.heavyJobsDir,
      process.env[HEAVY_JOBS_DIR_ENV],
      process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    ),
    heavyHeadroomMb: resolveHeavyHeadroomMb(overrides.heavyHeadroomMb, process.env[HEAVY_HEADROOM_ENV]),
    heavyJobEstimates: resolveHeavyJobEstimates(overrides.heavyJobEstimates),
    hostSessionsAtOnce: resolveSessionsAtOnce(overrides.hostSessionsAtOnce),
    hostSessionClasses: resolveSessionClasses(overrides.hostSessionClass, overrides.hostProjectClasses),
    hostNetwork: resolveHostNetwork(overrides.hostNetwork),
    hostProgram: resolveHostProgram(overrides.hostProgram, overrides.hostNetwork),
    hostPerson: resolveHostPerson(overrides.hostPerson),
  };
}

export const config: Config = buildConfig();
