import { mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BASELINES_HOME,
  baselinesHome,
  diffRuns,
  isLive,
  listBaselines,
  liveBaselines,
  readBaseline,
  recordBaseline,
  supersede,
  writeBaseline,
  type BaselineRecord,
} from "../evals/baseline";
import { runEvals, type RunRecord, type Surface, type SurfaceRegistry } from "../evals/run";
import type { EvalRow } from "../evals/rows";

/**
 * Three rows spanning all three property kinds, so a cohort can move while the aggregate moves the
 * other way — the shape the whole delta report exists to make visible.
 */
const ROWS: EvalRow[] = [
  {
    id: "a-facts",
    surface: "stub",
    description: "Two facts that must both appear.",
    input: { question: "a" },
    properties: [
      { kind: "contains", text: "alpha" },
      { kind: "contains", text: "beta" },
    ],
  },
  {
    id: "b-ordering",
    surface: "stub",
    description: "A fact and the ordering it participates in.",
    input: { question: "b" },
    properties: [
      { kind: "contains", text: "gamma" },
      { kind: "order", first: "alpha", then: "beta" },
    ],
  },
  {
    id: "c-refusal",
    surface: "stub",
    description: "A fact and a refusal.",
    input: { question: "c" },
    properties: [
      { kind: "contains", text: "delta" },
      { kind: "refusal", signal: "no facts for" },
    ],
  },
];

/** What the surface answered on the day the baseline was taken: 4 of 6 properties pass. */
const BEFORE: Record<string, string> = {
  a: "alpha",
  b: "gamma alpha beta",
  c: "no facts for c",
};

/** The candidate: two facts recovered, the ordering inverted. 5 of 6 pass — the average improves. */
const AFTER: Record<string, string> = {
  a: "alpha beta",
  b: "gamma beta alpha",
  c: "delta no facts for",
};

function surfaces(answers: Record<string, string>): SurfaceRegistry {
  const surface: Surface = {
    name: "stub",
    version: "1.0.0",
    async run(input) {
      return answers[String(input.question)] ?? "";
    },
  };
  return new Map([["stub", surface]]);
}

function run(answers: Record<string, string>, date: string): Promise<RunRecord> {
  return runEvals(ROWS, surfaces(answers), { date });
}

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "eval-baseline-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("recording a baseline", () => {
  it("persists the run under its id and reads back exactly what was measured", async () => {
    const record = await run(BEFORE, "2026-08-18");
    const { baseline, path } = await recordBaseline(home, record);

    expect(baseline.id).toBe("2026-08-18");
    expect(baseline.status).toBe("recorded");
    expect(baseline.outcome).toBeUndefined();
    expect(isLive(baseline)).toBe(true);
    expect(JSON.parse(await readFile(path, "utf-8")).run).toEqual(record);
  });

  it("refuses to overwrite an id, which is what its immutability is made of", async () => {
    const record = await run(BEFORE, "2026-08-18");
    await recordBaseline(home, record);
    await expect(writeBaseline(home, { id: "2026-08-18", date: "x", status: "recorded", run: record })).rejects.toThrow(
      /never overwritten/,
    );
  });

  it("refuses a second baseline while one stands, naming what to do instead", async () => {
    await recordBaseline(home, await run(BEFORE, "2026-08-18"));
    await expect(recordBaseline(home, await run(AFTER, "2026-08-19"), { id: "2026-08-19" })).rejects.toThrow(
      /still stands; record this one with supersedes and a reason/,
    );
  });

  it("refuses a supersession with no reason", async () => {
    await recordBaseline(home, await run(BEFORE, "2026-08-18"));
    await expect(
      recordBaseline(home, await run(AFTER, "2026-08-19"), { id: "2026-08-19", supersedes: "2026-08-18" }),
    ).rejects.toThrow(/needs a reason/);
  });

  it("refuses to supersede a baseline that is not standing", async () => {
    await recordBaseline(home, await run(BEFORE, "2026-08-18"));
    await expect(
      recordBaseline(home, await run(AFTER, "2026-08-19"), {
        id: "2026-08-19",
        supersedes: "2026-01-01",
        reason: "ranking revision shipped",
      }),
    ).rejects.toThrow(/is not a standing baseline/);
  });
});

describe("supersession follows the ledger's vocabulary", () => {
  it("annotates the replaced baseline with outcome, by, on and why — and deletes nothing", async () => {
    const first = await run(BEFORE, "2026-08-18");
    await recordBaseline(home, first);
    const result = await recordBaseline(home, await run(AFTER, "2026-08-19"), {
      id: "2026-08-19",
      supersedes: "2026-08-18",
      reason: "the ranking revision shipped; this measures the revised ranker",
    });

    expect(result.superseded).toMatchObject({
      id: "2026-08-18",
      outcome: "superseded",
      supersededBy: "2026-08-19",
      supersededOn: "2026-08-19",
      supersededReason: "the ranking revision shipped; this measures the revised ranker",
    });

    const replaced = await readBaseline(home, "2026-08-18");
    expect(replaced.run).toEqual(first);
    expect(isLive(replaced)).toBe(false);
    expect((await listBaselines(home)).map((record) => record.id)).toEqual(["2026-08-18", "2026-08-19"]);
    expect((await liveBaselines(home)).map((record) => record.id)).toEqual(["2026-08-19"]);
  });

  it("refuses a bare supersession and a second one", async () => {
    const record: BaselineRecord = {
      id: "2026-08-18",
      date: "2026-08-18",
      status: "recorded",
      run: await run(BEFORE, "2026-08-18"),
    };
    expect(() => supersede(record, { by: "x", date: "2026-08-19", reason: "  " })).toThrow(/needs a reason/);

    const once = supersede(record, { by: "x", date: "2026-08-19", reason: "measured again" });
    expect(() => supersede(once, { by: "y", date: "2026-08-20", reason: "again" })).toThrow(
      /already superseded by "x"/,
    );
  });

  it("treats an absent home as an empty history rather than an error", async () => {
    expect(await listBaselines(join(home, "never-recorded"))).toEqual([]);
  });
});

describe("the delta", () => {
  let baseline: BaselineRecord;

  beforeEach(async () => {
    baseline = (await recordBaseline(home, await run(BEFORE, "2026-08-18"))).baseline;
  });

  it("reproduces exactly when the candidate is re-run", async () => {
    const first = diffRuns(baseline, await run(AFTER, "2026-08-19"));
    const second = diffRuns(baseline, await run(AFTER, "2026-08-19"));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("surfaces a single-evaluator regression while the aggregate improves", async () => {
    const report = diffRuns(baseline, await run(AFTER, "2026-08-19"));

    // The average went up.
    expect(report.aggregate.baselinePassRate).toBe(66.7);
    expect(report.aggregate.candidatePassRate).toBe(83.3);
    expect(report.aggregate.delta).toBeGreaterThan(0);

    // And one evaluator went to zero, visibly.
    expect(report.regressions).toEqual([
      expect.objectContaining({
        rowId: "b-ordering",
        evaluator: "order:alpha > beta",
        kind: "order",
        was: "pass",
        now: "fail",
      }),
    ]);
    expect(report.regressions[0].detail).toContain('"beta" precedes "alpha"');

    const order = report.byEvaluator.find((cohort) => cohort.kind === "order")!;
    expect(order).toEqual({
      kind: "order",
      baseline: { passed: 1, total: 1 },
      candidate: { passed: 0, total: 1 },
      delta: -100,
    });
  });

  it("puts the regressions before the aggregate in the report itself", async () => {
    const report = diffRuns(baseline, await run(AFTER, "2026-08-19"));
    const keys = Object.keys(report);
    expect(keys.indexOf("regressions")).toBeLessThan(keys.indexOf("byEvaluator"));
    expect(keys.indexOf("byEvaluator")).toBeLessThan(keys.indexOf("aggregate"));
  });

  it("counts improvements and unchanged verdicts alongside the regressions", async () => {
    const report = diffRuns(baseline, await run(AFTER, "2026-08-19"));
    expect(report.improvements.map((move) => move.evaluator)).toEqual(["contains:delta", "contains:beta"].sort());
    expect(report.unchanged).toBe(3);
  });

  it("reports an evaluator that stopped being measured rather than folding it into the rate", async () => {
    const shortened = await runEvals(ROWS.slice(0, 2), surfaces(AFTER), { date: "2026-08-19" });
    const report = diffRuns(baseline, shortened);

    expect(report.removed).toEqual([
      { rowId: "c-refusal", evaluator: "contains:delta" },
      { rowId: "c-refusal", evaluator: "refusal:no facts for" },
    ]);
    expect(report.added).toEqual([]);
  });

  it("reports an evaluator the baseline never had as added", async () => {
    const grown = await runEvals(
      [...ROWS, { ...ROWS[0], id: "d-new" }],
      surfaces({ ...AFTER, a: "alpha beta" }),
      { date: "2026-08-19" },
    );
    const report = diffRuns(baseline, grown);
    expect(report.added).toEqual([
      { rowId: "d-new", evaluator: "contains:alpha" },
      { rowId: "d-new", evaluator: "contains:beta" },
    ]);
  });

  it("carries both runs' costs with the basis stated", async () => {
    const report = diffRuns(baseline, await run(AFTER, "2026-08-19"));
    expect(report.cost.baseline.outputBytes).toBeGreaterThan(0);
    expect(report.cost.candidate.outputBytes).toBeGreaterThan(report.cost.baseline.outputBytes);
    expect(report.cost.basis).toContain("not tokenised");
  });
});

describe("the commands", () => {
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("are dispatched, documented in the help, and parity holds", () => {
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map(
      (match) => match[1],
    );
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    for (const command of ["eval-baseline", "eval-delta"]) {
      expect(dispatched).toContain(command);
      expect(documented).toContain(command);
    }
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("records baselines under the repo-owned home, beside the rest of the regression history", () => {
    expect(BASELINES_HOME).toBe("assistant/evals/baselines");
    expect(baselinesHome("/repo")).toBe("/repo/assistant/evals/baselines");
  });

  it("differences without recording, so looking and replacing stay separate decisions", () => {
    const handler = source.slice(
      source.indexOf("async function cmdEvalDelta"),
      source.indexOf("async function cmdEvalMine"),
    );
    expect(handler).toContain("diffRuns");
    expect(handler).not.toContain("recordBaseline");
  });
});
