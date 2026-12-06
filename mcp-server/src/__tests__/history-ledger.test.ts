import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing modules that depend on it (mirrors validate-engine.test.ts).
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

import {
  readOrInitLedger,
  buildMilestoneEntry,
  upsertMilestoneEntry,
  recordMilestone,
  stampStartDate,
  type HistoryLedger,
  type MilestoneState,
} from "../utils/history";
import { readYaml } from "../utils/files";
import type { PlanTask } from "../tools/get-next-tasks";

const PROJECT = "ledger-proj";
function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}
function ledgerFile(): string {
  return join(projectDir(), "state", "history.yaml");
}
function planTask(task: string, name: string): PlanTask {
  return { task, name, files: [], owner: "backend", parallel: false, blockedBy: [], implements: [], action: "", verify: "", done: "" };
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "history-ledger-"));
  await mkdir(join(projectDir(), "state"), { recursive: true });
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("ledger writer", () => {
  test("initializes a skeleton when no ledger exists", async () => {
    const ledger = await readOrInitLedger(PROJECT);
    expect(ledger).toEqual({ project: PROJECT, milestones: [] });
  });

  test("appends a new milestone and upserts an existing one in place without duplicating", () => {
    const ledger: HistoryLedger = { project: PROJECT, milestones: [] };
    upsertMilestoneEntry(ledger, { name: "m1", started: "2026-01-01", completed: "2026-01-02", status: "done", plan: "p1.md", tasks: {} });
    upsertMilestoneEntry(ledger, { name: "m2", started: "2026-02-01", completed: "2026-02-02", status: "done", plan: "p2.md", tasks: {} });
    expect(ledger.milestones.map((milestone) => milestone.name)).toEqual(["m1", "m2"]);

    upsertMilestoneEntry(ledger, { name: "m1", started: "2026-01-01", completed: "2026-01-09", status: "done", plan: "p1.md", tasks: {} });
    expect(ledger.milestones.map((milestone) => milestone.name)).toEqual(["m1", "m2"]);
    expect(ledger.milestones[0].completed).toBe("2026-01-09");
  });
});

describe("ledger entry", () => {
  const planTasks = [planTask("P1.1", "Build the thing"), planTask("P1.2", "Test the thing")];

  test("resolves task names from the plan, falls back to the id, normalizes completed to done", () => {
    const milestone: MilestoneState = {
      milestone: "feature-x",
      plan: "20260101-feature-x.md",
      started: "2026-01-01",
      tasks: { "P1.1": { status: "done" }, "P1.2": { status: "completed" }, "P9.9": { status: "done" } },
    };
    const entry = buildMilestoneEntry(milestone, planTasks, "2026-01-05");
    expect(entry.status).toBe("done");
    expect(entry.tasks["P1.1"]).toEqual({ status: "done", name: "Build the thing" });
    expect(entry.tasks["P1.2"]).toEqual({ status: "done", name: "Test the thing" });
    expect(entry.tasks["P9.9"]).toEqual({ status: "done", name: "P9.9" });
  });

  test("falls back started to the completed date when the milestone has no start", () => {
    const milestone: MilestoneState = { milestone: "m", plan: "p.md", tasks: { "P1.1": { status: "done" } } };
    const entry = buildMilestoneEntry(milestone, planTasks, "2026-03-03");
    expect(entry.started).toBe("2026-03-03");
  });
});

describe("started capture", () => {
  test("sets started on first touch and never overwrites it", () => {
    const milestone: { started?: string } = {};
    stampStartDate(milestone, "2026-01-01");
    expect(milestone.started).toBe("2026-01-01");
    stampStartDate(milestone, "2026-06-06");
    expect(milestone.started).toBe("2026-01-01");
  });
});

describe("complete writes ledger", () => {
  const planTasks = [planTask("P1.1", "Do it")];

  test("recordMilestone creates the ledger file with header fields and one entry", async () => {
    // An old per-task `assignee` is tolerated on input and ignored: it is not
    // written to the ledger (single-user workflow drops assignee).
    const milestone: MilestoneState = {
      milestone: "first",
      plan: "p.md",
      started: "2026-01-01",
      tasks: { "P1.1": { status: "done", assignee: "dev@example.com" } },
    };
    const result = await recordMilestone(PROJECT, milestone, planTasks, "2026-01-02");
    expect(result.added).toBe(true);

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    expect(ledger.project).toBe(PROJECT);
    expect((ledger as unknown as Record<string, unknown>).assignee).toBeUndefined();
    expect(ledger.milestones).toHaveLength(1);
    expect(ledger.milestones[0].tasks["P1.1"]).toEqual({ status: "done", name: "Do it" });
  });

  test("recording the same milestone twice updates in place without duplicating", async () => {
    const milestone: MilestoneState = { milestone: "dup", plan: "p.md", started: "2026-01-01", tasks: { "P1.1": { status: "done" } } };
    await recordMilestone(PROJECT, milestone, planTasks, "2026-01-02");
    const second = await recordMilestone(PROJECT, milestone, planTasks, "2026-01-03");
    expect(second.added).toBe(false);

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    expect(ledger.milestones).toHaveLength(1);
    expect(ledger.milestones[0].completed).toBe("2026-01-03");
  });
});
