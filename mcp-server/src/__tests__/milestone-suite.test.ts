import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { keepClaimedState } from "../tasks/claimed-state";
import { type CloseChecked, type CloseChecksDeps, checkMilestone, checkTask } from "../tasks/close-checks";
import { reviewPlanContent } from "../validation/plan-review";
import type { JobRunner, RunnerResult } from "../tests-for/run";
import { type SmallProject, commitAll, makeInstall, put, removeRoots } from "./tests-for-fixture";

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

import { closeRequestOf, CommandError, claimTaskCore, completeCore, updateStatusCore } from "../commands/core";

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

describe("the end of a plan where the map runs the whole suite at night and at a release", () => {
  const LINE = "repositories:\n  - path: NAME\n    wholeSuite: at-night-and-release\n";
  const lineOf = (project: SmallProject): string => project.context.projectDir(project.name) as string;

  async function planEnd(project: SmallProject, since: Awaited<ReturnType<typeof keepClaimedState>>, jobs: RunnerResult[] = []): Promise<{ checked: CloseChecked; commands: string[][] }> {
    const runners = runnersOf(jobs);
    const checked = await checkMilestone(
      { project: project.name, milestone: "m1", files: ["src/a.js"], projectDir: lineOf(project), since: "repositories" in since ? since.repositories : [] },
      { context: project.context, scratchDir: join(root, ".ai", "scratch"), ...runners.deps },
    );
    return { checked, commands: runners.commands };
  }

  it("runs the tests of everything changed since the first claim, and says the whole suite never passed", async () => {
    const project = makeProject(LINE);
    put(project.app, "src/d.js", "module.exports = 1;\n");
    const since = await keepClaimedState(project.context.codebasesDir, project.name);
    // Two tasks' work, one of them committed since.
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    commitAll(project.app, "a task");
    put(project.app, "src/b.js", 'module.exports = "b2";\n');

    const { checked, commands } = await planEnd(project, since);

    expect(commands).toEqual([["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js", "src/__tests__/b.test.js"]]);
    expect(checked.closes).toBe(true);
    expect(checked.message).toContain("the whole suite runs at night and at a release, not at this close, which ran the tests of the plan's change; it has never passed on record.");
  });

  it("says when the whole suite last passed, and whether that was on this state", async () => {
    const project = makeProject(LINE);
    const since = await keepClaimedState(project.context.codebasesDir, project.name);
    const whole = await planEnd(project, { at: "", once: "not kept" });
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const later = await planEnd(project, since);

    expect(whole.commands).toEqual([["npx", "jest"]]);
    expect(whole.checked.message).toContain("the state at the plan's first claim was not kept, so the whole suite was asked for here; it passed on this state");
    expect(later.commands).toEqual([["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"]]);
    expect(later.checked.message).toMatch(/it last passed on \S+, on an earlier state\./);
  });

  it("keeps a plan open when a test of its change fails", async () => {
    const project = makeProject(LINE);
    const since = await keepClaimedState(project.context.codebasesDir, project.name);
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const broken = failed("src/__tests__/a.test.js");

    const { checked } = await planEnd(project, since, [broken, broken, ok]);

    expect(checked.closes).toBe(false);
    expect(checked.checks.failed).toMatchObject([{ check: "tests", failing: [`${project.name}: src/__tests__/a.test.js`] }]);
    expect(checked.checks.failed[0].command).toContain("src/__tests__/a.test.js");
  });

  it("keeps the state of the first claim until the plan closes, and without the line runs the whole suite", async () => {
    for (const [map, expected] of [[LINE, ["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js", "src/__tests__/b.test.js"]], [undefined, ["npx", "jest"]]] as const) {
      TEST_ROOT = root;
      const project = makeProject();
      const folder = join(root, "domains", "it", "projects", project.name);
      put(folder, "project.md", `# ${project.name}\n`);
      if (map !== undefined) put(folder, "test-map.yaml", map.replaceAll("NAME", project.name));
      const file = (name: string): string => `codebases/${project.name}/src/${name}.js`;
      put(folder, "plans/m1.md", `## Phase 1: x\n\n- task: P1.1\n  name: one\n  files: [${file("a")}]\n\n- task: P1.2\n  name: two\n  files: [${file("b")}]\n`);
      const context = { ...project.context, projectDir: () => folder };
      const commands: string[][] = [];
      const deps: CloseChecksDeps = {
        context,
        scratchDir: join(root, ".ai", "scratch"),
        runVerify: async () => ok,
        runJob: async (command) => {
          commands.push(command);
          return ok;
        },
      };
      const checks = { task: (request: Parameters<typeof checkTask>[0]) => checkTask(request, deps), milestone: (request: Parameters<typeof checkMilestone>[0]) => checkMilestone(request, deps) };

      for (const [taskId, name] of [["P1.1", "a"], ["P1.2", "b"]]) {
        await claimTaskCore({ project: project.name, milestone: "m1", taskId, plan: "m1.md" });
        put(project.app, `src/${name}.js`, `module.exports = "${name}2";\n`);
        await updateStatusCore({ project: project.name, milestone: "m1", taskId, status: "done" }, { checks });
      }
      commands.length = 0;
      const done = await completeCore({ project: project.name, milestone: "m1" }, { checks });

      expect(commands).toEqual([expected]);
      expect(done.checks.message).toContain(map === undefined ? "suite" : "runs at night and at a release");
    }
  });

  it("has the review of a plan remark on a whole run", () => {
    const plan = `# p\n\n## Phase 1: x\n\n- task: P1.1\n  name: one\n  files: [src/a.ts]\n  verify: ./duncan heavy-run '{"command":["npm","test"]}'\n\n- task: P1.2\n  name: two\n  files: [src/b.ts]\n  verify: npx jest src/__tests__/b.test.ts\n`;
    const remarks = (wholeSuiteElsewhere: boolean): (string | undefined)[] => reviewPlanContent("p.md", plan, null, { wholeSuiteElsewhere }).advisories.filter((entry) => entry.rule === "whole-suite-run").map((entry) => entry.taskId);

    expect(remarks(true)).toEqual(["P1.1"]);
    expect(remarks(false)).toEqual([]);
  });
});

describe("the state of the folders at a plan's first claim", () => {
  const PLAN = "# m1\n\n- task: P1.1\n  name: a\n  files: [codebases/NAME/src/a.js]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n";
  const claimed = async (map?: string) => {
    TEST_ROOT = root;
    const project = makeProject();
    const folder = join(root, "domains", "it", "projects", project.name);
    put(folder, "project.md", `# ${project.name}\n`);
    if (map !== undefined) put(folder, "test-map.yaml", map.replaceAll("NAME", project.name));
    put(folder, "plans/m1.md", PLAN.replaceAll("NAME", project.name));
    await claimTaskCore({ project: project.name, milestone: "m1", taskId: "P1.1", plan: "m1.md" });
    const state = parse(await readFile(join(folder, "state", "milestones", "m1.yaml"), "utf-8"));
    return { project, state, request: await closeRequestOf(project.name, "m1", state, null) };
  };

  it("is kept for every plan, also where the close runs no whole suite elsewhere, and is not handed to that close", async () => {
    const { project, state, request } = await claimed();
    expect(state.since).toEqual([expect.objectContaining({ path: project.name, commit: expect.stringMatching(/^[0-9a-f]{40}$/) })]);
    expect(request).not.toHaveProperty("since");
    expect(request).not.toHaveProperty("projectDir");
  });

  it("is handed to the close where the test map runs a whole suite elsewhere", async () => {
    const { state, request } = await claimed("repositories:\n  - path: NAME\n    wholeSuite: at-night-and-release\n");
    expect(request.since).toEqual(state.since);
    expect(request.projectDir).toBeDefined();
  });
});
