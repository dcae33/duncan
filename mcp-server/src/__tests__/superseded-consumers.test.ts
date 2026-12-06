import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing the modules that read it: the get-next-tasks import
// reaches config.ts (import.meta), as does every file-reading path below.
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
  readTaskStatus,
  selectAvailableTasks,
  type PlanTask,
  type TaskState,
} from "../tools/get-next-tasks";
import { computeHints } from "../utils/task-hints";
import { computeTally, rollUp, type ProjectView, type TaskTally } from "../dashboard/model";
import { renderProjectPage } from "../dashboard/templates";
import { reconcileHistory, type HistoryLedger } from "../utils/history";
import { loadProjectModel, checkLedgerCompleteness } from "../validation/invariants";
import { readYaml } from "../utils/files";

/** A plan task with the fields availability reads; everything else is filler. */
function planTask(id: string, overrides: Partial<PlanTask> = {}): PlanTask {
  return {
    task: id,
    name: `Task ${id}`,
    files: [`src/${id}.ts`],
    owner: "backend",
    parallel: false,
    blockedBy: [],
    implements: ["FR-001"],
    action: "do",
    verify: "npm test",
    done: "ok",
    ...overrides,
  };
}

function states(raw: Record<string, string>): Record<string, TaskState> {
  return Object.fromEntries(
    Object.entries(raw).map(([id, status]) => [id, { status: readTaskStatus(status) }]),
  );
}

function doneSet(raw: Record<string, string>): Set<string> {
  return new Set(Object.entries(raw).filter(([, status]) => status === "done").map(([id]) => id));
}

function available(tasks: PlanTask[], raw: Record<string, string>): string[] {
  return selectAvailableTasks(tasks, states(raw), doneSet(raw)).map((task) => task.task);
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "superseded-consumers-"));
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("get_next_tasks and the superseded vocabulary", () => {
  test("a superseded task is never offered as available", () => {
    const tasks = [planTask("P1.1"), planTask("P1.2"), planTask("P1.3")];
    expect(available(tasks, { "P1.1": "done", "P1.2": "superseded" })).toEqual(["P1.3"]);
  });

  test("a superseded task never reaches a parallel group either", () => {
    const tasks = [
      planTask("P1.1", { parallel: true }),
      planTask("P1.2", { parallel: true }),
      planTask("P1.3", { parallel: true }),
    ];
    const offered = selectAvailableTasks(tasks, states({ "P1.2": "superseded" }), new Set());
    const hints = computeHints(
      offered.map((task) => ({
        taskId: task.task,
        name: task.name,
        files: task.files,
        parallel: task.parallel,
        blockedBy: task.blockedBy,
      })),
      tasks,
    );
    expect(hints.parallelGroups.flat()).toEqual(["P1.1", "P1.3"]);
  });

  test("a task blocked by a superseded dependency stays blocked — supersession is not completion", () => {
    // Superseded closes a task without running it, so nothing downstream of it was
    // satisfied. Treating it as done here would release work on an unmet dependency.
    const tasks = [planTask("P1.1"), planTask("P1.2", { blockedBy: ["P1.1"] })];
    expect(available(tasks, { "P1.1": "superseded" })).toEqual([]);
  });

  test("the union names superseded, and an unrecognised status reads as unknown rather than being asserted", () => {
    expect(readTaskStatus("superseded")).toBe("superseded");
    expect(readTaskStatus("done")).toBe("done");
    expect(readTaskStatus("completed")).toBe("unknown");
    expect(readTaskStatus("whatever-a-hand-edit-wrote")).toBe("unknown");
  });

  test("existing availability is unchanged: pending, in_progress, unrecorded and legacy completed are all still offered", () => {
    const tasks = [planTask("P1.1"), planTask("P1.2"), planTask("P1.3"), planTask("P1.4")];
    expect(available(tasks, { "P1.1": "pending", "P1.2": "in_progress", "P1.3": "completed" })).toEqual([
      "P1.1",
      "P1.2",
      "P1.3",
      "P1.4",
    ]);
  });

  test("existing availability is unchanged: done, explicitly blocked, and dependency-blocked are all still skipped", () => {
    const tasks = [
      planTask("P1.1"),
      planTask("P1.2"),
      planTask("P1.3", { blockedBy: ["P1.2"] }),
      planTask("P1.4"),
    ];
    expect(available(tasks, { "P1.1": "done", "P1.2": "blocked" })).toEqual(["P1.4"]);
  });
});

describe("the dashboard and the superseded vocabulary", () => {
  /** A project view with one milestone carrying the given tally; everything else is filler. */
  function projectWith(tally: TaskTally): ProjectView {
    return {
      slug: "demo",
      title: "demo",
      context: "A demo project.",
      active: [{ name: "m1", status: "active", plan: "p.md", tally }],
      readyToComplete: [],
      completedCount: 0,
      plannedNotStarted: [],
      ledger: [],
      decisions: [],
      summary: "",
    };
  }

  test("a superseded task increments its own count and not pending", () => {
    const tally = computeTally(["P1.1", "P1.2", "P1.3", "P1.4"], {
      "P1.1": "done",
      "P1.2": "superseded",
      "P1.3": "in_progress",
    });
    expect(tally).toEqual({ total: 4, done: 1, inProgress: 1, pending: 1, blocked: 0, superseded: 1 });
  });

  test("superseded work is not open work in the portfolio totals", () => {
    const tally = computeTally(["P1.1", "P1.2", "P1.3"], { "P1.1": "superseded", "P1.2": "pending" });
    expect(rollUp([projectWith(tally)]).openTasks).toBe(2);
  });

  test("the rendered page carries the superseded count", () => {
    const html = renderProjectPage(
      projectWith({ total: 3, done: 1, inProgress: 0, pending: 0, blocked: 0, superseded: 2 }),
    );
    expect(html).toContain('<span class="pill muted">2 superseded</span>');
  });

  test("a project with nothing superseded renders exactly the bytes it did before", () => {
    const html = renderProjectPage(
      projectWith({ total: 3, done: 1, inProgress: 1, pending: 1, blocked: 0, superseded: 0 }),
    );
    expect(html).not.toContain("superseded");
    // The pills that render nothing must also emit nothing — not a blank indented line.
    expect(html).toContain(
      '      <span class="pill pend">1 pending</span>\n      \n      <span class="muted">of 3</span>',
    );
    // The bar keeps its segments in their existing order, with none added.
    expect(html).toContain(
      '<div class="bar"><span style="width:33.33333333333333%;background:var(--done)"></span>' +
        '<span style="width:33.33333333333333%;background:var(--progress)"></span>' +
        '<span style="width:33.33333333333333%;background:var(--pending)"></span></div>',
    );
  });
});

// FR-004 keeps these two in one file on purpose: they answer the same question about the
// same milestone, and a change that teaches one without the other has to fail here.
describe("sync-history and ledger-completeness, together", () => {
  const PROJECT = "closed-early";
  const PLAN = "20260818-spike.md";
  const REASON = "The decision record answered the question the spike asked.";

  function projectDir(): string {
    return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
  }
  function ledgerFile(): string {
    return join(projectDir(), "state", "history.yaml");
  }

  /** One milestone with the given task statuses: not active, not ledgered, plan on disk. */
  async function seedMilestone(tasks: Record<string, { status: string; reason?: string }>): Promise<void> {
    const dir = projectDir();
    await mkdir(join(dir, "plans"), { recursive: true });
    await mkdir(join(dir, "specs"), { recursive: true });
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await writeFile(join(dir, "project.md"), "# closed early\n\nA project.\n", "utf-8");
    await writeFile(
      join(dir, "plans", PLAN),
      `# spike\n\n## Spec\nspecs/x.md\n\n${Object.keys(tasks)
        .map((id) => `- task: ${id}\n  name: Task ${id}\n  files: []`)
        .join("\n\n")}\n`,
      "utf-8",
    );
    await writeFile(
      join(dir, "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-08-18'\nactiveMilestones: []\n",
      "utf-8",
    );
    await writeFile(
      join(dir, "state", "milestones", "spike.yaml"),
      [
        "milestone: spike",
        `plan: ${PLAN}`,
        "started: '2026-08-01'",
        "completed: '2026-08-18'",
        "tasks:",
        ...Object.entries(tasks).flatMap(([id, task]) => [
          `  ${id}:`,
          `    status: ${task.status}`,
          ...(task.reason ? [`    reason: ${JSON.stringify(task.reason)}`] : []),
        ]),
      ].join("\n") + "\n",
      "utf-8",
    );
  }

  const closedEarly = { "P1.1": { status: "done" }, "P1.2": { status: "superseded", reason: REASON } };

  test("a milestone left done-or-superseded is recordable, and carries the outcome complete would derive", async () => {
    await seedMilestone(closedEarly);

    const result = await reconcileHistory(PROJECT);
    expect(result.added).toEqual(["spike"]);
    expect(result.pending).toEqual([]);

    const entry = (await readYaml<HistoryLedger>(ledgerFile())).milestones[0];
    expect(entry.outcome).toBe("superseded");
    expect(entry.tasks["P1.1"]).toEqual({ status: "done", name: "Task P1.1" });
    expect(entry.tasks["P1.2"]).toEqual({ status: "superseded", name: "Task P1.2", reason: REASON });
  });

  test("ledger-completeness fires on that same milestone while unledgered, and is quiet once recorded", async () => {
    await seedMilestone(closedEarly);

    const before = checkLedgerCompleteness(await loadProjectModel(PROJECT));
    expect(before.map((violation) => [violation.rule, violation.identifier])).toEqual([
      ["ledger-completeness", "spike"],
    ]);

    await reconcileHistory(PROJECT);
    expect(checkLedgerCompleteness(await loadProjectModel(PROJECT))).toEqual([]);
  });

  test("a milestone with genuinely open work triggers neither", async () => {
    await seedMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" } });

    const result = await reconcileHistory(PROJECT);
    expect(result.added).toEqual([]);
    expect(result.pending.map((candidate) => candidate.milestone)).toEqual(["spike"]);
    expect(checkLedgerCompleteness(await loadProjectModel(PROJECT))).toEqual([]);
  });
});
