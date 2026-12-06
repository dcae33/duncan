import { writeFile, rm } from "node:fs/promises";

/**
 * Everything a run starts lives in one process group: the agent, and the test runners and builds the
 * agent starts. Ending a run kills the group, so nothing outlives it, and the group is tracked so an
 * interrupt of the runner can end whatever is live.
 */

export const TERMINATE_GRACE_MS = 2000;

const live = new Set<number>();

/** Whether anything in the group is still running. */
export function isGroupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    // EPERM means the group exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** SIGTERM the group, then SIGKILL after the grace period if any of it is left. */
export async function killGroup(group: number, graceMs = TERMINATE_GRACE_MS): Promise<void> {
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + graceMs;
  while (isGroupAlive(group) && Date.now() < deadline) await sleep(50);
  if (isGroupAlive(group)) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // Already gone between the check and the kill.
    }
  }
}

/** Track a live group, optionally with a pid file in its run directory so another process can see and stop it. */
export async function trackGroup(group: number, pidFile?: string): Promise<void> {
  live.add(group);
  if (pidFile !== undefined) await writeFile(pidFile, `${group}\n`).catch(() => undefined);
}

export async function untrackGroup(group: number, pidFile?: string): Promise<void> {
  live.delete(group);
  // The leader has exited, but a child that outlived it is still in the group.
  if (isGroupAlive(group)) await killGroup(group, 0);
  if (pidFile !== undefined) await rm(pidFile, { force: true });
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
