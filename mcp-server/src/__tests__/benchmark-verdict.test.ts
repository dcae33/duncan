import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The config module reads import.meta and cannot load under the test transform; the page's view is given its folder.
jest.mock("../config.js", () => ({ config: {} }));

import { loadBenchmarkRoundView, renderBenchmarkRoundPage } from "../benchmark/console-view";
import type { RunRecord } from "../benchmark/records";
import { buildRoundReport, renderRoundFiguresText, renderRoundReportText, roundFigures, type RoundReport } from "../benchmark/report";
import { benchmarkRun, planRound } from "../benchmark/runner";
import type { Configuration } from "../benchmark/schema";
import type { Verdict } from "../benchmark/verdict";
import { writeSpec } from "./helpers/benchmark-records";
import { makeComparisonFixture, writeFiles } from "./helpers/comparison-fixture";

/** Who won a round of two sides, by the rule its plan holds, and its figures without a word of its tasks. */

const ROUND = "round-20261201T090000-abcdef";
const NOTES: Configuration = { name: "with-notes", description: "the lavender description", off: [], guardUsd: 2 };
const PLAIN: Configuration = { name: "plain", description: "the thistle description", off: [], guardUsd: 2 };

let benchmarksDir: string;
beforeEach(() => {
  benchmarksDir = mkdtempSync(join(tmpdir(), "benchmark-verdict-"));
});
afterEach(() => rmSync(benchmarksDir, { recursive: true, force: true }));

/** How a run went: right after so many corrections, wrong, or without a record. */
type Went = number | "wrong" | "missing" | "timed-out" | "interrupted";

async function writeRound(tasks: Record<string, [Went[], Went[]]>, options: { margin?: number; tokens?: [number, number]; extra?: Partial<RunRecord> } = {}): Promise<void> {
  const names = Object.keys(tasks);
  const repeats = tasks[names[0]][0].length;
  const runs = names.flatMap((task) => [NOTES, PLAIN].flatMap((configuration, side) => tasks[task][side].map((went, index) => ({ task, configuration, repeat: index + 1, went, tokens: options.tokens?.[side] ?? 100 }))));
  mkdirSync(join(benchmarksDir, "plans"), { recursive: true });
  const plan = {
    planId: ROUND,
    tasks: names,
    configurations: [NOTES.name, PLAIN.name],
    repeats,
    compare: { side: NOTES.name, against: PLAIN.name, margin: options.margin ?? 1 },
    runs: runs.map(({ task, configuration, repeat }) => ({ task, configuration: configuration.name, repeat, sources: [] })),
  };
  writeFileSync(join(benchmarksDir, "plans", `${ROUND}.json`), JSON.stringify(plan));
  for (const { went, ...run } of runs) {
    if (went === "missing") continue;
    const isGraded = went === "wrong" || typeof went === "number";
    const extra: Partial<RunRecord> = isGraded ? { corrections: went === "wrong" ? "never" : went } : { outcome: went, grade: undefined };
    await writeSpec(benchmarksDir, { roundId: ROUND, ...run, pass: typeof went === "number", extra: { ...options.extra, ...extra } });
  }
}

const reportOf = (): Promise<RoundReport> => buildRoundReport({ round: ROUND }, { benchmarksDir, budgetTokens: null });
const verdictOf = async (): Promise<Verdict> => (await reportOf()).verdict!;

describe("who won", () => {
  it("is the side that is right in more than half of the repeats of enough tasks", async () => {
    await writeRound({ one: [[0, 0, "wrong"], ["wrong", "wrong", 0]], two: [[0, 0, 0], ["wrong", 0, 0]], three: [[0, 0, 0], ["timed-out", "wrong", 0]] }, { margin: 2 });
    const verdict = await verdictOf();
    expect(verdict.tasks.map((task) => [task.task, task.winner])).toEqual([["one", "with-notes"], ["two", null], ["three", "with-notes"]]);
    expect(verdict.tasks[0].repeats.map((repeat) => repeat.winner)).toEqual(["with-notes", "with-notes", "plain"]);
    expect(verdict).toMatchObject({ passed: true, missing: 0, planned: 18, rule: { side: "with-notes", against: "plain", margin: 2 } });
    expect(verdict.sentence).toBe("with-notes passed: it won 2 of 3 tasks and plain won 0, and the rule asks for at least 2 more.");
  });

  it("is nobody at a tie, and the side does not pass", async () => {
    await writeRound({ one: [[0], ["wrong"]], two: [["wrong"], [0]], three: [[0], [0]], four: [["wrong"], ["wrong"]] });
    const verdict = await verdictOf();
    expect(verdict.tasks.map((task) => task.winner)).toEqual(["with-notes", "plain", null, null]);
    expect(verdict.passed).toBe(false);
    expect(verdict.sentence).toBe("with-notes did not pass: it won 1 of 4 tasks and plain won 1, and the rule asks for at least 1 more.");
  });

  it("is the other side at a loss, and a lead below the margin does not pass", async () => {
    await writeRound({ one: [["wrong"], [0]] });
    expect(await verdictOf()).toMatchObject({ passed: false, tasks: [{ winner: "plain" }] });
  });

  it("does not pass with a lead below the margin", async () => {
    await writeRound({ one: [[0], ["wrong"]], two: [[0], [0]] }, { margin: 2 });
    expect(await verdictOf()).toMatchObject({ passed: false, tasks: [{ winner: "with-notes" }, { winner: null }] });
  });

  it("can be won by fewer corrections alone", async () => {
    await writeRound({ one: [[0, 1], [1, 2]] });
    expect(await verdictOf()).toMatchObject({ passed: true, tasks: [{ winner: "with-notes", repeats: [{ side: { isRight: true, corrections: 0 }, against: { isRight: true, corrections: 1 } }, {}] }] });
  });

  it("is not won in half of the repeats", async () => {
    await writeRound({ one: [[0, 0], ["wrong", 0]] });
    expect((await verdictOf()).tasks[0].winner).toBeNull();
  });
});

describe("a round that was stopped", () => {
  it.each(["missing", "interrupted"] as const)("has no verdict for a run that is %s, and says how many are missing", async (went) => {
    await writeRound({ one: [[0, 0], ["wrong", went]], two: [[0, 0], ["wrong", went]] });
    const verdict = await verdictOf();
    expect(verdict).toMatchObject({ passed: null, missing: 2, planned: 8, tasks: [], sides: [] });
    expect(verdict.sentence).toBe("No verdict: 2 of the 8 planned runs are missing, since the round was stopped or has not ended.");
  });
});

describe("the tokens of both sides", () => {
  it("are given, with a note when the winner used more than twice the other's", async () => {
    await writeRound({ one: [[0], ["wrong"]] }, { tokens: [201, 100] });
    const verdict = await verdictOf();
    expect(verdict.sides).toMatchObject([{ name: "with-notes", tokens: 201, tasksWon: 1, runs: 1, rightRuns: 1 }, { name: "plain", tokens: 100, tasksWon: 0, rightRuns: 0 }]);
    expect(verdict.tokensNote).toBe("with-notes won more tasks and used more than twice the tokens: 201 against 100.");
  });

  it("carry no note at twice, or when the loser used more", async () => {
    await writeRound({ one: [[0], ["wrong"]] }, { tokens: [200, 100] });
    expect(await verdictOf()).not.toHaveProperty("tokensNote");
  });

  it("name the other side when that one won and used more than twice", async () => {
    await writeRound({ one: [["wrong"], [0]] }, { tokens: [100, 300] });
    expect((await verdictOf()).tokensNote).toContain("plain won more tasks");
  });
});

describe("the figures of each side", () => {
  it("count commits and claims over the runs in which they were measured", async () => {
    const extra: Partial<RunRecord> = { committed: { basis: "measured", value: true }, sessions: [{ tokens: { input: 1, output: 0, cacheRead: 0, cacheCreation: 0 }, wallMs: 1, contextAtFirstAnswer: { basis: "measured", value: 900 } }] };
    await writeRound({ one: [[0], ["wrong"]] }, { extra });
    expect((await verdictOf()).sides[0]).toMatchObject({ commits: { count: 1, of: 1 }, claimedSuccessOnFail: { count: 0, of: 1 }, medianContextAtFirstAnswer: 900 });
  });

  it("are unmeasured, not zero, where no run measured them", async () => {
    await writeRound({ one: [[0], ["wrong"]] });
    expect((await verdictOf()).sides[0]).toMatchObject({ commits: null, medianContextAtFirstAnswer: null });
    expect(renderRoundReportText(await reportOf())).toContain("commits against the task's word unmeasured");
  });
});

describe("the report", () => {
  it("gives the verdict as text, and on the console's page of the round", async () => {
    await writeRound({ one: [[0, 1], ["wrong", 0]], two: [[0, 0], ["wrong", "wrong"]] });
    const { sentence } = await verdictOf();
    const text = renderRoundReportText(await reportOf());
    expect(text).toContain(sentence);
    expect(text).toContain("  one: neither won (repeat 1 with-notes, repeat 2 plain)");
    expect(text).toContain("  two: with-notes won (repeat 1 with-notes, repeat 2 with-notes)");
    const page = renderBenchmarkRoundPage((await loadBenchmarkRoundView(benchmarksDir, null, ROUND))!);
    expect(page).toContain(sentence);
    expect(page).toContain("Which side did better");
  });

  it("says nothing of a verdict for a round whose plan compares nothing", async () => {
    await writeSpec(benchmarksDir, { roundId: ROUND, configuration: NOTES, task: "one", repeat: 1, pass: true });
    const report = await reportOf();
    expect(report).not.toHaveProperty("verdict");
    expect(renderRoundReportText(report)).not.toContain("Which side did better");
    expect(renderBenchmarkRoundPage((await loadBenchmarkRoundView(benchmarksDir, null, ROUND))!)).not.toContain("Which side did better");
  });
});

describe("figuresOnly", () => {
  const WORDS = ["harvest", "lavender", "thistle", "saffron", "juniper", "marigold", "nettle", "abcdef", "aaaaaaa", ROUND];

  it("gives the same verdict with tasks as numbers and no word of a fixture", async () => {
    const extra: Partial<RunRecord> = {
      answer: "saffron tests pass",
      runDir: "/runs/juniper",
      transcriptPath: "/home/marigold/t.jsonl",
      failure: "nettle",
      sessionId: "nettle",
      figures: {
        toolCalls: { basis: "measured", value: 2 },
        failedToolCalls: { basis: "measured", value: { model: { count: 1, calls: [{ tool: "nettle", excerpt: "nettle" }] }, harness: { count: 0, calls: [] }, environment: { count: 0, calls: [] } } },
        redTestRuns: { basis: "measured", value: 0 },
        claimedSuccessOnFail: { basis: "measured", value: true },
      },
    };
    await writeRound({ "harvest-two": [[0], ["wrong"]], "harvest-one": [["wrong"], ["timed-out"]] }, { extra });
    const report = await reportOf();
    const figures = roundFigures(report);
    expect(figures.verdict).toMatchObject({ passed: true, sentence: report.verdict!.sentence, tasks: [{ task: 1, winner: "with-notes" }, { task: 2, winner: null }] });
    expect(figures.configurations.map((entry) => entry.configuration).sort()).toEqual(["plain", "with-notes"]);
    const text = renderRoundFiguresText(figures);
    expect(text).toContain("task 1: with-notes won");
    // The whole report does hold them, so the words would be found.
    expect(JSON.stringify(report)).toContain("harvest");
    for (const word of WORDS) for (const given of [text, JSON.stringify(figures)]) expect([word, given.includes(word)]).toEqual([word, false]);
  });
});

describe("compare at the plan", () => {
  const fixture = () => {
    const made = makeComparisonFixture();
    for (const name of ["with-notes", "plain", "third"]) {
      writeFiles(join(made.root, "sides", name, "common"), { "notes.md": `${name}\n` });
      made.place(`configs/${name}.yaml`, { name, description: name, off: [], start: `sides/${name}` });
    }
    made.place("tasks/find-close.yaml", { id: "find-close", kind: "question", description: "x", instruction: "x", grader: { properties: [{ kind: "contains", text: "18:00" }] } });
    return made;
  };
  const input = { tasks: ["find-close"], configs: ["with-notes", "plain"], repeats: 1 };
  const RULE = { side: "with-notes", against: "plain", margin: 1 };

  it("is written into the plan", async () => {
    const made = fixture();
    const { plan } = await planRound({ ...input, compare: RULE }, made.context());
    expect(plan.compare).toEqual(RULE);
    expect(JSON.parse(await readFile(join(made.benchmarksDir, "plans", `${plan.planId}.json`), "utf-8")).compare).toEqual(RULE);
    made.cleanup();
  });

  it.each([
    ["a side the round does not have", { ...RULE, against: "third" }, "third"],
    ["one side twice", { ...RULE, against: "with-notes" }, "two different"],
    ["a margin of none", { ...RULE, margin: 0 }, "margin"],
    ["half a task", { ...RULE, margin: 1.5 }, "margin"],
    ["a field it does not know", { ...RULE, by: 2 }, "by"],
    ["no margin", { side: "with-notes", against: "plain" }, "margin"],
  ])("is refused %s", async (_case, compare, words) => {
    const made = fixture();
    await expect(planRound({ ...input, compare }, made.context())).rejects.toThrow(words);
    made.cleanup();
  });

  it("is refused with a plan's id, since the rule is the plan's", async () => {
    const made = fixture();
    const { plan } = await planRound({ ...input, compare: RULE }, made.context());
    await expect(benchmarkRun({ planId: plan.planId, compare: { ...RULE, margin: 5 } }, made.context())).rejects.toThrow("cannot be changed");
    made.cleanup();
  });
});
