import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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

const PROJECT = "cli-fixes-proj";
function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

/** Write a plan with the given task ids (each a trivial task). */
async function writePlan(filename: string, taskIds: string[]): Promise<void> {
  const tasks = taskIds
    .map((id) => `- task: ${id}\n  name: Task ${id}\n  files: []\n`)
    .join("");
  await writeFile(
    join(projectDir(), "plans", filename),
    `# plan\n\n## Spec\nspecs/x.md\n\n## Phase 1\n\n${tasks}`,
    "utf-8",
  );
}

/** Write a milestone state file tracking the given {taskId: status} map. */
async function writeMilestone(
  filename: string,
  milestone: string,
  plan: string,
  tasks: Record<string, string>,
): Promise<void> {
  const body = Object.entries(tasks)
    .map(([id, status]) => `  ${id}:\n    status: ${status}\n`)
    .join("");
  await writeFile(
    join(projectDir(), "state", "milestones", filename),
    `milestone: ${milestone}\nplan: ${plan}\ntasks:\n${body}`,
    "utf-8",
  );
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "cli-fixes-milestones-"));
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "specs"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# CLI Fixes Proj\n", "utf-8");

  // Cause A: meta-active; plan has P1.1 + P1.2 but the state file only tracks P1.1 (done).
  // All *recorded* tasks are done, yet the plan still has untracked work -> active.
  await writePlan("20260601-causea.md", ["P1.1", "P1.2"]);
  await writeMilestone("causea.yaml", "causea", "20260601-causea.md", { "P1.1": "done" });

  // Cause B: meta-active AND in the ledger (previously completed), but reopened with
  // a pending task -> active, not completed.
  await writePlan("20260601-reopened.md", ["P1.1"]);
  await writeMilestone("reopened.yaml", "reopened", "20260601-reopened.md", { "P1.1": "pending" });

  // Ready-to-complete: meta-active; every plan task done -> readyToComplete (not active, not completed).
  await writePlan("20260601-ready.md", ["P1.1"]);
  await writeMilestone("ready.yaml", "ready", "20260601-ready.md", { "P1.1": "done" });

  // Completed: NOT meta-active; every plan task done -> completed.
  await writePlan("20260601-donecomp.md", ["P1.1"]);
  await writeMilestone("donecomp.yaml", "donecomp", "20260601-donecomp.md", { "P1.1": "done" });

  // Planned-not-started: a plan with no state file.
  await writePlan("20260601-planonly.md", ["P1.1"]);

  await writeFile(
    join(projectDir(), "state", "meta.yaml"),
    "version: 2\nlastUpdated: '2026-06-29'\nactiveMilestones: [causea, reopened, ready]\n",
    "utf-8",
  );
  // Ledger: 'reopened' was completed once (the Cause-B reopen scenario).
  await writeFile(
    join(projectDir(), "state", "history.yaml"),
    `project: ${PROJECT}\nmilestones:\n  - name: reopened\n    started: 2026-05-01\n    completed: 2026-05-10\n    status: done\n    plan: 20260601-reopened.md\n    tasks:\n      P1.1:\n        status: done\n        name: Task P1.1\n`,
    "utf-8",
  );
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("cli-state-consistency: milestone classifier", () => {
  test("Cause A — plan has an untracked task -> active (not completed)", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.active).toContain("causea");
    expect(result.completed).not.toContain("causea");
    expect(result.readyToComplete).not.toContain("causea");
  });

  test("Cause B — a reopened (ledgered) meta-active milestone with a pending task -> active", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.active).toContain("reopened");
    expect(result.completed).not.toContain("reopened");
  });

  test("a meta-active milestone with all plan tasks done -> readyToComplete (not active, not completed)", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.readyToComplete).toContain("ready");
    expect(result.active).not.toContain("ready");
    expect(result.completed).not.toContain("ready");
  });

  test("a non-meta-active milestone with all plan tasks done -> completed", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.completed).toContain("donecomp");
    expect(result.active).not.toContain("donecomp");
  });

  test("a plan with no state file -> plannedNotStarted", async () => {
    const result = await listMilestones(PROJECT);
    expect(result.plannedNotStarted).toContain("planonly");
  });

  test("no milestone appears in more than one bucket", async () => {
    const r = await listMilestones(PROJECT);
    const all = [...r.active, ...r.completed, ...r.readyToComplete, ...r.plannedNotStarted];
    expect(all.length).toBe(new Set(all).size);
  });
});
