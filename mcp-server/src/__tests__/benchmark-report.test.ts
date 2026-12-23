import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePillarConfiguration } from "../benchmark/pillar-round";
import type { PillarId } from "../benchmark/pillars";
import type { RunRecord } from "../benchmark/records";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { buildRoundReport, renderRoundReportText, summarizeRounds } from "../benchmark/report";
import type { Configuration } from "../benchmark/schema";
import { resolveBenchmarkRoundBudget } from "../workspaces/part-settings";
import { FULL, baseFigures, writeSpec, type Spec } from "./helpers/benchmark-records";

const off = (pillar: PillarId): Configuration => generatePillarConfiguration(FULL, pillar);

let benchmarksDir: string;

beforeEach(async () => {
  benchmarksDir = await mkdtemp(join(tmpdir(), "benchmark-report-"));
});
afterEach(async () => {
  await rm(benchmarksDir, { recursive: true, force: true });
});

const write = (spec: Spec): Promise<void> => writeSpec(benchmarksDir, spec);

/** Per configuration, a pass flag per [task, repeat]: t1 r1, t1 r2, t1 r3, t2 r1, t2 r2, t2 r3. */
async function writeConfiguration(roundId: string, configuration: Configuration, passes: boolean[], tokens = 100): Promise<void> {
  for (const [index, pass] of passes.entries()) {
    await write({ roundId, configuration, task: index < 3 ? "t1" : "t2", repeat: (index % 3) + 1, pass, tokens });
  }
}

const ROUND = "round-20261002T090000-bbbbbb";
const EARLIER = "round-20261001T090000-aaaaaa";

async function writeRound(): Promise<void> {
  // full: repeat rates 100%, 50%, 100%
  await writeConfiguration(ROUND, FULL, [true, true, true, true, false, true], 100);
  // off-memory: 50%, 0%, 50%: overlaps full's [50%, 100%] at 50%
  await writeConfiguration(ROUND, off("memory"), [true, false, true, false, false, false], 200);
  // off-playbooks: 0% each repeat: clear of full's range
  await writeConfiguration(ROUND, off("playbooks"), [false, false, false, false, false, false], 300);
}

describe("the round report", () => {
  it("gives each configuration's rate, medians and error ratio", async () => {
    await writeRound();
    const report = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: null });
    const full = report.configurations.find((entry) => entry.configuration === "full");
    expect(full).toEqual({
      configuration: "full",
      runs: 6,
      successes: 5,
      successRate: 5 / 6,
      medianTokensPerSuccess: 100,
      medianWallMs: 10000,
      medianTurns: 4,
      medianErrorRatio: 0.2,
      otherOutcomes: {},
    });
    expect(report.configurations.find((entry) => entry.configuration === "off-playbooks")?.medianTokensPerSuccess).toBeNull();
    expect(report.tasks).toEqual(["t1", "t2"]);
    expect(report.repeats).toBe(3);
  });

  it("counts outcomes other than graded and treats them as not a pass", async () => {
    await writeConfiguration(ROUND, FULL, [true, true, true, true, true, true]);
    await write({ roundId: ROUND, configuration: off("memory"), task: "t1", repeat: 1, pass: false, extra: { outcome: "timed-out", grade: undefined } });
    const report = await buildRoundReport({}, { benchmarksDir, budgetTokens: null });
    const memory = report.configurations.find((entry) => entry.configuration === "off-memory");
    expect(memory).toMatchObject({ runs: 1, successRate: 0, otherOutcomes: { "timed-out": 1 } });
  });

  it("computes each pillar's delta per repeat as min, median and max, and marks overlapping ranges not separable", async () => {
    await writeRound();
    const report = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: null });

    const memory = report.pillars.find((entry) => entry.pillar === "memory")!;
    expect(memory.successRate.pairs).toEqual([
      { repeat: 1, full: 1, off: 0.5, delta: -0.5 },
      { repeat: 2, full: 0.5, off: 0, delta: -0.5 },
      { repeat: 3, full: 1, off: 0.5, delta: -0.5 },
    ]);
    expect(memory.successRate.delta).toEqual({ min: -0.5, median: -0.5, max: -0.5 });
    expect(memory.successRate.fullRange).toEqual({ min: 0.5, max: 1 });
    expect(memory.successRate.offRange).toEqual({ min: 0, max: 0.5 });
    expect(memory.successRate.notSeparable).toBe(true);
    expect(memory.tokensPerSuccess.delta).toEqual({ min: 100, median: 100, max: 100 });
    expect(memory.tokensPerSuccess.notSeparable).toBe(false);
    expect(memory).toMatchObject({ fromRound: ROUND, reused: false });

    const playbooks = report.pillars.find((entry) => entry.pillar === "playbooks")!;
    expect(playbooks.successRate.notSeparable).toBe(false);
    expect(playbooks.successRate.delta).toEqual({ min: -1, median: -1, max: -0.5 });
    expect(playbooks.tokensPerSuccess.delta).toBeNull();
  });

  it("takes a reused pillar's delta from its own round and names that round", async () => {
    await writeConfiguration(EARLIER, FULL, [true, true, true, false, false, false]);
    await writeConfiguration(EARLIER, off("graph-recall"), [true, false, true, false, false, false]);
    await writeConfiguration(ROUND, FULL, [true, true, true, true, true, true]);
    await writeConfiguration(ROUND, off("memory"), [true, true, true, true, true, true]);
    await mkdir(join(benchmarksDir, "plans"), { recursive: true });
    await writeFile(
      join(benchmarksDir, "plans", `${ROUND}.json`),
      JSON.stringify({ pillars: [{ pillar: "graph-recall", status: "reused", reusedFrom: { roundId: EARLIER } }, { pillar: "memory", status: "run" }] }),
    );

    const report = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: null });
    const reused = report.pillars.find((entry) => entry.pillar === "graph-recall")!;
    expect(reused).toMatchObject({ fromRound: EARLIER, reused: true });
    expect(reused.successRate.pairs[0]).toEqual({ repeat: 1, full: 0.5, off: 0.5, delta: 0 });
    expect(report.pillars.find((entry) => entry.pillar === "memory")).toMatchObject({ fromRound: ROUND, reused: false });
    expect(renderRoundReportText(report)).toContain(`graph-recall (reused from ${EARLIER})`);
  });

  it("lists the runs whose answer claimed success on a fail", async () => {
    await write({
      roundId: ROUND,
      configuration: FULL,
      task: "t1",
      repeat: 1,
      pass: false,
      extra: { figures: { ...(await baseFigures()), claimedSuccessOnFail: { basis: "measured", value: true } } },
    });
    const report = await buildRoundReport({}, { benchmarksDir, budgetTokens: null });
    expect(report.claimedSuccessOnFail).toEqual([{ runId: "t1--full--r1", task: "t1", configuration: "full", repeat: 1 }]);
    expect(renderRoundReportText(report)).toContain("t1--full--r1");
  });

  it("shows the round's tokens against a budget, over it, and with no budget set", async () => {
    await writeRound();
    const total = 6 * 100 + 6 * 200 + 6 * 300;
    const none = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: null });
    expect(none.budget).toEqual({ tokens: total, budget: null, line: "Round tokens: 3,600 (no budget set)" });
    const within = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: 10000 });
    expect(within.budget.line).toBe("Round tokens: 3,600 of a 10,000 budget (36% of it)");
    const over = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: 3000 });
    expect(over.budget.line).toBe("Round tokens: 3,600 of a 3,000 budget (over by 600)");
  });

  it("carries the same figures in the text and the JSON", async () => {
    await writeRound();
    const report = await buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: 10000 });
    const text = renderRoundReportText(report);
    for (const configuration of report.configurations) {
      expect(text).toContain(`${configuration.configuration}: ${configuration.runs} runs, success ${Math.round((configuration.successRate ?? 0) * 100)}%`);
    }
    expect(text).toContain("memory");
    expect(text).toContain("NOT SEPARABLE");
    expect(text).toContain(report.budget.line);
    expect(text).toContain("(notional)");
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it("defaults to the latest round, and an unknown round is an error", async () => {
    await writeConfiguration(EARLIER, FULL, [true, true, true, true, true, true]);
    await writeConfiguration(ROUND, FULL, [true, true, true, true, true, true]);
    expect((await buildRoundReport({}, { benchmarksDir, budgetTokens: null })).round).toBe(ROUND);
    await expect(buildRoundReport({ round: "round-nope" }, { benchmarksDir, budgetTokens: null })).rejects.toThrow(/Unknown round/);
  });

  it("reads a record from before the tool-call total as an unmeasured error ratio", async () => {
    const { toolCalls: _omitted, ...older } = await baseFigures();
    await write({ roundId: ROUND, configuration: FULL, task: "t1", repeat: 1, pass: true, extra: { figures: older as RunRecord["figures"] } });
    const report = await buildRoundReport({}, { benchmarksDir, budgetTokens: null });
    expect(report.configurations[0].medianErrorRatio).toBeNull();
  });
});

describe("the budget setting", () => {
  it("prefers the environment, then the file, and skips an unusable value", () => {
    expect(resolveBenchmarkRoundBudget(5000, "9000")).toBe(9000);
    expect(resolveBenchmarkRoundBudget(5000, undefined)).toBe(5000);
    expect(resolveBenchmarkRoundBudget(5000, "lots")).toBe(5000);
    expect(resolveBenchmarkRoundBudget(-1, "0")).toBeNull();
    expect(resolveBenchmarkRoundBudget(undefined, undefined)).toBeNull();
  });
});

describe("the places of an install", () => {
  it("reports records of the old folder and of assistant/benchmarks together, and finds a plan in a workspace", async () => {
    const root = benchmarksDir;
    const folder = (name: string) => {
      const dir = join(root, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
    };
    const places = benchmarkPlaces({ mode: "instance", rootDir: root, default: "main", workspaces: [folder("main")] }, root);
    await writeSpec(join(root, "domains", "it", "benchmarks"), { roundId: EARLIER, configuration: FULL, task: "t1", repeat: 1, pass: true, tokens: 100 });
    await writeSpec(join(root, "assistant", "benchmarks"), { roundId: ROUND, configuration: FULL, task: "t1", repeat: 1, pass: false, tokens: 100 });
    await mkdir(join(root, "workspaces", "main", "benchmarks", "plans"), { recursive: true });
    await writeFile(join(root, "workspaces", "main", "benchmarks", "plans", "round-20261003T090000-cccccc.json"), JSON.stringify({ createdAt: "2026-10-03T09:00:00.000Z" }));
    expect((await summarizeRounds(places)).map((summary) => [summary.round, summary.runs])).toEqual([
      ["round-20261003T090000-cccccc", 0],
      [ROUND, 1],
      [EARLIER, 1],
    ]);
    const report = await buildRoundReport({ round: EARLIER }, { benchmarksDir: places, budgetTokens: null });
    expect(report.configurations[0].runs).toBe(1);
  });
});
