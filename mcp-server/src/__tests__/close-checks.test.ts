import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECK_KIND, listJobsOf } from "../heavy/registry";
import { type CloseChecked, type CloseChecksDeps, type PlanCommand, checkMilestone, checkTask } from "../tasks/close-checks";
import { readKnownFailures } from "../tests-for/known-failures";
import type { JobRunner, RunnerResult } from "../tests-for/run";
import { type SmallProject, makeInstall, put, removeRoots } from "./tests-for-fixture";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { CommandError, claimTaskCore, updateStatusCore } from "../commands/core";

const { root, makeProject } = makeInstall("close-checks");
const registryDir = join(root, "heavy-jobs");

afterAll(removeRoots);

const FAIL_A = "FAIL src/__tests__/a.test.js\n  ● a\n";

interface Call {
  command: string[];
  kind: string;
}

/** The runners as stubs: the verify command and each job answer in turn from their lists, and the calls are kept. */
function stubs(verify: RunnerResult[], jobs: RunnerResult[]): { deps: Pick<CloseChecksDeps, "runVerify" | "runJob">; verified: string[]; calls: Call[] } {
  const verified: string[] = [];
  const calls: Call[] = [];
  const runVerify = async (command: string): Promise<RunnerResult> => {
    verified.push(command);
    return verify[verified.length - 1] ?? { exitCode: 0, output: "" };
  };
  const runJob: JobRunner = async (command, _cwd, kind) => {
    calls.push({ command, kind });
    return jobs[calls.length - 1] ?? { exitCode: 0, output: "" };
  };
  return { deps: { runVerify, runJob }, verified, calls };
}

const ok: RunnerResult = { exitCode: 0, output: "" };
const failedA: RunnerResult = { exitCode: 1, output: FAIL_A };

function depsFor(project: SmallProject, runners: ReturnType<typeof stubs>): CloseChecksDeps {
  return { context: project.context, registryDir, scratchDir: join(root, ".ai", "scratch"), ...runners.deps };
}

/** A project whose a.js changed after its commit, as a task's work does. */
function changed(): SmallProject {
  const project = makeProject();
  put(project.app, "src/a.js", 'module.exports = "changed";\n');
  return project;
}

const task = (project: SmallProject, verify: string, runners: ReturnType<typeof stubs>): Promise<CloseChecked> =>
  checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify }, depsFor(project, runners));

describe("the checks of a task", () => {
  it("closes a task whose verify and tests pass, and says what ran and passed", async () => {
    const project = changed();
    const runners = stubs([ok], [ok]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(true);
    expect(runners.verified).toEqual(["npm run check"]);
    expect(runners.calls).toEqual([{ command: ["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"], kind: "test" }]);
    expect(checked.checks.ran.map((entry) => entry.check)).toEqual(["verify", "tests"]);
    expect(checked.checks.passed.map((entry) => entry.check)).toEqual(["verify", "tests"]);
    expect(checked.checks.failed).toEqual([]);
    expect(checked.message).toBe("Task P1.1 closes: verify and tests passed.");
  });

  it("keeps a task open when its verify fails, names the command to run again, and does not run the tests", async () => {
    const project = changed();
    const runners = stubs([{ exitCode: 3, output: "" }], []);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(false);
    expect(checked.checks.failed).toEqual([{ check: "verify", command: "npm run check", exitCode: 3, failing: [] }]);
    expect(checked.message).toContain("verify failed (exit 3)");
    expect(checked.message).toContain("run it again with: npm run check");
    expect(runners.calls).toEqual([]);
  });

  it("keeps a task open when a test of the change fails with the change, and names the test and the command", async () => {
    const project = changed();
    const runners = stubs([ok], [failedA, failedA, ok]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(false);
    expect(checked.checks.failed).toMatchObject([{ check: "tests", exitCode: 1, failing: [`${project.name}: src/__tests__/a.test.js`] }]);
    expect(checked.checks.failed[0].command).toContain("tests-for");
    expect(checked.message).toContain("tests failed (exit 1");
    expect(checked.message).toContain("src/__tests__/a.test.js");
    expect(checked.checks.outside).toEqual([]);
  });

  it("closes a task whose failing test is flaky, names it and records it", async () => {
    const project = changed();
    const runners = stubs([ok], [failedA, ok]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(true);
    expect(checked.checks.outside).toMatchObject([{ package: project.name, test: "src/__tests__/a.test.js", verdict: "flaky" }]);
    expect(checked.message).toContain("are not the work's: src/__tests__/a.test.js (flaky)");
    expect((await readKnownFailures(root, project.name))[0]).toMatchObject({ judgement: "flaky", task: "P1.1", door: "task" });
  });

  it("keeps a task open when its tests' run was ended, though the failing test passes at a second run", async () => {
    const project = changed();
    const runners = stubs([ok], [{ exitCode: 124, output: FAIL_A }, ok]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(false);
    expect(checked.checks.failed).toMatchObject([{ check: "tests", exitCode: 124 }]);
    expect(checked.checks.outside).toEqual([]);
  });

  it("calls no test flaky whose second run was ended", async () => {
    const project = changed();
    const runners = stubs([ok], [failedA, { exitCode: 124, output: "Tests:       1 passed, 1 total\n" }, { exitCode: 124, output: "Tests:       1 passed, 1 total\n" }]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(false);
    expect(checked.checks.outside).toEqual([]);
  });

  it("calls no test flaky whose second run was ended and named another file", async () => {
    const project = changed();
    const other = "FAIL src/__tests__/b.test.js\n  ● b\n";
    const checked = await task(project, "npm run check", stubs([ok], [failedA, { exitCode: 124, output: other }, ok]));
    expect(checked.closes).toBe(false);
    expect(checked.checks.outside).toEqual([]);
  });

  it("says of a run that was ended with all its tests passed that it was ended", async () => {
    const project = changed();
    const checked = await task(project, "npm run check", stubs([ok], [{ exitCode: 124, output: "Tests:       1 passed, 1 total\n" }]));
    expect(checked.checks.failed[0].failing).toEqual([`${project.name}: the run was ended and is no pass`]);
  });

  it("closes a task whose failing test was broken before it, and names it", async () => {
    const project = changed();
    const runners = stubs([ok], [failedA, failedA, failedA]);
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(true);
    expect(checked.checks.outside).toMatchObject([{ verdict: "broken-before" }]);
    expect(checked.checks.failed).toEqual([]);
  });

  it("leaves a task open and says so when the runner cannot start", async () => {
    const project = changed();
    const forTests = await task(project, "npm run check", stubs([ok], [{ exitCode: 75, output: "" }]));
    expect(forTests).toMatchObject({ closes: false, checks: { notStarted: expect.stringContaining("could not start for lack of memory") } });
    expect(forTests.message).toContain("stays open");
    const forVerify = await task(project, "npm run check", stubs([{ exitCode: 75, output: "" }], []));
    expect(forVerify.closes).toBe(false);
    expect(forVerify.checks.notStarted).toBeDefined();
    const whileJudging = await task(project, "npm run check", stubs([ok], [failedA, { exitCode: 75, output: "" }]));
    expect(whileJudging.closes).toBe(false);
    expect(whileJudging.checks.notStarted).toBeDefined();
  });

  it("leaves a task open, names the file and writes no entry when a file changed while its tests ran", async () => {
    const project = changed();
    const runners = stubs([ok], [failedA, ok]);
    const runJob = runners.deps.runJob;
    runners.deps.runJob = async (command, cwd, kind) => {
      if (runners.calls.length === 1) put(project.app, "src/a.js", 'module.exports = "taken back";\n');
      return runJob(command, cwd, kind);
    };
    const checked = await task(project, "npm run check", runners);
    expect(checked.closes).toBe(false);
    expect(checked.checks.changedWhileRunning).toEqual(["src/a.js"]);
    expect(checked.checks.outside).toEqual([]);
    expect(checked.message).toBe(
      "Task P1.1 stays open: these files changed while the tests ran, so no failing test was judged: src/a.js; run the close again when the change is at rest.",
    );
    expect(await readKnownFailures(root, project.name)).toEqual([]);
  });

  it("runs the verify alone for a project with no codebase", async () => {
    const project = makeProject();
    const runners = stubs([ok], []);
    const checked = await checkTask({ project: "no-codebase", milestone: "m1", taskId: "P1.1", verify: "true" }, depsFor(project, runners));
    expect(checked.closes).toBe(true);
    expect(checked.checks.ran.map((entry) => entry.check)).toEqual(["verify"]);
    expect(runners.calls).toEqual([]);
  });

  it("closes with nothing to run for a task with no verify and no change", async () => {
    const project = makeProject();
    const runners = stubs([], []);
    const checked = await task(project, "", runners);
    expect(checked).toMatchObject({ closes: true, message: "Task P1.1 closes: nothing to run." });
    expect(runners.verified).toEqual([]);
  });

  it("keeps a task open when the tests cannot be picked, naming why", async () => {
    const project = changed();
    put(root, `workspaces/main/projects/${project.name}/test-map.yaml`, "repositories:\n  - path: missing-folder\n");
    const checked = await task(project, "", stubs([], []));
    expect(checked.closes).toBe(false);
    expect(checked.checks.notStarted).toContain("The map of");
  });
});

describe("the close of a plan and the known failures", () => {
  const entry = (packagePath: string, test: string) => ({ package: packagePath, test, names: [], judgement: "flaky", commit: "a71a116", at: "2026-12-14T11:11:04.000Z" });
  const plan = (project: SmallProject, runners: ReturnType<typeof stubs>) => checkMilestone({ project: project.name, milestone: "m1", files: ["src/a.js"] }, depsFor(project, runners));

  it("takes the package's entries off after a whole run that passes, and says so on a line of its own", async () => {
    const project = changed();
    put(root, `assistant/tests/${project.name}/known-failures.json`, JSON.stringify({ format: 1, failures: [entry(project.name, "src/__tests__/a.test.js"), entry("other-package", "src/x.test.js")] }));
    const checked = await plan(project, stubs([], [ok]));
    expect(checked.closes).toBe(true);
    expect(checked.checks.cleared).toEqual([`${project.name}: src/__tests__/a.test.js`]);
    expect(checked.message).toBe(`Milestone m1 closes: suite passed.\nA whole run passed, so these are no longer known failures: ${project.name}: src/__tests__/a.test.js.`);
    expect((await readKnownFailures(root, project.name)).map((kept) => kept.package)).toEqual(["other-package"]);
  });

  it("writes the plan's door in an entry its judgement makes", async () => {
    const project = changed();
    const checked = await plan(project, stubs([], [failedA, ok]));
    expect(checked.closes).toBe(true);
    expect((await readKnownFailures(root, project.name))[0]).toMatchObject({ judgement: "flaky", door: "plan" });
    expect(checked.checks.cleared).toBeUndefined();
  });
});

describe("a command of the plan that runs the suite again", () => {
  const close = (project: SmallProject, commands: PlanCommand[], runners: ReturnType<typeof stubs>, files = ["src/a.js"]) =>
    checkMilestone({ project: project.name, milestone: "m1", files, commands }, depsFor(project, runners));
  const withScripts = (project: SmallProject, scripts: Record<string, string>): void =>
    put(project.app, "package.json", JSON.stringify({ devDependencies: { jest: "*" }, jest: { testEnvironment: "node" }, scripts }));

  it("is proven by the suite's whole run of its package on the same work and not run again, and the answer says so", async () => {
    const project = changed();
    withScripts(project, { test: "jest --runInBand" });
    const at = `codebases/${project.name}`;
    const commands: PlanCommand[] = [
      { check: "done-when", command: `cd ${at} && npm test` },
      { check: "invariant", command: `npm test --prefix ${at}` },
      { check: "invariant", command: `npm --prefix ${at} test` },
      { check: "invariant", command: `./duncan heavy-run '${JSON.stringify({ command: ["npm", "test"], cwd: at })}'` },
      { check: "invariant", command: `cd ${at} && npx jest` },
    ];
    const runners = stubs([], [ok]);
    const checked = await close(project, commands, runners);
    expect(runners.calls).toHaveLength(1);
    expect(runners.verified).toEqual([]);
    expect(checked.closes).toBe(true);
    expect(checked.checks.passed.filter((entry) => entry.provenBy !== undefined).map((entry) => entry.command)).toEqual(commands.map((entry) => entry.command));
    expect(checked.message).toContain(`The done-when command cd ${at} && npm test was not run again: the whole suite of ${project.name} passed just before on the same work, and this command runs the same tests.`);
  });

  it("runs when it could run more or other than the suite, or when the suite did not run whole", async () => {
    const project = changed();
    withScripts(project, { test: "jest", pretest: "node build.js" });
    const at = `codebases/${project.name}`;
    const commands: PlanCommand[] = [
      { check: "done-when", command: `cd ${at} && npm test` },
      { check: "done-when", command: `cd ${at} && npx jest src/__tests__/a.test.js` },
      { check: "done-when", command: `cd ${at} && npm test -- a` },
      { check: "done-when", command: `CI=1 npm test --prefix ${at}` },
      { check: "done-when", command: `cd ${at} && npx jest && echo ok` },
      { check: "done-when", command: `cd ${at}/src && npx jest` },
    ];
    const runners = stubs([], [ok]);
    expect((await close(project, commands, runners)).closes).toBe(true);
    expect(runners.verified).toEqual(commands.map((entry) => entry.command));

    withScripts(project, { test: "jest --ci" });
    const again = stubs([], [ok]);
    await close(project, [{ check: "done-when", command: `cd ${at} && npm test` }], again);
    expect(again.verified).toEqual([`cd ${at} && npm test`]);

    const noSuite = stubs([], []);
    await close(project, [{ check: "done-when", command: `cd ${at} && npx jest` }], noSuite, []);
    expect(noSuite.calls).toEqual([]);
    expect(noSuite.verified).toEqual([`cd ${at} && npx jest`]);
  });
});

describe("a check's own entry", () => {
  const checksOf = (project: SmallProject) => listJobsOf(registryDir, project.app).filter((entry) => entry.kind === CHECK_KIND);

  it("is held while the tests run and gone after a check that passes, one that fails and one that throws", async () => {
    for (const [answers, throws] of [[[ok], false], [[failedA, failedA, ok], false], [[], true]] as const) {
      const project = changed();
      const seen: number[] = [];
      const runners = stubs([], [...answers]);
      const runJob = runners.deps.runJob;
      runners.deps.runJob = async (command, cwd, kind) => {
        seen.push(checksOf(project).length);
        if (throws) throw new Error("the runner broke");
        return runJob(command, cwd, kind);
      };
      const checked = task(project, "", runners);
      if (throws) await expect(checked).rejects.toThrow("the runner broke");
      else await checked;
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((count) => count === 1)).toBe(true);
      expect(checksOf(project)).toEqual([]);
    }
  });

  it("lets one of two checks asked for at once run, and the other answers that the tests were not run", async () => {
    const project = changed();
    const runners = stubs([], [ok]);
    const runJob = runners.deps.runJob;
    runners.deps.runJob = async (command, cwd, kind) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return runJob(command, cwd, kind);
    };
    const both = await Promise.all([task(project, "", runners), task(project, "", runners)]);
    // Either of the two may take the entry first.
    expect(both.filter((checked) => checked.closes)).toHaveLength(1);
    const [second] = both.filter((checked) => !checked.closes);
    expect(second.checks.notStarted).toMatch(new RegExp(`^the tests were not run because a check is already running in codebases/${project.name}: the tests of task P1\\.1, started at `));
    expect(second.message).toContain("Task P1.1 stays open: the tests were not run because a check is already running");
    expect(runners.calls).toHaveLength(1);
    expect(checksOf(project)).toEqual([]);
  });
});

describe("the proof without the work at a task's close", () => {
  it("says how the proof was shown when the task closes, and asks nothing more of a task with no kind given", async () => {
    const project = changed();
    const runners = stubs([ok], [ok]);
    const request = { project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check" };
    const plain = await checkTask(request, depsFor(project, runners));
    expect(plain.message).toBe("Task P1.1 closes: verify and tests passed.");
    const proven = await checkTask({ ...request, behaviour: { kind: "fix", declared: true }, claimed: { at: "", once: "the project has no codebase at codebases/x" } }, depsFor(project, stubs([ok], [ok])));
    expect(proven).toMatchObject({ closes: true, proof: { kind: "fix", parts: [{ shown: "once-only" }] } });
    expect(proven.message).toBe("Task P1.1 closes: verify and tests passed. How it was proven: the proof: proven once only, the project has no codebase at codebases/x.");
  });
});

describe("update-status with the checks", () => {
  const stubChecks = (checked: Partial<CloseChecked> = {}) => {
    const asked: unknown[] = [];
    const empty = { ran: [], passed: [], failed: [], outside: [] };
    return {
      asked,
      checks: {
        task: async (request: unknown): Promise<CloseChecked> => {
          asked.push(request);
          return { closes: true, message: "Task closes.", checks: empty, ...checked };
        },
        milestone: async (): Promise<CloseChecked> => ({ closes: true, message: "", checks: empty }),
      },
    };
  };

  beforeEach(async () => {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "close-checks-core-"));
    const dir = join(TEST_ROOT, "domains", "it", "projects", "demo");
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await mkdir(join(dir, "plans"), { recursive: true });
    await writeFile(join(dir, "project.md"), "# demo\n", "utf-8");
    await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
    await writeFile(
      join(dir, "plans", "20260101-m1.md"),
      "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
      "utf-8",
    );
    await claimTaskCore({ project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
  });
  afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

  const stateOf = () => readFile(join(TEST_ROOT, "domains", "it", "projects", "demo", "state", "milestones", "m1.yaml"), "utf-8");

  it("asks the checks with the task's verify from the plan and answers with their field when the task closes", async () => {
    const stub = stubChecks({ message: "Task P1.1 closes: verify and tests passed." });
    const result = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done" }, { checks: stub.checks });
    expect(stub.asked).toEqual([
      {
        project: "demo",
        milestone: "m1",
        taskId: "P1.1",
        verify: "npm test",
        behaviour: { kind: "new", declared: false },
        claimed: { at: expect.any(String), once: "the project has no codebase at codebases/demo", noCodebase: true },
        projectDir: join(TEST_ROOT, "domains", "it", "projects", "demo"),
      },
    ]);
    expect(result).toMatchObject({ status: "done", checks: { ran: [], failed: [], message: "Task P1.1 closes: verify and tests passed." } });
    expect(await stateOf()).toContain("done");
  });

  it("takes a kind said at the close only with its reason and where the plan says none, and keeps the proof's record", async () => {
    const stub = stubChecks({ proof: { kind: "keeps", saidAtClose: "a rename", parts: [{ part: "keeps", shown: "kept-unreached", evidence: "none reach" }], ranOn: "" } });
    const refused = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind: "keeps" }, { checks: stub.checks }).catch((caught) => caught);
    expect(refused.message).toContain("Missing required: kindReason");
    await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind: "keeps", kindReason: "a rename", aim: "one name for the total", aimSeen: "! grep -rq oldTotal src" }, { checks: stub.checks });
    expect(stub.asked[0]).toMatchObject({ behaviour: { kind: "keeps", declared: true, aim: "one name for the total", aimSeen: "! grep -rq oldTotal src" }, saidAtClose: "a rename" });
    const state = await stateOf();
    expect(state).toContain("saidAtClose: a rename");
    expect(state).not.toContain("claimed:");
  });

  it.each(["keeps", "both"])("refuses a kind %s said at the close without its aim and how it is seen, writing nothing", async (kind) => {
    const stub = stubChecks({});
    const before = await stateOf();
    for (const [given, missing] of [
      [{}, "Missing required: aim, aimSeen"],
      [{ aim: "one name for the total" }, "Missing required: aimSeen"],
      [{ aimSeen: "second reader" }, "Missing required: aim."],
    ] as const) {
      const refused = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind, kindReason: "a rename", ...given }, { checks: stub.checks }).catch((caught) => caught);
      expect(refused).toBeInstanceOf(CommandError);
      expect(refused.message).toContain(missing);
    }
    expect(stub.asked).toEqual([]);
    expect(await stateOf()).toBe(before);
  });

  it("judges an aimSeen said at the close as a plan's proof is judged, and takes the second reader as it is", async () => {
    const stub = stubChecks({});
    const before = await stateOf();
    const refused = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind: "keeps", kindReason: "a rename", aim: "one name", aimSeen: "echo renamed" }, { checks: stub.checks }).catch((caught) => caught);
    expect(refused.message).toBe('Task "P1.1" aimSeen is refused: it only prints, so it passes whatever the work did; run the check itself, a command that fails when the work is missing');
    expect(stub.asked).toEqual([]);
    expect(await stateOf()).toBe(before);
    await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind: "both", kindReason: "a rename and a field", aim: "one name", aimSeen: "second reader" }, { checks: stub.checks });
    expect(stub.asked[0]).toMatchObject({ behaviour: { kind: "both", declared: true, aim: "one name", aimSeen: "second reader" } });
  });

  it("refuses a kind at the close where the plan says one", async () => {
    const plan = join(TEST_ROOT, "domains", "it", "projects", "demo", "plans", "20260101-m1.md");
    await writeFile(plan, (await readFile(plan, "utf-8")).replace("  parallel: false", "  behaviour: new\n  parallel: false"), "utf-8");
    const refused = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", kind: "keeps", kindReason: "x" }, { checks: stubChecks({}).checks }).catch((caught) => caught);
    expect(refused.message).toContain("says its kind in the plan (new)");
  });

  it("refuses the close with the checks field and changes no state when a check fails", async () => {
    const failed = { check: "tests" as const, command: "node cli tests-for", exitCode: 1, failing: ["x.test.js"] };
    const stub = stubChecks({ closes: false, message: "Task P1.1 stays open: tests failed.", checks: { ran: [failed], passed: [], failed: [failed], outside: [] } });
    const before = await stateOf();
    const error = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done" }, { checks: stub.checks }).catch((caught) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect(error.message).toBe("Task P1.1 stays open: tests failed.");
    expect(error.details).toEqual({ checks: { ran: [failed], passed: [], failed: [failed], outside: [] } });
    expect(await stateOf()).toBe(before);
    expect(before).toContain("in_progress");
  });

  it("checks only the move to done", async () => {
    const stub = stubChecks({ closes: false, message: "no" });
    await expect(updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "blocked", blocker: "x" }, { checks: stub.checks })).resolves.toMatchObject({ status: "blocked" });
    expect(stub.asked).toEqual([]);
  });

  it("skips the checks when none are passed, as a stub-driven caller does", async () => {
    await expect(updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done" })).resolves.toMatchObject({ status: "done" });
  });
});

describe("the shipped settings", () => {
  it("deny an agent's write to the known failures", async () => {
    const settings = JSON.parse(await readFile(join(__dirname, "..", "..", "templates", "product", "settings.json"), "utf-8")) as { permissions: { deny: string[] } };
    // The host applies an Edit rule to every tool that writes a file, so a Write rule would add nothing.
    expect(settings.permissions.deny).toContain("Edit(**/assistant/tests/**/known-failures.json)");
  });
});
