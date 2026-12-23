import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { nightPaths } from "../night/paths";
import { nightQueue, nightSkip, nightWeeklyOverride, tonightDate, type QueueContext } from "../night/queue";
import { writeJobRecord, type JobRecord } from "../night/records";
import { makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import type { UsageReading } from "../utils/claude-output";

let fx: BenchmarkFixture;
let benchmarksDir: string;
let nightRoot: string;
let current: Date;

const at = (iso: string): Date => new Date(iso);

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  nightRoot = join(fx.base, "night");
  current = at("2026-10-26T20:00:00");
});
afterEach(async () => {
  await fx.cleanup();
});

const context = (): QueueContext => ({ paths: nightPaths(nightRoot), now: () => current, benchmarksDir, harnessDir: fx.harnessDir });

async function writePlan(planId: string, overrides: Record<string, unknown> = {}): Promise<void> {
  await mkdir(join(benchmarksDir, "plans"), { recursive: true });
  const plan = { planId, createdAt: current.toISOString(), harnessCommit: fx.harnessCommit, tasks: [], configurations: [], repeats: 1, runs: [], ...overrides };
  await writeFile(join(benchmarksDir, "plans", `${planId}.json`), JSON.stringify(plan));
}

const reading = (overrides: Partial<UsageReading> = {}): UsageReading => ({
  status: "allowed",
  fiveHour: { utilization: 0.2, resetsAt: Math.floor(Date.parse("2026-10-27T05:00:00") / 1000) },
  sevenDay: { utilization: 0.1, resetsAt: Math.floor(Date.parse("2026-10-30T12:00:00") / 1000) },
  isUsingOverage: false,
  takenAt: "2026-10-26T01:00:00.000Z",
  ...overrides,
});

const record = (overrides: Partial<JobRecord> = {}): JobRecord => ({
  jobId: "probe",
  kind: "probe",
  source: "probe",
  startedAt: "2026-10-26T01:00:00.000Z",
  endedAt: "2026-10-26T01:00:05.000Z",
  outcome: "completed",
  ...overrides,
});

describe("night-queue", () => {
  it("round-trips add, list and remove, creating the queue directory on the first add", async () => {
    await writePlan("round-20261026T150000-abc123");
    expect(existsSync(join(nightRoot, "queue"))).toBe(false);

    const added = (await nightQueue({ action: "add", kind: "benchmark", planId: "round-20261026T150000-abc123", note: "pillars" }, context())) as { queued: { id: string } };
    expect(added.queued.id).toBe("round-20261026t150000-abc123");
    expect(parse(await readFile(join(nightRoot, "queue", `${added.queued.id}.yaml`), "utf-8"))).toMatchObject({
      kind: "benchmark",
      planId: "round-20261026T150000-abc123",
      note: "pillars",
      queuedAt: current.toISOString(),
    });

    const listed = (await nightQueue({ action: "list" }, context())) as { pending: unknown[]; done: unknown[] };
    expect(listed.pending).toHaveLength(1);
    expect(listed.done).toEqual([]);

    await nightQueue({ action: "remove", id: added.queued.id }, context());
    expect(((await nightQueue({ action: "list" }, context())) as { pending: unknown[] }).pending).toEqual([]);
    expect(await readdir(join(nightRoot, "queue"))).toEqual([]);
  });

  it("refuses an unknown plan, a stale plan, a plan queued twice and any other kind", async () => {
    await expect(nightQueue({ action: "add", kind: "benchmark", planId: "round-missing" }, context())).rejects.toThrow(/Unknown plan/);

    await writePlan("round-old", { createdAt: at("2026-10-24T12:00:00").toISOString() });
    await expect(nightQueue({ action: "add", kind: "benchmark", planId: "round-old" }, context())).rejects.toThrow(/stale/);

    await writePlan("round-moved", { harnessCommit: "0".repeat(40) });
    await expect(nightQueue({ action: "add", kind: "benchmark", planId: "round-moved" }, context())).rejects.toThrow(/harness commit moved/);

    await writePlan("round-fresh");
    await expect(nightQueue({ action: "add", kind: "codebase-grant", planId: "round-fresh" }, context())).rejects.toThrow(/kind "codebase-grant" is refused/);
    await nightQueue({ action: "add", kind: "benchmark", planId: "round-fresh" }, context());
    await expect(nightQueue({ action: "add", kind: "benchmark", planId: "round-fresh" }, context())).rejects.toThrow(/already queued/);
  });

  it("refuses a missing plan id, an unknown action and removing an unknown entry", async () => {
    await expect(nightQueue({ action: "add", kind: "benchmark" }, context())).rejects.toThrow(/Missing required: planId/);
    await expect(nightQueue({ action: "nope" }, context())).rejects.toThrow(/Invalid action/);
    await expect(nightQueue({ action: "remove", id: "ghost" }, context())).rejects.toThrow(/Unknown queue entry/);
  });

  it("lists an entry as done once a terminal record exists for it, and pending after a skip for budget", async () => {
    await writePlan("round-a");
    await writePlan("round-b");
    await nightQueue({ action: "add", kind: "benchmark", planId: "round-a" }, context());
    await nightQueue({ action: "add", kind: "benchmark", planId: "round-b" }, context());

    const paths = nightPaths(nightRoot);
    await writeJobRecord(paths, "2026-10-27", record({ jobId: "benchmark-round-a", kind: "benchmark", source: "round-a", outcome: "completed" }));
    await writeJobRecord(paths, "2026-10-27", record({ jobId: "benchmark-round-b", kind: "benchmark", source: "round-b", outcome: "skipped", skipRule: "morning-free" }));

    const listed = (await nightQueue({ action: "list" }, context())) as { pending: { id: string }[]; done: { entry: { id: string }; outcome: string; night: string }[] };
    expect(listed.pending.map((entry) => entry.id)).toEqual(["round-b"]);
    expect(listed.done).toMatchObject([{ entry: { id: "round-a" }, outcome: "completed", night: "2026-10-27" }]);
  });

  it("lists a round that ran some of its runs and stopped as done, since a plan runs once", async () => {
    await writePlan("round-a");
    await nightQueue({ action: "add", kind: "benchmark", planId: "round-a" }, context());
    await writeJobRecord(
      nightPaths(nightRoot),
      "2026-10-27",
      record({ jobId: "benchmark-round-a", kind: "benchmark", source: "round-a", outcome: "skipped", skipRule: "near-limit", runIds: ["t--c--r1"] }),
    );
    expect(((await nightQueue({ action: "list" }, context())) as { pending: unknown[] }).pending).toEqual([]);
  });
});

describe("tonight's date", () => {
  it("is today before 00:50 and tomorrow from then on", () => {
    expect(tonightDate(at("2026-10-27T00:49:00"))).toBe("2026-10-27");
    expect(tonightDate(at("2026-10-27T00:50:00"))).toBe("2026-10-28");
    expect(tonightDate(at("2026-10-26T20:00:00"))).toBe("2026-10-27");
    expect(tonightDate(at("2026-10-31T23:30:00"))).toBe("2026-11-01");
  });
});

describe("night-skip", () => {
  it("writes the skip for tonight, reports a second call, and undoes it", async () => {
    const first = (await nightSkip({ reason: "travelling" }, context())) as { date: string; skipped: boolean; alreadySkipped?: boolean };
    expect(first).toMatchObject({ date: "2026-10-27", skipped: true });
    expect(first.alreadySkipped).toBeUndefined();
    expect(parse(await readFile(join(nightRoot, "skip", "2026-10-27.yaml"), "utf-8"))).toMatchObject({ date: "2026-10-27", reason: "travelling" });

    const second = (await nightSkip({}, context())) as { alreadySkipped?: boolean; reason?: string };
    expect(second).toMatchObject({ alreadySkipped: true, reason: "travelling" });

    await nightSkip({ undo: true }, context());
    expect(existsSync(join(nightRoot, "skip", "2026-10-27.yaml"))).toBe(false);
    expect(await nightSkip({ undo: true }, context())).toMatchObject({ skipped: false });
  });

  it("takes an explicit date and refuses a malformed one", async () => {
    expect(await nightSkip({ date: "2026-11-02" }, context())).toMatchObject({ date: "2026-11-02" });
    await expect(nightSkip({ date: "next monday" }, context())).rejects.toThrow(/Invalid date/);
  });

  it("names tonight as today when asked just after midnight", async () => {
    current = at("2026-10-27T00:20:00");
    expect(await nightSkip({}, context())).toMatchObject({ date: "2026-10-27" });
  });
});

describe("night-weekly-override", () => {
  it("is refused without a reading on file", async () => {
    await expect(nightWeeklyOverride({ ceiling: 0.7 }, context())).rejects.toThrow(/No usage reading is on file/);
  });

  it("is refused when the latest reading's window has ended", async () => {
    const old = reading({ sevenDay: { utilization: 0.1, resetsAt: Math.floor(Date.parse("2026-10-20T12:00:00") / 1000) } });
    await writeJobRecord(nightPaths(nightRoot), "2026-10-19", record({ usageAfter: old }));
    await expect(nightWeeklyOverride({ ceiling: 0.7 }, context())).rejects.toThrow(/has ended/);
  });

  it("writes the override for the window of the latest reading", async () => {
    const earlier = reading({ takenAt: "2026-10-25T01:00:00.000Z", sevenDay: { utilization: 0.05, resetsAt: 1 } });
    await writeJobRecord(nightPaths(nightRoot), "2026-10-25", record({ jobId: "a", usageAfter: earlier }));
    await writeJobRecord(nightPaths(nightRoot), "2026-10-26", record({ jobId: "b", usageAfter: reading() }));
    const result = (await nightWeeklyOverride({ ceiling: 0.7 }, context())) as { path: string };
    const resetsAt = reading().sevenDay.resetsAt;
    expect(result.path).toBe(join(nightRoot, "overrides", `weekly-${resetsAt}.yaml`));
    expect(parse(await readFile(result.path, "utf-8"))).toMatchObject({ ceiling: 0.7, setAt: current.toISOString() });
  });

  it("refuses a ceiling outside 0 to 1", async () => {
    await expect(nightWeeklyOverride({ ceiling: 1.2 }, context())).rejects.toThrow(/Invalid ceiling/);
    await expect(nightWeeklyOverride({}, context())).rejects.toThrow(/Invalid ceiling/);
  });
});

describe("night-queue in an install", () => {
  it("queues and lists a plan held by a workspace's benchmarks folder", async () => {
    const dir = join(fx.harnessDir, "workspaces", "main");
    const places = benchmarkPlaces(
      { mode: "instance", rootDir: fx.harnessDir, default: "main", workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir, projectsDir: join(dir, "projects"), personalDir: dir }] },
      fx.harnessDir,
    );
    const planId = "round-20261026T150000-abc123";
    await mkdir(join(dir, "benchmarks", "plans"), { recursive: true });
    await writeFile(join(dir, "benchmarks", "plans", `${planId}.json`), JSON.stringify({ planId, createdAt: current.toISOString(), harnessCommit: fx.harnessCommit, tasks: [], configurations: [], repeats: 1, runs: [] }));
    const added = (await nightQueue({ action: "add", kind: "benchmark", planId }, { ...context(), benchmarksDir: places })) as { queued: { id: string } };
    expect(added.queued.id).toBe("round-20261026t150000-abc123");
    await expect(nightQueue({ action: "add", kind: "benchmark", planId }, context())).rejects.toThrow(/Unknown plan/);
  });
});
