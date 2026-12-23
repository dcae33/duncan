import { existsSync } from "node:fs";
import { readFile, readdir, readlink, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AGENT_PID_FILE, gradingCopyOf } from "./grade-code.js";
import { isGroupAlive, killGroup } from "../utils/process-group.js";

/**
 * The runs that are live now, found from the pid file each one keeps in its run directory while its
 * agent or grader runs, and the means to stop them. Read from the runs root alone, so it works from
 * any shell, whether or not the round's own process is the one asked.
 */

export interface LiveRun {
  round: string;
  run: string;
  /** The process group id. */
  pid: number;
  minutes: number;
  /**
   * Whether the group was confirmed as this run's: some process in it works inside the run directory.
   * null where that cannot be checked (no /proc). A pid file whose pid now belongs to an unrelated
   * group is not a live run at all.
   */
  verified: boolean | null;
}

/**
 * Whether some process of the group has its working directory inside the run directory, read from
 * /proc. null when /proc is not there to read, so the caller can refuse rather than guess.
 */
export async function groupWorksIn(group: number, runDir: string): Promise<boolean | null> {
  if (!existsSync("/proc/self/stat")) return null;
  const root = resolve(runDir);
  for (const entry of await readdir("/proc").catch(() => [] as string[])) {
    if (!/^\d+$/.test(entry)) continue;
    const statText = await readFile(join("/proc", entry, "stat"), "utf-8").catch(() => "");
    // pid (comm) state ppid pgrp …; comm may hold spaces and parentheses, so split after the last ")".
    const fields = statText.slice(statText.lastIndexOf(")") + 2).split(" ");
    if (Number(fields[2]) !== group) continue;
    const cwd = await readlink(join("/proc", entry, "cwd")).catch(() => "");
    if (cwd === root || cwd.startsWith(`${root}/`)) return true;
  }
  return false;
}

const directoriesIn = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort();

/** Live runs, from pid files whose process group is still alive. A stale file is ignored. */
export async function listLiveRuns(runsRoot: string, now: () => Date = () => new Date()): Promise<LiveRun[]> {
  const live: LiveRun[] = [];
  const root = resolve(runsRoot);
  for (const round of await directoriesIn(root)) {
    for (const run of await directoriesIn(join(root, round))) {
      const file = join(root, round, run, AGENT_PID_FILE);
      const pid = Number((await readFile(file, "utf-8").catch(() => "")).trim());
      if (!Number.isInteger(pid) || pid <= 1 || !isGroupAlive(pid)) continue;
      const runDir = join(root, round, run);
      const verified = (await groupWorksIn(pid, runDir)) || (await groupWorksIn(pid, gradingCopyOf(runDir)));
      if (verified === false) continue;
      const started = (await stat(file)).mtimeMs;
      live.push({ round, run, pid, minutes: Math.round(((now().getTime() - started) / 60000) * 10) / 10, verified });
    }
  }
  return live;
}

export interface StopResult {
  stopped: LiveRun[];
  /** Live by their pid file but not confirmed as the run's group, so left running for the operator to judge. */
  unverified: LiveRun[];
}

/**
 * Stop the live runs, or the one run named: SIGTERM each group, SIGKILL what is left after a grace
 * period. Only a group confirmed as the run's is signalled, so a reused pid never kills something else.
 */
export async function stopLiveRuns(runsRoot: string, run?: string): Promise<StopResult> {
  const targets = (await listLiveRuns(runsRoot)).filter((entry) => run === undefined || entry.run === run);
  const stopped = targets.filter((entry) => entry.verified === true);
  await Promise.all(stopped.map((entry) => killGroup(entry.pid)));
  return { stopped, unverified: targets.filter((entry) => entry.verified !== true) };
}
