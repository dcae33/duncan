import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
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

import { CommandError, completeCore, updateStatusCore } from "../commands/core";
import { readYaml } from "../utils/files";
import { revertMilestone, type HistoryLedger } from "../utils/history";

const PROJECT = "demo";
const PLAN = "20260101-m1.md";

function projDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}
function milestoneFile(): string {
  return join(projDir(), "state", "milestones", "m1.yaml");
}
function ledgerFile(): string {
  return join(projDir(), "state", "history.yaml");
}
function planTaskBlock(id: string, name: string): string {
  return `- task: ${id}\n  name: ${name}\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
}

/** A project whose artifacts already agree, so any violation seen in a test is one the test caused. */
async function seedProject(): Promise<void> {
  const dir = projDir();
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await mkdir(join(dir, "specs"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(join(dir, "specs", "x.md"), "# x\n\n### FR-001: A thing\nIt does the thing.\n", "utf-8");
  await writeFile(
    join(dir, "plans", PLAN),
    `# m1\n\n## Spec\nspecs/x.md\n\n${planTaskBlock("P1.1", "First")}\n${planTaskBlock("P1.2", "Second")}\n${planTaskBlock("P1.3", "Third")}\n`,
    "utf-8",
  );
  await writeFile(
    join(dir, "state", "meta.yaml"),
    "version: 2\nlastUpdated: 2026-01-01\nactiveMilestones:\n  - m1\n",
    "utf-8",
  );
}

/** Write the milestone state directly, so each test starts from the shape it is about. */
async function writeMilestone(tasks: Record<string, { status: string; reason?: string }>): Promise<void> {
  await writeFile(
    milestoneFile(),
    [
      "milestone: m1",
      `plan: ${PLAN}`,
      "started: 2026-01-01",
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

async function readLedger(): Promise<HistoryLedger> {
  return readYaml<HistoryLedger>(ledgerFile());
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "milestone-outcomes-"));
  await seedProject();
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("complete treats superseded as terminal", () => {
  test("a mixed done-and-superseded milestone completes, ledgered with the outcome and the reasons", async () => {
    await writeMilestone({
      "P1.1": { status: "done" },
      "P1.2": { status: "superseded", reason: "Answered by the transport decision record." },
      "P1.3": { status: "done" },
    });

    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.outcome).toBe("superseded");

    const ledger = await readLedger();
    expect(ledger.milestones).toHaveLength(1);
    const entry = ledger.milestones[0];
    expect(entry.outcome).toBe("superseded");
    expect(entry.status).toBe("done");
    expect(entry.tasks["P1.2"]).toEqual({
      status: "superseded",
      name: "Second",
      reason: "Answered by the transport decision record.",
    });
    expect(entry.tasks["P1.1"]).toEqual({ status: "done", name: "First" });
  });

  test("a milestone of only done tasks is ledgered as completed, exactly as today", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "done" }, "P1.3": { status: "done" } });

    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.outcome).toBe("completed");

    const entry = (await readLedger()).milestones[0];
    expect(entry.outcome).toBe("completed");
    expect(entry.status).toBe("done");
    expect(entry.started).toBe("2026-01-01");
    expect(entry.plan).toBe(PLAN);
    expect(Object.keys(entry.tasks)).toEqual(["P1.1", "P1.2", "P1.3"]);
    expect(entry.tasks["P1.1"]).toEqual({ status: "done", name: "First" });
    expect(entry.revertedOn).toBeUndefined();
  });

  test("a genuinely unfinished task still refuses completion, with the message it always gave", async () => {
    await writeMilestone({
      "P1.1": { status: "done" },
      "P1.2": { status: "in_progress" },
      "P1.3": { status: "pending" },
    });

    const attempt = completeCore({ project: PROJECT, milestone: "m1" });
    await expect(attempt).rejects.toBeInstanceOf(CommandError);
    await expect(attempt).rejects.toThrow(/Cannot complete: 2 task\(s\) not done/);
  });

  test("a blocked task is not terminal, so it still refuses", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "blocked" }, "P1.3": { status: "done" } });
    await expect(completeCore({ project: PROJECT, milestone: "m1" })).rejects.toThrow(/1 task\(s\) not done/);
  });
});

describe("a task of the plan never claimed", () => {
  test("is not done, so a plain close refuses and names it", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "done" } });
    const before = await readFile(milestoneFile(), "utf-8");
    const attempt = completeCore({ project: PROJECT, milestone: "m1" });
    await expect(attempt).rejects.toThrow("Cannot complete: 1 task(s) not done; the plan holds P1.3, never claimed");
    await expect(attempt).rejects.toMatchObject({ details: ["P1.3"] });
    expect(await readFile(milestoneFile(), "utf-8")).toBe(before);
    expect((await readYaml<{ activeMilestones: string[] }>(join(projDir(), "state", "meta.yaml"))).activeMilestones).toEqual(["m1"]);
  });

  test("is recorded as superseded with the reason by the one-move close, like an open one", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" } });
    const result = await completeCore({ project: PROJECT, milestone: "m1", outcome: "superseded", reason: "The plan moved on." });
    expect(result.outcome).toBe("superseded");
    const state = await readYaml<{ tasks: Record<string, { status: string; reason?: string }> }>(milestoneFile());
    expect(state.tasks["P1.3"]).toEqual({ status: "superseded", reason: "The plan moved on." });
    expect((await readLedger()).milestones[0].tasks["P1.3"].reason).toBe("The plan moved on.");
    expect(await readFile(join(projDir(), "summary.md"), "utf-8")).toContain("- P1.3 (superseded: The plan moved on.)");
  });

  test("a plan whose every task is in the state closes as before", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "done" }, "P1.3": { status: "done" } });
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.outcome).toBe("completed");
    expect(result.tasksCompleted).toBe(3);
  });
});

describe("the one-move close", () => {
  test("complete as superseded supersedes the open tasks with the reason, then closes and ledgers", async () => {
    await writeMilestone({
      "P1.1": { status: "done" },
      "P1.2": { status: "blocked" },
      "P1.3": { status: "pending" },
    });

    const result = await completeCore({
      project: PROJECT,
      milestone: "m1",
      outcome: "superseded",
      reason: "The spike's question was answered by the decision record.",
    });
    expect(result.outcome).toBe("superseded");

    // The reason lands on each task it closed, not only on the milestone.
    const state = await readYaml<{ tasks: Record<string, { status: string; reason?: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"]).toEqual({ status: "done" });
    expect(state.tasks["P1.2"]).toEqual({
      status: "superseded",
      reason: "The spike's question was answered by the decision record.",
    });
    expect(state.tasks["P1.3"].status).toBe("superseded");

    const entry = (await readLedger()).milestones[0];
    expect(entry.outcome).toBe("superseded");
    expect(entry.tasks["P1.2"].reason).toBe("The spike's question was answered by the decision record.");
    expect(entry.tasks["P1.1"].reason).toBeUndefined();
  });

  test("it refuses without a reason, naming the field and why closing this way needs one", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" } });

    const attempt = completeCore({ project: PROJECT, milestone: "m1", outcome: "superseded" });
    await expect(attempt).rejects.toBeInstanceOf(CommandError);
    await expect(attempt).rejects.toThrow(/Missing required: reason/);

    // A refused close changes nothing.
    const state = await readYaml<{ tasks: Record<string, { status: string }> }>(milestoneFile());
    expect(state.tasks["P1.2"].status).toBe("pending");
  });

  test("an unknown outcome is refused", async () => {
    await writeMilestone({ "P1.1": { status: "done" } });
    await expect(
      completeCore({ project: PROJECT, milestone: "m1", outcome: "abandoned", reason: "x" }),
    ).rejects.toThrow(/Invalid outcome: "abandoned"\. Must be one of: completed, superseded\./);
  });

  test("a refused close writes nothing — the state file is byte-identical to before the call", async () => {
    // Pre-v0.6.2 YAMLs say "completed" where the workflow now says "done". That task is
    // a record, not an opening: closing the milestone must not overwrite it, and the
    // gate refuses on it exactly as it did before superseded existed. The refusal is
    // decided over every task before any of them is rewritten, so the open neighbour
    // this close would have superseded is still open afterwards.
    await writeMilestone({ "P1.1": { status: "completed" }, "P1.2": { status: "pending" } });
    const before = await readFile(milestoneFile(), "utf-8");

    await expect(
      completeCore({ project: PROJECT, milestone: "m1", outcome: "superseded", reason: "Overtaken by events." }),
    ).rejects.toThrow(/Cannot complete: 1 task\(s\) not done/);

    expect(await readFile(milestoneFile(), "utf-8")).toBe(before);
    const state = await readYaml<{ tasks: Record<string, { status: string }> }>(milestoneFile());
    expect(state.tasks["P1.1"]).toEqual({ status: "completed" });
    expect(state.tasks["P1.2"]).toEqual({ status: "pending" });
  });

  test("closing as superseded when nothing is open still records the outcome the operator named", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "done" } });

    await completeCore({
      project: PROJECT,
      milestone: "m1",
      outcome: "superseded",
      reason: "The whole milestone was overtaken by the new architecture.",
    });
    expect((await readLedger()).milestones[0].outcome).toBe("superseded");
  });

  test("naming the outcome completed cannot launder a superseded task into a plain completion", async () => {
    await writeMilestone({
      "P1.1": { status: "done" },
      "P1.2": { status: "superseded", reason: "Overtaken by events." },
      "P1.3": { status: "done" },
    });

    await completeCore({ project: PROJECT, milestone: "m1", outcome: "completed" });
    expect((await readLedger()).milestones[0].outcome).toBe("superseded");
  });
});

describe("what a superseded close leaves behind", () => {
  test("the milestone leaves the active list and the summary names the superseded tasks as such", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" } });

    await completeCore({
      project: PROJECT,
      milestone: "m1",
      outcome: "superseded",
      reason: "See decisions/2026-08-11-annotation-transport-mechanism.md.",
      summaryNotes: "Closed early.",
    });

    const meta = await readYaml<{ activeMilestones: string[] }>(join(projDir(), "state", "meta.yaml"));
    expect(meta.activeMilestones).toEqual([]);

    const summary = await readFile(join(projDir(), "summary.md"), "utf-8");
    expect(summary).toContain("- P1.1\n");
    expect(summary).toContain("- P1.2 (superseded: See decisions/2026-08-11-annotation-transport-mechanism.md.)");
  });

  test("a task superseded through update-status carries its reason all the way to the ledger", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" }, "P1.3": { status: "done" } });

    await updateStatusCore({
      project: PROJECT,
      milestone: "m1",
      taskId: "P1.2",
      status: "superseded",
      reason: "The question changed.",
    });
    await completeCore({ project: PROJECT, milestone: "m1" });

    const entry = (await readLedger()).milestones[0];
    expect(entry.outcome).toBe("superseded");
    expect(entry.tasks["P1.2"]).toEqual({ status: "superseded", name: "Second", reason: "The question changed." });
  });
});

describe("revert", () => {
  /** A ledger in the shape the writer produces, plus a field this module never wrote. */
  async function seedLedger(): Promise<void> {
    await writeFile(
      ledgerFile(),
      [
        `project: ${PROJECT}`,
        "milestones:",
        "  - name: earlier",
        "    started: 2025-12-01",
        "    completed: 2025-12-02",
        "    status: done",
        "    plan: 20251201-earlier.md",
        "    tasks:",
        "      P1.1:",
        "        status: done",
        "        name: Earlier work",
        "  - name: m1",
        "    started: 2026-01-01",
        "    completed: 2026-01-05",
        "    status: done",
        "    outcome: completed",
        "    plan: 20260101-m1.md",
        "    curator: someone",
        "    tasks:",
        "      P1.1:",
        "        status: done",
        "        name: First",
        "  - name: later",
        "    started: 2026-02-01",
        "    completed: 2026-02-02",
        "    status: done",
        "    plan: 20260201-later.md",
        "    tasks: {}",
      ].join("\n") + "\n",
      "utf-8",
    );
  }

  test("a ledgered milestone gains revertedOn and revertedReason in place, losing nothing", async () => {
    await seedLedger();

    const entry = await revertMilestone(PROJECT, "m1", {
      reason: "Superseded by the run-the-target-app architecture (operator, 2026-08-11).",
      date: "2026-08-11",
    });
    expect(entry?.revertedOn).toBe("2026-08-11");

    const ledger = await readLedger();
    // Nothing deleted, nothing reordered: the work happened, and reverted is an outcome.
    expect(ledger.milestones.map((milestone) => milestone.name)).toEqual(["earlier", "m1", "later"]);

    const reverted = ledger.milestones[1] as unknown as Record<string, unknown>;
    expect(reverted.revertedOn).toBe("2026-08-11");
    expect(reverted.revertedReason).toBe(
      "Superseded by the run-the-target-app architecture (operator, 2026-08-11).",
    );
    expect(reverted.status).toBe("done");
    expect(reverted.outcome).toBe("completed");
    expect(reverted.completed).toBe("2026-01-05");
    expect(reverted.curator).toBe("someone");
    expect((reverted.tasks as Record<string, unknown>)["P1.1"]).toEqual({ status: "done", name: "First" });
  });

  test("an unledgered milestone is refused, and the ledger is left untouched", async () => {
    await seedLedger();
    const before = await readFile(ledgerFile(), "utf-8");

    expect(await revertMilestone(PROJECT, "never-ran", { reason: "x", date: "2026-08-11" })).toBeNull();
    expect(await readFile(ledgerFile(), "utf-8")).toBe(before);
  });

  test("a milestone closed as superseded can then be reverted, keeping both records", async () => {
    await writeMilestone({ "P1.1": { status: "done" }, "P1.2": { status: "pending" } });
    await completeCore({ project: PROJECT, milestone: "m1", outcome: "superseded", reason: "Overtaken by events." });
    await revertMilestone(PROJECT, "m1", { reason: "And then undone entirely.", date: "2026-08-12" });

    const entry = (await readLedger()).milestones[0];
    expect(entry.outcome).toBe("superseded");
    expect(entry.revertedOn).toBe("2026-08-12");
    expect(entry.revertedReason).toBe("And then undone entirely.");
    expect(entry.tasks["P1.2"].reason).toBe("Overtaken by events.");
  });
});

describe("dispatch-versus-help parity", () => {
  /**
   * Read from the CLI source rather than by running it: the failure this guards
   * against is a command that dispatches but is never mentioned in the help, which
   * has shipped twice, and both halves are text in one file.
   */
  function cliSource(): string {
    return readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
  }

  function dispatchedCommands(source: string): string[] {
    return [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map((match) => match[1]);
  }

  function helpCommands(source: string): string[] {
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    return [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);
  }

  test("every dispatched command is documented in the help, and every documented one dispatches", () => {
    const source = cliSource();
    const dispatched = dispatchedCommands(source);
    const documented = helpCommands(source);

    expect(dispatched.length).toBeGreaterThan(0);
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  test("revert-milestone is one of them", () => {
    const source = cliSource();
    expect(dispatchedCommands(source)).toContain("revert-milestone");
    expect(helpCommands(source)).toContain("revert-milestone");
  });
});

describe("validate reads the new states as states, not as drift", () => {
  /**
   * A second project laid out on disk, because these are the loader's rules rather
   * than the classifier's: the point is that the new vocabulary survives the trip
   * through the files. `drift` adds real problems on top of the same new states, so
   * one fixture shows the tolerance and the other shows what it does not cover.
   */
  async function seedValidated(name: string, options: { drift: boolean }): Promise<void> {
    const dir = join(TEST_ROOT, "domains", "it", "projects", name);
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await mkdir(join(dir, "plans"), { recursive: true });
    await mkdir(join(dir, "specs"), { recursive: true });
    await writeFile(join(dir, "project.md"), `# ${name}\n\nA project.\n`, "utf-8");
    await writeFile(join(dir, "specs", "y.md"), "# y\n\n### FR-001: A thing\nIt does the thing.\n", "utf-8");

    // P2.1's verify reads as prose — an archived-plan-exempt finding, so a superseded
    // milestone's plan has something to be exempted for.
    const tasks = [
      planTaskBlock("P1.1", "First"),
      `- task: P2.1\n  name: Second\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [${options.drift ? "FR-404" : "FR-001"}]\n  action: do\n  verify: make sure it works\n  done: ok\n`,
    ];
    await writeFile(join(dir, "plans", "20260201-m2.md"), `# m2\n\n## Spec\nspecs/y.md\n\n${tasks.join("\n")}\n`, "utf-8");

    await writeFile(
      join(dir, "state", "milestones", "m2.yaml"),
      [
        "milestone: m2",
        "plan: 20260201-m2.md",
        "started: 2026-02-01",
        "tasks:",
        "  P1.1:",
        "    status: done",
        "  P2.1:",
        "    status: superseded",
        "    reason: The question changed.",
        // A superseded task the plan no longer carries at all.
        "  P9.9:",
        "    status: superseded",
        "    reason: Dropped from the plan when the approach changed.",
        // Drift only: a task that is neither in the plan nor superseded.
        ...(options.drift ? ["  P9.8:", "    status: pending"] : []),
      ].join("\n") + "\n",
      "utf-8",
    );

    await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: 2026-02-02\nactiveMilestones: []\n", "utf-8");
    await writeFile(
      join(dir, "state", "history.yaml"),
      [
        `project: ${name}`,
        "milestones:",
        "  - name: m2",
        "    started: 2026-02-01",
        "    completed: 2026-02-02",
        "    status: done",
        "    outcome: superseded",
        "    plan: 20260201-m2.md",
        "    tasks:",
        "      P1.1:",
        "        status: done",
        "        name: First",
        "      P2.1:",
        "        status: superseded",
        "        name: Second",
        "        reason: The question changed.",
        // A milestone reverted through the formal fields.
        "  - name: m0",
        "    started: 2026-01-01",
        "    completed: 2026-01-02",
        "    status: done",
        "    outcome: completed",
        "    revertedOn: 2026-01-09",
        "    revertedReason: Superseded by a different architecture.",
        "    plan: 20260101-m0.md",
        "    tasks: {}",
      ].join("\n") + "\n",
      "utf-8",
    );
  }

  test("a project holding all three new states validates with nothing caused by them", async () => {
    await seedValidated("outcomes-clean", { drift: false });
    const { runDetect } = await import("../validation/invariants");

    const result = await runDetect("outcomes-clean");
    expect(result.violations).toEqual([]);
  });

  test("a superseded milestone's plan is exempted the way a completed one's is", async () => {
    await seedValidated("outcomes-clean", { drift: false });
    const { runDetect } = await import("../validation/invariants");

    const result = await runDetect("outcomes-clean");
    // The prose verify is withheld as history rather than dropped: the plan is closed,
    // and rewriting it to satisfy the rule would falsify the record.
    expect(result.exempted.map((violation) => violation.rule)).toEqual(["verify-runnable"]);
    expect(result.exemptedCount).toBe(1);
  });

  test("the pre-existing findings still fire on real drift beside the same new states", async () => {
    await seedValidated("outcomes-drift", { drift: true });
    const { runDetect } = await import("../validation/invariants");

    const result = await runDetect("outcomes-drift");
    const rules = result.violations.map((violation) => violation.rule).sort();
    expect(rules).toEqual(["implements-fr-resolves", "milestone-task-in-plan"]);
    // The one flagged as missing is the pending task, never the superseded ones.
    expect(
      result.violations.filter((violation) => violation.rule === "milestone-task-in-plan").map((v) => v.identifier),
    ).toEqual(["P9.8"]);
  });

  test("the milestone model records which tasks are superseded", async () => {
    await seedValidated("outcomes-clean", { drift: false });
    const { loadProjectModel } = await import("../validation/invariants");

    const model = await loadProjectModel("outcomes-clean");
    expect(model.milestones[0].supersededTaskIds).toEqual(["P2.1", "P9.9"]);
  });
});
