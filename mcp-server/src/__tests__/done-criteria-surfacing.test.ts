import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing the modules that read it (mirrors milestone-outcomes.test.ts).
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

import { claimTaskCore, completeCore, updateStatusCore, DONE_WHEN_REMINDER } from "../commands/core";
import { readYaml } from "../utils/files";
import { buildMilestoneEntry, readOrInitLedger, reconcileHistory, type HistoryLedger } from "../utils/history";
import { renderDoneWhenChecklist } from "../templates/plan";

const PROJECT = "demo";
const PLAN = "20260101-m1.md";

const DONE_WHEN_SECTION = [
  "## Done When",
  "- `npm test` passes with the new suite (meets: SC-001, SC-002)",
  "- The report at /reports/weekly shows this week's figure",
  "",
].join("\n");

function projDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}
function ledgerFile(): string {
  return join(projDir(), "state", "history.yaml");
}
function planTaskBlock(id: string, blockedBy = "[]"): string {
  return `- task: ${id}\n  name: Task ${id}\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: ${blockedBy}\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
}

async function seedProject(doneWhenSection: string): Promise<void> {
  const dir = projDir();
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await mkdir(join(dir, "specs"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(join(dir, "specs", "x.md"), "# x\n\n### FR-001: A thing\nIt does the thing.\n", "utf-8");
  await writeFile(
    join(dir, "plans", PLAN),
    `# m1\n\n## Overview\nDo it.\n\n${doneWhenSection}\n## Spec\nspecs/x.md\n\n---\n\n## Phase 1: Work\n\n${planTaskBlock("P1.1")}\n${planTaskBlock("P1.2", "[P1.1]")}\n`,
    "utf-8",
  );
}

async function claimAndFinish(): Promise<any> {
  const claimed = await claimTaskCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", plan: PLAN });
  await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
  await claimTaskCore({ project: PROJECT, milestone: "m1", taskId: "P1.2" });
  await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.2", status: "done" });
  return claimed;
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "done-criteria-surfacing-"));
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("claim-task carries the plan's Done When", () => {
  test("a plan with the section puts its entries in the claim output", async () => {
    await seedProject(DONE_WHEN_SECTION);
    const result = await claimTaskCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", plan: PLAN });
    expect(result.doneWhen).toEqual([
      { outcome: "`npm test` passes with the new suite", meets: ["SC-001", "SC-002"] },
      { outcome: "The report at /reports/weekly shows this week's figure" },
    ]);
  });

  test("a legacy plan's claim output has no doneWhen key", async () => {
    await seedProject("");
    const result = await claimTaskCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", plan: PLAN });
    expect(result).not.toHaveProperty("doneWhen");
    expect(Object.keys(result).sort()).toEqual(["milestone", "project", "status", "taskId"]);
  });
});

describe("complete prints the checklist and ledgers the claim", () => {
  test("output lists the entries as an unticked checklist with the reminder", async () => {
    await seedProject(DONE_WHEN_SECTION);
    await claimAndFinish();
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.doneWhen).toEqual({
      checklist: [
        "- [ ] `npm test` passes with the new suite (meets: SC-001, SC-002)",
        "- [ ] The report at /reports/weekly shows this week's figure",
      ],
      reminder: DONE_WHEN_REMINDER,
    });
  });

  test("the ledger entry records the claimed criteria in block YAML", async () => {
    await seedProject(DONE_WHEN_SECTION);
    await claimAndFinish();
    await completeCore({ project: PROJECT, milestone: "m1" });

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    expect(ledger.milestones[0].doneWhen).toEqual([
      { outcome: "`npm test` passes with the new suite", meets: ["SC-001", "SC-002"] },
      { outcome: "The report at /reports/weekly shows this week's figure" },
    ]);
    const raw = await readFile(ledgerFile(), "utf-8");
    expect(raw).toMatch(/\n {4}doneWhen:\n {6}- outcome: /);
    expect(raw).toMatch(/\n {8}meets:\n {10}- SC-001\n {10}- SC-002\n/);
    expect(raw).not.toMatch(/meets: \[/);
  });

  test("sync-history keeps reading a ledger that carries the criteria", async () => {
    await seedProject(DONE_WHEN_SECTION);
    await claimAndFinish();
    await completeCore({ project: PROJECT, milestone: "m1" });
    const before = await readFile(ledgerFile(), "utf-8");

    const reconciled = await reconcileHistory(PROJECT);
    expect(reconciled.skipped).toEqual(["m1"]);
    expect(reconciled.added).toEqual([]);
    expect(await readFile(ledgerFile(), "utf-8")).toBe(before);
  });

  test("a legacy plan completes as before: no doneWhen in the output or the ledger", async () => {
    await seedProject("");
    await claimAndFinish();
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result).not.toHaveProperty("doneWhen");

    const raw = await readFile(ledgerFile(), "utf-8");
    expect(raw).not.toContain("doneWhen");
  });
});

describe("ledger entries without the key", () => {
  test("a pre-existing entry without doneWhen still loads", async () => {
    await mkdir(join(projDir(), "state"), { recursive: true });
    await writeFile(
      ledgerFile(),
      "project: demo\nmilestones:\n  - name: old\n    started: 2025-01-01\n    completed: 2025-01-02\n    status: done\n    plan: 20250101-old.md\n    tasks:\n      P1.1:\n        status: done\n        name: Old work\n",
      "utf-8",
    );
    const ledger = await readOrInitLedger(PROJECT);
    expect(ledger.milestones[0].name).toBe("old");
    expect(ledger.milestones[0]).not.toHaveProperty("doneWhen");
  });

  test("buildMilestoneEntry omits the key when there is nothing to claim", () => {
    const state = { milestone: "m1", plan: PLAN, started: "2026-01-01", tasks: { "P1.1": { status: "done" } } };
    expect(buildMilestoneEntry(state, [], "2026-01-02")).not.toHaveProperty("doneWhen");
    expect(buildMilestoneEntry(state, [], "2026-01-02", { doneWhen: [] })).not.toHaveProperty("doneWhen");
  });
});

test("renderDoneWhenChecklist boxes each rendered entry", () => {
  expect(renderDoneWhenChecklist([{ outcome: "A", meets: ["SC-001"] }, { outcome: "B" }])).toEqual([
    "- [ ] A (meets: SC-001)",
    "- [ ] B",
  ]);
});
