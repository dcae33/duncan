import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { CoreDeps } from "../commands/core.js";
import { startServer, type HandedPage, type ServeHandle } from "../dashboard/server.js";
import { currentPidSpace, isPidAlive } from "../heavy/registry.js";
import { startTimeOf } from "../models/session.js";
import { isWayShut } from "./devices.js";
import { checkNetwork, ownNameOf } from "./network.js";
import { createPairing, pairedDevices, pairedWhoAsks } from "./pairing.js";
import { makeHostPass } from "./pass.js";
import { createRefusalLog } from "./refusals.js";
import { strangerPage } from "../dashboard/devices-view.js";
import { writeRefusal } from "../utils/local-request.js";
import type { NetworkSetting } from "../workspaces/part-settings.js";
import { recoverSessions, type Recovered } from "./recovery.js";
import { createHostRuns, type FixedClassOf, type HostRuns, type HostRunsContext } from "./runs.js";

/**
 * One host per install. The host that starts writes a record of itself under assistant/host/: its
 * address, its process and when it started. A second start of the same install finds the record and
 * starts nothing. A record is the running host's only while its process is alive and is the one that
 * wrote it, in this install: a process number taken by another process later, one from another space
 * of process numbers, or a record copied from another install is stale and is replaced. The record
 * holds nothing that lets a program act as the person. The host owns the sessions it starts: at its
 * start it reads their index and calls interrupted every run another host left going, and at an orderly
 * end it ends its own runs first.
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
  root: string;
  startedAt: string;
}

export const hostRecordPath = (rootDir: string): string => join(rootDir, HOST_FOLDER, RECORD_FILE);

export function readHostRecord(rootDir: string): HostRecord | undefined {
  try {
    return JSON.parse(readFileSync(hostRecordPath(rootDir), "utf-8")) as HostRecord;
  } catch {
    return undefined;
  }
}

/** Whether the record is the one a host of this install that still runs wrote. */
export function isRunningHost(record: HostRecord, rootDir: string): boolean {
  if (record.root !== rootDir || record.pidSpace !== currentPidSpace() || !isPidAlive(record.pid)) return false;
  // Where the kernel names no space and no start time, on a machine that is not Linux, a live process of that number is the host.
  return (startTimeOf(record.pid) ?? null) === record.processStarted;
}

/** The one sentence a second start answers with: the link opens once, so the address alone does not make a browser able to act. */
export function alreadyRunningSentence(record: HostRecord): string {
  const where = record.address === null ? "is starting" : `is running at ${record.address}`;
  return `A host of this install ${where}, started ${record.startedAt} as process ${record.pid}: its pages can be read there, its buttons need the link its own terminal printed, and it is to be stopped before another is started.`;
}

const ownRecord = (rootDir: string, address: string | null, startedAt: string): HostRecord => ({
  address,
  pid: process.pid,
  processStarted: startTimeOf(process.pid) ?? null,
  pidSpace: currentPidSpace(),
  root: rootDir,
  startedAt,
});

/** Written beside and renamed over, so a reader never sees half a record. */
function replaceRecord(rootDir: string, record: HostRecord): void {
  const path = hostRecordPath(rootDir);
  const next = `${path}.${process.pid}.next`;
  writeFileSync(next, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(next, path);
}

/** Take the record for this process, or say which host holds it; made with the file's exclusive creation, so two starts at once cannot both take it. */
function claimRecord(rootDir: string, startedAt: string): HostRecord | undefined {
  mkdirSync(join(rootDir, HOST_FOLDER), { recursive: true });
  const record = ownRecord(rootDir, null, startedAt);
  try {
    const file = openSync(hostRecordPath(rootDir), "wx");
    writeSync(file, `${JSON.stringify(record, null, 2)}\n`);
    closeSync(file);
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const present = readHostRecord(rootDir);
  if (present !== undefined && isRunningHost(present, rootDir)) return present;
  replaceRecord(rootDir, record);
  return undefined;
}

/** Remove the record when it is this process's own, and only then. */
export function releaseHostRecord(rootDir: string): void {
  const present = readHostRecord(rootDir);
  if (present?.pid === process.pid && present.root === rootDir) rmSync(hostRecordPath(rootDir), { force: true });
}

/** `link` carries the pass's secret: printed once in the host's terminal, and kept nowhere; empty for a host opened to other devices, which has none. */
export type HostStart =
  | { started: true; handle: ServeHandle; record: HostRecord; link: string; runs: HostRuns; recovered: Recovered; end: () => void }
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
  runs?: Omit<HostRunsContext, "install" | "fixedClassOf"> & { install?: Omit<HostRunsContext["install"], "rootDir"> };
  /** The setting that opens the host to other devices; without it the host is for this machine alone. */
  network?: NetworkSetting;
  /** Told when the person shut the way from the network, with the link of the host that goes on for this machine. */
  onShut?: (link: string) => void;
  /** The class fixed for a project, given in code by a program that starts the host beside the engine; the serve command gives none. */
  fixedClassOf?: FixedClassOf;
}

/** Start the host of the install, unless one runs already; the caller ends it with endHost at an orderly end. */
export async function startHost(rootDir: string, port: number, options: HostOptions = {}): Promise<HostStart> {
  const startedAt = new Date().toISOString();
  const running = claimRecord(rootDir, startedAt);
  if (running !== undefined) return { started: false, running, sentence: alreadyRunningSentence(running) };
  let recovered: Recovered;
  let runs: HostRuns;
  try {
    recovered = await recoverSessions(rootDir);
    const { install, ...given } = options.runs ?? {};
    runs = createHostRuns({ ...given, install: { workspaces: [], ...install, rootDir }, ...(options.fixedClassOf === undefined ? {} : { fixedClassOf: options.fixedClassOf }) });
  } catch (error) {
    releaseHostRecord(rootDir);
    throw error;
  }
  const shared = { ...(options.currentVersion === undefined ? {} : { currentVersion: options.currentVersion }), ...(options.core === undefined ? {} : { core: options.core }), ...(options.pages === undefined ? {} : { pages: options.pages }), runs };

  const forThisMachine = async (): Promise<{ handle: ServeHandle; address: string; link: string; end: () => void }> => {
    const pass = makeHostPass();
    const handle = await startServer(port, { ...shared, pass });
    const address = `http://127.0.0.1:${handle.port}`;
    return { handle, address, link: pass.link(address), end: () => {} };
  };

  const forOtherDevices = async (setting: NetworkSetting): Promise<{ handle: ServeHandle; address: string; link: string; end: () => void }> => {
    const outside = [rootDir, ...(options.runs?.install?.workspaces ?? []).map((workspace) => workspace.dir)];
    const network = checkNetwork(setting, outside);
    const refusals = createRefusalLog(rootDir);
    const pairing = createPairing(rootDir);
    const ownName = ownNameOf(setting.name, setting.port);
    const who = pairedWhoAsks(rootDir, { pairing, stranger: strangerPage(), refusalOfWrite: (request) => writeRefusal(request, ownName), onRefused: (request) => refusals.note(request.socket.remoteAddress) });
    const devices = pairedDevices(rootDir, { pairing, sweep: who.sweep, refusals, address: () => ownName.origin });
    const handle = await startServer(setting.port, { ...shared, who, devices, network: { ...network, outside, refusals } });
    const end = (): void => {
      who.close();
      refusals.close();
    };
    return { handle, address: ownName.origin, link: "", end };
  };

  let served: Awaited<ReturnType<typeof forThisMachine>>;
  try {
    served = options.network !== undefined && !isWayShut(rootDir) ? await forOtherDevices(options.network) : await forThisMachine();
  } catch (error) {
    releaseHostRecord(rootDir);
    throw error;
  }
  const record = ownRecord(rootDir, served.address, startedAt);
  replaceRecord(rootDir, record);
  let watch: NodeJS.Timeout | undefined;
  const start: Extract<HostStart, { started: true }> = {
    started: true,
    handle: served.handle,
    record,
    link: served.link,
    runs,
    recovered,
    end: () => {
      clearInterval(watch);
      served.end();
    },
  };
  if (served.link === "") {
    watch = setInterval(() => {
      if (!isWayShut(rootDir)) return;
      clearInterval(watch);
      // The network's address closes first; the sessions go on, for this machine alone.
      served.end();
      void served.handle.close().then(async () => {
        served = await forThisMachine();
        start.handle = served.handle;
        start.record = ownRecord(rootDir, served.address, startedAt);
        replaceRecord(rootDir, start.record);
        options.onShut?.(served.link);
      }).catch((error: unknown) => console.error(`The way from the network is shut, and the host for this machine could not be started: ${(error as Error).message}`));
    }, SHUT_LOOKED_FOR_EVERY_MS);
  }
  return start;
}

/** The orderly end of a host: its runs first, each whole group, then its record and its server. */
export async function endHost(rootDir: string, start: Extract<HostStart, { started: true }>): Promise<void> {
  await start.runs.endAll();
  releaseHostRecord(rootDir);
  start.end();
  await start.handle.close();
}
