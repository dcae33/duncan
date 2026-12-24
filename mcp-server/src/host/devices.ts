import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Hold } from "./who-asks.js";

/**
 * The person's devices, one file under assistant/host/ that is the owner's alone: for each its name,
 * when it was paired and last used, and digests of the two values it holds, never the values. A device
 * stays until the person takes it off; nothing counts how long it was not used. The file is replaced
 * whole under a lock, since a command in a terminal changes it while the host runs.
 */

const DEVICES_FILE = join("assistant", "host", "devices.json");
export const NAME_LENGTH = 40;
/** How stale the noted last use may be, so a page's many requests do not each write the file. */
const USE_NOTED_EVERY_MS = 60_000;
const LOOK_EVERY_MS = 250;
/** A lock this old was left by a process that ended while it held it. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;

const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  pairedAt: z.string(),
  lastUsedAt: z.string(),
  /** Up to when this device was told of newly paired ones. */
  toldAt: z.string(),
  tokenDigest: z.string(),
  secondDigest: z.string(),
});
const fileSchema = z.object({ version: z.literal(1), devices: z.array(deviceSchema) });
export type Device = z.infer<typeof deviceSchema>;

export interface NewDevice {
  name: string;
  tokenDigest: string;
  secondDigest: string;
  at: Date;
}

export class DevicesProblem extends Error {}

export const devicesFile = (rootDir: string): string => join(rootDir, DEVICES_FILE);

/** The devices, or why the file pairs nobody; a file that is not there holds none. */
export function readDevices(rootDir: string): { devices: Device[] } | { problem: string } {
  const path = devicesFile(rootDir);
  const problem = (why: string): { problem: string } => ({ problem: `The devices file ${path} ${why}, so no device is known by it. Take all devices off and pair again, or mend the file.` });
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { devices: [] } : problem("cannot be opened as a file of its own");
  }
  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile()) return problem("is not a file");
    if ((stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) return problem("may be read or written by another user of this machine");
    const parsed = fileSchema.safeParse(JSON.parse(readFileSync(descriptor, "utf-8")));
    return parsed.success ? { devices: parsed.data.devices } : problem("is damaged");
  } catch {
    return problem("is damaged");
  } finally {
    closeSync(descriptor);
  }
}

/** Written beside and renamed over, so it is whole or unchanged. */
export function replaceOwnedFile(path: string, content: unknown): void {
  const next = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.next`;
  writeFileSync(next, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  renameSync(next, path);
}

function withLock<T>(rootDir: string, act: () => T): T {
  mkdirSync(join(rootDir, "assistant", "host"), { recursive: true });
  const lock = `${devicesFile(rootDir)}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() > until) throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
      } catch {
        // Freed between the two looks.
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return act();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function change<T>(rootDir: string, act: (devices: Device[]) => { devices: Device[]; answer: T }): T {
  return withLock(rootDir, () => {
    const read = readDevices(rootDir);
    if ("problem" in read) throw new DevicesProblem(read.problem);
    const changed = act(read.devices);
    if (changed.devices !== read.devices) replaceOwnedFile(devicesFile(rootDir), { version: 1, devices: changed.devices });
    return changed.answer;
  });
}

/** A name as plain text: no control or direction signs, which could make one name read as another. */
const plainName = (name: string): string => [...name.replace(/\s+/g, " ").replace(/\p{C}/gu, "").trim()].slice(0, NAME_LENGTH).join("").trim() || "A device";

export function addDevice(rootDir: string, given: NewDevice): Device {
  const at = given.at.toISOString();
  const device: Device = { id: randomBytes(8).toString("hex"), name: plainName(given.name), pairedAt: at, lastUsedAt: at, toldAt: at, tokenDigest: given.tokenDigest, secondDigest: given.secondDigest };
  return change(rootDir, (devices) => ({ devices: [...devices, device], answer: device }));
}

export function removeDevice(rootDir: string, id: string): Device | undefined {
  return change(rootDir, (devices) => {
    const found = devices.find((device) => device.id === id);
    return { devices: found === undefined ? devices : devices.filter((device) => device !== found), answer: found };
  });
}

/** Also over a damaged file, since taking everything off only closes. */
export function removeAllDevices(rootDir: string): number {
  return withLock(rootDir, () => {
    const read = readDevices(rootDir);
    replaceOwnedFile(devicesFile(rootDir), { version: 1, devices: [] });
    return "problem" in read ? 0 : read.devices.length;
  });
}

function update(rootDir: string, id: string, isDue: (device: Device) => boolean, fields: Partial<Device>): void {
  change(rootDir, (devices) => {
    const due = devices.some((device) => device.id === id && isDue(device));
    return { devices: due ? devices.map((device) => (device.id === id ? { ...device, ...fields } : device)) : devices, answer: undefined };
  });
}

export function touchDevice(rootDir: string, id: string, now: Date): void {
  const isDue = (device: Device): boolean => Math.abs(now.getTime() - Date.parse(device.lastUsedAt)) >= USE_NOTED_EVERY_MS;
  const read = readDevices(rootDir);
  if ("devices" in read && read.devices.some((device) => device.id === id && isDue(device))) update(rootDir, id, isDue, { lastUsedAt: now.toISOString() });
}

/** Whether the device is still there and now holds another second value. */
export function replaceSecond(rootDir: string, id: string, secondDigest: string): boolean {
  return change(rootDir, (devices) => {
    const isThere = devices.some((device) => device.id === id);
    return { devices: isThere ? devices.map((device) => (device.id === id ? { ...device, secondDigest } : device)) : devices, answer: isThere };
  });
}

export const noteTold = (rootDir: string, id: string, now: Date): void => update(rootDir, id, () => true, { toldAt: now.toISOString() });

export interface DeviceHolds {
  hold: (id: string, end: () => void) => Hold;
  /** End at once what a device that was taken off holds open. */
  sweep: () => void;
  close: () => void;
}

export function deviceHolds(rootDir: string): DeviceHolds {
  const open = new Set<{ id: string; end: () => void }>();
  let timer: NodeJS.Timeout | undefined;
  const isKnown = (): ((id: string) => boolean) => {
    const read = readDevices(rootDir);
    return (id) => "devices" in read && read.devices.some((device) => device.id === id);
  };
  const stopLooking = (): void => {
    if (open.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  const sweep = (): void => {
    const known = isKnown();
    for (const held of open) {
      if (known(held.id)) continue;
      open.delete(held);
      held.end();
    }
    stopLooking();
  };
  return {
    sweep,
    hold: (id, end) => {
      const held = { id, end };
      open.add(held);
      // Another process takes a device off without telling this one.
      timer ??= setInterval(sweep, LOOK_EVERY_MS).unref();
      return {
        stillHeld: () => isKnown()(id),
        release: () => {
          open.delete(held);
          stopLooking();
        },
      };
    },
    close: () => {
      open.clear();
      stopLooking();
    },
  };
}

/** The permission rule that keeps an agent from the command that shows a pairing code, wherever it stands in a command line. */
export const DEVICE_DENIALS: readonly string[] = ["Bash(*devices-code*)"];

const shutFile = (rootDir: string): string => join(rootDir, "assistant", "host", "network-shut.json");

/** Whether the person shut the way from the network: the setting stands, and the host leaves it alone. */
export const isWayShut = (rootDir: string): boolean => existsSync(shutFile(rootDir));

export function shutWay(rootDir: string, now: Date): void {
  mkdirSync(join(rootDir, "assistant", "host"), { recursive: true });
  replaceOwnedFile(shutFile(rootDir), { version: 1, shutAt: now.toISOString() });
}

export const reopenWay = (rootDir: string): void => rmSync(shutFile(rootDir), { force: true });
