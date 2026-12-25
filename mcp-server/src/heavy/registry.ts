import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { replacePlain } from "../utils/plain-write.js";

/**
 * The machine-wide registry of running heavy jobs: one JSON file per job in a directory under the
 * user cache, shared by every session and the night runner. An entry is written before its job
 * starts and removed when it ends. A runner killed outright cannot remove its entry, so liveness is
 * read from the processes themselves: an entry whose processes are all gone counts as gone, and any
 * reader may delete it.
 *
 * A process has another number inside a sandbox than outside, so a number alone says nothing to a
 * reader elsewhere. An entry therefore names the process-number space of the runner that wrote it. A
 * reader in the same space asks the kernel, as before. A reader in another space, or outside any
 * sandbox, goes by the runner's heartbeat: the runner touches its entry every HEARTBEAT_MS while its
 * job runs, and an entry untouched for ENTRY_STALE_MS counts as gone and is deleted. A job that died
 * without taking its entry away is therefore counted for at most ENTRY_STALE_MS by a reader in
 * another space, and at once by a reader in its own.
 */

/** How often a runner touches its entries while it holds them. */
export const HEARTBEAT_MS = 5_000;
/** How long an entry may go untouched before a reader in another process-number space counts its job as gone: twelve missed beats. */
export const ENTRY_STALE_MS = 60_000;

/** The kernel's name for the space of process numbers this process lives in, or null where it cannot be read. */
export function currentPidSpace(): string | null {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return null;
  }
}

/** The kernel's mark of this start of the system, or null where it gives none: process numbers and start times are counted anew after a restart. */
export function currentBootId(): string | null {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() || null;
  } catch {
    return null;
  }
}

export const HEAVY_KINDS = ["test", "build", "typecheck", "lint", "other"] as const;
export type HeavyKind = (typeof HEAVY_KINDS)[number];

/**
 * The kind of the entry a check of a close or of a hook holds for its whole length, between and
 * around its own runs. It takes no memory and makes no job wait: only a reader asking for the jobs
 * of a folder sees it.
 */
export const CHECK_KIND = "check";
export type EntryKind = HeavyKind | typeof CHECK_KIND;

export interface HeavyJobEntry {
  /** The entry's file name without .json. */
  id: string;
  /** The job's leader once it has started; the runner's own pid until then, so the reservation holds. */
  pid: number;
  /** The job's process group once it has started. */
  pgid: number | null;
  /** The heavy-run process that owns the entry. */
  runnerPid: number;
  /** The space of process numbers the numbers above belong to; null for an entry the previous version wrote. */
  pidSpace: string | null;
  argv: string[];
  cwd: string;
  kind: EntryKind;
  estimatedPeakMb: number;
  startedAt: string;
  /** "i/n" for one shard of a split test run; null for a job run whole. */
  shard: string | null;
}

export type NewHeavyJob = Omit<HeavyJobEntry, "id" | "pid" | "pgid" | "runnerPid" | "pidSpace" | "startedAt"> & {
  startedAt?: string;
};

/** When the entry was last touched and when it is judged, in milliseconds. */
export interface EntrySighting {
  touchedMs: number;
  nowMs: number;
}

export type LivenessCheck = (entry: HeavyJobEntry, sighting?: EntrySighting) => boolean;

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

const isProcessAlive = (entry: HeavyJobEntry): boolean => isPidAlive(entry.pid) || (entry.pgid !== null && isGroupAlive(entry.pgid));

/** Whether the entry was written in the space of process numbers this process lives in, where its numbers mean what they say. */
export const sharesPidSpace = (entry: HeavyJobEntry): boolean => entry.pidSpace !== null && entry.pidSpace === currentPidSpace();

/**
 * An entry is live while its leader or anything left in its process group is running, where the
 * reader shares the runner's process numbers. From any other space the numbers say nothing, and the
 * entry is live while its runner keeps touching it. An entry of the previous version names no space:
 * the kernel's answer counts when it says alive, and the entry's age decides otherwise.
 */
export const isEntryAlive: LivenessCheck = (entry, sighting) => {
  if (sharesPidSpace(entry)) return isProcessAlive(entry);
  if (entry.pidSpace === null && isProcessAlive(entry)) return true;
  return sighting !== undefined && sighting.nowMs - sighting.touchedMs <= ENTRY_STALE_MS;
};

/** Touch an entry, as the proof that its runner is alive; an entry taken away meanwhile is written again, since the runner is the only one who knows its job still runs. */
export function touchJob(dir: string, entry: HeavyJobEntry, now: Date = new Date()): void {
  try {
    utimesSync(join(dir, `${entry.id}${JSON_SUFFIX}`), now, now);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") writeEntry(dir, entry);
  }
}

/** Touch the given entries every interval until stopped; a failure to touch is not the job's failure. */
export function startHeartbeat(dir: string, entries: () => HeavyJobEntry[], intervalMs: number = HEARTBEAT_MS): () => void {
  const timer = setInterval(() => {
    for (const entry of entries()) {
      try {
        touchJob(dir, entry);
      } catch {
        // A registry that cannot be written ends the beats, and the entry's age says so to the readers who need it.
      }
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

function writeEntry(dir: string, entry: HeavyJobEntry): void {
  mkdirSync(dir, { recursive: true });
  // Written aside and renamed in, so a reader never sees half a file.
  replacePlain(join(dir, `${entry.id}${JSON_SUFFIX}`), `${JSON.stringify(entry, null, 2)}\n`);
}

/** Enter a job before it starts, held by the calling process until the job's own pid is known. */
export function registerJob(dir: string, job: NewHeavyJob): HeavyJobEntry {
  const entry: HeavyJobEntry = {
    id: `${process.pid}-${Date.now()}-${randomBytes(3).toString("hex")}`,
    pid: process.pid,
    pgid: null,
    runnerPid: process.pid,
    pidSpace: currentPidSpace(),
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
      pidSpace: typeof value.pidSpace === "string" ? value.pidSpace : null,
      argv: Array.isArray(value.argv) ? value.argv.map(String) : [],
      cwd: typeof value.cwd === "string" ? value.cwd : "",
      kind: value.kind === CHECK_KIND || HEAVY_KINDS.includes(value.kind as HeavyKind) ? (value.kind as EntryKind) : "other",
      estimatedPeakMb: value.estimatedPeakMb,
      startedAt: typeof value.startedAt === "string" ? value.startedAt : "",
      shard: typeof value.shard === "string" ? value.shard : null,
    };
  } catch {
    return null;
  }
}

/** Every entry whose job is still running, oldest first; entries for gone jobs are deleted on the way. */
function listLiveEntries(dir: string, isAlive: LivenessCheck): HeavyJobEntry[] {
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
    let touchedMs: number;
    try {
      touchedMs = statSync(join(dir, name)).mtimeMs;
    } catch {
      continue;
    }
    if (isAlive(entry, { touchedMs, nowMs: Date.now() })) live.push(entry);
    else rmSync(join(dir, name), { force: true });
  }
  return live.sort((left, right) => left.startedAt.localeCompare(right.startedAt));
}

/** The heavy jobs still running, oldest first, which hold memory and make a job wait: a check's entry is not one. */
export function listLiveJobs(dir: string, isAlive: LivenessCheck = isEntryAlive): HeavyJobEntry[] {
  return listLiveEntries(dir, isAlive).filter((entry) => entry.kind !== CHECK_KIND);
}

const isWithin = (folder: string, path: string): boolean => {
  const fromFolder = relative(folder, path);
  return fromFolder !== ".." && !fromFolder.startsWith(`..${sep}`) && !isAbsolute(fromFolder);
};

/** The live entries of a folder, a check's included: those whose folder is the given one or inside it. */
export function listJobsOf(dir: string, folder: string, isAlive: LivenessCheck = isEntryAlive): HeavyJobEntry[] {
  return listLiveEntries(dir, isAlive).filter((entry) => isWithin(folder, entry.cwd));
}

const pause = (milliseconds: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
};

function lockIsStale(lock: string): boolean {
  try {
    // An owner in another space of process numbers cannot be asked of the kernel: only the lock's age says it is stale.
    const [owner, space] = readFileSync(join(lock, LOCK_OWNER), "utf-8").trim().split(" ");
    if (space !== undefined && space === currentPidSpace() && !isPidAlive(Number(owner))) return true;
  } catch {
    // An owner file not yet written: judge by the directory's age alone.
  }
  try {
    return Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

/** When a lock is taken over however alive its holder: a holder that keeps it longer has hung. */
export const lockDeadline = (): number => Date.now() + LOCK_WAIT_MS;

/**
 * Try once to take a lock, a directory made atomically: false while a live holder has it. One left by
 * a dead process, older than any holder takes, or held past the deadline, is taken over.
 */
export function tryLock(lock: string, deadline: number): boolean {
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, LOCK_OWNER), `${process.pid} ${currentPidSpace() ?? ""}\n`, { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!lockIsStale(lock) && Date.now() <= deadline) return false;
      releaseLock(lock);
    }
  }
}

export const releaseLock = (lock: string): void => rmSync(lock, { recursive: true, force: true });

/** Run a check-and-register under the registry's lock, so two runners reading the same capacity at the same moment cannot both decide a job fits. */
export function withRegistryLock<T>(dir: string, action: () => T): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, LOCK_DIR);
  const deadline = lockDeadline();
  while (!tryLock(lock, deadline)) pause(50);
  try {
    return action();
  } finally {
    releaseLock(lock);
  }
}
