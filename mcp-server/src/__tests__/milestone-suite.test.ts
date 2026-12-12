import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CloseChecked, type CloseChecksDeps, checkMilestone } from "../tasks/close-checks";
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

import { CommandError, completeCore, updateStatusCore } from "../commands/core";

const { root, makeProject } = makeInstall("milestone-suite");

afterAll(removeRoots);

const ok: RunnerResult = { exitCode: 0, output: "" };
const failed = (...files: string[]): RunnerResult => ({ exitCode: 1, output: files.map((file) => `FAIL ${file}\n  ● test\n`).join("") });

function runnersOf(jobs: RunnerResult[]): { deps: Pick<CloseChecksDeps, "runVerify" | "runJob">; commands: string[][] } {
  const commands: string[][] = [];
  const runJob: JobRunner = async (command) => {
    commands.push(command);
    return jobs[commands.length - 1] ?? ok;
  };
  return { deps: { runVerify: async () => ok, runJob }, commands };
}

const suite = (project: SmallProject, jobs: RunnerResult[], files = ["src/a.js"]): Promise<CloseChecked> & { commands: string[][] } => {
  const runners = runnersOf(jobs);
  const promise = checkMilestone({ project: project.name, milestone: "m1", files }, { context: project.context, scratchDir: join(root, ".ai", "scratch"), ...runners.deps });
  return Object.assign(promise, { commands: runners.commands });
};

describe("the whole suite at the close of a milestone", () => {
  it("runs the whole suite once and closes when it passes", async () => {
    const project = makeProject();
    const run = suite(project, [ok]);
    const checked = await run;
    expect(run.commands).toEqual([["npx", "jest"]]);
    expect(checked).toMatchObject({ closes: true, message: "Milestone m1 closes: suite passed." });
    expect(checked.checks.ran.map((entry) => entry.check)).toEqual(["suite"]);
  });

  it("keeps the milestone open and names the failing tests when the suite fails", async () => {
    const project = makeProject();
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    // The first whole run has no earlier pass to compare with, so nothing is named as missed.
    const checked = await suite(project, [failed("src/__tests__/b.test.js"), failed("src/__tests__/b.test.js"), ok]);
    expect(checked.closes).toBe(false);
    expect(checked.checks.failed).toMatchObject([{ check: "suite", failing: [`${project.name}: src/__tests__/b.test.js`] }]);
    expect(checked.message).toContain("Milestone m1 stays open: suite failed");
    expect(checked.message).toContain("src/__tests__/b.test.js");
  });

  it("names the tests the picks had missed, after a whole run that passed earlier", async () => {
    const project = makeProject();
    await suite(project, [ok]);
    put(project.app, "src/c.js", 'module.exports = "c2";\n');
    const checked = await suite(project, [failed("src/__tests__/a.test.js"), failed("src/__tests__/a.test.js"), ok]);
    expect(checked.closes).toBe(false);
    expect(checked.checks.failed[0].missed).toEqual([`${project.name}: src/__tests__/a.test.js`]);
    expect(checked.message).toContain("the picks had missed");
  });

  it("does not run again when the files have not changed since the whole suite passed", async () => {
    const project = makeProject();
    await suite(project, [ok]);
    const run = suite(project, []);
    const checked = await run;
    expect(run.commands).toEqual([]);
    expect(checked.closes).toBe(true);
    expect(checked.checks.ran).toEqual([]);
    expect(checked.checks.passed.map((entry) => entry.check)).toEqual(["suite"]);
  });

  it("closes a failing suite whose failures the judgement puts outside the plan, and names them", async () => {
    const project = makeProject();
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    const checked = await suite(project, [failed("src/__tests__/d.test.js"), ok]);
    expect(checked.closes).toBe(true);
    expect(checked.checks.outside).toMatchObject([{ test: "src/__tests__/d.test.js", verdict: "flaky" }]);
  });

  it("runs nothing for a milestone that changed no code", async () => {
    const project = makeProject();
    const run = suite(project, [], []);
    expect(await run).toMatchObject({ closes: true, message: "Milestone m1 closes: nothing to run." });
    expect(run.commands).toEqual([]);
  });

  it("leaves the milestone open when the runner cannot start", async () => {
    const project = makeProject();
    const checked = await suite(project, [{ exitCode: 75, output: "" }]);
    expect(checked.closes).toBe(false);
    expect(checked.checks.notStarted).toContain("could not start for lack of memory");
  });
});

describe("complete with the checks", () => {
  const empty = { ran: [], passed: [], failed: [], outside: [] };
  const stub = (closes: boolean) => {
    const asked: unknown[] = [];
    return {
      asked,
      checks: {
        task: async (): Promise<CloseChecked> => ({ closes: true, message: "", checks: empty }),
        milestone: async (request: unknown): Promise<CloseChecked> => {
          asked.push(request);
          return { closes, message: closes ? "Milestone m1 closes: suite passed." : "Milestone m1 stays open: suite failed.", checks: empty };
        },
      },
    };
  };
  const projectDir = () => join(TEST_ROOT, "domains", "it", "projects", "demo");
  const plan = (files: string) =>
    `# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: ${files}\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;

  async function seed(files: string): Promise<void> {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "milestone-suite-core-"));
    await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
    await mkdir(join(projectDir(), "plans"), { recursive: true });
    await writeFile(join(projectDir(), "project.md"), "# demo\n", "utf-8");
    await writeFile(join(projectDir(), "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
    await writeFile(join(projectDir(), "plans", "20260101-m1.md"), plan(files), "utf-8");
    await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done", plan: "20260101-m1.md" });
  }
  afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

  it("asks for the suite with the plan's files in the project's codebase, and answers with the field when it closes", async () => {
    await seed("[codebases/demo/src/a.ts, workspaces/main/projects/demo/state/notes/m1.md]");
    const stubbed = stub(true);
    const result = await completeCore({ project: "demo", milestone: "m1" }, { checks: stubbed.checks });
    expect(stubbed.asked).toEqual([{ project: "demo", milestone: "m1", files: ["src/a.ts"] }]);
    expect(result.checks).toMatchObject({ message: "Milestone m1 closes: suite passed." });
  });

  it("refuses the close with the field and writes nothing when the suite fails", async () => {
    await seed("[codebases/demo/src/a.ts]");
    const error = await completeCore({ project: "demo", milestone: "m1" }, { checks: stub(false).checks }).catch((caught) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect(error.details).toEqual({ checks: empty });
    await expect(readFile(join(projectDir(), "summary.md"), "utf-8")).rejects.toThrow();
    expect(await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8")).toContain("m1");
  });

  it("asks nothing of a milestone that names no file in a codebase", async () => {
    await seed("[workspaces/main/projects/demo/specs/x.md]");
    const stubbed = stub(true);
    await completeCore({ project: "demo", milestone: "m1" }, { checks: stubbed.checks });
    expect(stubbed.asked).toEqual([{ project: "demo", milestone: "m1", files: [] }]);
  });

  it("does not run the suite when the milestone closes as superseded", async () => {
    await seed("[codebases/demo/src/a.ts]");
    const stubbed = stub(false);
    await expect(completeCore({ project: "demo", milestone: "m1", outcome: "superseded", reason: "moved on" }, { checks: stubbed.checks })).resolves.toMatchObject({ outcome: "superseded" });
    expect(stubbed.asked).toEqual([]);
  });
});
