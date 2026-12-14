import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMemAvailableMb, readAvailableMemory, readCapacity } from "../heavy/capacity";
import {
  CHECK_KIND,
  ENTRY_STALE_MS,
  type HeavyJobEntry,
  currentPidSpace,
  isEntryAlive,
  listJobsOf,
  listLiveJobs,
  markJobStarted,
  registerJob,
  removeJob,
  startHeartbeat,
  touchJob,
  withRegistryLock,
} from "../heavy/registry";
import { type JobStarter, runHeavy } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "heavy-registry-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const job = (estimatedPeakMb: number) => ({
  argv: ["npx", "jest"],
  cwd: "/work",
  kind: "test" as const,
  estimatedPeakMb,
  shard: null,
});

/** A pid that is certainly not running: a child that has already exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => child.on("exit", resolve));
  return child.pid ?? 999_999;
}

const memory = (availableMb: number) => () => ({ availableMb, source: "meminfo" as const });

describe("the registry", () => {
  it("enters a job under the calling process and removes it", () => {
    const entry = registerJob(dir, job(2048));
    expect(entry.pid).toBe(process.pid);
    expect(entry.pgid).toBeNull();
    expect(entry.runnerPid).toBe(process.pid);
    expect(existsSync(join(dir, `${entry.id}.json`))).toBe(true);
    expect(listLiveJobs(dir).map((live) => live.id)).toEqual([entry.id]);

    removeJob(dir, entry.id);
    expect(listLiveJobs(dir)).toEqual([]);
  });

  it("records the started job's pid and group, keeping the rest", () => {
    const entry = registerJob(dir, { ...job(1024), shard: "2/3" });
    const started = markJobStarted(dir, entry, 4242, 4242);
    const [read] = listLiveJobs(dir, () => true);
    expect(read).toEqual(started);
    expect(read.shard).toBe("2/3");
    expect(read.estimatedPeakMb).toBe(1024);
  });

  it("counts an entry whose process is gone as gone and deletes its file", async () => {
    const entry = registerJob(dir, job(2048));
    const pid = await deadPid();
    markJobStarted(dir, entry, pid, null);
    expect(listLiveJobs(dir)).toEqual([]);
    expect(readdirSync(dir).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("keeps an entry while its process group lives on after the leader", async () => {
    const group = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    try {
      const entry: HeavyJobEntry = { ...registerJob(dir, job(1)), pid: await deadPid(), pgid: group.pid ?? 0 };
      expect(isEntryAlive(entry)).toBe(true);
      expect(isEntryAlive({ ...entry, pgid: null })).toBe(false);
    } finally {
      process.kill(-(group.pid ?? 0), "SIGKILL");
    }
  });

  it("ignores files that are not entries and an absent directory", () => {
    writeFileSync(join(dir, "broken.json"), "{ not json");
    writeFileSync(join(dir, "notes.txt"), "hello");
    expect(listLiveJobs(dir)).toEqual([]);
    expect(listLiveJobs(join(dir, "missing"))).toEqual([]);
  });

  it("lists live entries oldest first", () => {
    const later = registerJob(dir, { ...job(1), startedAt: "2026-10-27T10:00:00.000Z" });
    const earlier = registerJob(dir, { ...job(2), startedAt: "2026-10-27T09:00:00.000Z" });
    expect(listLiveJobs(dir).map((entry) => entry.id)).toEqual([earlier.id, later.id]);
  });

  it("runs an action under the lock and releases it, also on a throw", () => {
    expect(withRegistryLock(dir, () => 7)).toBe(7);
    expect(() =>
      withRegistryLock(dir, () => {
        throw new Error("inside");
      }),
    ).toThrow("inside");
    expect(withRegistryLock(dir, () => existsSync(join(dir, ".lock")))).toBe(true);
    expect(existsSync(join(dir, ".lock"))).toBe(false);
  });
});

const FOREIGN_SPACE = "pid:[1]";
const secondsAgo = (path: string, seconds: number): void => utimesSync(path, new Date(Date.now() - seconds * 1000), new Date(Date.now() - seconds * 1000));

/** An entry as the previous version wrote it: no space of process numbers. */
function legacyEntry(id: string, pid: number, extra: Record<string, unknown> = {}): string {
  const path = join(dir, `${id}.json`);
  writeFileSync(path, JSON.stringify({ id, pid, pgid: null, runnerPid: pid, argv: ["npx", "jest"], cwd: "/work", kind: "test", estimatedPeakMb: 2048, startedAt: "2026-10-27T09:00:00.000Z", shard: null, ...extra }));
  return path;
}

describe("a job counted across spaces of process numbers", () => {
  it("names the space of the runner that wrote it", () => {
    expect(registerJob(dir, job(1)).pidSpace).toBe(currentPidSpace());
    expect(currentPidSpace()).toMatch(/^pid:\[\d+\]$/);
  });

  it("reads an entry of the previous version as before: a live process counts, a dead one is dropped once the entry is old", async () => {
    legacyEntry("old-live", process.pid);
    const deadFile = legacyEntry("old-dead", await deadPid());
    expect(listLiveJobs(dir).map((entry) => [entry.id, entry.pidSpace])).toEqual([["old-dead", null], ["old-live", null]]);
    secondsAgo(deadFile, ENTRY_STALE_MS / 1000 + 5);
    expect(listLiveJobs(dir).map((entry) => entry.id)).toEqual(["old-live"]);
    expect(existsSync(deadFile)).toBe(false);
  });

  it("asks the kernel only where the reader shares the runner's numbers: a dead process of its own space is gone at once, however fresh its entry", async () => {
    const entry = registerJob(dir, job(1));
    markJobStarted(dir, entry, await deadPid(), null);
    expect(listLiveJobs(dir)).toEqual([]);
  });

  it("goes by the heartbeat for an entry of another space, whatever its numbers say here", async () => {
    legacyEntry("elsewhere-live", await deadPid(), { pidSpace: FOREIGN_SPACE });
    const same = legacyEntry("elsewhere-numbers-alive", process.pid, { pidSpace: FOREIGN_SPACE });
    expect(listLiveJobs(dir).map((entry) => entry.id).sort()).toEqual(["elsewhere-live", "elsewhere-numbers-alive"]);
    secondsAgo(same, ENTRY_STALE_MS / 1000 + 5);
    expect(listLiveJobs(dir).map((entry) => entry.id)).toEqual(["elsewhere-live"]);
    expect(existsSync(same)).toBe(false);
  });

  it("counts a live entry for as long as its runner touches it, and stops counting one that is not touched for the stated time", async () => {
    const path = legacyEntry("beating", await deadPid(), { pidSpace: FOREIGN_SPACE });
    const entry = JSON.parse(JSON.stringify({ id: "beating", pid: 1, pgid: null, runnerPid: 1, pidSpace: FOREIGN_SPACE, argv: [], cwd: "", kind: "test", estimatedPeakMb: 1, startedAt: "", shard: null })) as HeavyJobEntry;
    secondsAgo(path, ENTRY_STALE_MS / 1000 - 5);
    expect(listLiveJobs(dir)).toHaveLength(1);
    touchJob(dir, entry);
    secondsAgo(path, 1);
    expect(listLiveJobs(dir)).toHaveLength(1);
    secondsAgo(path, ENTRY_STALE_MS / 1000 + 1);
    expect(listLiveJobs(dir)).toEqual([]);
  });

  it("touches the entries it is given on every beat, writes one again that was taken away, and stops when told", async () => {
    const entry = registerJob(dir, job(1));
    const path = join(dir, `${entry.id}.json`);
    secondsAgo(path, 30);
    const before = statSync(path).mtimeMs;
    const stop = startHeartbeat(dir, () => [entry], 20);
    try {
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(statSync(path).mtimeMs).toBeGreaterThan(before + 20_000);
      removeJob(dir, entry.id);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(existsSync(path)).toBe(true);
    } finally {
      stop();
    }
    removeJob(dir, entry.id);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(existsSync(path)).toBe(false);
  });

  it("takes over a lock whose owner is gone from its own space at once, and one of another space only when it is old", async () => {
    const lock = join(dir, ".lock");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner"), `${await deadPid()} ${currentPidSpace()}\n`);
    expect(withRegistryLock(dir, () => "taken")).toBe("taken");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner"), `${await deadPid()} ${FOREIGN_SPACE}\n`);
    secondsAgo(lock, 40);
    expect(withRegistryLock(dir, () => "taken")).toBe("taken");
  });
});

describe("capacity", () => {
  it("reads MemAvailable from meminfo in MB", () => {
    const meminfo = "MemTotal:       32000000 kB\nMemFree:  100 kB\nMemAvailable:   17825792 kB\n";
    expect(parseMemAvailableMb(meminfo)).toBe(17408);
    expect(readAvailableMemory(() => meminfo)).toEqual({ availableMb: 17408, source: "meminfo" });
  });

  it("falls back to the free memory Node reports without meminfo", () => {
    const missing = (): string => {
      throw new Error("ENOENT");
    };
    const reading = readAvailableMemory(missing);
    expect(reading.source).toBe("os");
    expect(reading.availableMb).toBeGreaterThan(0);
    expect(readAvailableMemory(() => "MemTotal: 1 kB\n").source).toBe("os");
  });

  it("is the available memory less the headroom with nothing registered", () => {
    const reading = readCapacity({ registryDir: dir, headroomMb: 4096, readMemory: memory(16384) });
    expect(reading).toMatchObject({ availableMb: 16384, headroomMb: 4096, reservedMb: 0, capacityMb: 12288, jobs: [] });
  });

  it("drops by the estimated peak of each live registered job", () => {
    registerJob(dir, job(2048));
    registerJob(dir, { ...job(4096), kind: "build", argv: ["ng", "build"] });
    const reading = readCapacity({ registryDir: dir, headroomMb: 4096, readMemory: memory(16384) });
    expect(reading.jobs).toHaveLength(2);
    expect(reading.reservedMb).toBe(6144);
    expect(reading.capacityMb).toBe(6144);
  });

  it("leaves out dead entries and never goes below zero", async () => {
    const dead = registerJob(dir, job(8192));
    markJobStarted(dir, dead, await deadPid(), null);
    registerJob(dir, job(2048));
    const reading = readCapacity({ registryDir: dir, headroomMb: 4096, readMemory: memory(5000) });
    expect(reading.reservedMb).toBe(2048);
    expect(reading.capacityMb).toBe(0);
  });
});

describe("the jobs of a folder", () => {
  const at = (cwd: string, kind: "test" | typeof CHECK_KIND = "test") => registerJob(dir, { ...job(kind === CHECK_KIND ? 0 : 2048), cwd, kind });

  it("lists the live entries of the folder and of folders inside it, and not those of another folder", () => {
    const own = at("/work/codebases/shop");
    const inside = at("/work/codebases/shop/mcp-server");
    at("/work/codebases/shop-other");
    at("/work/codebases");
    expect(listJobsOf(dir, "/work/codebases/shop").map((entry) => entry.id).sort()).toEqual([own.id, inside.id].sort());
    expect(listJobsOf(dir, "/work/codebases/shop/mcp-server").map((entry) => entry.id)).toEqual([inside.id]);
    expect(listJobsOf(dir, "/elsewhere")).toEqual([]);
  });

  it("does not count a dead entry", async () => {
    const dead = at("/work/codebases/shop");
    markJobStarted(dir, dead, await deadPid(), null);
    expect(listJobsOf(dir, "/work/codebases/shop")).toEqual([]);
    expect(existsSync(join(dir, `${dead.id}.json`))).toBe(false);
  });

  it("includes a check's entry, which the heavy jobs and the capacity leave out", () => {
    const check = at("/work/codebases/shop", CHECK_KIND);
    expect(listJobsOf(dir, "/work/codebases/shop").map((entry) => [entry.id, entry.kind])).toEqual([[check.id, CHECK_KIND]]);
    expect(listLiveJobs(dir)).toEqual([]);
    expect(readCapacity({ registryDir: dir, headroomMb: 4096, readMemory: memory(16384) })).toMatchObject({ reservedMb: 0, jobs: [], capacityMb: 12288 });
  });

  it("lets a heavy job by hand start at once beside a check's entry", async () => {
    at("/work/codebases/shop", CHECK_KIND);
    const started: string[][] = [];
    const startJob: JobStarter = (argv) => {
      started.push(argv);
      return { pid: 0, done: Promise.resolve({ exitCode: 0, output: "" }) };
    };
    const sleeps: number[] = [];
    const summary = await runHeavy(
      { command: ["npx", "tsc", "--noEmit"], cwd: "/work/codebases/shop", timeoutMinutes: 1 },
      {
        registryDir: dir,
        headroomMb: 0,
        estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
        readMemory: memory(64_000),
        totalMemoryMb: 64_000,
        readPackage: () => null,
        startJob,
        now: () => 0,
        sleep: async (milliseconds) => {
          sleeps.push(milliseconds);
        },
        print: () => undefined,
        sink: { stdout: () => undefined, stderr: () => undefined },
      },
    );
    expect(summary).toMatchObject({ outcome: "ran", exitCode: 0, waitedMs: 0 });
    expect(started).toEqual([["npx", "tsc", "--noEmit"]]);
    expect(sleeps).toEqual([]);
  });
});
