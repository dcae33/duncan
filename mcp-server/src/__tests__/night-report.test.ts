import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findingsOf, renderFindings } from "../night/findings";
import { nightPaths } from "../night/paths";
import type { JobRecord } from "../night/records";
import { stringify } from "yaml";
import { NightError } from "../night/paths";
import { buildNightReport, latestNightDate, renderNightReportText, writeNightReport } from "../night/report";
import { runNight, type NightContext } from "../night/runner";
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

let fx: NightFixture;

beforeEach(async () => {
  fx = await makeNightFixture();
  await seedBenchmarks(fx);
});
afterEach(async () => {
  await fx.cleanup();
});

async function night(steps: UsageStep[], overrides: Partial<NightContext> = {}) {
  const sequence = await writeUsageSequence(join(fx.benchmark.base, "usage.json"), steps);
  return runNight(
    {},
    fx.context("01:00:00", {
      probeAgentCommand: ["node", STUB_AGENT, "{instruction}"],
      agentEnvironment: { STUB_USAGE_SEQUENCE: sequence, STUB_TRANSCRIPT_ROOT: fx.transcriptRoot },
      ...overrides,
    }),
  );
}

/** A night with a probe, a plan that completes, a plan the gate skips, and a free job that edits a tracked file. */
async function richNight() {
  const done = await queuePlan(fx, ["find-port"], 2);
  const waiting = await queuePlan(fx, ["find-port-again"], 1, 1);
  await fx.writeStanding([nodeJob("edits", `require('fs').appendFileSync('README.md', 'edited\\n')`), nodeJob("quiet", "0")]);
  const result = await night([
    { five: 0.1, seven: 0.05, fiveResets: "09:00:00" },
    { five: 0.35, seven: 0.07, fiveResets: "09:00:00" },
    { five: 0.6, seven: 0.09, fiveResets: "09:00:00" },
  ]);
  return { result, done: `benchmark-${done.toLowerCase()}`, waiting: `benchmark-${waiting.toLowerCase()}`, waitingPlan: waiting };
}

describe("the morning report of a fixture night", () => {
  it("holds the change outside the night's files, the usage, each job with its figures, the skips and the queue left", async () => {
    const { done, waiting, waitingPlan } = await richNight();
    const report = await buildNightReport(fx.paths, NIGHT_DATE);

    expect(report.date).toBe(NIGHT_DATE);
    expect(report.changes).toMatchObject([{ repository: ".", fields: [{ field: "status" }] }]);

    expect(report.usage.start).toMatchObject({ status: "allowed", fiveHour: { utilization: 0.1 }, sevenDay: { utilization: 0.05 } });
    expect(report.usage.end).toMatchObject({ fiveHour: { utilization: 0.6 }, sevenDay: { utilization: 0.09 } });
    expect(report.usage.fiveHourChange).toBeCloseTo(0.5);
    expect(report.usage.sevenDayChange).toBeCloseTo(0.04);

    expect(report.jobs.map((job) => [job.jobId, job.kind, job.outcome])).toEqual([
      ["probe", "probe", "completed"],
      [done, "benchmark", "completed"],
      [waiting, "benchmark", "skipped"],
      ["free-edits", "free", "completed"],
      ["free-quiet", "free", "completed"],
    ]);
    const benchmark = report.jobs[1];
    expect(benchmark).toMatchObject({ tokens: 1300, runCount: 2, roundId: expect.stringMatching(/^round-/) });
    expect(benchmark.notionalCostUsd).toBeCloseTo(0.0246);
    expect(benchmark.fiveHourChange).toBeCloseTo(0.5);
    expect(benchmark.sevenDayChange).toBeCloseTo(0.04);
    expect(report.jobs[0]).not.toHaveProperty("fiveHourChange");
    expect(report.totals.tokens).toBe(1950);
    expect(report.totals.notionalCostUsd).toBeCloseTo(0.0369);

    expect(report.skips).toMatchObject([{ jobId: waiting, rule: "morning-free", figures: { fiveHourUtilization: 0.6, ceiling: 0.7 } }]);
    expect(report.queueLeft).toEqual([{ id: waitingPlan.toLowerCase(), planId: waitingPlan }]);
  });

  it("puts the change outside the night's files first in the text, then usage, jobs, skips and the queue", async () => {
    const { waiting } = await richNight();
    const text = renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE));

    const order = ["# Night report", "## Changes outside", "CHANGED", "## Usage", "## Jobs", "## Skips", "## Queue left"].map((heading) => text.indexOf(heading));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain("- . (the config root)");
    expect(text).toContain("+ \" M README.md\"");
    expect(text).toContain("Start: five-hour 10.0%");
    expect(text).toContain("End: five-hour 60.0%");
    expect(text).toContain("Change over the night: five-hour +50.0 points, weekly +4.0 points");
    expect(text).toContain(`- ${waiting}: morning-free (`);
    expect(text).toContain("+50.0 points");
    expect(text).toContain("Total: 1950 tokens, $0.0369 notional");
  });

  it("carries the same figures in the text and the JSON, and the runner wrote both files", async () => {
    await richNight();
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    const directory = fx.paths.nightDir(NIGHT_DATE);
    expect(await readFile(join(directory, "report.md"), "utf-8")).toBe(renderNightReportText(report));
    expect(JSON.parse(await readFile(join(directory, "report.json"), "utf-8"))).toEqual(JSON.parse(JSON.stringify(report)));
    const text = renderNightReportText(report);
    for (const job of report.jobs) expect(text).toContain(`| [${job.jobId}](jobs/${job.jobId}.json)`);
  });

  it("is reproduced exactly from unchanged records", async () => {
    await richNight();
    const first = renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE));
    await writeNightReport(fx.paths, NIGHT_DATE);
    const second = renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE));
    expect(second).toBe(first);
    expect(await readFile(join(fx.paths.nightDir(NIGHT_DATE), "report.md"), "utf-8")).toBe(first);
  });
});

describe("other nights", () => {
  it("reports a night that changed nothing as clean, and the reading unknown when no model ran", async () => {
    await fx.writeStanding([nodeJob("quiet", "0")]);
    await night([]);
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report.changes).toEqual([]);
    expect(report.usage).toEqual({ start: null, end: null });
    expect(report.queueLeft).toEqual([]);
    const text = renderNightReportText(report);
    expect(text).toContain("Clean: nothing changed outside the night's own files.");
    expect(text).toContain("Start: unknown");
    expect(text).toContain("End: unknown");
    expect(text).not.toContain("CHANGED");
    expect(text).toContain("Nothing was skipped.");
    expect(text).toContain("Nothing is queued.");
  });

  it("says how many jobs were planned and ran, how long they took, and what the plan left out", async () => {
    const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const day = new Date(`${NIGHT_DATE}T12:00:00`).getDay();
    await fx.writeStanding([nodeJob("quiet", "0"), { ...nodeJob("weekly", "0"), days: [weekdays[(day + 1) % 7]] }]);
    await night([]);
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report.planned).toEqual({ jobs: 1, freeOnly: true, leftOut: [{ source: "weekly", reason: `not on ${weekdays[day]}` }] });
    const text = renderNightReportText(report);
    expect(text).toMatch(/Planned 1 job, 1 ran, in \d+s\. Only free checks were planned, so a short night is expected\./);
    expect(text).toContain(`Left out of this night's plan: weekly (not on ${weekdays[day]}).`);
  });

  it("does not call a night with model work a short one", async () => {
    await richNight();
    const text = renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE));
    expect(text).toMatch(/Planned \d+ jobs, \d+ ran, in /);
    expect(text).not.toContain("short night");
  });

  it("reports a skipped night with its reason and no snapshot check", async () => {
    await mkdir(join(fx.paths.root, "skip"), { recursive: true });
    await writeFile(fx.paths.skipFile(NIGHT_DATE), stringify({ date: NIGHT_DATE, reason: "travelling", setAt: "2026-10-26T20:00:00Z" }));
    await night([]);
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report).toMatchObject({ skipped: { reason: "travelling" }, changes: null, jobs: [] });
    const text = renderNightReportText(report);
    expect(text).toContain("Reason: travelling");
    expect(text).toContain("Not checked");
  });

  it("lists a job skipped by a rule with the rule and its figures, and a failed job with its detail", async () => {
    await fx.writeStanding([nodeJob("fails", "process.exit(2)")]);
    await night([], { environment: {}, now: () => new Date(`${NIGHT_DATE}T01:00:00`) });
    const text = renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE));
    expect(text).toContain("| [free-fails](jobs/free-fails.json) | free |");
    expect(text).toContain("| failed |");
  });

  it("names a problem file in the report", async () => {
    await mkdir(fx.paths.root, { recursive: true });
    await writeFile(fx.paths.standingFile, stringify({ jobs: [{ id: "x", command: ["true"], cwd: ".", oops: 1 }] }));
    await night([]);
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report.problems.join("\n")).toContain("oops");
    expect(renderNightReportText(report)).toContain("## Problems");
  });

  it("refuses a date with no night, and the latest night ignores a date holding only a dry run", async () => {
    await expect(buildNightReport(fx.paths, "2026-01-01")).rejects.toThrow(NightError);
    await fx.writeStanding([nodeJob("quiet", "0")]);
    await night([]);
    await runNight({ dryRun: true }, fx.context("09:00:00"));
    expect(await latestNightDate(fx.paths)).toBe(NIGHT_DATE);
  });
});

/**
 * The records the night of 2026-10-27 wrote in the operator's workspace: tests and validate, before
 * the full output was kept. The validate tail was cut at 2,000 characters and lost the first violation;
 * free-validate.full.out is validate's whole output for the same project, the same two violations and
 * five exemptions, as the runner now keeps it beside the record.
 */
describe("the findings of the 2026-10-27 night", () => {
  const fixture = join(__dirname, "fixtures", "night");
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "night-findings-"));
    await cp(join(fixture, "2026-10-27"), join(root, "nights", "2026-10-27"), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function keepFullValidateOutput(): Promise<void> {
    const jobs = join(root, "nights", "2026-10-27", "jobs");
    await cp(join(fixture, "free-validate.full.out"), join(jobs, "free-validate.out"));
    const record = JSON.parse(await readFile(join(jobs, "free-validate.json"), "utf-8")) as JobRecord;
    await writeFile(join(jobs, "free-validate.json"), JSON.stringify({ ...record, outputFile: "free-validate.out" }));
  }

  it("shows both validate violations with rule, artifact and identifier, and the tests job's counts", async () => {
    await keepFullValidateOutput();
    const report = await buildNightReport(nightPaths(root), "2026-10-27");
    const text = renderNightReportText(report);

    expect(report.findings.find((job) => job.jobId === "free-validate")?.validate).toEqual({
      count: 2,
      exempted: 5,
      violations: [
        expect.objectContaining({ rule: "plan-spec-ref-missing", artifact: "plans/20260429-scheduler-infrastructure.md" }),
        { rule: "success-criterion-unmet", artifact: "specs/context-governor.md", identifier: "SC-002" },
      ],
      notListed: 0,
    });
    expect(text).toContain("## Findings");
    expect(text).toContain("validate: 2 violations, 5 exempted.");
    expect(text).toContain("- plan-spec-ref-missing: plans/20260429-scheduler-infrastructure.md, scheduler-infrastructure.md");
    expect(text).toContain("- success-criterion-unmet: specs/context-governor.md, SC-002");
    expect(text).toContain("tests: 2430 passed, 0 failed, 2430 total.");
    expect(text.indexOf("## Findings")).toBeGreaterThan(text.indexOf("## Jobs"));
    expect(text.indexOf("## Findings")).toBeLessThan(text.indexOf("## Skips"));
  });

  it("links each job row and each finding to its record by relative path", async () => {
    const text = renderNightReportText(await buildNightReport(nightPaths(root), "2026-10-27"));
    expect(text).toContain("| [free-tests](jobs/free-tests.json) | free |");
    expect(text).toContain("### free-validate ([record](jobs/free-validate.json))");
  });

  it("reads what is left of validate from a cut tail and says the rest was cut", async () => {
    const validate = (await buildNightReport(nightPaths(root), "2026-10-27")).findings.find((job) => job.jobId === "free-validate")?.validate;
    expect(validate).toMatchObject({ count: 2, exempted: 5, notListed: 1, partial: true });
    expect(validate?.violations).toEqual([{ rule: "success-criterion-unmet", artifact: "specs/context-governor.md", identifier: "SC-002" }]);
    const text = renderNightReportText(await buildNightReport(nightPaths(root), "2026-10-27"));
    expect(text).toContain("- 1 more not in the output kept; see the record.");
  });

  it("carries the same findings in report.json", async () => {
    await keepFullValidateOutput();
    await writeNightReport(nightPaths(root), "2026-10-27");
    const json = JSON.parse(await readFile(join(root, "nights", "2026-10-27", "report.json"), "utf-8")) as { findings: { jobId: string }[] };
    expect(json.findings.map((job) => job.jobId)).toEqual(["free-tests", "free-validate"]);
  });
});

describe("findings of one job", () => {
  const record = (extra: Partial<JobRecord>): JobRecord => ({
    jobId: "free-x",
    kind: "free",
    source: "x",
    startedAt: "2026-10-28T00:00:00.000Z",
    endedAt: "2026-10-28T00:01:00.000Z",
    outcome: "completed",
    exitCode: 0,
    ...extra,
  });

  it("lists at most ten violations and counts the rest", () => {
    const violations = Array.from({ length: 13 }, (_, index) => ({ rule: "r", artifact: `a${index}`, identifier: `i${index}`, message: "m" }));
    const output = JSON.stringify({ project: "p", violations, exempted: [], summary: { count: 13, exempted: 0 } });
    const findings = findingsOf(record({}), output);
    expect(findings.validate?.violations).toHaveLength(10);
    expect(findings.validate?.notListed).toBe(3);
  });

  it("reads a heavy-run summary's totals and failing tests over the last shard's", () => {
    const output = [
      "Tests:       1 failed, 3 passed, 4 total",
      "heavy-run summary: test ran, exit 1 in 30s, 2 of 2 shards of 4 workers",
      "  shard 1/2: exit 0, 10s, 6 passed, 0 failed",
      "  shard 2/2: exit 1, 20s, 3 passed, 1 failed",
      "  tests: 9 passed, 1 failed, 10 total",
      "  failing: suite › breaks",
    ].join("\n");
    const findings = findingsOf(record({ exitCode: 1, outcome: "failed" }), output);
    expect(findings.tests).toEqual({ passed: 9, failed: 1, total: 10, failingTests: ["suite › breaks"] });
    expect(findings.errorLines?.at(-1)).toBe("  failing: suite › breaks");
  });

  it("gives the last lines of the error output of a job that failed", () => {
    const stderr = Array.from({ length: 15 }, (_, index) => `line ${index + 1}`).join("\n");
    const findings = findingsOf(record({ exitCode: 2, outcome: "failed" }), `out\n--- stderr ---\n${stderr}`);
    expect(findings.errorLines).toEqual(Array.from({ length: 10 }, (_, index) => `line ${index + 6}`));
  });

  describe("a memory fold", () => {
    it("gives the uses counted and renders them in the morning report", () => {
      const output = JSON.stringify({ workspace: "work", usesCounted: 5, filesTouched: ["a.md", "b.md"], usesDropped: 1, commit: "abc" });
      const findings = findingsOf(record({}), output);
      expect(findings.fold).toEqual({ usesCounted: 5, files: 2, usesDropped: 1 });
      expect(renderFindings([findings])).toContain("memory fold: 5 uses counted into 2 files, 1 dropped for files that no longer exist.");
    });
  });

  describe("a usage report", () => {
    const report = (rows: Record<string, unknown>[], filters: Record<string, unknown> = { since: "2026-11-02T00:55:00.000Z" }) =>
      JSON.stringify({ filters, sections: { cost: { rows } } });
    const rows = [
      { by: "total", key: "filtered", total: 1000, share: 1, windowUnattributedShare: 0.25 },
      { by: "project", project: "alpha", key: "alpha", total: 400, share: 0.4 },
      { by: "project", project: "(unattributed)", key: "(unattributed)", total: 250, share: 0.25 },
      { by: "project", project: "beta", key: "beta", total: 200, share: 0.2 },
      { by: "project", project: "gamma", key: "gamma", total: 100, share: 0.1 },
      { by: "project", project: "delta", key: "delta", total: 50, share: 0.05 },
      { by: "milestone", project: "alpha", key: "m1", total: 400, share: 0.4 },
    ];

    it("gives its total, its share with no project and the top three projects", () => {
      expect(findingsOf(record({}), report(rows)).usage).toEqual({
        since: "2026-11-02T00:55:00.000Z",
        totalTokens: 1000,
        unattributedShare: 0.25,
        topProjects: [
          { project: "alpha", tokens: 400, share: 0.4 },
          { project: "beta", tokens: 200, share: 0.2 },
          { project: "gamma", tokens: 100, share: 0.1 },
        ],
      });
    });

    it("renders them in the morning report", () => {
      const lines = renderFindings([findingsOf(record({}), report(rows))]);
      expect(lines).toContain("usage: 1,000 tokens since 2026-11-02, 25.0% with no project.");
      expect(lines).toContain("- alpha: 400 (40.0%)");
      expect(lines).not.toContain("Its output was not read: see the record for it.");
    });

    it("does not read a test command it lists as a test run", () => {
      const findings = findingsOf(record({}), JSON.stringify({ filters: {}, note: "Tests:       1 failed, 3 passed, 4 total", sections: { cost: { rows } } }));
      expect(findings.tests).toBeUndefined();
      expect(findings.usage?.since).toBeUndefined();
    });

    it("stays unread as text, or without a cost section", () => {
      expect(findingsOf(record({}), "usage report (since=2026-11-02), limit 10").unparsed).toBe(true);
      expect(findingsOf(record({}), JSON.stringify({ sections: { hotspots: { rows: [] } } })).unparsed).toBe(true);
    });
  });

  it("says so when it cannot read a job's output", () => {
    const findings = findingsOf(record({}), "Report written.");
    expect(findings).toEqual({ jobId: "free-x", record: "jobs/free-x.json", unparsed: true });
  });
});

describe("the runner", () => {
  it("keeps a free job's whole output beside its record when it is longer than the tail", async () => {
    await fx.writeStanding([nodeJob("long", "console.log(JSON.stringify({ violations: [], summary: { count: 0, exempted: 0 }, pad: 'x'.repeat(5000) }))"), nodeJob("short", "console.log('ok')")]);
    await runNight({}, fx.context("01:00:00"));
    const jobs = fx.paths.jobsDir(NIGHT_DATE);
    const long = JSON.parse(await readFile(join(jobs, "free-long.json"), "utf-8")) as JobRecord;
    const short = JSON.parse(await readFile(join(jobs, "free-short.json"), "utf-8")) as JobRecord;
    expect(long.outputFile).toBe("free-long.out");
    expect((await readFile(join(jobs, "free-long.out"), "utf-8")).length).toBeGreaterThan(5000);
    expect(short.outputFile).toBeUndefined();
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report.findings.find((job) => job.jobId === "free-long")?.validate).toMatchObject({ count: 0 });
  });
});

describe("the round's page in the morning report", () => {
  it("is linked from the job row of a night that ran a round, with the serve command named", async () => {
    const { done } = await richNight();
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    const round = report.jobs.find((job) => job.jobId === done);
    expect(round?.roundPage).toBe(`http://localhost:7317/benchmarks/${round?.roundId}`);
    const text = renderNightReportText(report);
    expect(text).toContain(`| [${done}](jobs/${done}.json) ([round page](http://localhost:7317/benchmarks/${round?.roundId})) | benchmark |`);
    expect(text).toContain("node mcp-server/dist/cli.js serve '{}'");
    expect(report.jobs.filter((job) => job.roundPage !== undefined).map((job) => job.jobId)).toEqual([done]);
  });

  it("is absent from a night without a round", async () => {
    await fx.writeStanding([nodeJob("quiet", "0")]);
    await runNight({}, fx.context("01:00:00"));
    const report = await buildNightReport(fx.paths, NIGHT_DATE);
    expect(report.jobs.some((job) => job.roundPage !== undefined)).toBe(false);
    const text = renderNightReportText(report);
    expect(text).not.toContain("round page");
    expect(text).not.toContain("serve '{}'");
  });
});
