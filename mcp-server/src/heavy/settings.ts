import { join, resolve } from "node:path";

/**
 * What the heavy-job runner reads from configuration: where the machine-wide registry of running
 * heavy jobs lives, how much memory to keep free, and the estimated peak of each kind of job. The
 * defaults come from the WSL crashes of 2026-10-21 and 2026-10-26, where a Jest run in band peaked
 * at 2.0 GB and tsc at 1.4 GB, and a default-worker Jest suite beside an Angular production build
 * took the VM down.
 */

export const HEAVY_JOBS_DIR_ENV = "AI_HEAVY_JOBS_DIR";
export const HEAVY_HEADROOM_ENV = "AI_HEAVY_HEADROOM_MB";

export const DEFAULT_HEAVY_HEADROOM_MB = 4096;

export interface HeavyJobEstimates {
  /** One Jest or Vitest run with every test file in a single process. */
  testInBandMb: number;
  /** Each worker of a Jest or Vitest run with workers. */
  testWorkerMb: number;
  /** tsc, with or without emit, and builds that are tsc underneath (nest build). */
  typecheckMb: number;
  /** A bundling production build (ng build). */
  buildMb: number;
  /** eslint and ng lint. */
  lintMb: number;
  /** A heavy job of no known kind. */
  otherMb: number;
}

export const DEFAULT_HEAVY_JOB_ESTIMATES: HeavyJobEstimates = {
  testInBandMb: 2048,
  testWorkerMb: 1024,
  typecheckMb: 1536,
  buildMb: 4096,
  lintMb: 1536,
  otherMb: 2048,
};

const usablePath = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? resolve(value.trim()) : null;

/** A usable size is a whole number of megabytes, zero or more, given as a number or a numeric string. */
function usableMb(value: unknown): number | null {
  const parsed =
    typeof value === "number" ? value
    : typeof value === "string" && value.trim() !== "" ? Number(value)
    : NaN;
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** The registry: the environment override when set, else the file's value, else the user cache directory. */
export function resolveHeavyJobsDir(fileValue: unknown, envValue: string | undefined, cacheBase: string): string {
  return usablePath(envValue) ?? usablePath(fileValue) ?? join(cacheBase, "duncan", "heavy-jobs");
}

/** The memory kept free: the environment override when set, else the file's value, else 4 GB. */
export function resolveHeavyHeadroomMb(fileValue: unknown, envValue: string | undefined): number {
  return usableMb(envValue) ?? usableMb(fileValue) ?? DEFAULT_HEAVY_HEADROOM_MB;
}

/** The file's estimates over the defaults, key by key; an unusable value keeps its default. */
export function resolveHeavyJobEstimates(fileValue: unknown): HeavyJobEstimates {
  const estimates = { ...DEFAULT_HEAVY_JOB_ESTIMATES };
  if (typeof fileValue !== "object" || fileValue === null) return estimates;
  const given = fileValue as Record<string, unknown>;
  for (const key of Object.keys(estimates) as (keyof HeavyJobEstimates)[]) {
    const value = usableMb(given[key]);
    if (value !== null && value > 0) estimates[key] = value;
  }
  return estimates;
}
