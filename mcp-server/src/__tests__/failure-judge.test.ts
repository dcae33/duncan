import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readState } from "../tests-for/change";
import { type JudgeDeps, isOutsideTask, judgeFailures } from "../tests-for/judge";
import { knownFailuresFile, readKnownFailures } from "../tests-for/known-failures";
import type { JobRunner } from "../tests-for/run";
import { type SmallProject, commitAll, git, makeInstall, put, removeRoots } from "./tests-for-fixture";

const { root, makeProject } = makeInstall("failure-judge");

afterAll(removeRoots);

interface Call {
  command: string[];
  cwd: string;
  kind: string;
  /** What the folder held when the job ran, for a run on the starting code. */
  source?: string;
}

const FAIL_A = "FAIL src/__tests__/a.test.js\n  ● a\n";

/** A runner that answers the second run and the run on the starting code from lists, and notes where each ran. */
function stub(answers: { exitCode: number; output?: string; during?: () => void }[]): { runJob: JobRunner; calls: Call[] } {
  const calls: Call[] = [];
  const runJob: JobRunner = async (command, cwd, kind) => {
    const source = existsSync(join(cwd, "src/a.js")) ? readFileSync(join(cwd, "src/a.js"), "utf-8") : undefined;
    calls.push({ command, cwd, kind, ...(source === undefined ? {} : { source }) });
    const answer = answers[calls.length - 1] ?? { exitCode: 0 };
    answer.during?.();
    return { exitCode: answer.exitCode, output: answer.output ?? "" };
  };
  return { runJob, calls };
}

function request(project: SmallProject, extra: Record<string, unknown> = {}) {
  return {
    rootDir: root,
    project: project.name,
    task: "P1.1",
    door: "task" as const,
    package: project.name,
    packageDir: project.app,
    repositoryDir: project.app,
    failed: [{ test: "src/__tests__/a.test.js", names: ["a"] }],
    scratchDir: join(root, ".ai", "scratch"),
    ...extra,
  };
}

/** A project whose a.js changed after its commit, as a task's work does. */
function changed(): SmallProject {
  const project = makeProject();
  put(project.app, "src/a.js", 'module.exports = "changed";\n');
  return project;
}

/** The judgement with the state of the files read now, as the first run read it. */
const judge = async (project: SmallProject, deps: JudgeDeps, extra: Record<string, unknown> = {}) =>
  judgeFailures({ state: await readState(project.app), ...request(project, extra) }, deps);

describe("judging a failing test", () => {
  it("calls a test that passes on the second run flaky, and records it", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 0 }]);
    const judgement = await judge(project, { runJob: runner.runJob, now: () => new Date("2026-12-11T10:00:00Z") });
    expect(judgement).toMatchObject({ started: true, tests: [{ test: "src/__tests__/a.test.js", verdict: "flaky" }] });
    expect(isOutsideTask(judgement)).toBe(true);
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0].command).toEqual(["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"]);
    const [entry] = await readKnownFailures(root, project.name);
    expect(entry).toMatchObject({ package: project.name, test: "src/__tests__/a.test.js", names: ["a"], judgement: "flaky", task: "P1.1", at: "2026-12-11T10:00:00.000Z" });
    expect(entry.commit).toBe(git(project.app, "rev-parse", "HEAD").trim());
  });

  it("calls a test that fails on the starting code too broken before, on the code of the last commit", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 1, output: FAIL_A }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "broken-before" }] });
    expect(isOutsideTask(judgement)).toBe(true);
    expect(runner.calls[1].source).toBe('module.exports = "a";\n');
    expect(runner.calls[1].cwd).not.toBe(project.app);
    expect((await readKnownFailures(root, project.name))[0].judgement).toBe("broken-before");
  });

  it("leaves the working files alone and removes what it took out of git", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 1, output: FAIL_A }]);
    await judge(project, { runJob: runner.runJob });
    expect(readFileSync(join(project.app, "src/a.js"), "utf-8")).toBe('module.exports = "changed";\n');
    expect(git(project.app, "status", "--porcelain").trim()).toBe("M src/a.js");
    expect(git(project.app, "worktree", "list").trim().split("\n")).toHaveLength(1);
    expect(readdirSync(join(root, ".ai", "scratch"))).toEqual([]);
  });

  it("keeps a test that passes on the starting code as the change's, and records nothing", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 0 }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own", evidence: expect.stringContaining("passes on the starting code") }] });
    expect(isOutsideTask(judgement)).toBe(false);
    expect(await readKnownFailures(root, project.name)).toEqual([]);
  });

  it("judges each of several tests alone: one flaky, one broken before, one the change's", async () => {
    const project = changed();
    const failed = ["a", "b", "c"].map((name) => ({ test: `src/__tests__/${name}.test.js`, names: [name] }));
    const runner = stub([
      { exitCode: 1, output: "FAIL src/__tests__/b.test.js\nFAIL src/__tests__/c.test.js\n" },
      { exitCode: 1, output: "FAIL src/__tests__/b.test.js\n" },
    ]);
    const judgement = await judge(project, { runJob: runner.runJob }, { failed });
    expect(judgement).toMatchObject({ started: true });
    expect(judgement.started && judgement.tests.map((entry) => [entry.test, entry.verdict])).toEqual([
      ["src/__tests__/a.test.js", "flaky"],
      ["src/__tests__/b.test.js", "broken-before"],
      ["src/__tests__/c.test.js", "own"],
    ]);
    expect(isOutsideTask(judgement)).toBe(false);
  });

  it("keeps a failure the second run cannot name as the change's, not flaky", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: "Segmentation fault\n" }, { exitCode: 1, output: "Segmentation fault\n" }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own" }] });
  });

  it("does not judge when the runner cannot start, on the second run or on the starting code", async () => {
    const project = changed();
    const first = await judge(project, { runJob: stub([{ exitCode: 75 }]).runJob });
    expect(first).toEqual({ started: false, reason: "the heavy-job runner could not start for lack of memory" });
    const second = await judge(project, { runJob: stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 75 }]).runJob });
    expect(second.started).toBe(false);
    expect(isOutsideTask(second)).toBe(false);
    expect(await readKnownFailures(root, project.name)).toEqual([]);
  });

  it("keeps the failure as the change's when the starting commit is missing", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }]);
    const judgement = await judge(project, { runJob: runner.runJob, startingCommit: async () => null });
    expect(judgement).toMatchObject({ started: true, commit: null, tests: [{ verdict: "own", evidence: expect.stringContaining("no starting commit") }] });
    expect(runner.calls).toHaveLength(1);
  });

  it("keeps the failure as the change's when the starting commit cannot be taken out of git", async () => {
    const project = changed();
    const judgement = await judge(project, { runJob: stub([{ exitCode: 1, output: FAIL_A }]).runJob, extract: async () => false });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own", evidence: expect.stringContaining("could not be taken out of git") }] });
    expect(readdirSync(join(root, ".ai", "scratch"))).toEqual([]);
  });

  it("keeps a test file the starting commit does not hold as the change's", async () => {
    const project = changed();
    put(project.app, "src/__tests__/new.test.js", 'test("new", () => {});\n');
    const failed = [{ test: "src/__tests__/new.test.js" }];
    const runner = stub([{ exitCode: 1, output: "FAIL src/__tests__/new.test.js\n" }]);
    const judgement = await judge(project, { runJob: runner.runJob }, { failed });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own", evidence: "the test file is not in the starting commit" }] });
    expect(runner.calls).toHaveLength(1);
  });

  it("builds the starting code first when the package has a build, and keeps the failure as the change's when it fails", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 2 }]);
    const judgement = await judge(project, { runJob: runner.runJob }, { build: ["make", "all"] });
    expect(runner.calls[1]).toMatchObject({ command: ["make", "all"], kind: "build" });
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own", evidence: expect.stringContaining("does not build") }] });
  });

  it("reads the record back: a test recorded as broken before on the same commit is not run again", async () => {
    const project = changed();
    await judge(project, { runJob: stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 1, output: FAIL_A }]).runJob });
    const runner = stub([]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(runner.calls).toEqual([]);
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "broken-before", evidence: expect.stringContaining("already recorded") }] });
    expect(await readKnownFailures(root, project.name)).toHaveLength(1);
  });

  it("does not trust a record made against another commit", async () => {
    const project = changed();
    await judge(project, { runJob: stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 1, output: FAIL_A }]).runJob });
    commitAll(project.app, "next");
    put(project.app, "src/a.js", 'module.exports = "again";\n');
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 0 }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(runner.calls).toHaveLength(2);
    expect(judgement).toMatchObject({ started: true, tests: [{ verdict: "own" }] });
  });

  it("reads a damaged record as none", async () => {
    const project = changed();
    put(root, `assistant/tests/${project.name}/known-failures.json`, "{not json");
    expect(await readKnownFailures(root, project.name)).toEqual([]);
    await judge(project, { runJob: stub([{ exitCode: 0 }]).runJob });
    expect(existsSync(knownFailuresFile(root, project.name))).toBe(true);
    expect(await readKnownFailures(root, project.name)).toHaveLength(1);
  });
});

describe("the door in an entry", () => {
  it("writes the door of the check that asked", async () => {
    const project = changed();
    await judge(project, { runJob: stub([{ exitCode: 0 }]).runJob }, { door: "hook", task: undefined });
    expect((await readKnownFailures(root, project.name))[0]).toMatchObject({ judgement: "flaky", door: "hook" });
  });

  it("reads an entry written before doors were named", async () => {
    const project = changed();
    const old = { package: project.name, test: "src/__tests__/a.test.js", names: ["a"], judgement: "flaky", task: "P2.2", commit: "a71a116", at: "2026-12-14T12:59:20.000Z" };
    put(root, `assistant/tests/${project.name}/known-failures.json`, JSON.stringify({ format: 1, failures: [old] }));
    const [entry] = await readKnownFailures(root, project.name);
    expect(entry).toEqual(old);
    expect(entry).not.toHaveProperty("door");
  });
});

describe("judging when the files moved while the tests ran", () => {
  const expectNoVerdict = async (project: SmallProject, judgement: Awaited<ReturnType<typeof judge>>, changed: string[]) => {
    expect(judgement).toMatchObject({ started: false, changed });
    expect(judgement.started === false && judgement.reason).toContain("these files changed while the tests ran, so no failing test was judged");
    expect(judgement.started === false && judgement.reason).toContain("run the close again when the change is at rest");
    expect(isOutsideTask(judgement)).toBe(false);
    expect(await readKnownFailures(root, project.name)).toEqual([]);
  };

  it("gives no verdict when a file changed between the first and the second run, though the second run passed", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 0, during: () => put(project.app, "src/a.js", 'module.exports = "taken back";\n') }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    await expectNoVerdict(project, judgement, ["src/a.js"]);
    expect(judgement.started === false && judgement.reason).toContain(": src/a.js;");
  });

  it("gives no verdict when a file changed during the run on the starting code", async () => {
    const project = changed();
    const runner = stub([{ exitCode: 1, output: FAIL_A }, { exitCode: 1, output: FAIL_A, during: () => put(project.app, "src/b.js", 'module.exports = "moved";\n') }]);
    const judgement = await judge(project, { runJob: runner.runJob });
    expect(runner.calls).toHaveLength(2);
    await expectNoVerdict(project, judgement, ["src/b.js"]);
    expect(readdirSync(join(root, ".ai", "scratch"))).toEqual([]);
  });

  it("gives no verdict when a file was added", async () => {
    const project = changed();
    const judgement = await judge(project, { runJob: stub([{ exitCode: 0, during: () => put(project.app, "src/new.js", "module.exports = 1;\n") }]).runJob });
    await expectNoVerdict(project, judgement, ["src/new.js"]);
  });

  it("gives no verdict when a file was removed", async () => {
    const project = changed();
    const judgement = await judge(project, { runJob: stub([{ exitCode: 0, during: () => rmSync(join(project.app, "src/c.js")) }]).runJob });
    await expectNoVerdict(project, judgement, ["src/c.js"]);
  });

  it("names the first ten files with the count when more changed", async () => {
    const project = changed();
    const addTwelve = () => Array.from({ length: 12 }, (_, at) => put(project.app, `src/new${String(at).padStart(2, "0")}.js`, "module.exports = 1;\n"));
    const judgement = await judge(project, { runJob: stub([{ exitCode: 0, during: addTwelve }]).runJob });
    expect(judgement.started === false && judgement.changed).toHaveLength(12);
    expect(judgement.started === false && judgement.reason).toContain("src/new09.js (the first 10 of 12)");
    expect(judgement.started === false && judgement.reason).not.toContain("src/new10.js");
  });
});
