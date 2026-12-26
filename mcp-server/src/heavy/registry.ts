import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { replacePlain } from "../utils/plain-write.js";
import type { JobFields } from "./activity.js";
import { readInstallText } from "../utils/plain-read.js";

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

export interface HeavyJobEntry extends JobFields {
  /** The entry's file name without .json. */
  id: string;
  /** The job's leader once it has started; the runner's own pid until then, so the reservation holds. */
  pid: number;
  /** The job's process group once it has started. */
  pgid: number | null;
  /** The heavy-run process that owns the entry. */
  runnerPid: number;
  /** The workspace of the job's folder, null where it lies in none, absent where nobody could tell. */
  workspace?: string | null;
  /** When the process with that number started, in the kernel's own count; absent where it says none and in an entry of an earlier version. */
  start?: number;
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

export type NewHeavyJob = Omit<HeavyJobEntry, "id" | "pid" | "pgid" | "start" | "runnerPid" | "pidSpace" | "startedAt"> & {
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
const LOCK_TAKEOVER = "takeover.";
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 60_000;
/** The unit of a start in /proc/<pid>/stat. */
const TICKS_PER_SECOND = 100;
/** For a lock that records no start: how much younger than it a process must be to count as a later one, past a small step of the clock. */
const LATER_BY_SECONDS = 5;
/** Far beyond any honest hold: where a holder's start cannot be read, an older lock is left behind even if its number is in use. */
const LOCK_LEFT_MS = 10 * 60_000;
/** For an entry that records no start: a job's process starts after its entry, later on a loaded machine, and a clock may step. */
const ENTRY_ROOM_SECONDS = 5 * 60;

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

/** A process that has ended and is only not cleared away by its parent runs nothing. */
export const isPidRunning = (pid: number): boolean => isPidAlive(pid) && statOf(pid)?.isDead !== true;

/** A group answers for its ended members too; where none can be looked at, the answer stands. */
function isGroupRunning(group: number): boolean {
  if (!isGroupAlive(group)) return false;
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return true;
  }
  const members = names.flatMap((name) => (/^\d+$/.test(name) ? (statOf(Number(name)) ?? []) : [])).filter((stat) => stat.group === group);
  return members.length === 0 || members.some((stat) => !stat.isDead);
}

/** When an entry was last touched, or null where that cannot be read. */
export function touchedAt(dir: string, id: string): number | null {
  try {
    return statSync(join(dir, `${id}${JSON_SUFFIX}`)).mtimeMs;
  } catch {
    return null;
  }
}

function isProcessAlive(entry: HeavyJobEntry): boolean {
  // A number is not given out again while a group goes by it, so a later process with it means the job is gone.
  if (isPidRunning(entry.pid)) {
    const stat = statOf(entry.pid);
    return stat === undefined || !isLaterProcess(stat.start, entry.start?.toString(), Date.parse(entry.startedAt), ENTRY_ROOM_SECONDS);
  }
  return entry.pgid !== null && isGroupRunning(entry.pgid);
}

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

export function writeEntry(dir: string, entry: HeavyJobEntry): void {
  mkdirSync(dir, { recursive: true });
  // Written aside and renamed in, so a reader never sees half a file.
  replacePlain(join(dir, `${entry.id}${JSON_SUFFIX}`), `${JSON.stringify(entry, null, 2)}\n`);
}

/** Enter a job before it starts, held by the calling process until the job's own pid is known. */
export function registerJob(dir: string, job: NewHeavyJob): HeavyJobEntry {
  const start = statOf(process.pid)?.start;
  const entry: HeavyJobEntry = {
    ...(start === undefined ? {} : { start }),
    id: `${process.pid}-${Date.now()}-${randomBytes(3).toString("hex")}`,
    pid: process.pid,
    pgid: null,
    runnerPid: process.pid,
    pidSpace: currentPidSpace(),
    argv: job.argv,
    cwd: job.cwd,
    kind: job.kind,
    estimatedPeakMb: job.estimatedPeakMb,
    ...(job.workspace === undefined ? {} : { workspace: job.workspace }),
    startedAt: job.startedAt ?? new Date().toISOString(),
    shard: job.shard,
  };
  writeEntry(dir, entry);
  return entry;
}

/** Point an entry at the job once it has started. */
export function markJobStarted(dir: string, entry: HeavyJobEntry, pid: number, pgid: number | null): HeavyJobEntry {
  const { start: _runners, ...kept } = entry;
  const start = statOf(pid)?.start;
  const started = { ...kept, pid, pgid, ...(start === undefined ? {} : { start }) };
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
      ...(typeof value.start === "number" ? { start: value.start } : {}),
      ...(typeof value.workspace === "string" || value.workspace === null ? { workspace: value.workspace } : {}),
      pidSpace: typeof value.pidSpace === "string" ? value.pidSpace : null,
      argv: Array.isArray(value.argv) ? value.argv.map(String) : [],
      cwd: typeof value.cwd === "string" ? value.cwd : "",
      kind: value.kind === CHECK_KIND || HEAVY_KINDS.includes(value.kind as HeavyKind) ? (value.kind as EntryKind) : "other",
      estimatedPeakMb: value.estimatedPeakMb,
      startedAt: typeof value.startedAt === "string" ? value.startedAt : "",
      shard: typeof value.shard === "string" ? value.shard : null,
      ...(typeof value.stillSince === "string" ? { stillSince: value.stillSince } : {}),
      ...(typeof value.wroteAt === "string" ? { wroteAt: value.wroteAt } : {}),
      ...(typeof value.lastLine === "string" ? { lastLine: value.lastLine } : {}),
      ...(value.isCpuUnknown === true ? { isCpuUnknown: true } : {}),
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

/** The line by which each lock this process holds names it, so that a release takes away no other. */
const heldLocks = new Map<string, string>();
/** Of those, the ones a release could not take away: nobody here holds them, so the next try takes them away first. */
const stuckLocks = new Set<string>();

/** A process's state and its start in ticks since the machine started, which no setting of the clock moves; undefined where the kernel does not say. */
function statOf(pid: number): { isDead: boolean; group: number; start: number } | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // Z and X: ended, and only not cleared away by its parent yet.
    return { isDead: fields[0] === "Z" || fields[0] === "X", group: Number(fields[2]), start: Number(fields[19]) };
  } catch {
    return undefined;
  }
}

function ownerLine(): string {
  const space = currentPidSpace();
  const start = space === null ? undefined : statOf(process.pid)?.start;
  return `${process.pid} ${space ?? ""}${start === undefined ? "" : ` ${start}`}\n`;
}

/** Whether the process that has the holder's number now is another one, come later. */
function isLaterProcess(start: number, recordedStart: string | undefined, madeMs: number, roomSeconds: number = LATER_BY_SECONDS): boolean {
  if (recordedStart !== undefined && /^\d+$/.test(recordedStart)) return start !== Number(recordedStart);
  // A record without a start: how long ago the process started is held against how long ago the line was written.
  const uptimeSeconds = Number(readFileSync("/proc/uptime", "utf-8").split(" ")[0]);
  return (Date.now() - madeMs) / 1000 - (uptimeSeconds - start / TICKS_PER_SECOND) > roomSeconds;
}

/** A line without its end is still being written. */
function readOwner(path: string): string | null {
  try {
    const line = readInstallText(path);
    return line.endsWith("\n") ? line : null;
  } catch {
    return null;
  }
}

/** Whether the process a line names is running, or undefined where it cannot be asked. Windows and macOS name no space because they have only one. */
function isOwnerAlive(line: string | null, madeMs: number): boolean | undefined {
  if (line === null) return undefined;
  const [pid, space, start] = line.trim().split(" ");
  const own = currentPidSpace();
  const canBeAsked = own !== null ? space === own : space === undefined && (process.platform === "win32" || process.platform === "darwin");
  if (!canBeAsked) return undefined;
  if (!isPidAlive(Number(pid))) return false;
  // Where the kernel says no start, a number given out again is told by the lock's age alone.
  if (own === null) return Date.now() - madeMs <= LOCK_LEFT_MS && madeMs >= Date.now() - (uptime() + LATER_BY_SECONDS) * 1000;
  const stat = statOf(Number(pid));
  return stat === undefined || !(stat.isDead || isLaterProcess(stat.start, start, madeMs));
}

const isAbandoned = (line: string | null, madeMs: number, touchedMs: number = madeMs): boolean => {
  const isAlive = isOwnerAlive(line, madeMs);
  return isAlive === undefined ? Date.now() - touchedMs > LOCK_STALE_MS : !isAlive;
};

interface LockSighting {
  inode: number;
  owner: string | null;
  /** When the lock was made, as far as its times tell. */
  madeMs: number;
}

function findAbandonedLock(lock: string): LockSighting | null {
  try {
    const { ino, mtimeMs } = statSync(lock);
    const owner = readOwner(join(lock, LOCK_OWNER));
    // A claim on the lock touches the folder later, so the earlier of the two times says when it was made.
    const madeMs = owner === null ? mtimeMs : Math.min(mtimeMs, statSync(join(lock, LOCK_OWNER)).mtimeMs);
    return isAbandoned(owner, madeMs, mtimeMs) ? { inode: ino, owner, madeMs } : null;
  } catch {
    return null;
  }
}

/** A numbered file can be made by one waiter alone, and a higher number is made only once the maker of the last is gone. */
function claimTakeover(lock: string): string | null {
  const last = Math.max(0, ...readdirSync(lock).map((name) => (name.startsWith(LOCK_TAKEOVER) ? Number(name.slice(LOCK_TAKEOVER.length)) : 0)));
  if (last > 0) {
    const previous = join(lock, `${LOCK_TAKEOVER}${last}`);
    if (!isAbandoned(readOwner(previous), statSync(previous).mtimeMs)) return null;
  }
  const claim = join(lock, `${LOCK_TAKEOVER}${last + 1}`);
  writeFileSync(claim, ownerLine(), { flag: "wx" });
  return claim;
}

/** Remove a lock nobody holds. It is looked at again under the claim, since another may have taken it since the first look. */
function removeAbandonedLock(lock: string): boolean {
  const seen = findAbandonedLock(lock);
  if (seen === null) return false;
  let claim: string | null = null;
  try {
    claim = claimTakeover(lock);
    if (claim === null) return false;
    const owner = readOwner(join(lock, LOCK_OWNER));
    if (statSync(lock).ino !== seen.inode || owner !== seen.owner || isOwnerAlive(owner, seen.madeMs) === true) {
      rmSync(claim, { force: true });
      return false;
    }
    // Moved aside in one step: a removal file by file would leave a half lock for others to judge.
    const aside = `${lock}.${process.pid}-${randomBytes(3).toString("hex")}.gone`;
    renameSync(lock, aside);
    try {
      rmSync(aside, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      // What the machine keeps from being removed goes back where it can be found.
      renameSync(aside, lock);
      throw error;
    }
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (claim !== null) rmSync(claim, { force: true });
    if (["ENOENT", "EEXIST"].includes(code) || (process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(code))) return false;
    throw error;
  }
}

/** False where another holds the lock; Windows also refuses while the folder is being removed. */
function makeLock(lock: string): boolean {
  try {
    mkdirSync(lock);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || (code === "EPERM" && process.platform === "win32")) return false;
    throw error;
  }
}

function lockHeldError(lock: string): Error {
  const holder = readOwner(join(lock, LOCK_OWNER))?.trim().split(" ")[0];
  const file = lock.endsWith(".lock") ? lock.slice(0, -".lock".length) : lock;
  return new Error(`Gave up waiting for ${file}: ${holder === undefined ? "another process" : `process ${holder}`} holds its lock. Nothing was written to it; run the command again. The lock is the folder ${lock}; if no Duncan command is running, that folder may be removed by hand.`);
}

/** When a waiter gives up on a lock whose holder is still there, by a time that only runs forward: neither a clock set anew nor a sleep of the machine ends or stretches a wait. */
export const lockDeadline = (): number => performance.now() + LOCK_WAIT_MS;

/** Take away a lock folder that holds nothing, which nobody holds: its maker takes it by the owner it writes into it. */
export function dropEmptyLock(lock: string): void {
  try {
    rmdirSync(lock);
  } catch {
    // Not there, not empty, or the machine keeps it.
  }
}

/** Take back the folder this process made, with what it could write of its own line. */
function takeBack(lock: string, line: string): void {
  const owner = join(lock, LOCK_OWNER);
  try {
    if (line.startsWith(readInstallText(owner))) rmSync(owner, { force: true });
  } catch {
    // Nothing was written, or the machine keeps it.
  }
  dropEmptyLock(lock);
}

/**
 * Try once to take a lock, a directory made atomically: false while another holds it, and an error
 * once the deadline has passed. A lock left by a dead process is taken over; where the holder cannot
 * be asked, one older than any holder takes is.
 */
export function tryLock(lock: string, deadline: number): boolean {
  if (stuckLocks.has(lock)) releaseLock(lock);
  for (;;) {
    if (makeLock(lock)) {
      const line = ownerLine();
      try {
        writeFileSync(join(lock, LOCK_OWNER), line, { flag: "wx" });
        heldLocks.set(lock, line);
        stuckLocks.delete(lock);
        return true;
      } catch (error) {
        // Taken over before the owner was written: try again.
        if (["ENOENT", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
        takeBack(lock, line);
        throw error;
      }
    }
    if (removeAbandonedLock(lock)) continue;
    if (performance.now() > deadline) throw lockHeldError(lock);
    return false;
  }
}

export function releaseLock(lock: string): void {
  const line = heldLocks.get(lock);
  if (line === undefined) return;
  if (readOwner(join(lock, LOCK_OWNER)) !== line) {
    // A removal that stopped part way may have taken the owner and left the folder.
    if (stuckLocks.delete(lock)) dropEmptyLock(lock);
    return;
  }
  try {
    rmSync(lock, { recursive: true, force: true, maxRetries: 5 });
  } catch (error) {
    stuckLocks.add(lock);
    throw error;
  }
  stuckLocks.delete(lock);
  heldLocks.delete(lock);
}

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
