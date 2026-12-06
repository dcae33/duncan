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

import {
  reconcileHistory,
  readOrInitLedger,
  todayDate,
  UNKNOWN_DATE,
  type HistoryLedger,
} from "../utils/history";

const PROJECT = "synchistory-proj";
function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

async function writePlan(filename: string, taskId: string): Promise<void> {
  await writeFile(
    join(projectDir(), "plans", filename),
    `# plan\n\n## Spec\nspecs/x.md\n\n## Phase 1\n\n- task: ${taskId}\n  name: Task ${taskId}\n  files: []\n`,
    "utf-8",
  );
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "synchistory-"));
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# Sync History Proj\n", "utf-8");
  await writeFile(
    join(projectDir(), "state", "meta.yaml"),
    "version: 2\nlastUpdated: '2026-06-29'\nactiveMilestones: []\n",
    "utf-8",
  );
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

function entry(ledger: HistoryLedger, name: string) {
  return ledger.milestones.find((milestone) => milestone.name === name);
}

describe("cli-state-consistency: sync-history closure dates", () => {
  test("plan-only confirm with no date prefix -> started/completed are 'unknown', not today", async () => {
    await writePlan("noprefix.md", "P1.1");
    await reconcileHistory(PROJECT, ["noprefix"]);
    const recorded = entry(await readOrInitLedger(PROJECT), "noprefix");
    expect(recorded).toBeDefined();
    expect(recorded!.completed).toBe(UNKNOWN_DATE);
    expect(recorded!.started).toBe(UNKNOWN_DATE);
    expect(recorded!.completed).not.toBe(todayDate());
  });

  test("plan-only confirm with a date prefix -> started=plan date, completed='unknown' (never the authoring date)", async () => {
    await writePlan("20260511-dated.md", "P1.1");
    await reconcileHistory(PROJECT, ["dated"]);
    const recorded = entry(await readOrInitLedger(PROJECT), "dated");
    expect(recorded).toBeDefined();
    expect(recorded!.started).toBe("2026-05-11");
    expect(recorded!.completed).toBe(UNKNOWN_DATE);
    expect(recorded!.completed).not.toBe(todayDate());
  });

  test("execution-complete milestone with no recorded dates -> completed is 'unknown', not today", async () => {
    await writePlan("20260601-exec.md", "P1.1");
    await writeFile(
      join(projectDir(), "state", "milestones", "execdone.yaml"),
      "milestone: execdone\nplan: 20260601-exec.md\ntasks:\n  P1.1:\n    status: done\n",
      "utf-8",
    );
    await reconcileHistory(PROJECT);
    const recorded = entry(await readOrInitLedger(PROJECT), "execdone");
    expect(recorded).toBeDefined();
    expect(recorded!.completed).toBe(UNKNOWN_DATE);
    expect(recorded!.completed).not.toBe(todayDate());
  });

  test("only adds — an already-ledgered milestone is not rewritten on confirm", async () => {
    await writePlan("20260101-already.md", "P1.1");
    await writeFile(
      join(projectDir(), "state", "history.yaml"),
      `project: ${PROJECT}\nmilestones:\n  - name: already\n    started: 2026-01-01\n    completed: 2026-01-02\n    status: done\n    plan: 20260101-already.md\n    tasks:\n      P1.1:\n        status: done\n        name: Task P1.1\n`,
      "utf-8",
    );
    const result = await reconcileHistory(PROJECT, ["already"]);
    const recorded = entry(await readOrInitLedger(PROJECT), "already");
    expect(recorded!.completed).toBe("2026-01-02"); // preserved, not overwritten
    expect(result.added).not.toContain("already");
    expect(result.skipped).toContain("already");
  });
});
