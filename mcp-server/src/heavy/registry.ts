import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The machine-wide registry of running heavy jobs: one JSON file per job in a directory under the
 * user cache, shared by every session and the night runner. An entry is written before its job
 * starts and removed when it ends. A runner killed outright cannot remove its entry, so liveness is
 * read from the processes themselves: an entry whose processes are all gone counts as gone, and any
 * reader may delete it.
 */

export const HEAVY_KINDS = ["test", "build", "typecheck", "lint", "other"] as const;
export type HeavyKind = (typeof HEAVY_KINDS)[number];

export interface HeavyJobEntry {
  /** The entry's file name without .json. */
  id: string;
  /** The job's leader once it has started; the runner's own pid until then, so the reservation holds. */
  pid: number;
  /** The job's process group once it has started. */
  pgid: number | null;
  /** The heavy-run process that owns the entry. */
  runnerPid: number;
  argv: string[];
  cwd: string;
  kind: HeavyKind;
  estimatedPeakMb: number;
  startedAt: string;
  /** "i/n" for one shard of a split test run; null for a job run whole. */
  shard: string | null;
}

export type NewHeavyJob = Omit<HeavyJobEntry, "id" | "pid" | "pgid" | "runnerPid" | "startedAt"> & {
  startedAt?: string;
};

export type LivenessCheck = (entry: HeavyJobEntry) => boolean;

const JSON_SUFFIX = ".json";
const LOCK_DIR = ".lock";
const LOCK_OWNER = "owner";
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/** Whether a process exists; EPERM means it exists and belongs to someone else. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** An entry is live while its leader or anything left in its process group is running. */
export const isEntryAlive: LivenessCheck = (entry) =>
  isPidAlive(entry.pid) || (entry.pgid !== null && isGroupAlive(entry.pgid));

function writeEntry(dir: string, entry: HeavyJobEntry): void {
  mkdirSync(dir, { recursive: true });
  // Written aside and renamed in, so a reader never sees half a file.
  const temporary = join(dir, `.${entry.id}.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(entry, null, 2)}\n`);
  renameSync(temporary, join(dir, `${entry.id}${JSON_SUFFIX}`));
}

/** Enter a job before it starts, held by the calling process until the job's own pid is known. */
export function registerJob(dir: string, job: NewHeavyJob): HeavyJobEntry {
  const entry: HeavyJobEntry = {
    id: `${process.pid}-${Date.now()}-${randomBytes(3).toString("hex")}`,
    pid: process.pid,
    pgid: null,
    runnerPid: process.pid,
    argv: job.argv,
    cwd: job.cwd,
    kind: job.kind,
    estimatedPeakMb: job.estimatedPeakMb,
    startedAt: job.startedAt ?? new Date().toISOString(),
    shard: job.shard,
  };
  writeEntry(dir, entry);
  return entry;
}

/** Point an entry at the job once it has started. */
export function markJobStarted(dir: string, entry: HeavyJobEntry, pid: number, pgid: number | null): HeavyJobEntry {
  const started = { ...entry, pid, pgid };
  writeEntry(dir, started);
  return started;
}

export function removeJob(dir: string, id: string): void {
  rmSync(join(dir, `${id}${JSON_SUFFIX}`), { force: true });
}

function parseEntry(text: string): HeavyJobEntry | null {
  try {
    const value = JSON.parse(text) as Partial<HeavyJobEntry>;
    if (typeof value.id !== "string" || typeof value.pid !== "number" || typeof value.estimatedPeakMb !== "number") {
      return null;
    }
    return {
      id: value.id,
      pid: value.pid,
      pgid: typeof value.pgid === "number" ? value.pgid : null,
      runnerPid: typeof value.runnerPid === "number" ? value.runnerPid : value.pid,
      argv: Array.isArray(value.argv) ? value.argv.map(String) : [],
      cwd: typeof value.cwd === "string" ? value.cwd : "",
      kind: HEAVY_KINDS.includes(value.kind as HeavyKind) ? (value.kind as HeavyKind) : "other",
      estimatedPeakMb: value.estimatedPeakMb,
      startedAt: typeof value.startedAt === "string" ? value.startedAt : "",
      shard: typeof value.shard === "string" ? value.shard : null,
    };
  } catch {
    return null;
  }
}

/** Every entry whose job is still running, oldest first; entries for gone jobs are deleted on the way. */
export function listLiveJobs(dir: string, isAlive: LivenessCheck = isEntryAlive): HeavyJobEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(JSON_SUFFIX) && !name.startsWith("."));
  } catch {
    return [];
  }
  const live: HeavyJobEntry[] = [];
  for (const name of names) {
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf-8");
    } catch {
      continue;
    }
    const entry = parseEntry(text);
    if (entry === null) continue;
    if (isAlive(entry)) live.push(entry);
    else rmSync(join(dir, name), { force: true });
  }
  return live.sort((left, right) => left.startedAt.localeCompare(right.startedAt));
}

const pause = (milliseconds: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
};

function lockIsStale(lock: string): boolean {
  try {
    const owner = Number(readFileSync(join(lock, LOCK_OWNER), "utf-8").trim());
    if (!isPidAlive(owner)) return true;
  } catch {
    // An owner file not yet written: judge by the directory's age alone.
  }
  try {
    return Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/**
 * Run a check-and-register under the registry's lock, so two runners reading the same capacity at
 * the same moment cannot both decide a job fits. The lock is a directory, made atomically; one left
 * by a dead process, or older than any check takes, is taken over.
 */
export function withRegistryLock<T>(dir: string, action: () => T): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK_DIR);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, LOCK_OWNER), `${process.pid}\n`);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lockIsStale(lock) || Date.now() > deadline) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      pause(50);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
