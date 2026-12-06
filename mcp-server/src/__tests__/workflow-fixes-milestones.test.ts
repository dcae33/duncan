import { mkdtemp, rm, mkdir, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing modules that depend on it.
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

import { listMilestones } from "../tools/list-milestones";

const PROJECT = "milestones-proj";
function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

async function writePlan(filename: string, taskId: string): Promise<void> {
  await writeFile(
    join(projectDir(), "plans", filename),
    `# plan\n\n## Spec\nspecs/x.md\n\n## Phase 1\n\n- task: ${taskId}\n  name: A task\n  files: []\n`,
    "utf-8",
  );
}
async function writeMilestoneYaml(filename: string, content: string): Promise<void> {
  await writeFile(join(projectDir(), "state", "milestones", filename), content, "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "workflow-fixes-milestones-"));
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "specs"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# Milestones Proj\n", "utf-8");

  // active: a plan + a state file with an incomplete task, listed in meta.
  await writePlan("20260601-act.md", "P1.1");
  await writeMilestoneYaml("act.yaml", "milestone: act\nplan: 20260601-act.md\ntasks:\n  P1.1:\n    status: in_progress\n");
  // completed: a plan + a state file with all tasks done.
  await writePlan("20260601-comp.md", "P1.1");
  await writeMilestoneYaml("comp.yaml", "milestone: comp\nplan: 20260601-comp.md\ntasks:\n  P1.1:\n    status: done\n");
  // plan-only: a plan with no state file.
  await writePlan("20260601-planonly.md", "P1.1");

  await writeFile(
    join(projectDir(), "state", "meta.yaml"),
    "version: 2\nlastUpdated: '2026-06-01'\nactiveMilestones: [act]\n",
    "utf-8",
  );
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("milestones classification", () => {
  test("classifies active, completed, and planned-not-started correctly", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.active).toEqual(["act"]);
    expect(result.completed).toEqual(["comp"]);
    expect(result.plannedNotStarted).toEqual(["planonly"]);
  });

  test("a completed milestone is not mis-reported as active or planned", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.active).not.toContain("comp");
    expect(result.plannedNotStarted).not.toContain("comp");
  });

  test("performs no writes (state dir is unchanged)", async () => {
    const milestonesBefore = (await readdir(join(projectDir(), "state", "milestones"))).sort();
    const plansBefore = (await readdir(join(projectDir(), "plans"))).sort();
    await listMilestones(PROJECT);
    const milestonesAfter = (await readdir(join(projectDir(), "state", "milestones"))).sort();
    const plansAfter = (await readdir(join(projectDir(), "plans"))).sort();
    expect(milestonesAfter).toEqual(milestonesBefore);
    expect(plansAfter).toEqual(plansBefore);
  });
});
