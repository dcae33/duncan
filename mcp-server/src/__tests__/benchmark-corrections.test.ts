import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readRecords, type RunRecord } from "../benchmark/records";
import { planRound, runRound, type BenchmarkRunContext } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import { checkTask } from "../benchmark/task-check";
import { assertBuildFresh } from "./helpers/built-command";
import { conversingAgent, makeComparisonFixture, notedSessions, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** A task whose graded fail is answered with a fixed text, in the same conversation, and graded again. */

const CORRECTIONS = ["The total is missing", "Export a function total"];

let fixture: ComparisonFixture;

function placeSide(options: string[] = [], extra: Record<string, unknown> = {}): void {
  writeFiles(join(fixture.root, "sides", "plain", "common"), { "notes.md": "x\n" });
  fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: "sides/plain", agentCommand: conversingAgent(join(fixture.base, "programs"), ...options), ...extra });
}

const context = (extra: Partial<BenchmarkRunContext> = {}): BenchmarkRunContext => fixture.context({ agentEnvironment: { HOME: join(fixture.base, "home") }, ...extra });

async function plan(extra: Partial<BenchmarkRunContext> = {}): Promise<string> {
  await checkTask({ task: "add-total" }, context(extra));
  return (await planRound({ tasks: ["add-total"], configs: ["plain"], repeats: 1 }, context(extra))).plan.planId;
}

async function runOnce(extra: Partial<BenchmarkRunContext> = {}): Promise<RunRecord> {
  const planId = await plan(extra);
  await runRound(planId, context(extra));
  return (await readRecords(fixture.benchmarksDir)).find((record) => record.roundId === planId)!;
}

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});
beforeEach(() => {
  fixture = makeComparisonFixture(sandboxTestRoot("corrections"));
  placeSide();
  fixture.place("tasks/add-total.yaml", totalTask(fixture, { corrections: CORRECTIONS }));
});
afterEach(() => fixture.cleanup());

describe("a task with corrections", () => {
  it.each([
    [0, 0, [true]],
    [1, 1, [false, true]],
    [2, 2, [false, false, true]],
    [3, "never", [false, false, false]],
  ])("right after %i is recorded as %s, with each attempt", async (rightAfter, corrections, passes) => {
    placeSide([`--right-after=${rightAfter}`]);
    const record = await runOnce();
    expect(record).toMatchObject({ outcome: "graded", corrections, grade: { pass: passes[passes.length - 1] } });
    expect(record.attempts?.map((attempt) => attempt.grade.pass)).toEqual(passes);

    const sessions = notedSessions(record.runDir);
    expect(sessions.map((session) => session.instruction)).toEqual(["Export a function total from src/total.js.", ...CORRECTIONS].slice(0, passes.length));
    expect(sessions.map((session) => session.sawHiddenTest)).toEqual(passes.map(() => false));
    expect(sessions.map((session) => session.files.includes("agent.diff"))).toEqual(passes.map(() => false));
    expect(new Set(sessions.map((session) => session.conversation)).size).toBe(1);
    expect(sessions.map((session) => session.turn)).toEqual(passes.map((_, index) => index + 1));

    expect(record.sessions?.map((session) => session.isContinued ?? false)).toEqual(passes.map((_, index) => index > 0));
    // The agent reports its conversation's whole cost, half a dollar a turn, and each session's own tokens.
    expect(record.reportedCost?.usd).toBe(0.5 * passes.length);
    expect(record.tokens.output).toBe(5 * passes.length);
    expect(sessions.map((session) => session.cap)).toEqual([2, 1.5, 1].slice(0, passes.length));
    expect(existsSync(join(record.runDir, "codebases", "shop", "test"))).toBe(false);
    expect(readFileSync(join(record.runDir, "agent.diff"), "utf-8").includes("+module.exports = { total")).toBe(passes[passes.length - 1]);
  }, 60_000);

  it("corrects the second session's conversation where the task has two", async () => {
    placeSide(["--right-after=1"]);
    fixture.place("tasks/add-total.yaml", totalTask(fixture, { then: "Go on", corrections: CORRECTIONS }));
    const record = await runOnce();
    const [first, second, corrected] = notedSessions(record.runDir);
    expect(corrected).toMatchObject({ instruction: CORRECTIONS[0], resumed: second.conversation, turn: 2 });
    expect(second.conversation).not.toBe(first.conversation);
    expect(record).toMatchObject({ corrections: 1, sessions: [{}, {}, { isContinued: true }] });
    expect(record.reportedCost?.usd).toBe(1.5);
  }, 60_000);

  it.each([
    ["is not there any more", "--loses-its-transcript=yes", "No conversation found"],
    ["was never named", "--unnamed=yes", "named no conversation"],
    ["is answered in another one", "--moves=yes", "answered in another conversation"],
  ])("ends as failed, with the reason, when the conversation %s", async (_case, option, reason) => {
    placeSide(["--right-after=1", option]);
    const record = await runOnce();
    expect(record).toMatchObject({ outcome: "agent-failed", corrections: "never", failure: expect.stringContaining(reason), attempts: [{ grade: { pass: false } }] });
    expect(record).not.toHaveProperty("grade");
  }, 60_000);

  it("is capped when the corrections use the cap up", async () => {
    placeSide(["--right-after=3"], { guardUsd: 1 });
    const record = await runOnce();
    expect(notedSessions(record.runDir).map((session) => session.cap)).toEqual([1, 0.5]);
    expect(record).toMatchObject({ outcome: "capped", corrections: "never" });
    expect(record.attempts).toHaveLength(2);
  }, 60_000);

  itInSandbox("continues the conversation inside the sandbox, from the folder kept for it", async () => {
    placeSide(["--right-after=1"]);
    const record = await runOnce({ install: { rootDir: fixture.root, workspaces: [] } });
    expect(record).toMatchObject({ outcome: "graded", sandbox: "sandboxed", corrections: 1 });
    expect(notedSessions(record.runDir)[1]).toMatchObject({ turn: 2, otherTranscripts: [], sawHiddenTest: false });
    expect(record.transcriptPath?.startsWith(`${record.runDir}/`)).toBe(false);
  }, 120_000);
});

describe("what a task with corrections is refused for", () => {
  it("a configuration whose command does not say where the conversation goes, at the plan and at the run", async () => {
    const withoutPlace = conversingAgent(join(fixture.base, "programs")).filter((argument) => !argument.includes("{conversation}"));
    const planId = await plan();
    placeSide([], { agentCommand: withoutPlace });
    await expect(plan()).rejects.toThrow(/Task "add-total" has corrections.*configuration "plain".*\{conversation\}/);
    await expect(runRound(planId, context())).rejects.toThrow("{conversation}");
  }, 60_000);

  it("more than two texts, none, or an empty one", () => {
    const problems = (corrections: string): string[] =>
      parseTask(`id: a\nkind: question\ndescription: x\ninstruction: x\ncorrections: ${corrections}\ngrader:\n  properties:\n    - { kind: contains, text: x }\n`, "a.yaml").problems;
    expect(problems("[one, two]")).toEqual([]);
    for (const corrections of ["[one, two, three]", "[]", "['']"]) expect(problems(corrections)[0]).toContain("corrections");
  });
});
