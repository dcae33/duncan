import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMemAvailableMb, readAvailableMemory, readCapacity } from "../heavy/capacity";
import {
  type HeavyJobEntry,
  isEntryAlive,
  listLiveJobs,
  markJobStarted,
  registerJob,
  removeJob,
  withRegistryLock,
} from "../heavy/registry";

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
