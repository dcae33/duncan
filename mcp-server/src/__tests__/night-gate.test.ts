import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import type { UsageReading } from "../benchmark/usage";
import { UNKNOWN_ESTIMATE, decideGate, estimateFor, windowFor, type GateRequest } from "../night/gate";
import { nightPaths } from "../night/paths";
import type { JobRecord } from "../night/records";
import { readOverrideCeiling, weeklyUse } from "../night/weekly";

const local = (time: string): Date => new Date(`2026-10-27T${time}`);
const seconds = (time: string): number => Math.floor(local(time).getTime() / 1000);

/** A reading whose five-hour window resets at the given local time, and whose week resets in three days. */
function reading(overrides: { five?: number; resets?: string; status?: UsageReading["status"]; overage?: boolean; seven?: number } = {}): UsageReading {
  return {
    status: overrides.status ?? "allowed",
    fiveHour: { utilization: overrides.five ?? 0.2, resetsAt: seconds(overrides.resets ?? "09:00:00") },
    sevenDay: { utilization: overrides.seven ?? 0.1, resetsAt: seconds("09:00:00") + 3 * 86400 },
    isUsingOverage: overrides.overage ?? false,
    takenAt: local("01:00:00").toISOString(),
  };
}

const request = (overrides: Partial<GateRequest> = {}): GateRequest => ({
  now: local("01:30:00"),
  reading: reading(),
  kind: "benchmark",
  estimate: 0.1,
  weeklyUse: 0.1,
  environment: {},
  ...overrides,
});

const skipRule = (overrides: Partial<GateRequest>): string | undefined => {
  const decision = decideGate(request(overrides));
  return decision.decision === "skip" ? decision.rule : undefined;
};

describe("rule (a) morning-free", () => {
  it("skips a job that leaves 25% free at 8am and runs one that leaves 40%", () => {
    expect(skipRule({ reading: reading({ five: 0.55 }), estimate: 0.2 })).toBe("morning-free");
    expect(skipRule({ reading: reading({ five: 0.4 }), estimate: 0.2 })).toBeUndefined();
  });

  it("allows up to 85% used when the window resets before 8am", () => {
    const resetsEarly = { resets: "06:00:00" };
    expect(skipRule({ reading: reading({ ...resetsEarly, five: 0.7 }), estimate: 0.15 })).toBeUndefined();
    expect(skipRule({ reading: reading({ ...resetsEarly, five: 0.7 }), estimate: 0.2 })).toBe("morning-free");
  });

  it("counts a window that has ended as fresh: nothing used, resetting five hours from now", () => {
    const expired = reading({ five: 0.9, resets: "00:30:00" });
    expect(windowFor(local("01:30:00"), expired)).toMatchObject({ utilization: 0, isFresh: true, resetsAt: local("06:30:00") });
    expect(skipRule({ reading: expired, estimate: 0.2 })).toBeUndefined();
    // Fresh at 04:00 resets at 09:00, after 8am, so the stricter ceiling applies.
    expect(skipRule({ now: local("04:00:00"), reading: expired, estimate: 0.75 })).toBe("morning-free");
    expect(skipRule({ now: local("01:30:00"), reading: expired, estimate: 0.8 })).toBeUndefined();
  });

  it("treats the absence of any reading as a fresh window", () => {
    expect(skipRule({ reading: undefined, estimate: 0.2 })).toBeUndefined();
  });

  it("counts an unknown estimate as 20 points", () => {
    expect(UNKNOWN_ESTIMATE).toBe(0.2);
    expect(skipRule({ reading: reading({ five: 0.55 }), estimate: undefined })).toBe("morning-free");
    expect(skipRule({ reading: reading({ five: 0.5 }), estimate: undefined })).toBeUndefined();
    const decision = decideGate(request({ reading: reading({ five: 0.55 }), estimate: undefined }));
    expect(decision).toMatchObject({ rule: "morning-free", figures: { estimate: 0.2, estimateKnown: false, ceiling: 0.7 } });
  });

  it("names its rule and figures when it skips", () => {
    expect(decideGate(request({ reading: reading({ five: 0.55 }), estimate: 0.2 }))).toMatchObject({
      decision: "skip",
      rule: "morning-free",
      figures: { fiveHourUtilization: 0.55, estimate: 0.2, freeAtEightAfterJob: 0.25, ceiling: 0.7 },
    });
  });
});

describe("rule (b) weekly", () => {
  it("skips a model job when the nights used more than 50% and runs it with an override", () => {
    expect(skipRule({ weeklyUse: 0.51 })).toBe("weekly");
    expect(skipRule({ weeklyUse: 0.5 })).toBeUndefined();
    expect(skipRule({ weeklyUse: 0.51, weeklyCeiling: 0.7 })).toBeUndefined();
    expect(skipRule({ weeklyUse: 0.71, weeklyCeiling: 0.7 })).toBe("weekly");
    expect(decideGate(request({ weeklyUse: 0.51 }))).toMatchObject({ figures: { weeklyUse: 0.51, ceiling: 0.5, overridden: false } });
  });
});

describe("rule (c) cutoff", () => {
  it("skips from 07:30 on, for a model job and a free job", () => {
    expect(skipRule({ now: local("07:29:59") })).toBeUndefined();
    expect(skipRule({ now: local("07:30:00") })).toBe("cutoff");
    expect(skipRule({ now: local("07:31:00") })).toBe("cutoff");
    expect(skipRule({ now: local("07:31:00"), kind: "free" })).toBe("cutoff");
    expect(skipRule({ now: local("09:00:00"), kind: "free" })).toBe("cutoff");
  });
});

describe("rule (d) api-key", () => {
  it.each(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"])("refuses every job when %s is set", (variable) => {
    expect(skipRule({ environment: { [variable]: "1" } })).toBe("api-key");
    expect(skipRule({ environment: { [variable]: "1" }, kind: "free" })).toBe("api-key");
    expect(decideGate(request({ environment: { [variable]: "1" } }))).toMatchObject({ figures: { variables: variable } });
  });

  it("ignores a variable that is set to nothing", () => {
    expect(skipRule({ environment: { ANTHROPIC_API_KEY: "" } })).toBeUndefined();
  });

  it("comes before the cutoff", () => {
    expect(skipRule({ now: local("08:00:00"), environment: { ANTHROPIC_API_KEY: "x" } })).toBe("api-key");
  });
});

describe("rules (e) and (f): the limit's state", () => {
  it.each([
    ["allowed_warning", { status: "allowed_warning" as const }],
    ["rejected", { status: "rejected" as const }],
    ["isUsingOverage", { overage: true }],
  ])("stops model jobs on %s while free jobs stay allowed", (_name, overrides) => {
    expect(skipRule({ reading: reading(overrides) })).toBe("limit-status");
    expect(skipRule({ reading: reading(overrides), kind: "free" })).toBeUndefined();
    expect(skipRule({ reading: reading(overrides), kind: "probe" })).toBe("limit-status");
  });

  it("stops model jobs over 85% five-hour utilization and leaves free jobs allowed", () => {
    expect(skipRule({ reading: reading({ five: 0.86 }), estimate: 0 })).toBe("near-limit");
    expect(skipRule({ reading: reading({ five: 0.85, resets: "06:00:00" }), estimate: 0 })).toBeUndefined();
    expect(skipRule({ reading: reading({ five: 0.86 }), kind: "free" })).toBeUndefined();
    expect(decideGate(request({ reading: reading({ five: 0.86 }) }))).toMatchObject({ figures: { fiveHourUtilization: 0.86, limit: 0.85 } });
  });

  it("checks the limit's state before the morning's free share", () => {
    expect(skipRule({ reading: reading({ five: 0.9, status: "rejected" }) })).toBe("limit-status");
  });
});

describe("the estimate", () => {
  const model = (overrides: Partial<JobRecord>): JobRecord => ({
    jobId: "j",
    kind: "benchmark",
    source: "round",
    startedAt: "2026-10-26T01:00:00.000Z",
    endedAt: "2026-10-26T01:10:00.000Z",
    outcome: "completed",
    ...overrides,
  });
  const run = (task: string, configuration: string, fiveHourChange?: number) => ({ runId: `${task}-${configuration}`, task, configuration, outcome: "graded", tokens: 1, ...(fiveHourChange === undefined ? {} : { fiveHourChange }) });

  it("is the median five-hour change of past runs of the same task and configuration", () => {
    const records = [
      model({ runs: [run("find-port", "full", 0.02), run("find-port", "full", 0.06), run("find-port", "off-memory", 0.5), run("other", "full", 0.4)] }),
      model({ jobId: "k", runs: [run("find-port", "full", 0.04), run("find-port", "full")] }),
    ];
    expect(estimateFor(records, { kind: "benchmark", task: "find-port", configuration: "full" })).toBe(0.04);
    expect(estimateFor(records, { kind: "benchmark", task: "find-port", configuration: "nothing" })).toBeUndefined();
  });

  it("is the median change of past probe records, ignoring a change across two windows", () => {
    const probe = (before: number, after: number, afterResets = 5000): JobRecord =>
      model({
        kind: "probe",
        usageBefore: { ...reading({ five: before }), fiveHour: { utilization: before, resetsAt: 5000 } },
        usageAfter: { ...reading({ five: after }), fiveHour: { utilization: after, resetsAt: afterResets } },
      });
    expect(estimateFor([probe(0.1, 0.12), probe(0.2, 0.25), probe(0.9, 0.01, 9000)], { kind: "probe" })).toBeCloseTo(0.035);
    expect(estimateFor([], { kind: "probe" })).toBeUndefined();
  });
});

describe("weekly use", () => {
  const taken = (iso: string, seven: number, resetsIn = 3): UsageReading => ({
    ...reading(),
    takenAt: iso,
    sevenDay: { utilization: seven, resetsAt: seconds("09:00:00") + resetsIn * 86400 },
  });
  const job = (before: UsageReading | undefined, after: UsageReading | undefined): JobRecord => ({
    jobId: "j",
    kind: "benchmark",
    source: "s",
    startedAt: "2026-10-26T01:00:00.000Z",
    endedAt: "2026-10-26T01:10:00.000Z",
    outcome: "completed",
    ...(before === undefined ? {} : { usageBefore: before }),
    ...(after === undefined ? {} : { usageAfter: after }),
  });

  it("sums the after-minus-before of this window's job records", () => {
    const records = [
      job(taken("2026-10-25T01:00:00.000Z", 0.1), taken("2026-10-25T01:20:00.000Z", 0.25)),
      job(taken("2026-10-26T01:00:00.000Z", 0.25), taken("2026-10-26T01:30:00.000Z", 0.4)),
      job(undefined, taken("2026-10-26T02:00:00.000Z", 0.45)),
    ];
    expect(weeklyUse(records, taken("2026-10-27T01:00:00.000Z", 0.5), local("01:30:00")).use).toBeCloseTo(0.3);
  });

  it("leaves out records from before the window began and a job that straddled its start", () => {
    // The window resets in three days, so it began four days ago: 2026-10-23 at 09:00.
    const records = [
      job(taken("2026-10-20T01:00:00.000Z", 0.6), taken("2026-10-20T01:20:00.000Z", 0.9)),
      job(taken("2026-10-23T01:00:00.000Z", 0.9), taken("2026-10-24T01:00:00.000Z", 0.05)),
    ];
    expect(weeklyUse(records, taken("2026-10-27T01:00:00.000Z", 0.1), local("01:30:00")).use).toBe(0);
  });

  it("is zero without a reading or when the latest reading's window has ended", () => {
    const records = [job(taken("2026-10-25T01:00:00.000Z", 0.1), taken("2026-10-25T01:20:00.000Z", 0.4))];
    expect(weeklyUse(records, undefined, local("01:30:00"))).toEqual({ use: 0 });
    expect(weeklyUse(records, taken("2026-10-20T01:00:00.000Z", 0.4, -3), local("01:30:00"))).toEqual({ use: 0 });
  });

  it("gives the window it counted", () => {
    expect(weeklyUse([], taken("2026-10-27T01:00:00.000Z", 0.1), local("01:30:00")).resetsAt).toBe(seconds("09:00:00") + 3 * 86400);
  });

  it("reads the override that belongs to the window and none for another", async () => {
    const root = mkdtempSync(join(tmpdir(), "night-weekly-"));
    try {
      const paths = nightPaths(root);
      mkdirSync(paths.overridesDir, { recursive: true });
      writeFileSync(paths.overrideFile(1234), stringify({ ceiling: 0.8, setAt: "2026-10-26T20:00:00Z" }));
      expect(await readOverrideCeiling(paths, 1234)).toBe(0.8);
      expect(await readOverrideCeiling(paths, 9999)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
