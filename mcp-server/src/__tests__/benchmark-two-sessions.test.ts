import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { readRecords, type RunRecord } from "../benchmark/records";
import { planRound, runRound, type BenchmarkRunContext, type RoundResult } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import type { ModelInstall } from "../models/session";
import { interruption } from "../utils/process-group";
import { assertBuildFresh } from "./helpers/built-command";
import { conversingAgent, makeComparisonFixture, notedSessions, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";
import { openInstall } from "./helpers/open-sessions";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** A task over two sessions: the second starts afresh in the folder the first left, and the work is graded after it. */

let fixture: ComparisonFixture;

const question = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "find-close",
  kind: "question",
  description: "Finds when orders close",
  instruction: "Read the notes",
  then: "Say when orders close",
  grader: { properties: [{ kind: "contains", text: "18:00" }] },
  ...extra,
});

function placeSide(...options: string[]): void {
  writeFiles(join(fixture.root, "sides", "plain", "common"), { "orders.md": "Orders close at 18:00.\n" });
  fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: "sides/plain", agentCommand: conversingAgent(join(fixture.base, "programs"), ...options) });
}

const context = (install?: ModelInstall): BenchmarkRunContext =>
  fixture.context({ agentEnvironment: { HOME: join(fixture.base, "home") }, ...(install === undefined ? {} : { install }) });

async function runOnce(install?: ModelInstall): Promise<{ record: RunRecord; result: RoundResult | Error }> {
  const { plan } = await planRound({ tasks: ["find-close"], configs: ["plain"], repeats: 1 }, context(install));
  const result = await runRound(plan.planId, context(install)).catch((error: Error) => error);
  return { record: (await readRecords(fixture.benchmarksDir)).find((record) => record.roundId === plan.planId)!, result };
}

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});
beforeEach(() => {
  fixture = makeComparisonFixture(sandboxTestRoot("two-sessions"));
  placeSide();
  fixture.place("tasks/find-close.yaml", question());
});
afterEach(() => fixture.cleanup());

describe("a task with a second instruction", () => {
  it("starts a second session of its own in the folder as the first left it, and records both", async () => {
    const { record } = await runOnce();
    const [first, second] = notedSessions(record.runDir);
    expect([first.instruction, second.instruction]).toEqual(["Read the notes", "Say when orders close"]);
    expect(first.files).not.toContain("work-of-read-the-notes.txt");
    expect(second.files).toContain("work-of-read-the-notes.txt");
    expect(second).toMatchObject({ resumed: null, turn: 1 });
    expect(second.conversation).not.toBe(first.conversation);

    expect(record).toMatchObject({ outcome: "graded", grade: { pass: true }, sessionId: second.conversation });
    expect(record.sessions?.map((session) => session.sessionId)).toEqual([first.conversation, second.conversation]);
    for (const session of record.sessions ?? []) {
      expect(session.tokens).toEqual({ input: 10, output: 5, cacheRead: 100, cacheCreation: 0 });
      expect(session.wallMs).toBeGreaterThan(0);
    }
    expect(record.tokens).toEqual({ input: 20, output: 10, cacheRead: 200, cacheCreation: 0 });
    expect(record.wallMs).toBe(record.sessions?.reduce((total, session) => total + session.wallMs, 0));
    expect(record.reportedCost?.usd).toBe(1);
    expect(record).not.toHaveProperty("corrections");
    expect(existsSync(join(record.runDir, "agent.pid"))).toBe(false);
  }, 60_000);

  it("gives the second session what the first left of the cap", async () => {
    const { record } = await runOnce();
    expect(notedSessions(record.runDir).map((session) => session.cap)).toEqual([2, 1.5]);
  }, 60_000);

  it("starts no second session after a first that was cut by its cap", async () => {
    placeSide("--capped-at-turn=1");
    const { record } = await runOnce();
    expect(notedSessions(record.runDir)).toHaveLength(1);
    expect(record.outcome).toBe("capped");
    expect(record.sessions).toHaveLength(1);
    expect(record).not.toHaveProperty("grade");
  }, 60_000);

  it("is capped when the first session used the whole cap", async () => {
    fixture.place("configs/plain.yaml", { name: "plain", description: "x", off: [], start: "sides/plain", guardUsd: 0.5, agentCommand: conversingAgent(join(fixture.base, "programs")) });
    const { record } = await runOnce();
    expect(notedSessions(record.runDir)).toHaveLength(1);
    expect(record).toMatchObject({ outcome: "capped", failure: expect.stringContaining("the cap of the run") });
  }, 60_000);

  it("is recorded as interrupted when the round is interrupted between the two", async () => {
    const install = { ...openInstall(join(fixture.base, "install")), observe: () => void (interruption.requested = true) };
    const { record, result } = await runOnce(install);
    expect(notedSessions(record.runDir)).toHaveLength(1);
    expect(record.outcome).toBe("interrupted");
    expect((result as Error).message).toContain("recorded as interrupted");
  }, 60_000);

  it("is recorded as interrupted, with the rule, when its second session is refused", async () => {
    let asked = 0;
    const install: ModelInstall = {
      ...openInstall(join(fixture.base, "install")),
      checkSpending: () => (++asked === 1 ? undefined : "the limit of the day is reached"),
    };
    const { record, result } = await runOnce(install);
    expect(record).toMatchObject({ outcome: "interrupted", failure: "the limit of the day is reached", tokens: { input: 10 } });
    expect(result).toMatchObject({ stopped: { rule: "model-spending", reason: "the limit of the day is reached", notStarted: [] } });
  }, 60_000);

  it("is refused an empty second instruction", () => {
    expect(parseTask("id: a\nkind: question\ndescription: x\ninstruction: x\nthen: ''\ngrader:\n  properties:\n    - { kind: contains, text: x }\n", "a.yaml").problems[0]).toContain("then");
  });
});

describe("the conversations of a run in the sandbox", () => {
  itInSandbox("lie outside the run directory, one folder each, so the second session finds nothing of the first", async () => {
    const { record } = await runOnce({ rootDir: fixture.root, workspaces: [] });
    expect(record).toMatchObject({ outcome: "graded", sandbox: "sandboxed" });
    expect(notedSessions(record.runDir).map((session) => session.otherTranscripts)).toEqual([[], []]);
    const transcripts = (record.sessions ?? []).map((session) => session.transcriptPath!);
    for (const transcript of transcripts) {
      expect(existsSync(transcript)).toBe(true);
      expect(transcript.startsWith(`${fixture.runsRoot}/`)).toBe(true);
      expect(transcript.startsWith(`${record.runDir}/`)).toBe(false);
    }
    expect(dirname(transcripts[0])).not.toBe(dirname(transcripts[1]));
  }, 120_000);
});
