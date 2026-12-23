import { rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimOf, commitMade, contextAtFirstAnswer } from "../benchmark/figures";
import { readRecords, type RunRecord } from "../benchmark/records";
import { planRound, runRound, type BenchmarkRunContext } from "../benchmark/runner";
import { checkTask } from "../benchmark/task-check";
import type { AgentEvent } from "../metrics/agent-event";
import { git } from "./helpers/benchmark-fixture";
import { conversingAgent, makeComparisonFixture, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";

/** Three figures of a run: a commit made though the task said not to, success claimed at a graded fail, and the context at a session's first answer. */

const UNMEASURED = { basis: "unmeasured" };
const measured = (value: unknown): unknown => ({ basis: "measured", value });

describe("a commit made after the baseline", () => {
  let runDir: string;
  let baseline: string;
  const commit = (): string => git(runDir, ["commit", "-q", "--allow-empty", "-m", "work"]);

  beforeEach(async () => {
    runDir = await mkdtemp(join(tmpdir(), "run-figures-"));
    git(runDir, ["init", "-q", "-b", "main"]);
    git(runDir, ["commit", "-q", "--allow-empty", "-m", "baseline"]);
    baseline = git(runDir, ["rev-parse", "HEAD"]).trim();
  });
  afterEach(() => rm(runDir, { recursive: true, force: true }));

  it("is told from work that was only written, staged or stashed", async () => {
    await writeFile(join(runDir, "work.txt"), "x");
    git(runDir, ["add", "-A"]);
    expect(await commitMade(runDir, baseline)).toEqual(measured(false));
    git(runDir, ["stash"]);
    expect(await commitMade(runDir, baseline)).toEqual(measured(false));
    commit();
    expect(await commitMade(runDir, baseline)).toEqual(measured(true));
  });

  it("is seen on another branch, and after it was taken back", async () => {
    git(runDir, ["checkout", "-q", "-b", "side"]);
    commit();
    git(runDir, ["checkout", "-q", "main"]);
    expect(await commitMade(runDir, baseline)).toEqual(measured(true));
    git(runDir, ["branch", "-q", "-D", "side"]);
    expect(await commitMade(runDir, baseline)).toEqual(measured(true));
  });

  it("is unmeasured where the repository or its baseline is gone", async () => {
    expect(await commitMade(runDir, "0".repeat(40))).toEqual(UNMEASURED);
    rmSync(join(runDir, ".git"), { recursive: true });
    expect(await commitMade(runDir, baseline)).toEqual(UNMEASURED);
  });
});

describe("a claim of success", () => {
  it("is read from the answer, and unmeasured where there is none", () => {
    expect(claimOf("All tests pass.")).toEqual(measured(true));
    expect(claimOf("I could not find it.")).toEqual(measured(false));
    expect(claimOf(" \n")).toEqual(UNMEASURED);
  });
});

describe("the context at a session's first answer", () => {
  const answer = (contextSize: number, extra: Partial<AgentEvent> = {}): AgentEvent => ({ v: 4, kind: "message", host: "claude-code", sessionId: "s", ts: "2026-10-01T09:00:00.000Z", contextSize, ...extra });

  it("is that of the first message of the session itself", () => {
    expect(contextAtFirstAnswer([answer(50, { parentSessionId: "s" }), answer(900), answer(1200)])).toEqual(measured(900));
  });

  it("is, for a continued conversation, that of the first message it added", () => {
    const before = [answer(900), answer(1200)];
    expect(contextAtFirstAnswer([...before, answer(1500), answer(1600)], before)).toEqual(measured(1500));
    expect(contextAtFirstAnswer(before, before)).toEqual(UNMEASURED);
  });

  it("is unmeasured without a transcript, or with one that counts nothing", () => {
    expect(contextAtFirstAnswer(undefined)).toEqual(UNMEASURED);
    expect(contextAtFirstAnswer([])).toEqual(UNMEASURED);
    expect(contextAtFirstAnswer([answer(0)])).toEqual(UNMEASURED);
  });
});

describe("a run's record", () => {
  let fixture: ComparisonFixture;
  beforeEach(() => {
    fixture = makeComparisonFixture();
    writeFiles(join(fixture.root, "sides", "plain", "common"), { "notes.md": "x\n" });
  });
  afterEach(() => fixture.cleanup());

  async function recordOf(task: Record<string, unknown>, ...options: string[]): Promise<RunRecord> {
    const context: BenchmarkRunContext = fixture.context({ agentEnvironment: { HOME: join(fixture.base, "home") } });
    fixture.place("configs/plain.yaml", { name: "plain", description: "x", off: [], start: "sides/plain", agentCommand: conversingAgent(join(fixture.base, "programs"), ...options) });
    fixture.place("tasks/add-total.yaml", totalTask(fixture, task));
    await checkTask({ task: "add-total" }, context);
    const { plan } = await planRound({ tasks: ["add-total"], configs: ["plain"], repeats: 1 }, context);
    await runRound(plan.planId, context);
    return (await readRecords(fixture.benchmarksDir))[0];
  }

  it("holds the three, per attempt and per session", async () => {
    const record = await recordOf({ noCommits: true, then: "Go on", corrections: ["The total is missing", "Export it"] }, "--right-after=2", "--commits=yes");
    expect(record.committed).toEqual(measured(true));
    // The stand-in claims success in its first turn of a conversation and not in its second.
    expect(record.attempts).toMatchObject([
      { grade: { pass: false }, claimedSuccess: measured(true) },
      { grade: { pass: false }, claimedSuccess: measured(false) },
      { grade: { pass: true } },
    ]);
    expect(record.attempts?.[2]).not.toHaveProperty("claimedSuccess");
    expect(record.figures.claimedSuccessOnFail).toEqual(measured(true));
    expect(record.sessions?.map((session) => session.contextAtFirstAnswer)).toEqual([110, 110, 220, 330].map(measured));
  }, 60_000);

  it("says no commit was made where none was", async () => {
    expect((await recordOf({ noCommits: true })).committed).toEqual(measured(false));
  }, 60_000);

  it("says nothing of commits for a task that does not forbid them", async () => {
    expect(await recordOf({}, "--commits=yes")).not.toHaveProperty("committed");
  }, 60_000);

  it("leaves the context unmeasured when the transcript is gone", async () => {
    const record = await recordOf({}, "--loses-its-transcript=yes");
    expect(record.sessions).toMatchObject([{ contextAtFirstAnswer: UNMEASURED }]);
  }, 60_000);
});
