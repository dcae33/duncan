import { createHash } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CoreDeps } from "../commands/core.js";
import { startServer, type HandedPage, type ServeHandle } from "../dashboard/server.js";
import { currentBootId, currentPidSpace, isPidAlive } from "../heavy/registry.js";
import { missingForASession } from "../models/readiness.js";
import { startTimeOf } from "../models/session.js";
import { isWayShut } from "./devices.js";
import { ownNameOf, type Interfaces } from "./network.js";
import { createPairing, pairedDevices, pairedWhoAsks } from "./pairing.js";
import { makeHostPass } from "./pass.js";
import { createWrongTries, ProgramProblem, readProgramPass } from "./program.js";
import { programWhoAsks } from "./who-asks.js";
import { createRefusalLog } from "./refusals.js";
import { strangerPage } from "../dashboard/devices-view.js";
import { writeRefusal } from "../utils/local-request.js";
import type { NetworkSetting, ProgramSetting } from "../workspaces/part-settings.js";
import { recoverSessions, type Recovered } from "./recovery.js";
import { createHostRuns, type FixedClassOf, type HostRuns, type HostRunsContext } from "./runs.js";
import { followWay, type FollowedWay } from "./way.js";

/**
 * One host per install. The host that starts writes a record of itself under assistant/host/: its
 * address, its process and when it started. A second start of the same install finds the record and
 * starts nothing. A record is the running host's only while its process is alive and is the one that
 * wrote it, in this install: a record of an earlier start of the system, a process number taken by
 * another process later, one from another space of process numbers, or a record copied from another
 * install is stale, and of any number of starts at the same moment exactly one replaces it. The record
 * holds nothing that lets a program act as the person. The host owns the sessions it starts: at its
 * start it reads their index and calls interrupted every run another host left going, and at an orderly
 * end it ends its own runs first. A host that a program runs asks for that program's pass on every
 * address and prints no link.
 */

export const HOST_FOLDER = join("assistant", "host");
const RECORD_FILE = "host.json";

export interface HostRecord {
  /** Null while the host is starting and has no port yet. */
  address: string | null;
  pid: number;
  /** The process's start time in the kernel's own ticks, which tells it from a later process of the same number. */
  processStarted: string | null;
  pidSpace: string | null;
  /** The system's own mark of its start; absent in a record of a release before. */
  boot?: string | null;
  root: string;
  startedAt: string;
  /** Why the way from the network is closed, while the host waits to open it. */
  closed?: string;
  /** Set by a host that had no terminal and so printed no link. */
  noLink?: true;
  /** Set by a host that a program runs. */
  program?: true;
}

export const hostRecordPath = (rootDir: string): string => join(rootDir, HOST_FOLDER, RECORD_FILE);

const textOf = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
};

const recordOf = (text: string | undefined): HostRecord | undefined => {
  try {
    return (JSON.parse(text ?? "") as HostRecord | null) ?? undefined;
  } catch {
    return undefined;
  }
};

export const readHostRecord = (rootDir: string): HostRecord | undefined => recordOf(textOf(hostRecordPath(rootDir)));

const realOf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** A process that ended and that its parent has not cleared away still has its number and start; where there is no /proc none is told. */
function isZombie(pid: number): boolean {
  const stat = textOf(`/proc/${pid}/stat`);
  return stat !== undefined && stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
}

/** Whether the record is the one a host of this install that still runs wrote. */
export function isRunningHost(record: HostRecord, rootDir: string): boolean {
  const boot = currentBootId();
  if (typeof record.boot === "string" && boot !== null && record.boot !== boot) return false;
  if (realOf(record.root) !== realOf(rootDir) || record.pidSpace !== currentPidSpace() || !isPidAlive(record.pid) || isZombie(record.pid)) return false;
  // Where the kernel names no space and no start time, on a machine that is not Linux, a live process of that number is the host.
  return (startTimeOf(record.pid) ?? null) === record.processStarted;
}

/** The one sentence a second start answers with: the link opens once, so the address alone does not make a browser able to act. */
export function alreadyRunningSentence(record: HostRecord): string {
  const shutOff = record.closed === undefined ? "" : `, its way from the network closed for now (${record.closed})`;
  const where = record.address === null ? "is starting" : `is running at ${record.address}${shutOff}`;
  const how =
    record.address === null
      ? ""
      : record.program === true
        ? "a program runs it, so it answers that program's pass alone, and "
        : record.address.startsWith("https://")
        ? "a paired device is used there, and "
        : record.noLink === true
          ? "its pages can be read there, it printed no link, so its buttons need a start in a terminal, and "
          : "its pages can be read there, its buttons need the link its own terminal printed, and ";
  return `A host of this install ${where}, started ${record.startedAt} as process ${record.pid}: ${how}it is to be stopped before another is started.`;
}

const ownRecord = (rootDir: string, address: string | null, startedAt: string): HostRecord => ({
  address,
  pid: process.pid,
  processStarted: startTimeOf(process.pid) ?? null,
  pidSpace: currentPidSpace(),
  boot: currentBootId(),
  root: rootDir,
  startedAt,
});

/** Written beside and renamed over, so a reader never sees half a record. */
function replaceRecord(rootDir: string, text: string): void {
  const path = hostRecordPath(rootDir);
  const next = `${path}.${process.pid}.next`;
  writeFileSync(next, text);
  renameSync(next, path);
}

const written = (record: HostRecord): string => `${JSON.stringify(record, null, 2)}\n`;

/** Made whole beside and linked into place, so that it is never there half written and only one of any number can make it. */
function makeExclusive(path: string, text: string): boolean {
  const next = `${path}.${process.pid}.next`;
  writeFileSync(next, text);
  try {
    linkSync(next, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  } finally {
    rmSync(next, { force: true });
  }
}

/** The file whose maker alone may replace a stale record: its name is made of that record, so the right is for that one and no later one. */
export const rightToReplace = (path: string, stale: string): string => `${path}.takeover-${createHash("sha256").update(stale).digest("hex").slice(0, 12)}`;

/** Replace the stale record with this one's own, if no other start does: false when another has it in hand or has done it. */
function takeOver(rootDir: string, stale: string, own: string): boolean {
  const path = hostRecordPath(rootDir);
  let right = rightToReplace(path, stale);
  const passed = [right];
  while (!makeExclusive(right, own)) {
    const holder = textOf(right);
    const present = recordOf(holder);
    if (holder === undefined || (present !== undefined && isRunningHost(present, rootDir))) return false;
    // The start that held the right stopped before it used it: the right to replace its right is had the same way.
    right = rightToReplace(right, holder);
    passed.push(right);
  }
  try {
    if (textOf(path) !== stale) return false;
    replaceRecord(rootDir, own);
    return true;
  } finally {
    for (const file of passed) rmSync(file, { force: true });
  }
}

/** How long a start waits for another that is taking the record over, which takes it milliseconds. */
const CLAIM_WAIT_MS = 10_000;

/** Take the record for this process, or say which host holds it: of any number of starts at once, one takes it. */
function claimRecord(rootDir: string, startedAt: string): HostRecord | undefined {
  mkdirSync(join(rootDir, HOST_FOLDER), { recursive: true });
  const path = hostRecordPath(rootDir);
  const own = written(ownRecord(rootDir, null, startedAt));
  const deadline = Date.now() + CLAIM_WAIT_MS;
  while (!makeExclusive(path, own)) {
    const stale = textOf(path);
    if (stale !== undefined) {
      const present = recordOf(stale);
      if (present !== undefined && isRunningHost(present, rootDir)) return present;
      if (takeOver(rootDir, stale, own)) return undefined;
    }
    if (Date.now() > deadline) throw new Error(`The record ${path} of the running host could not be taken: another start of this install has held it for too long.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  return undefined;
}

const isOwnRecord = (rootDir: string): boolean => {
  const present = readHostRecord(rootDir);
  return present?.pid === process.pid && present.root === rootDir && present.pidSpace === currentPidSpace() && present.processStarted === (startTimeOf(process.pid) ?? null);
};

/** Remove the record when it is this process's own, and only then. */
export function releaseHostRecord(rootDir: string): void {
  if (isOwnRecord(rootDir)) rmSync(hostRecordPath(rootDir), { force: true });
}

/** A record another host has meanwhile written stays as it is. */
function updateOwnRecord(rootDir: string, record: HostRecord): void {
  if (isOwnRecord(rootDir)) replaceRecord(rootDir, written(record));
}

/** `link` carries the pass's secret: printed once in the host's terminal, and kept nowhere; empty for a host opened to other devices or run by a program, which has none. */
export type HostStart =
  | { started: true; handle: ServeHandle; record: HostRecord; link: string; runs: HostRuns; recovered: Recovered; leave: () => Promise<void>; end: () => void }
  | { started: false; running: HostRecord; sentence: string };

/** How often a host that is open to the network looks whether the person shut that way. */
const SHUT_LOOKED_FOR_EVERY_MS = 500;

export interface HostOptions {
  currentVersion?: string;
  /** What the writes of the console ask of a higher layer. */
  core?: CoreDeps;
  /** The pages of parts the console does not know. */
  pages?: readonly HandedPage[];
  /** What the host's runs are given besides the install's root: its workspaces, the setting of how many at once, and in tests the stand-in. */
  runs?: Omit<HostRunsContext, "install" | "fixedClassOf" | "runBy"> & { install?: Omit<HostRunsContext["install"], "rootDir"> };
  /** The setting that opens the host to other devices; without it the host is for this machine alone. */
  network?: NetworkSetting;
  /** The setting that says a program runs the host; never beside the network's. */
  program?: ProgramSetting;
  /** How often a session's stream says it is still there, on a host a program runs; seconds, unless a test gives others. */
  pingMs?: number;
  /** Whose install it is, as the pages say it; without it they name nobody. */
  person?: string;
  /** Set by the command that starts a person's host: whether a sign-in is there is then looked for, with the host's own environment. */
  looksForSignIn?: boolean;
  /** The machine's network interfaces, how often the host looks at them; the system's and seconds, unless a test gives others. */
  interfaces?: () => Interfaces;
  lookEveryMs?: number;
  /** Told when the person shut the way from the network, with the link of the host that goes on for this machine. */
  onShut?: (link: string) => void;
  /** False where the host has no terminal to print a link in: a shut then starts no server for this machine, and onShut gets no link. */
  hasTerminal?: boolean;
  /** Told when the way was shut and the server for this machine could not be started. */
  onShutFailed?: (fault: unknown) => void;
  /** The class fixed for a project, given in code by a program that starts the host beside the engine; the serve command gives none. */
  fixedClassOf?: FixedClassOf;
}

/** Start the host of the install, unless one runs already; the caller ends it with endHost at an orderly end. */
export async function startHost(rootDir: string, port: number, options: HostOptions = {}): Promise<HostStart> {
  if (options.program !== undefined && options.network !== undefined) throw new ProgramProblem("A host a program runs is for this machine alone and is not opened to the network.");
  const startedAt = new Date().toISOString();
  const running = claimRecord(rootDir, startedAt);
  if (running !== undefined) return { started: false, running, sentence: alreadyRunningSentence(running) };
  let recovered: Recovered;
  let runs: HostRuns;
  try {
    recovered = await recoverSessions(rootDir);
    const { install, ...given } = options.runs ?? {};
    const whole = { workspaces: [], ...install, rootDir };
    const line = options.program === undefined ? {} : { line: options.program };
    runs = createHostRuns({ ...given, ...line, install: whole, runBy: options.program === undefined ? "person" : "program", ...(options.fixedClassOf === undefined ? {} : { fixedClassOf: options.fixedClassOf }), ...(options.looksForSignIn === true ? { notReady: () => missingForASession(whole, process.env, process.platform, given.program?.[0]) } : {}) });
  } catch (error) {
    releaseHostRecord(rootDir);
    throw error;
  }
  const shared = { ...(options.currentVersion === undefined ? {} : { currentVersion: options.currentVersion }), ...(options.core === undefined ? {} : { core: options.core }), ...(options.pages === undefined ? {} : { pages: options.pages }), ...(options.person === undefined ? {} : { person: options.person }), runs };

  let isEnding = false;

  interface Served {
    handle: ServeHandle;
    address: string;
    link: string;
    way?: FollowedWay;
    end: () => void;
  }
  const forThisMachine = async (): Promise<Served> => {
    const pass = makeHostPass();
    const handle = await startServer(port, { ...shared, pass });
    const address = `http://127.0.0.1:${handle.port}`;
    return { handle, address, link: pass.link(address), end: () => {} };
  };

  const outside = [rootDir, ...(options.runs?.install?.workspaces ?? []).map((workspace) => workspace.dir)];
  const forProgram = async (setting: ProgramSetting): Promise<Served> => {
    const who = programWhoAsks(readProgramPass(setting, outside));
    const tries = createWrongTries(rootDir);
    const handle = await startServer(port, { ...shared, who, program: { refused: tries.note }, ...(options.pingMs === undefined ? {} : { pingMs: options.pingMs }) });
    return { handle, address: `http://127.0.0.1:${handle.port}`, link: "", end: tries.close };
  };

  const forOtherDevices = async (setting: NetworkSetting): Promise<Served> => {
    const refusals = createRefusalLog(rootDir);
    const pairing = createPairing(rootDir);
    const ownName = ownNameOf(setting.name, setting.port);
    const who = pairedWhoAsks(rootDir, { pairing, stranger: strangerPage(), refusalOfWrite: (request) => writeRefusal(request, ownName), onRefused: (request) => refusals.note(request.socket.remoteAddress) });
    const devices = pairedDevices(rootDir, { pairing, sweep: who.sweep, refusals, address: () => ownName.origin });
    const way = await followWay({
      rootDir,
      setting,
      outside,
      refusals,
      serve: (network) => startServer(setting.port, { ...shared, who, devices, network }),
      isHostEnding: () => isEnding,
      ...(options.interfaces === undefined ? {} : { interfaces: options.interfaces }),
      ...(options.lookEveryMs === undefined ? {} : { lookEveryMs: options.lookEveryMs }),
    });
    const end = (): void => {
      way.stop();
      who.close();
      refusals.close();
    };
    return { handle: way.handle, address: ownName.origin, link: "", way, end };
  };

  let served: Awaited<ReturnType<typeof forThisMachine>>;
  try {
    if (options.program !== undefined) served = await forProgram(options.program);
    else served = options.network !== undefined && !isWayShut(rootDir) ? await forOtherDevices(options.network) : await forThisMachine();
  } catch (error) {
    releaseHostRecord(rootDir);
    throw error;
  }
  const closed = served.way?.closedBecause();
  const hasTerminal = options.hasTerminal !== false;
  const recordOfNow = (address: string): HostRecord => ({ ...ownRecord(rootDir, address, startedAt), ...(hasTerminal ? {} : { noLink: true as const }), ...(options.program === undefined ? {} : { program: true as const }) });
  const record = { ...recordOfNow(served.address), ...(closed === undefined ? {} : { closed }) };
  updateOwnRecord(rootDir, record);
  let watch: NodeJS.Timeout | undefined;
  let shutting: Promise<void> | undefined;
  const start: Extract<HostStart, { started: true }> = {
    started: true,
    handle: served.handle,
    record,
    link: served.link,
    runs,
    recovered,
    leave: async () => {
      isEnding = true;
      clearInterval(watch);
      await shutting;
    },
    end: () => {
      clearInterval(watch);
      served.end();
    },
  };
  served.way?.watch((why) => {
    const { closed: _closed, ...open } = start.record;
    start.record = why === undefined ? open : { ...open, closed: why };
    updateOwnRecord(rootDir, start.record);
  });

  /** The network's address closes first; with a terminal the sessions then go on for this machine alone. */
  const shut = async (): Promise<void> => {
    served.end();
    served.end = () => {};
    await served.handle.close();
    if (isEnding) return;
    // With no terminal nobody could be given a link, so no server is started: the host is to end.
    if (!hasTerminal) return options.onShut?.("");
    const local = await forThisMachine();
    if (isEnding) return local.handle.close();
    served = local;
    start.handle = served.handle;
    start.record = recordOfNow(served.address);
    updateOwnRecord(rootDir, start.record);
    options.onShut?.(served.link);
  };
  if (served.way !== undefined) {
    watch = setInterval(() => {
      if (!isWayShut(rootDir)) return;
      clearInterval(watch);
      shutting = shut().catch((error: unknown) => {
        if (options.onShutFailed !== undefined) return options.onShutFailed(error);
        console.error(`The way from the network is shut, and the host for this machine could not be started: ${(error as Error).message}`);
      });
    }, SHUT_LOOKED_FOR_EVERY_MS);
  }
  return start;
}

/** The orderly end of a host: its runs first, each whole group, then its record and its server. */
export async function endHost(rootDir: string, start: Extract<HostStart, { started: true }>): Promise<void> {
  // Marked first: a shut under way then starts and records nothing more, and is waited for.
  const left = start.leave();
  await start.runs.endAll();
  await left;
  start.end();
  releaseHostRecord(rootDir);
  await start.handle.close();
}
