import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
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

import { runDetect, runInvariants, ARCHIVED_PLAN_EXEMPT_RULES } from "../validation/invariants";

const PROJECT = "exempt-fixture";
const dir = (...parts: string[]) =>
  join(TEST_ROOT, "domains", "it", "projects", PROJECT, ...parts);

/** A plan whose verify is prose (verify-runnable) and whose spec ref is absent. */
function planBody(taskId: string): string {
  return `# Plan

## Tasks

- task: ${taskId}
  name: A task
  files: [src/a.ts]
  owner: backend
  parallel: false
  implements: [FR-001]
  action: Do the thing.
  verify: make sure it works
  done: It works.
`;
}

async function writeFixture(): Promise<void> {
  await mkdir(dir("state", "milestones"), { recursive: true });
  await mkdir(dir("plans"), { recursive: true });
  await mkdir(dir("specs"), { recursive: true });
  await writeFile(dir("project.md"), `# ${PROJECT}\n`, "utf8");
  await writeFile(
    dir("state", "meta.yaml"),
    "version: 2\nactiveSpecs: []\nactiveMilestones: [live-ms]\n",
    "utf8",
  );

  // An archived plan (ledger says done) and a live one (its milestone is active).
  await writeFile(dir("plans", "20260101-archived.md"), planBody("P1.1"), "utf8");
  await writeFile(dir("plans", "20260601-live.md"), planBody("P1.1"), "utf8");

  await writeFile(
    dir("state", "history.yaml"),
    `project: ${PROJECT}
milestones:
  - name: archived-ms
    started: 2026-01-01
    completed: 2026-01-02
    status: done
    plan: 20260101-archived.md
    tasks:
      P1.1:
        status: done
        name: A task
`,
    "utf8",
  );

  // The live milestone tracks a task absent from its plan, so milestone-task-in-plan
  // fires on the archived plan too via a second milestone pointing at it.
  await writeFile(
    dir("state", "milestones", "live-ms.yaml"),
    "milestone: live-ms\nplan: 20260601-live.md\ntasks:\n  P9.9:\n    status: pending\n",
    "utf8",
  );
  await writeFile(
    dir("state", "milestones", "archived-ms.yaml"),
    "milestone: archived-ms\nplan: 20260101-archived.md\ntasks:\n  P9.9:\n    status: done\n",
    "utf8",
  );
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "archived-exempt-"));
  await writeFixture();
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const rulesOn = (violations: Array<{ rule: string; artifact: string }>, artifact: string) =>
  violations.filter((v) => v.artifact === artifact).map((v) => v.rule).sort();

describe("archived-plan exemption", () => {
  test("the exempt set is exactly the five history-bound rules", () => {
    expect([...ARCHIVED_PLAN_EXEMPT_RULES].sort()).toEqual([
      "plan-spec-ref-missing",
      "spec-drift-content",
      "spec-drift-fr-added",
      "spec-drift-fr-removed",
      "verify-runnable",
    ]);
  });

  test("implements-fr-resolves is never exempt", () => {
    expect(ARCHIVED_PLAN_EXEMPT_RULES.has("implements-fr-resolves")).toBe(false);
  });

  test("verify-runnable and plan-spec-ref-missing are withheld on an archived plan", async () => {
    const result = await runDetect(PROJECT);
    expect(rulesOn(result.exempted, "plans/20260101-archived.md")).toEqual(
      expect.arrayContaining(["plan-spec-ref-missing", "verify-runnable"]),
    );
    expect(rulesOn(result.violations, "plans/20260101-archived.md")).not.toContain("verify-runnable");
  });

  test("the same rules still fire on a live plan", async () => {
    const result = await runDetect(PROJECT);
    expect(rulesOn(result.violations, "plans/20260601-live.md")).toEqual(
      expect.arrayContaining(["plan-spec-ref-missing", "verify-runnable"]),
    );
    expect(result.exempted.every((v) => v.artifact !== "plans/20260601-live.md")).toBe(true);
  });

  test("a non-exempt rule keeps firing on the archived plan's own milestone", async () => {
    // milestone-task-in-plan is reported against the milestone file, not the plan,
    // and describes state that stays fixable after closure — so it is never withheld.
    const result = await runDetect(PROJECT);
    const withheldRules = new Set(result.exempted.map((v) => v.rule));
    expect(withheldRules.has("milestone-task-in-plan")).toBe(false);
    expect(result.violations.some((v) => v.rule === "milestone-task-in-plan")).toBe(true);
  });

  test("exemptedCount matches the withheld list", async () => {
    const result = await runDetect(PROJECT);
    expect(result.exemptedCount).toBe(result.exempted.length);
    expect(result.exemptedCount).toBeGreaterThan(0);
  });

  test("nothing is lost: active plus exempted equals the unexempted aggregate", async () => {
    const result = await runDetect(PROJECT);
    const full = await runInvariants(PROJECT);
    expect(result.violations.length + result.exempted.length).toBe(full.length);
  });

  test("runInvariants keeps returning a plain array, unexempted", async () => {
    const full = await runInvariants(PROJECT);
    expect(Array.isArray(full)).toBe(true);
    expect(full.some((v) => v.artifact === "plans/20260101-archived.md")).toBe(true);
  });
});
