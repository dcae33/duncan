import { join } from "node:path";
import { deriveFigures, type FailedToolCalls, type Figures } from "../benchmark/figures";
import { gradeQuestion, type QuestionTask } from "../benchmark/grade";
import { readClaudeSession } from "../metrics/hosts/claude-transcripts";

const FIXTURES = join(__dirname, "fixtures", "benchmark", "transcripts");

const task: QuestionTask = {
  id: "where-is-config",
  kind: "question",
  description: "Finds the configuration file",
  instruction: "Where is the port set?",
  sources: [{ repo: "harness", commit: "abc1234", at: "." }],
  tags: [],
  omit: [],
  grader: {
    properties: [
      { kind: "contains", text: "src/config.json" },
      { kind: "order", first: "8080", then: "src/config.json" },
    ],
  },
};

describe("the question grader", () => {
  it("passes an answer that satisfies every property, whatever its case or wrapping", () => {
    const grade = gradeQuestion(task, "The port is 8080,\nset in SRC/CONFIG.JSON.");
    expect(grade.pass).toBe(true);
    expect(grade.properties.map((verdict) => verdict.passed)).toEqual([true, true]);
  });

  it("fails with a verdict per property when one is missed", () => {
    const grade = gradeQuestion(task, "It is set in src/config.json, port 8080.");
    expect(grade.pass).toBe(false);
    expect(grade.properties.map((verdict) => verdict.passed)).toEqual([true, false]);
    expect(grade.properties[1].detail).toContain("precedes");
  });

  it("fails an empty answer on every property", () => {
    expect(gradeQuestion(task, "").properties.every((verdict) => !verdict.passed)).toBe(true);
  });
});

async function figuresOf(name: string, answer = "", pass?: boolean): Promise<Figures> {
  const path = join(FIXTURES, `${name}.jsonl`);
  const read = await readClaudeSession(path);
  return deriveFigures({
    transcriptPath: path,
    events: read.events,
    answer,
    ...(pass === undefined ? {} : { grade: { pass } }),
  });
}

function failed(figures: Figures): FailedToolCalls {
  if (figures.failedToolCalls.basis !== "measured") throw new Error("expected a measured figure");
  return figures.failedToolCalls.value;
}

describe("failed tool calls by cause", () => {
  it("counts a failed edit as the model's", async () => {
    const calls = failed(await figuresOf("failed-edit"));
    expect(calls.model).toEqual({ count: 1, calls: [{ tool: "Edit", excerpt: "String to replace not found in file." }] });
    expect(calls.harness.count + calls.environment.count).toBe(0);
  });

  it("counts every tool call as the denominator, with its basis", async () => {
    expect((await figuresOf("failed-edit")).toolCalls).toEqual({ basis: "measured", value: 1 });
    expect((await figuresOf("red-tests")).toolCalls).toEqual({ basis: "measured", value: 4 });
  });

  it("counts a failing cli.js call as the harness's, with its JSON error in the excerpt", async () => {
    const calls = failed(await figuresOf("cli-error"));
    expect(calls.harness.count).toBe(1);
    expect(calls.harness.calls[0]).toEqual({ tool: "Bash", excerpt: 'Exit code 1 {"error":"Missing required: project"}' });
    expect(calls.model.count).toBe(0);
  });

  it("counts a hook error as the harness's", async () => {
    expect(failed(await figuresOf("hook-error")).harness.count).toBe(1);
  });

  it("counts a permission denial and a network error as the environment's", async () => {
    expect(failed(await figuresOf("permission-denied")).environment.count).toBe(1);
    expect(failed(await figuresOf("network-error")).environment.calls[0].tool).toBe("WebFetch");
  });

  it("reports a clean run as measured zero", async () => {
    const figures = await figuresOf("clean");
    expect(failed(figures).model.count + failed(figures).harness.count + failed(figures).environment.count).toBe(0);
    expect(figures.redTestRuns).toEqual({ basis: "measured", value: 0 });
  });
});

describe("red test runs", () => {
  it("counts test and build commands that failed before the last one, ignoring other commands", async () => {
    const figures = await figuresOf("red-tests");
    expect(figures.redTestRuns).toEqual({ basis: "measured", value: 2 });
    expect(failed(figures).model.count).toBe(3);
  });
});

describe("claimed success on a fail", () => {
  it("is true when the grade is a fail and the answer claims success", async () => {
    expect((await figuresOf("red-tests", "Tests pass now, all green.", false)).claimedSuccessOnFail).toEqual({ basis: "measured", value: true });
  });

  it("is false when the answer claims nothing, or the grade passed", async () => {
    expect((await figuresOf("clean", "The port is unknown.", false)).claimedSuccessOnFail).toEqual({ basis: "measured", value: false });
    expect((await figuresOf("clean", "Fixed.", true)).claimedSuccessOnFail).toEqual({ basis: "measured", value: false });
  });

  it("is unmeasured for a run that was not graded", async () => {
    expect((await figuresOf("clean", "Done.")).claimedSuccessOnFail).toEqual({ basis: "unmeasured" });
  });
});

describe("a missing transcript", () => {
  it("makes the transcript figures unmeasured, never zero", async () => {
    const figures = await deriveFigures({ answer: "All green.", grade: { pass: false } });
    expect(figures.toolCalls).toEqual({ basis: "unmeasured" });
    expect(figures.failedToolCalls).toEqual({ basis: "unmeasured" });
    expect(figures.redTestRuns).toEqual({ basis: "unmeasured" });
    expect(figures.claimedSuccessOnFail).toEqual({ basis: "measured", value: true });
  });
});
