import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import { join } from "node:path";

/** The order of steps is played by stopping a waiter at a named step of its own and letting another run there. */
type Step = "owner read" | "lock removed";
let mockAt: { step: Step; lock: string; run: () => void } | null = null;
let mockRefusal: string | null = null;
let mockHidesSpace = false;
let mockRemoved: string[] = [];
let mockDiskFull = false;

function mockReach(step: string, path: unknown): void {
  if (mockAt === null || mockAt.step !== step || path !== (step === "owner read" ? `${mockAt.lock}/owner` : mockAt.lock)) return;
  const { run } = mockAt;
  mockAt = null;
  run();
}

jest.mock("node:fs", () => {
  const actual = jest.requireActual("node:fs");
  return {
    ...actual,
    rmSync: (path: unknown, ...rest: unknown[]) => {
      mockRemoved.push(String(path));
      mockReach("lock removed", path);
      return actual.rmSync(path, ...rest);
    },
    renameSync: (from: unknown, to: unknown) => {
      mockReach("lock removed", from);
      return actual.renameSync(from, to);
    },
    writeFileSync: (path: unknown, content: unknown, ...rest: unknown[]) => {
      if (!mockDiskFull || !String(path).endsWith("/owner")) return actual.writeFileSync(path, content, ...rest);
      // Made and then not written whole, as a full disk leaves it.
      actual.writeFileSync(path, String(content).slice(0, 3), ...rest);
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    },
    mkdirSync: (path: unknown, ...rest: unknown[]) => {
      if (path === mockRefusal) {
        mockRefusal = null;
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      }
      return actual.mkdirSync(path, ...rest);
    },
    readlinkSync: (path: unknown, ...rest: unknown[]) => {
      if (mockHidesSpace) throw new Error("no such file");
      return actual.readlinkSync(path, ...rest);
    },
  };
});

// The owner is read through the shared plain reader.
jest.mock("../utils/plain-read.js", () => {
  const actual = jest.requireActual("../utils/plain-read.js");
  const readInstallText = (path: string): string => {
    const read = actual.readInstallText(path);
    mockReach("owner read", path);
    return read;
  };
  return { ...actual, readInstallText };
});

jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent", codebasesDir: "/nonexistent" } }));

import { currentPidSpace, lockDeadline, releaseLock, tryLock } from "../heavy/registry";
import { withFileLock } from "../utils/files";

let dir = "";
let lock = "";
const platform = process.platform;
const owner = (): string => readFileSync(join(lock, "owner"), "utf-8");
const deadPid = (): string => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf-8" }).stdout;
const leave = (line: string, path: string = lock): void => {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "owner"), line);
};
const age = (path: string, seconds: number): void => utimesSync(path, new Date(Date.now() - seconds * 1000), new Date(Date.now() - seconds * 1000));
const startOf = (pid: number): number => Number(readFileSync(`/proc/${pid}/stat`, "utf-8").split(") ").pop()?.split(" ")[19]);
const asPlatform = (name: string): void => void Object.defineProperty(process, "platform", { value: name });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "one-holder-"));
  lock = join(dir, "n.lock");
});
afterEach(async () => {
  mockAt = null;
  mockRefusal = null;
  mockHidesSpace = false;
  mockRemoved = [];
  mockDiskFull = false;
  asPlatform(platform);
  jest.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("one holder of a lock", () => {
  it.each<[Step, boolean[]]>([
    ["owner read", [false, true]],
    ["lock removed", [true, false]],
  ])("goes to one of two waiters that both found it left behind, the other running at '%s'", (step, expected) => {
    leave(`${deadPid()} ${currentPidSpace()}\n`);
    let second: boolean | undefined;
    mockAt = { step, lock, run: () => (second = tryLock(lock, lockDeadline())) };
    const first = tryLock(lock, lockDeadline());
    expect([first, second]).toEqual(expected);
    expect(existsSync(join(lock, "owner"))).toBe(true);
  });

  it("is taken over after a command stopped in the middle of taking it over", () => {
    leave(`${deadPid()} ${currentPidSpace()}\n`);
    writeFileSync(join(lock, "takeover.1"), `${deadPid()} ${currentPidSpace()}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(true);
    expect(owner()).toBe(`${process.pid} ${currentPidSpace()} ${startOf(process.pid)}\n`);
  });

  it("is left to the command that is taking it over", () => {
    leave(`${deadPid()} ${currentPidSpace()}\n`);
    writeFileSync(join(lock, "takeover.1"), `${process.ppid} ${currentPidSpace()}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(false);
  });

  it("stays with a living holder however old it is, and a waiter past its time is told so", () => {
    const line = `${process.ppid} ${currentPidSpace()} ${startOf(process.ppid)}\n`;
    leave(line);
    age(lock, 40);
    expect(tryLock(lock, lockDeadline())).toBe(false);
    expect(() => tryLock(lock, performance.now() - 1)).toThrow(new RegExp(`/n: process ${process.ppid} .*Nothing was written.*run the command again`));
    expect(owner()).toBe(line);
  });

  it("makes a command give up after a minute, with the file as it was", async () => {
    const file = join(dir, "n");
    writeFileSync(file, "0");
    leave(`${process.ppid} ${currentPidSpace()} ${startOf(process.ppid)}\n`);
    const now = performance.now.bind(performance);
    let later = 0;
    jest.spyOn(performance, "now").mockImplementation(() => now() + later);
    const change = jest.fn(async () => writeFileSync(file, "1"));
    const waiting = withFileLock(file, change).then(() => "written", (error: Error) => error.message);
    later = 30_000;
    await new Promise((wake) => setTimeout(wake, 100));
    expect(change).not.toHaveBeenCalled();
    later = 61_000;
    expect(await waiting).toContain("Nothing was written");
    expect(readFileSync(file, "utf-8")).toBe("0");
  });

  it("is not released by a command once it went to another", () => {
    expect(tryLock(lock, lockDeadline())).toBe(true);
    const another = `${process.ppid} ${currentPidSpace()}\n`;
    writeFileSync(join(lock, "owner"), another);
    releaseLock(lock);
    expect(owner()).toBe(another);
  });

  it("is released by the command that holds it", () => {
    expect(tryLock(lock, lockDeadline())).toBe(true);
    releaseLock(lock);
    expect(existsSync(lock)).toBe(false);
  });

  it("leaves no folder behind where its owner could not be written", () => {
    mockDiskFull = true;
    expect(() => tryLock(lock, lockDeadline())).toThrow("no space left");
    expect(existsSync(lock)).toBe(false);
  });

  it("that the machine kept its holder from taking away is taken away at its next try", () => {
    expect(tryLock(lock, lockDeadline())).toBe(true);
    chmodSync(lock, 0o500);
    expect(() => releaseLock(lock)).toThrow("EACCES");
    chmodSync(lock, 0o700);
    expect(tryLock(lock, lockDeadline())).toBe(true);
    releaseLock(lock);
    expect(existsSync(lock)).toBe(false);
  });

  it("counts as held where Windows refuses a folder that is just being removed", () => {
    asPlatform("win32");
    mockRefusal = lock;
    expect(tryLock(lock, lockDeadline())).toBe(false);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it.each(["win32", "darwin"])("asks a holder of the same machine on %s", (name) => {
    asPlatform(name);
    mockHidesSpace = true;
    leave(`${process.ppid} \n`);
    age(lock, 40);
    expect(tryLock(lock, lockDeadline())).toBe(false);
  });

  it("goes by age for a holder of another space of process numbers", () => {
    leave(`${deadPid()} pid:[1]\n`);
    expect(tryLock(lock, lockDeadline())).toBe(false);
    age(lock, 40);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("is not held by a later process that was given the number of its holder", () => {
    leave(`${process.ppid} ${currentPidSpace()} ${startOf(process.ppid) - 1}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("that records no start is not held by a process that started after it was made", () => {
    leave(`${process.ppid} ${currentPidSpace()}\n`);
    age(lock, 3 * 24 * 3600);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("that records no start stays with a process that ran when it was made", () => {
    const line = `${process.ppid} ${currentPidSpace()}\n`;
    leave(line);
    expect(tryLock(lock, lockDeadline())).toBe(false);
    expect(owner()).toBe(line);
  });

  it("is named by its folder to the one who gives up on it", () => {
    leave(`${process.ppid} ${currentPidSpace()}\n`);
    expect(() => tryLock(lock, performance.now() - 1)).toThrow(`The lock is the folder ${lock}`);
  });

  it("is waited for by the time that only runs forward, so a clock set forward ends no wait", () => {
    leave(`${process.ppid} ${currentPidSpace()} ${startOf(process.ppid)}\n`);
    const deadline = lockDeadline();
    const now = Date.now.bind(Date);
    jest.spyOn(Date, "now").mockImplementation(() => now() + 3_600_000);
    expect(tryLock(lock, deadline)).toBe(false);
  });

  it("is not held by a holder that is dead and only not cleared away", async () => {
    // The shell becomes a sleep, which never asks after the child it started.
    const parent = spawn("sh", ["-c", "sleep 0 & echo $!; exec sleep 30"]);
    const pid = Number(await new Promise<string>((done) => parent.stdout.once("data", (chunk) => done(String(chunk)))));
    const state = (): string => readFileSync(`/proc/${pid}/stat`, "utf-8").split(") ").pop()?.[0] ?? "";
    while (state() !== "Z") await new Promise((wake) => setTimeout(wake, 10));
    leave(`${pid} ${currentPidSpace()} ${startOf(pid)}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(true);
    parent.kill("SIGKILL");
  });

  it.each(["win32", "darwin"])("is not shut for good on %s by a number given out again: ten minutes are past any hold", (name) => {
    asPlatform(name);
    mockHidesSpace = true;
    leave(`${process.ppid} \n`);
    age(lock, 11 * 60);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("is left behind on Windows when it was made before the machine started", () => {
    asPlatform("win32");
    mockHidesSpace = true;
    jest.spyOn(os, "uptime").mockReturnValue(30);
    leave(`${process.ppid} \n`);
    age(lock, 60);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("says when its folder may be removed by hand", () => {
    leave(`${process.ppid} ${currentPidSpace()} ${startOf(process.ppid)}\n`);
    expect(() => tryLock(lock, performance.now() - 1)).toThrow("if no Duncan command is running, that folder may be removed by hand");
  });

  it("whose owner is only half written is left to its maker", () => {
    leave(`${deadPid()} ${currentPidSpace()}`);
    expect(tryLock(lock, lockDeadline())).toBe(false);
  });

  it("is as old as its owner's line where a claim has touched the folder since", () => {
    leave(`${process.ppid} ${currentPidSpace()}\n`);
    age(join(lock, "owner"), 3 * 24 * 3600);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });

  it("left behind is moved away in one step, never removed file by file where others look", () => {
    leave(`${deadPid()} ${currentPidSpace()}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(true);
    expect(mockRemoved).not.toContain(lock);
  });

  it("left by a process that is gone is taken at once", () => {
    leave(`${deadPid()} ${currentPidSpace()}\n`);
    expect(tryLock(lock, lockDeadline())).toBe(true);
  });
});
