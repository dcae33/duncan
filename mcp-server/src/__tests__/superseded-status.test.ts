import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing the modules that read it (mirrors command-core.test.ts).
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
import { readYaml } from "../utils/files";

const PROJECT = "demo";
const PLAN = "20260101-m1.md";

function projDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}
function milestoneFile(): string {
  return join(projDir(), "state", "milestones", "m1.yaml");
}
function planTaskBlock(id: string, name: string): string {
  return `- task: ${id}\n  name: ${name}\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
}

async function seedProject(): Promise<void> {
  const dir = projDir();
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(
    join(dir, "plans", PLAN),
    `# m1\n\n## Spec\nspecs/x.md\n\n${planTaskBlock("P1.1", "a")}\n${planTaskBlock("P1.2", "b")}\n`,
    "utf-8",
  );
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "superseded-status-"));
  await seedProject();
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("superseded needs its reason", () => {
  test("update-status accepts superseded with a reason and stores both on the task", async () => {
    const result = await updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.1",
      status: "superseded",
      reason: "Answered by decisions/2026-08-11-annotation-transport-mechanism.md.",
      plan: PLAN,
    });
    expect(result).toMatchObject({ taskId: "P1.1", status: "superseded" });

    const state = await readYaml<{ tasks: Record<string, { status: string; reason?: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"].status).toBe("superseded");
    expect(state.tasks["P1.1"].reason).toBe("Answered by decisions/2026-08-11-annotation-transport-mechanism.md.");
  });

  test("refuses superseded without a reason, naming the field and why it is required", async () => {
    const attempt = updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.1",
      status: "superseded",
      plan: PLAN,
    });
    await expect(attempt).rejects.toBeInstanceOf(CommandError);
    await expect(attempt).rejects.toThrow(/Missing required: reason/);
    await expect(attempt).rejects.toThrow(/indistinguishable from an abandoned one/);
  });

  test("refuses a blank reason, which would record the same ambiguity as none at all", async () => {
    await expect(
      updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "superseded", reason: "   ", plan: PLAN }),
    ).rejects.toThrow(/Missing required: reason/);
  });

  test("a refused supersede writes nothing to the milestone state", async () => {
    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "pending", plan: PLAN });
    await expect(
      updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "superseded", plan: PLAN }),
    ).rejects.toThrow(/Missing required: reason/);

    const state = await readYaml<{ tasks: Record<string, { status: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"].status).toBe("pending");
  });
});

describe("superseded is terminal", () => {
  test("a superseded task cannot be claimed, and the refusal carries its reason", async () => {
    await updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.1",
      status: "superseded",
      reason: "The spike's question changed.",
      plan: PLAN,
    });
    await expect(
      claimTaskCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", plan: PLAN }),
    ).rejects.toThrow(/was superseded: The spike's question changed\./);
  });

  test("a superseded task can be set back to pending when the question is live again", async () => {
    await updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.1",
      status: "superseded",
      reason: "Overtaken by events.",
      plan: PLAN,
    });
    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "pending", plan: PLAN });

    const state = await readYaml<{ tasks: Record<string, { status: string; reason?: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"].status).toBe("pending");
    // The reason belonged to the supersession; leaving it on a pending task would
    // read as a live justification for work that is live again.
    expect(state.tasks["P1.1"].reason).toBeUndefined();
  });
});

describe("the four existing statuses are untouched", () => {
  test.each(["pending", "in_progress", "blocked", "done"])("%s still lands with no reason required", async (status) => {
    const result = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status, plan: PLAN });
    expect(result).toMatchObject({ taskId: "P1.1", status });

    const state = await readYaml<{ tasks: Record<string, { status: string; reason?: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"]).toEqual({ status });
  });

  test("blocked still carries its blocker and nothing else", async () => {
    await updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.2",
      status: "blocked",
      blocker: "waiting on the decision record",
      plan: PLAN,
    });
    const state = await readYaml<{ tasks: Record<string, unknown> }>(milestoneFile());
    expect(state.tasks["P1.2"]).toEqual({ status: "blocked", blocker: "waiting on the decision record" });
  });

  test("an unknown status is still refused, now listing superseded among the five", async () => {
    await expect(
      updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "wat", plan: PLAN }),
    ).rejects.toThrow(/Must be one of: pending, in_progress, blocked, done, superseded\./);
  });
});

describe("pre-existing state files", () => {
  test("a milestone YAML written before this status loads and updates unchanged", async () => {
    // A file in the shape the workflow wrote before superseded existed, including
    // the per-task assignee old YAMLs still carry.
    await writeFile(
      milestoneFile(),
      "milestone: m1\nplan: 20260101-m1.md\nstarted: 2026-01-01\ntasks:\n  P1.1:\n    status: done\n    assignee: dev@example.com\n  P1.2:\n    status: pending\n",
      "utf-8",
    );

    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.2", status: "done" });

    const state = await readYaml<{
      started: string;
      tasks: Record<string, { status: string; assignee?: string }>;
    }>(milestoneFile());
    expect(state.started).toBe("2026-01-01");
    expect(state.tasks["P1.1"]).toEqual({ status: "done", assignee: "dev@example.com" });
    expect(state.tasks["P1.2"]).toEqual({ status: "done" });
  });
});
