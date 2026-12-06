import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GUARDED_MARKERS } from "../benchmark/run-dir.js";

/**
 * Where the night shift keeps things. The records root holds the operator's queue, standing jobs and
 * every night's records, and sits under the config root. Job working directories sit in a work root
 * outside every repository, for the reason the benchmark runs root does: a host agent loads the
 * CLAUDE.md, AGENTS.md and hooks of every directory above its working directory.
 */

export class NightError extends Error {}

export const NIGHT_SHIFT_DIR_ENV = "AI_NIGHT_SHIFT_DIR";
export const NIGHT_WORK_DIR_ENV = "AI_NIGHT_WORK_DIR";
export const NIGHT_CLOCK_ENV = "AI_NIGHT_CLOCK";

export const QUEUE_DIR = "queue";
export const STANDING_FILE = "standing.yaml";
export const SKIP_DIR = "skip";
export const OVERRIDES_DIR = "overrides";
export const NIGHTS_DIR = "nights";
export const JOBS_DIR = "jobs";

/** The runner's own file in its night directory while it runs, and the current job's process group id. */
export const RUNNER_PID_FILE = "runner.pid";
export const CURRENT_GROUP_FILE = "current-job.pid";

const usable = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? resolve(value.trim()) : null);

/** The records root: the environment override when set, else the file's value, else assistant/night-shift/ under the root. */
export function resolveNightShiftDir(fileValue: unknown, envValue: string | undefined, rootDir: string): string {
  return usable(envValue) ?? usable(fileValue) ?? join(rootDir, "assistant", "night-shift");
}

/** The work root: the environment override when set, else the file's value, else the user cache directory. */
export function resolveNightWorkDir(fileValue: unknown, envValue: string | undefined, cacheBase: string): string {
  return usable(envValue) ?? usable(fileValue) ?? join(cacheBase, "duncan", "night-shift");
}

/** Refuse a work root with an ancestor (or itself) that a host agent would read instructions or a repository from. */
export function assertWorkRootIsolated(workRoot: string): void {
  for (let current = resolve(workRoot); ; current = dirname(current)) {
    const marker = GUARDED_MARKERS.find((name) => existsSync(join(current, name)));
    if (marker !== undefined) {
      throw new NightError(
        `Work root ${workRoot} is not isolated: ${current} holds ${marker}, so a host agent would load it into a job. ` +
          `Set ${NIGHT_WORK_DIR_ENV} or nightShiftWorkDir to a directory outside every repository.`,
      );
    }
    if (dirname(current) === current) return;
  }
}

export interface NightPaths {
  root: string;
  queueDir: string;
  standingFile: string;
  skipFile: (date: string) => string;
  overrideFile: (resetsAt: number) => string;
  overridesDir: string;
  nightsDir: string;
  nightDir: (date: string) => string;
  jobsDir: (date: string) => string;
  jobFile: (date: string, jobId: string) => string;
}

export function nightPaths(root: string): NightPaths {
  const nightDir = (date: string): string => join(root, NIGHTS_DIR, date);
  return {
    root,
    queueDir: join(root, QUEUE_DIR),
    standingFile: join(root, STANDING_FILE),
    skipFile: (date) => join(root, SKIP_DIR, `${date}.yaml`),
    overrideFile: (resetsAt) => join(root, OVERRIDES_DIR, `weekly-${resetsAt}.yaml`),
    overridesDir: join(root, OVERRIDES_DIR),
    nightsDir: join(root, NIGHTS_DIR),
    nightDir,
    jobsDir: (date) => join(nightDir(date), JOBS_DIR),
    jobFile: (date, jobId) => join(nightDir(date), JOBS_DIR, `${jobId}.json`),
  };
}
