import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { writePlain } from "./plain-write.js";

/**
 * Everything a run starts lives in one process group: the agent, and the test runners and builds the
 * agent starts. Ending a run kills the group, so nothing outlives it, and the group is tracked so an
 * interrupt of the runner can end whatever is live. Windows has no such group that a signal reaches:
 * there the first process stands for it, and the system's own command ends it with its children.
 */

/** What ends processes: this system when not given. */
export interface EndingSystem {
  platform?: NodeJS.Platform;
  run?: (program: string, args: string[]) => void;
}

/** What a signal is sent to for a group. */
const targetOf = (group: number, platform: NodeJS.Platform = process.platform): number => (platform === "win32" ? group : -group);

export const TERMINATE_GRACE_MS = 2000;

const live = new Set<number>();

/** Whether anything in the group is still running. */
export function isGroupAlive(group: number, platform?: NodeJS.Platform): boolean {
  try {
    process.kill(targetOf(group, platform), 0);
    return true;
  } catch (error) {
    // EPERM means the group exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** How long a killed group may take to be gone before killGroup answers all the same. */
export const GONE_LIMIT_MS = 5000;
const ASKED_EVERY_MS = 20;

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitUntilGone(group: number, waitMs: number, platform?: NodeJS.Platform): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (isGroupAlive(group, platform) && Date.now() < deadline) await sleep(ASKED_EVERY_MS);
}

/** SIGTERM the group, then SIGKILL after the grace period if any of it is left; answers when the group is gone. */
export async function killGroup(group: number, graceMs = TERMINATE_GRACE_MS, { platform = process.platform, run = (program, args) => void spawnSync(program, args, { stdio: "ignore", windowsHide: true }) }: EndingSystem = {}): Promise<void> {
  if (platform === "win32") {
    run("taskkill", ["/PID", String(group), "/T", "/F"]);
    await waitUntilGone(group, GONE_LIMIT_MS, platform);
    return;
  }
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    return;
  }
  await waitUntilGone(group, graceMs);
  if (!isGroupAlive(group)) return;
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // Already gone between the check and the kill.
    return;
  }
  // A killed process stays in its group until it is reaped, which under load takes longer than the caller's next line.
  await waitUntilGone(group, GONE_LIMIT_MS);
}

/** Track a live group, optionally with a pid file in its run directory so another process can see and stop it. */
export async function trackGroup(group: number, pidFile?: string): Promise<void> {
  live.add(group);
  try {
    if (pidFile !== undefined) writePlain(pidFile, `${group}\n`);
  } catch {
    // A group that cannot be noted still runs; only a stop from outside does not find it.
  }
}

export async function untrackGroup(group: number, pidFile?: string): Promise<void> {
  live.delete(group);
  // The leader has exited, but a child that outlived it is still in the group.
  if (isGroupAlive(group)) await killGroup(group, 0);
  // One that cannot be taken away must not end whoever started the program; the next run of the same folder takes it away first.
  if (pidFile !== undefined) await rm(pidFile, { force: true }).catch(() => undefined);
}

export const interruption = { requested: false };

/** End every tracked group. */
export async function killLiveGroups(): Promise<void> {
  await Promise.all([...live].map((group) => killGroup(group)));
}

/**
 * Handle SIGINT and SIGTERM for the duration of a round: note the request and end what is live. The
 * round decides what to record and stops; this does not exit the process itself.
 */
export function installInterruptHandlers(): () => void {
  interruption.requested = false;
  const handler = (): void => {
    interruption.requested = true;
    void killLiveGroups();
  };
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}
