import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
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

import { CommandError, claimTaskCore, updateStatusCore, completeCore } from "../commands/core";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

async function seedProject(): Promise<void> {
  const dir = projDir("demo");
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(
    join(dir, "plans", "20260101-m1.md"),
    "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n\n- task: P1.2\n  name: b\n  files: [y]\n  owner: lead\n  parallel: false\n  blockedBy: [P1.1]\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
    "utf-8",
  );
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "command-core-"));
  await seedProject();
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("claimTaskCore", () => {
  it("claims an unblocked task and writes the state", async () => {
    const result = await claimTaskCore({ project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    expect(result).toMatchObject({ project: "demo", milestone: "m1", taskId: "P1.1", status: "in_progress" });
    const state = await readFile(join(projDir("demo"), "state", "milestones", "m1.yaml"), "utf-8");
    expect(state).toContain("P1.1");
    expect(state).toContain("in_progress");
  });

  it("throws CommandError on missing fields", async () => {
    await expect(claimTaskCore({ project: "demo" })).rejects.toBeInstanceOf(CommandError);
  });

  it("throws CommandError (with the blockers) when the task is blocked", async () => {
    await expect(
      claimTaskCore({ project: "demo", milestone: "m1", taskId: "P1.2", plan: "20260101-m1.md" }),
    ).rejects.toThrow(/blocked by: P1\.1/);
  });
});

describe("updateStatusCore", () => {
  it("updates a task's status", async () => {
    await claimTaskCore({ project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    const result = await updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "done" });
    expect(result).toMatchObject({ taskId: "P1.1", status: "done" });
  });

  it("rejects an invalid status with CommandError", async () => {
    await expect(
      updateStatusCore({ project: "demo", milestone: "m1", taskId: "P1.1", status: "wat", plan: "20260101-m1.md" }),
    ).rejects.toThrow(/Invalid status/);
  });
});

describe("completeCore", () => {
  it("refuses to complete with tasks not done", async () => {
    await claimTaskCore({ project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    await expect(completeCore({ project: "demo", milestone: "m1" })).rejects.toThrow(/not done/);
  });

  it("throws when the milestone does not exist", async () => {
    await expect(completeCore({ project: "demo", milestone: "ghost" })).rejects.toThrow(/not found/);
  });
});
