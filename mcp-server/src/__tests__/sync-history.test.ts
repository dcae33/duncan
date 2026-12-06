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

import { reconcileHistory, readOrInitLedger, type HistoryLedger } from "../utils/history";
import { loadProjectModel, checkLedgerCompleteness } from "../validation/invariants";
import { readYaml } from "../utils/files";

const PROJECT = "sync-proj";
function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}
function ledgerFile(): string {
  return join(projectDir(), "state", "history.yaml");
}

async function writePlan(filename: string, tasks: { id: string; name: string }[]): Promise<void> {
  const body = tasks.map((task) => `- task: ${task.id}\n  name: ${task.name}\n  files: []`).join("\n\n");
  await writeFile(join(projectDir(), "plans", filename), `# plan\n\n## Spec\nspecs/x.md\n\n## Phase 1\n\n${body}\n`, "utf-8");
}
async function writeMilestoneYaml(filename: string, content: string): Promise<void> {
  await writeFile(join(projectDir(), "state", "milestones", filename), content, "utf-8");
}
async function writeMeta(active: string[]): Promise<void> {
  await writeFile(
    join(projectDir(), "state", "meta.yaml"),
    `version: 2\nlastUpdated: '2026-06-01'\nactiveMilestones: [${active.join(", ")}]\n`,
    "utf-8",
  );
}
async function writeProjectMd(): Promise<void> {
  await writeFile(join(projectDir(), "project.md"), "# Sync Proj\n", "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "sync-history-"));
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "specs"), { recursive: true });
  await writeProjectMd();
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("sync-history", () => {
  test("auto-records an execution-confirmed milestone missing from the ledger", async () => {
    await writePlan("20260601-alpha.md", [{ id: "P1.1", name: "Build alpha" }]);
    await writeMilestoneYaml("alpha.yaml", "milestone: alpha\nplan: 20260601-alpha.md\nstarted: '2026-06-01'\ntasks:\n  P1.1:\n    status: done\n");
    await writeMeta([]);

    const result = await reconcileHistory(PROJECT);
    expect(result.added).toContain("alpha");

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    expect(ledger.milestones[0].tasks["P1.1"].name).toBe("Build alpha");
  });

  test("normalizes a legacy completed status to done", async () => {
    await writePlan("20260601-beta.md", [{ id: "P1.1", name: "Beta task" }]);
    await writeMilestoneYaml("beta.yaml", "milestone: beta\nplan: 20260601-beta.md\ntasks:\n  P1.1:\n    status: completed\n");
    await writeMeta([]);

    const result = await reconcileHistory(PROJECT);
    expect(result.added).toContain("beta");

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    expect(ledger.milestones[0].tasks["P1.1"].status).toBe("done");
  });

  test("surfaces a plan-only milestone as a candidate without writing it", async () => {
    await writePlan("20260601-gamma.md", [{ id: "P1.1", name: "Gamma task" }]);
    await writeMeta([]);

    const result = await reconcileHistory(PROJECT);
    expect(result.added).toEqual([]);
    expect(result.pending.some((candidate) => candidate.milestone === "gamma")).toBe(true);

    const ledger = await readOrInitLedger(PROJECT);
    expect(ledger.milestones).toEqual([]);
  });

  test("records a confirmed plan-only milestone: started from the plan prefix, completed unknown (not fabricated)", async () => {
    await writePlan("20260601-delta.md", [{ id: "P1.1", name: "Delta task" }]);
    await writeMeta([]);

    const result = await reconcileHistory(PROJECT, ["delta"]);
    expect(result.added).toContain("delta");

    const ledger = await readYaml<HistoryLedger>(ledgerFile());
    const entry = ledger.milestones.find((milestone) => milestone.name === "delta")!;
    // The plan-prefix date is a legitimate authoring/start date, but the real
    // closure date is unknown for a plan-only confirm — never fabricated.
    expect(entry.started).toBe("2026-06-01");
    expect(entry.completed).toBe("unknown");
    expect(entry.tasks["P1.1"]).toEqual({ status: "done", name: "Delta task" });
  });

  test("is a no-op on an immediate re-run", async () => {
    await writePlan("20260601-eps.md", [{ id: "P1.1", name: "Eps" }]);
    await writeMilestoneYaml("eps.yaml", "milestone: eps\nplan: 20260601-eps.md\ntasks:\n  P1.1:\n    status: done\n");
    await writeMeta([]);

    await reconcileHistory(PROJECT);
    const second = await reconcileHistory(PROJECT);
    expect(second.added).toEqual([]);
  });
});

describe("ledger completeness", () => {
  test("flags an execution-completed milestone missing from the ledger", async () => {
    await writePlan("20260601-alpha.md", [{ id: "P1.1", name: "A" }]);
    await writeMilestoneYaml("alpha.yaml", "milestone: alpha\nplan: 20260601-alpha.md\ntasks:\n  P1.1:\n    status: done\n");
    await writeMeta([]);

    const model = await loadProjectModel(PROJECT);
    const violations = checkLedgerCompleteness(model);
    expect(violations.some((violation) => violation.rule === "ledger-completeness" && violation.identifier === "alpha")).toBe(true);
  });

  test("clears once the milestone is recorded in the ledger", async () => {
    await writePlan("20260601-alpha.md", [{ id: "P1.1", name: "A" }]);
    await writeMilestoneYaml("alpha.yaml", "milestone: alpha\nplan: 20260601-alpha.md\ntasks:\n  P1.1:\n    status: done\n");
    await writeMeta([]);
    await writeFile(
      ledgerFile(),
      "project: sync-proj\nassignee: null\nmilestones:\n  - name: alpha\n    started: '2026-06-01'\n    completed: '2026-06-02'\n    status: done\n    plan: 20260601-alpha.md\n    tasks: {}\n",
      "utf-8",
    );

    const model = await loadProjectModel(PROJECT);
    expect(checkLedgerCompleteness(model)).toEqual([]);
  });

  test("never fires for an active milestone", async () => {
    await writePlan("20260601-alpha.md", [{ id: "P1.1", name: "A" }]);
    await writeMilestoneYaml("alpha.yaml", "milestone: alpha\nplan: 20260601-alpha.md\ntasks:\n  P1.1:\n    status: done\n");
    await writeMeta(["alpha"]);

    const model = await loadProjectModel(PROJECT);
    expect(checkLedgerCompleteness(model)).toEqual([]);
  });

  test("never fires for a plan-only milestone with no execution YAML", async () => {
    await writePlan("20260601-gamma.md", [{ id: "P1.1", name: "G" }]);
    await writeMeta([]);

    const model = await loadProjectModel(PROJECT);
    expect(checkLedgerCompleteness(model)).toEqual([]);
  });
});
