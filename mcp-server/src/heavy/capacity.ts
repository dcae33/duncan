import { readFileSync } from "node:fs";
import { freemem } from "node:os";
import { type HeavyJobEntry, type LivenessCheck, isEntryAlive, listLiveJobs } from "./registry.js";

/**
 * The memory a new heavy job may use: what the kernel reports available, less the headroom kept
 * free, less the estimated peaks of the registered jobs still running. A running job's current use
 * is already out of the available figure, so subtracting its whole peak counts that part twice. The
 * reading errs on the side of waiting, which is the side the crashes call for.
 */

export interface AvailableMemory {
  availableMb: number;
  /** meminfo when /proc/meminfo gave MemAvailable; os when it fell back to Node's free memory. */
  source: "meminfo" | "os";
}

export interface CapacityReading extends AvailableMemory {
  headroomMb: number;
  /** The estimated peaks of the registered jobs still running. */
  reservedMb: number;
  jobs: HeavyJobEntry[];
  /** What is left for a new job, never below zero. */
  capacityMb: number;
}

export type MemoryReader = () => AvailableMemory;

const MEMINFO_PATH = "/proc/meminfo";

/** MemAvailable from meminfo text, in MB, or null when the line is not there. */
export function parseMemAvailableMb(meminfo: string): number | null {
  const match = /^MemAvailable:\s+(\d+)\s*kB/m.exec(meminfo);
  return match === null ? null : Math.floor(Number(match[1]) / 1024);
}

export function readAvailableMemory(readMeminfo: () => string = () => readFileSync(MEMINFO_PATH, "utf-8")): AvailableMemory {
  try {
    const availableMb = parseMemAvailableMb(readMeminfo());
    if (availableMb !== null) return { availableMb, source: "meminfo" };
  } catch {
    // No /proc on this platform: fall through to what Node reports.
  }
  return { availableMb: Math.floor(freemem() / (1024 * 1024)), source: "os" };
}

export interface CapacityOptions {
  registryDir: string;
  headroomMb: number;
  readMemory?: MemoryReader;
  isAlive?: LivenessCheck;
  /** The entries of the jobs the asker is itself part of, which it neither waits for nor counts. */
  own?: readonly string[];
}

export function readCapacity(options: CapacityOptions): CapacityReading {
  const memory = (options.readMemory ?? (() => readAvailableMemory()))();
  const jobs = listLiveJobs(options.registryDir, options.isAlive ?? isEntryAlive).filter((job) => !options.own?.includes(job.id));
  const reservedMb = jobs.reduce((total, job) => total + job.estimatedPeakMb, 0);
  return {
    ...memory,
    headroomMb: options.headroomMb,
    reservedMb,
    jobs,
    capacityMb: Math.max(0, memory.availableMb - options.headroomMb - reservedMb),
  };
}
