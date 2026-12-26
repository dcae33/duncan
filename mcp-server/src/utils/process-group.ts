import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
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
/** As sleep, but nothing else of this process runs meanwhile. */
const pause = (milliseconds: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

async function waitUntilGone(group: number, deadline: () => number, platform?: NodeJS.Platform): Promise<void> {
  while (isGroupAlive(group, platform) && Date.now() < deadline()) await sleep(ASKED_EVERY_MS);
}

interface Standing {
  pid: number;
  parent: number;
  group: number;
  /** In ticks since the machine started, which tells it from a later process of the same number. */
  start: string;
  state: string;
}

function statOf(pid: number | "self"): Standing | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { pid: Number.parseInt(stat, 10), state: fields[0], parent: Number(fields[1]), group: Number(fields[2]), start: fields[19] };
  } catch {
    return undefined;
  }
}

/** Every process as the kernel lists it; none where there is no such list. */
function standing(): Standing[] {
  try {
    return readdirSync("/proc").flatMap((name) => (/^\d+$/.test(name) ? (statOf(Number(name)) ?? []) : []));
  } catch {
    return [];
  }
}

const HELD_WITHIN_MS = 50;
const hasEnded = (one: Standing): boolean => one.state === "Z" || one.state === "X";
const isStill = (one: Standing): boolean => hasEnded(one) || one.state === "T" || one.state === "t";

/** The list, read again until those held have stopped, or the deadline. */
function lookHeld(isHeld: (one: Standing) => boolean, deadline: number): Standing[] {
  let all = standing();
  while (all.some((one) => isHeld(one) && !isStill(one)) && Date.now() < deadline) {
    pause(1);
    all = standing();
  }
  return all;
}

/** Those found and all they started, this process never among them. */
function withStarted(all: Standing[], found: Set<number>): Standing[] {
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    for (const one of all) if (found.has(one.parent)) found.add(one.pid);
  }
  return all.filter((one) => found.has(one.pid) && one.pid !== process.pid);
}

/**
 * SIGTERM the group; answers with it and all it started, those that left it for a group of their own among them.
 * A sandbox that is being set up leaves it, takes no signal but the last from outside, and is told only then to end
 * with its starter: ended in its first moments, it would go on alone. The group is held still for the look, so that
 * nothing is started behind it, and all is done without an await: no handler or exit of this process may leave it so.
 */
function terminateGroup(group: number): { seen: Standing[]; sent: boolean } {
  let held = false;
  let seen: Standing[] = [];
  try {
    if (process.platform === "linux") {
      // One that is in the group would be held with it, for ever.
      if (statOf("self")?.group !== group) held = process.kill(-group, "SIGSTOP");
      const all = lookHeld((one) => held && one.group === group, Date.now() + HELD_WITHIN_MS);
      seen = withStarted(all, new Set(all.filter((one) => one.group === group).map((one) => one.pid)));
    }
  } catch {
    // Gone, or not to be looked at: signalled all the same.
  }
  let sent = true;
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    sent = false;
  }
  try {
    // Held still, it hears the first signal only now.
    if (held) process.kill(-group, "SIGCONT");
  } catch {
    // Gone meanwhile.
  }
  return { seen, sent };
}

/** Those seen that still run, and what they have started since. */
function stillRunning(seen: readonly Standing[], all = standing()): Standing[] {
  if (seen.length === 0) return [];
  const running = all.filter((one) => !hasEnded(one));
  const starts = new Map(running.map((one) => [one.pid, one.start]));
  return withStarted(running, new Set(seen.filter((one) => starts.get(one.pid) === one.start).map((one) => one.pid)));
}

function signalEach(processes: readonly Standing[], signal: NodeJS.Signals): void {
  for (const one of processes) {
    if (statOf(one.pid)?.start !== one.start) continue;
    try {
      process.kill(one.pid, signal);
    } catch {
      // Gone between the look and the signal.
    }
  }
}

/** Hold those still running until a look finds nothing new, then signal them; answers with them. */
function signalHeld(seen: readonly Standing[], signal: "SIGTERM" | "SIGKILL"): Standing[] {
  const held = new Set<number>();
  const deadline = Date.now() + HELD_WITHIN_MS;
  let left = stillRunning(seen);
  for (let fresh = left; fresh.length > 0; fresh = left.filter((one) => !held.has(one.pid))) {
    signalEach(fresh, "SIGSTOP");
    for (const one of fresh) held.add(one.pid);
    left = stillRunning(left, lookHeld((one) => held.has(one.pid), deadline));
  }
  signalEach(left, signal);
  if (signal === "SIGTERM") signalEach(left, "SIGCONT");
  return left;
}

interface Ending {
  /** When the group's grace is over; a later ask may bring it nearer. */
  until: number;
  done: Promise<void>;
}

/** The endings that are going, by group. */
const endings = new Map<number, Ending>();

/** End those that are still there once their group is gone: told first, while any of the grace is left. */
async function endLeft(seen: readonly Standing[], until: number): Promise<void> {
  let left = stillRunning(seen);
  if (left.length > 0 && Date.now() < until) {
    left = signalHeld(left, "SIGTERM");
    while ((left = stillRunning(left)).length > 0 && Date.now() < until) await sleep(ASKED_EVERY_MS);
  }
  signalHeld(left, "SIGKILL");
}

async function finishEnding(group: number, ending: Ending, { seen, sent }: ReturnType<typeof terminateGroup>): Promise<void> {
  // A later ask is for a group that outlived its leader, and does not hurry those that had left it.
  const outsideUntil = ending.until;
  if (sent) {
    await waitUntilGone(group, () => ending.until);
    if (isGroupAlive(group)) {
      try {
        process.kill(-group, "SIGKILL");
        // A killed process stays in its group until it is reaped, which under load takes longer than the caller's next line.
        const limit = Date.now() + GONE_LIMIT_MS;
        await waitUntilGone(group, () => limit);
      } catch {
        // Already gone between the check and the kill.
      }
    }
  }
  await endLeft(seen, outsideUntil);
}

/** SIGTERM the group and all it started, SIGKILL what is left after the grace period; answers when the group is gone. */
export async function killGroup(group: number, graceMs = TERMINATE_GRACE_MS, { platform = process.platform, run = (program, args) => void spawnSync(program, args, { stdio: "ignore", windowsHide: true }) }: EndingSystem = {}): Promise<void> {
  if (platform === "win32") {
    run("taskkill", ["/PID", String(group), "/T", "/F"]);
    const limit = Date.now() + GONE_LIMIT_MS;
    await waitUntilGone(group, () => limit, platform);
    return;
  }
  const going = endings.get(group);
  if (going !== undefined) {
    going.until = Math.min(going.until, Date.now() + graceMs);
    return going.done;
  }
  const signalled = terminateGroup(group);
  const ending: Ending = { until: Date.now() + graceMs, done: Promise.resolve() };
  endings.set(group, ending);
  ending.done = finishEnding(group, ending, signalled).finally(() => endings.delete(group));
  return ending.done;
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
  // The leader has exited, but a child that outlived it is still in the group.
  if (isGroupAlive(group)) await killGroup(group, 0);
  // The group may be gone and its ending not: what had left it still has its grace.
  else await endings.get(group)?.done;
  live.delete(group);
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
