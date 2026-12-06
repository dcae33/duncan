import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { groupWorksIn } from "../benchmark/live-runs.js";
import { isGroupAlive, killGroup } from "../benchmark/process-group.js";
import { CURRENT_GROUP_FILE, RUNNER_PID_FILE, type NightPaths } from "./paths.js";
import { nightDates } from "./records.js";

/**
 * The night that is live now, found from the runner.pid the runner keeps in its night directory while it
 * runs, and the means to stop it. Read from the records root alone, so it works from any shell. Only a
 * night whose process is confirmed as the runner's own is ever signalled, so a reused pid never kills
 * something else; benchmark runs started by hand are not looked at.
 */

export interface LiveJob {
  jobId: string;
  kind: string;
  startedAt: string;
  minutes: number;
  /** The job's process group id; absent in the moment between the job being named and its process starting. */
  group?: number;
  /** Whether the group was confirmed as the job's: some process in it works inside the job's directory. */
  verified: boolean | null;
}

export interface LiveNight {
  date: string;
  /** The runner's process id and group. */
  pid: number;
  group: number | null;
  minutes: number;
  /** Whether the pid was confirmed as the runner's: it sits in the recorded group, and some process in the group works in the config root. */
  verified: boolean | null;
  current?: LiveJob;
}

interface RunnerFile {
  pid: number;
  group: number | null;
  root: string;
  startedAt: string;
  current?: { jobId: string; kind: string; cwd: string; startedAt: string };
}

const minutesSince = (iso: string, now: Date): number => Math.round(((now.getTime() - Date.parse(iso)) / 60000) * 10) / 10;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The process group a live process belongs to, read from /proc; null where that cannot be read. */
async function groupOf(pid: number): Promise<number | null> {
  const text = await readFile(join("/proc", String(pid), "stat"), "utf-8").catch(() => "");
  const group = Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[2]);
  return Number.isInteger(group) && group > 0 ? group : null;
}

async function verifyRunner(file: RunnerFile): Promise<boolean | null> {
  if (file.group === null) return null;
  const actual = await groupOf(file.pid);
  if (actual === null) return null;
  if (actual !== file.group) return false;
  return groupWorksIn(file.group, resolve(file.root));
}

async function readCurrent(directory: string, file: RunnerFile, now: Date): Promise<LiveJob | undefined> {
  if (file.current === undefined) return undefined;
  const group = Number((await readFile(join(directory, CURRENT_GROUP_FILE), "utf-8").catch(() => "")).trim());
  const hasGroup = Number.isInteger(group) && group > 1 && isGroupAlive(group);
  const verified = hasGroup ? await groupWorksIn(group, file.current.cwd) : null;
  return {
    jobId: file.current.jobId,
    kind: file.current.kind,
    startedAt: file.current.startedAt,
    minutes: minutesSince(file.current.startedAt, now),
    ...(hasGroup ? { group } : {}),
    verified,
  };
}

/** The nights whose runner is alive now. A stale file, or a pid that now belongs to an unrelated process, is not a live night. */
export async function listLiveNights(paths: NightPaths, now: () => Date = () => new Date()): Promise<LiveNight[]> {
  const live: LiveNight[] = [];
  for (const date of await nightDates(paths)) {
    const directory = paths.nightDir(date);
    let file: RunnerFile;
    try {
      file = JSON.parse(await readFile(join(directory, RUNNER_PID_FILE), "utf-8")) as RunnerFile;
    } catch {
      continue;
    }
    if (!Number.isInteger(file.pid) || file.pid <= 1 || !isAlive(file.pid)) continue;
    const verified = await verifyRunner(file);
    if (verified === false) continue;
    const current = await readCurrent(directory, file, now());
    live.push({
      date,
      pid: file.pid,
      group: file.group,
      minutes: minutesSince(file.startedAt, now()),
      verified,
      ...(current === undefined ? {} : { current }),
    });
  }
  return live;
}

export interface StopNightResult {
  stopped: LiveNight[];
  /** Live by their pid file but not confirmed as the runner's, so left running for the operator to judge. */
  unverified: LiveNight[];
}

/** How long a stopped runner is given to record its interrupted job and write its report before it is killed. */
export const STOP_WAIT_MS = 30_000;

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Stop the live night: SIGTERM the runner, which ends the job's process group itself, records the job as
 * interrupted and writes its report. A runner still alive after the wait is killed, with its job's group
 * and its own group when it leads one.
 */
export async function stopNight(paths: NightPaths, waitMs = STOP_WAIT_MS): Promise<StopNightResult> {
  const nights = await listLiveNights(paths);
  const stopped = nights.filter((night) => night.verified === true);
  for (const night of stopped) {
    try {
      process.kill(night.pid, "SIGTERM");
    } catch {
      continue;
    }
    const deadline = Date.now() + waitMs;
    while (isAlive(night.pid) && Date.now() < deadline) await sleep(100);
    if (isAlive(night.pid)) {
      try {
        process.kill(night.pid, "SIGKILL");
      } catch {
        // Gone between the check and the kill.
      }
    }
    if (night.current?.group !== undefined && night.current.verified === true) await killGroup(night.current.group);
    if (night.group !== null && night.group === night.pid) await killGroup(night.group);
  }
  return { stopped, unverified: nights.filter((night) => night.verified !== true) };
}
