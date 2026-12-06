import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

import { runReadOnly } from "../commands/read-only";
import { reviewPlan } from "../validation/plan-review";
import { renderPlan } from "../templates/plan";

const PROJECT = "fixture-proj";
const PLAN = "20260101-p.md";

const planText = renderPlan({
  name: "p",
  overview: "ov",
  uiWork: "ui",
  doneWhen: [{ outcome: "The feature works properly" }],
  specRef: "specs/s.md",
  dependencies: [],
  phases: [
    {
      name: "Build",
      number: 1,
      tasks: [
        {
          task: "P1.1",
          name: "Build",
          files: ["src/a.ts"],
          owner: "backend",
          parallel: false,
          blockedBy: [],
          implements: ["FR-001"],
          action: "Build it.",
          verify: "npm test",
          done: "Built.",
        },
      ],
    },
  ],
});

const repo = () => ({ rootDir: TEST_ROOT, projectsDir: join(TEST_ROOT, "domains", "it", "projects") });

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "review-core-"));
  const projectDir = join(TEST_ROOT, "domains", "it", "projects", PROJECT);
  await mkdir(join(projectDir, "plans"), { recursive: true });
  await writeFile(join(projectDir, "project.md"), "# fixture\n", "utf-8");
  await writeFile(join(projectDir, "plans", PLAN), planText, "utf-8");
  await mkdir(join(TEST_ROOT, "domains", "it", "evals", "fixtures", "plans"), { recursive: true });
  await writeFile(join(TEST_ROOT, "domains", "it", "evals", "fixtures", "plans", "p.md"), planText, "utf-8");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("the review-plan read-only core", () => {
  it("answers a live plan exactly as the CLI's reviewPlan does", async () => {
    const core = await runReadOnly("review-plan", repo(), { project: PROJECT, plan: PLAN });
    expect(core).toEqual(await reviewPlan(PROJECT, PLAN));
    const rules = (core as { advisories: Array<{ rule: string }> }).advisories.map((advisory) => advisory.rule);
    expect(rules).toEqual(["done-when-vague", "ui-done-unrendered"]);
  });

  it("reviews a fixture under the corpus home", async () => {
    const core = (await runReadOnly("review-plan", repo(), { fixture: "fixtures/plans/p.md" })) as {
      plan: string;
      ready: boolean;
    };
    expect(core.plan).toBe("fixtures/plans/p.md");
    expect(core.ready).toBe(true);
  });

  it("refuses a fixture that resolves outside the corpus home", async () => {
    await expect(
      runReadOnly("review-plan", repo(), { fixture: `../projects/${PROJECT}/plans/${PLAN}` }),
    ).rejects.toThrow(/must sit under domains\/it\/evals/);
  });

  it("looks a fixture up in the later folder first, then the earlier one, and refuses a climb out of all of them", async () => {
    const engineEvals = join(TEST_ROOT, "engine", "evals");
    const workspaceEvals = join(TEST_ROOT, "workspaces", "main", "evals");
    await mkdir(join(engineEvals, "fixtures", "plans"), { recursive: true });
    await mkdir(join(workspaceEvals, "fixtures", "plans"), { recursive: true });
    await writeFile(join(engineEvals, "fixtures", "plans", "shipped.md"), planText, "utf-8");
    await writeFile(join(workspaceEvals, "fixtures", "plans", "own.md"), planText, "utf-8");
    const context = { ...repo(), evalsDirs: [workspaceEvals, engineEvals] };
    const own = (await runReadOnly("review-plan", context, { fixture: "fixtures/plans/own.md" })) as { ready: boolean };
    const shipped = (await runReadOnly("review-plan", context, { fixture: "fixtures/plans/shipped.md" })) as { ready: boolean };
    expect([own.ready, shipped.ready]).toEqual([true, true]);
    await expect(runReadOnly("review-plan", context, { fixture: "../../../domains/it/projects/x" })).rejects.toThrow(
      "must sit under workspaces/main/evals, engine/evals",
    );
  });

  it("refuses a fixture combined with a project, and a project without a plan", async () => {
    await expect(
      runReadOnly("review-plan", repo(), { fixture: "fixtures/plans/p.md", project: PROJECT }),
    ).rejects.toThrow(/either fixture, or project and plan/);
    await expect(runReadOnly("review-plan", repo(), { project: PROJECT })).rejects.toThrow(/Missing required/);
  });

  it("gives the command's own answers for a missing project and a missing plan", async () => {
    await expect(runReadOnly("review-plan", repo(), { project: "nope", plan: PLAN })).rejects.toThrow(
      'Project "nope" not found',
    );
    const missing = await runReadOnly("review-plan", repo(), { project: PROJECT, plan: "nope.md" });
    expect(missing).toEqual(await reviewPlan(PROJECT, "nope.md"));
  });
});
