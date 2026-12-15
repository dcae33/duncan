import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelInstall, SpendingCheck } from "../models/session";
import { nightQueue } from "../night/queue";
import { runNight, type NightContext } from "../night/runner";
import type { JobRecord } from "../night/records";
import { readRecords } from "../benchmark/records";
import {
  NIGHT_DATE,
  STUB_AGENT,
  makeNightFixture,
  nodeJob,
  queuePlan,
  seedBenchmarks,
  writeUsageSequence,
  type NightFixture,
  type UsageStep,
} from "./helpers/night-fixture";
import { git } from "./helpers/benchmark-fixture";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

let fx: NightFixture;
let argvLog: string;

beforeEach(async () => {
  fx = await makeNightFixture();
  await seedBenchmarks(fx);
  argvLog = join(fx.benchmark.base, "argv.jsonl");
});
afterEach(async () => {
  await fx.cleanup();
});

const agentCalls = (): number => (existsSync(argvLog) ? readFileSync(argvLog, "utf-8").trim().split("\n").length : 0);

/** A night whose probe and benchmark runs are the stub agent, printing the given usage in order. */
async function night(steps: UsageStep[], time = "01:00:00", overrides: Partial<NightContext> = {}) {
  const sequence = await writeUsageSequence(join(fx.benchmark.base, "usage.json"), steps);
  const agentEnvironment = { STUB_USAGE_SEQUENCE: sequence, STUB_RECORD_ARGV: argvLog, STUB_TRANSCRIPT_ROOT: fx.transcriptRoot };
  return runNight(
    {},
    fx.context(time, { probeAgentCommand: ["node", STUB_AGENT, "{instruction}"], agentEnvironment, ...overrides }),
  );
}

const byId = (records: JobRecord[], jobId: string): JobRecord => {
  const found = records.find((record) => record.jobId === jobId);
  if (found === undefined) throw new Error(`no record ${jobId}: ${records.map((record) => record.jobId).join(", ")}`);
  return found;
};

describe("a full fixture night", () => {
  it("takes a probe reading, runs the queued round run by run, then the free jobs, one at a time", async () => {
    const planId = await queuePlan(fx, ["find-port"], 2);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([
      { five: 0.1, seven: 0.05 },
      { five: 0.15, seven: 0.06 },
      { five: 0.2, seven: 0.07 },
    ]);

    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      ["probe", "completed"],
      [`benchmark-${planId.toLowerCase()}`, "completed"],
      ["free-after", "completed"],
    ]);
    const [probe, benchmark, free] = result.records;
    expect(probe).toMatchObject({ kind: "probe", tokens: 650, notionalCostUsd: 0.0123 });
    expect(probe.usageAfter?.fiveHour.utilization).toBe(0.1);
    expect(probe).not.toHaveProperty("usageBefore");
    expect(benchmark).toMatchObject({ kind: "benchmark", roundId: planId, tokens: 1300 });
    expect(benchmark.runIds).toEqual([`find-port--stub--r1`, `find-port--stub--r2`]);
    expect(benchmark.usageBefore?.fiveHour.utilization).toBe(0.1);
    expect(benchmark.usageAfter?.fiveHour.utilization).toBe(0.2);
    expect(benchmark.notionalCostUsd).toBeCloseTo(0.0246);
    expect(benchmark.runs?.map((run) => run.fiveHourChange)).toEqual([expect.closeTo(0.05), expect.closeTo(0.05)]);
    expect(benchmark.runs?.[0].sevenDayChange).toBeCloseTo(0.01);

    // One at a time: each record starts when or after the one before ended.
    for (const [earlier, later] of [[probe, benchmark], [benchmark, free]]) {
      expect(Date.parse(earlier.endedAt)).toBeLessThanOrEqual(Date.parse(later.startedAt));
    }
    expect(agentCalls()).toBe(3);

    const runRecords = await readRecords(fx.benchmarksDir);
    expect(runRecords.map((record) => record.usage?.fiveHour.utilization)).toEqual([0.15, 0.2]);
  });

  it("closes the entry, which lists as done", async () => {
    const planId = await queuePlan(fx, ["find-port"], 1);
    await night([{}, {}]);
    const listed = (await nightQueue({ action: "list" }, { paths: fx.paths, now: fx.context("01:00:00").now, benchmarksDir: fx.benchmarksDir, harnessDir: fx.benchmark.harnessDir })) as {
      pending: unknown[];
      done: { entry: { planId: string }; outcome: string }[];
    };
    expect(listed.pending).toEqual([]);
    expect(listed.done).toMatchObject([{ entry: { planId }, outcome: "completed" }]);
  });

  it("runs no probe and starts no agent when nothing is queued", async () => {
    await fx.writeStanding([nodeJob("only", "0")]);
    const result = await night([{}]);
    expect(result.records.map((record) => record.jobId)).toEqual(["free-only"]);
    expect(agentCalls()).toBe(0);
  });

  it("hands the probe the night's settings, outside its own working directory", async () => {
    await queuePlan(fx, ["find-port"], 1);
    await night([{}, {}]);
    const settings = JSON.parse(readFileSync(join(fx.workRoot, NIGHT_DATE, "probe.settings.json"), "utf-8"));
    expect(settings.permissions.defaultMode).toBe("dontAsk");
    expect(settings.permissions.deny).toContain("Bash(git commit:*)");
    expect(existsSync(join(fx.workRoot, NIGHT_DATE, "probe"))).toBe(true);
  });
});

describe("the gate on every run", () => {
  it("stops a round part-way when the next run would leave too little free, keeping the records already written", async () => {
    const planId = await queuePlan(fx, ["find-port"], 3);
    // The window resets at 09:00, after 8am, so at most 70% may be used; the first run costs 35 points.
    const result = await night([
      { five: 0.1, fiveResets: "09:00:00" },
      { five: 0.45, fiveResets: "09:00:00" },
    ]);

    const benchmark = byId(result.records, `benchmark-${planId.toLowerCase()}`);
    expect(benchmark).toMatchObject({ outcome: "skipped", skipRule: "morning-free", runIds: ["find-port--stub--r1"] });
    expect(benchmark.skipFigures).toMatchObject({ fiveHourUtilization: 0.45, estimate: expect.closeTo(0.35), estimateKnown: true, ceiling: 0.7 });
    expect(benchmark.detail).toContain("1 of 3 runs done");
    expect(agentCalls()).toBe(2);
    expect((await readRecords(fx.benchmarksDir)).map((record) => record.runId)).toEqual(["find-port--stub--r1"]);
  });

  it("leaves a job the gate refuses before its first run pending, with no round started", async () => {
    const planId = await queuePlan(fx, ["find-port"], 2);
    const result = await night([{ five: 0.6, fiveResets: "09:00:00" }]);

    const benchmark = byId(result.records, `benchmark-${planId.toLowerCase()}`);
    expect(benchmark).toMatchObject({ outcome: "skipped", skipRule: "morning-free", runIds: [] });
    expect(agentCalls()).toBe(1);
    expect(await readRecords(fx.benchmarksDir)).toEqual([]);

    const listed = (await nightQueue({ action: "list" }, { paths: fx.paths, now: fx.context("01:00:00").now, benchmarksDir: fx.benchmarksDir, harnessDir: fx.benchmark.harnessDir })) as { pending: { planId: string }[] };
    expect(listed.pending.map((entry) => entry.planId)).toEqual([planId]);
  });
});

describe("a stale plan", () => {
  it("is recorded stale, closes the entry, and starts no probe or agent", async () => {
    const planId = await queuePlan(fx, ["find-port"], 1);
    git(fx.benchmark.harnessDir, ["commit", "-q", "--allow-empty", "-m", "the harness moved"]);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{}, {}]);

    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      [`benchmark-${planId.toLowerCase()}`, "stale"],
      ["free-after", "completed"],
    ]);
    expect(result.records[0].detail).toContain("harness commit moved");
    expect(agentCalls()).toBe(0);
  });
});

describe("the limit's state", () => {
  const shapes: [string, UsageStep, string][] = [
    ["allowed_warning", { stream: "warning", five: 0.3 }, "limit-status"],
    ["overage in use", { stream: "overage", five: 0.3 }, "limit-status"],
    ["86% utilization", { stream: "normal", five: 0.86 }, "near-limit"],
  ];

  it.each(shapes)("stops model work after %s, skips the next plan with the rule and still runs the free jobs", async (_name, step, rule) => {
    const first = await queuePlan(fx, ["find-port"], 3);
    const second = await queuePlan(fx, ["find-port-again"], 1, 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{ five: 0.1 }, step]);

    const [firstId, secondId] = [first, second].map((id) => `benchmark-${id.toLowerCase()}`);
    const firstRecord = byId(result.records, firstId);
    expect(firstRecord).toMatchObject({ outcome: "skipped", skipRule: rule, runIds: ["find-port--stub--r1"] });
    expect(byId(result.records, secondId)).toMatchObject({ outcome: "skipped", skipRule: rule });
    expect(byId(result.records, secondId)).not.toHaveProperty("runIds");
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toBe(2);
  });

  it("treats a run the limit rejected as a cut: the partial record stays, no model job starts again and nothing is retried", async () => {
    const first = await queuePlan(fx, ["find-port"], 3);
    const second = await queuePlan(fx, ["find-port-again"], 1, 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{ five: 0.1 }, { stream: "rejected", five: 0.9 }]);

    const firstRecord = byId(result.records, `benchmark-${first.toLowerCase()}`);
    expect(firstRecord).toMatchObject({ outcome: "cut", runIds: ["find-port--stub--r1"] });
    expect(firstRecord.detail).toContain("cut by the limit");
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "cut" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toBe(2);
    const [partial] = await readRecords(fx.benchmarksDir);
    expect(partial).toMatchObject({ outcome: "agent-failed", usage: { status: "rejected" } });
  });

  it("stops everything when the probe itself is cut", async () => {
    const planId = await queuePlan(fx, ["find-port"], 2);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{ stream: "rejected", five: 0.95 }]);
    expect(byId(result.records, "probe").outcome).toBe("cut");
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "cut" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toBe(1);
  });

  it("refuses a probe that leaves the night with no reading to check the budget against", async () => {
    const planId = await queuePlan(fx, ["find-port"], 1);
    const result = await night([{ stream: "none" }]);
    expect(byId(result.records, "probe")).toMatchObject({ outcome: "completed" });
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "no-reading" });
    expect(agentCalls()).toBe(1);
  });

  it("refuses the probe and every model job when the nights have already used more than half of the week", async () => {
    const planId = await queuePlan(fx, ["find-port"], 1);
    // A reading on file from an earlier night puts the nights at 60% of this week.
    const { writeJobRecord } = await import("../night/records");
    const reading = (seven: number, takenAt: string) => ({
      status: "allowed" as const,
      fiveHour: { utilization: 0.1, resetsAt: Math.floor(Date.parse("2026-10-26T06:00:00") / 1000) },
      sevenDay: { utilization: seven, resetsAt: Math.floor(Date.parse("2026-10-30T09:00:00") / 1000) },
      isUsingOverage: false,
      takenAt,
    });
    await writeJobRecord(fx.paths, "2026-10-26", {
      jobId: "benchmark-earlier",
      kind: "benchmark",
      source: "earlier",
      startedAt: "2026-10-26T01:00:00.000Z",
      endedAt: "2026-10-26T02:00:00.000Z",
      outcome: "completed",
      usageBefore: reading(0.1, "2026-10-26T01:00:00.000Z"),
      usageAfter: reading(0.7, "2026-10-26T02:00:00.000Z"),
    });
    const result = await night([{}]);
    expect(byId(result.records, "probe")).toMatchObject({ outcome: "skipped", skipRule: "weekly" });
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "weekly" });
    expect(agentCalls()).toBe(0);
  });
});

describe("a dry run with a queued plan", () => {
  it("lists the probe and the plan as would-run with their estimates, and starts no agent", async () => {
    const planId = await queuePlan(fx, ["find-port"], 2);
    const result = await runNight({ dryRun: true }, fx.context("09:00:00"));
    expect(result.plan.jobs).toMatchObject([
      { jobId: "probe", decision: "would-run", estimate: "unknown" },
      { jobId: `benchmark-${planId.toLowerCase()}`, decision: "would-run", estimate: "unknown", detail: `benchmark plan ${planId}, 2 runs` },
    ]);
    expect(agentCalls()).toBe(0);
  });

  it("marks a stale plan would-skip", async () => {
    await queuePlan(fx, ["find-port"], 1);
    git(fx.benchmark.harnessDir, ["commit", "-q", "--allow-empty", "-m", "the harness moved"]);
    const result = await runNight({ dryRun: true }, fx.context("09:00:00"));
    expect(result.plan.jobs).toMatchObject([{ kind: "benchmark", decision: "would-skip", skipRule: "stale-plan" }]);
  });
});

/** An install of its own, with the names or none, whose check on spending the test gives. */
function installWith(names?: Record<string, string>, checkSpending?: SpendingCheck): ModelInstall {
  const rootDir = join(fx.benchmark.base, "install");
  mkdirSync(rootDir, { recursive: true });
  if (names !== undefined) writeFileSync(join(rootDir, "config.json"), JSON.stringify({ models: { signIn: "subscription", names } }));
  return { rootDir, workspaces: [], ...OUTSIDE_SANDBOX, ...(checkSpending === undefined ? {} : { checkSpending }) };
}

describe("the install's model setting", () => {
  const modelsAsked = (): string[] => readFileSync(argvLog, "utf-8").trim().split("\n").map((line) => (JSON.parse(line) as string[])[0]);

  it.each<[string, Record<string, string> | undefined, string]>([
    ["today's model", undefined, "haiku"],
    ["the name set for its class", { light: "small", standard: "medium" }, "small"],
  ])("gives the probe %s", async (_name, names, expected) => {
    await queuePlan(fx, ["find-port"], 1);
    await night([{}, {}], "01:00:00", { probeAgentCommand: ["node", STUB_AGENT, "{model}"], install: installWith(names) });
    expect(modelsAsked()[0]).toBe(expected);
  });

  it("ends the night's model work when the probe is refused, and the free jobs go on", async () => {
    const planId = await queuePlan(fx, ["find-port"], 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{}], "01:00:00", { install: installWith(undefined, () => "nothing is left") });
    expect(byId(result.records, "probe")).toMatchObject({ outcome: "skipped", skipRule: "model-spending", detail: "nothing is left" });
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "model-spending" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toBe(0);
  });

  it("ends the night's model work when a run of a round is refused, keeping the runs before it", async () => {
    const first = await queuePlan(fx, ["find-port"], 2);
    const second = await queuePlan(fx, ["find-port"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    let asked = 0;
    const result = await night([{}, {}, {}], "01:00:00", { install: installWith(undefined, () => (++asked > 2 ? "nothing is left" : undefined)) });
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "model-spending", runIds: ["find-port--stub--r1"], detail: "nothing is left; 1 of 2 runs done" });
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "model-spending" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toBe(2);
  });
});
