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

import { renderPlan, type PlanData } from "../templates/plan";
import { reviewPlan, detectCodeInAction } from "../validation/plan-review";

const PROJECT = "fixture-proj";

function plansDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT, "plans");
}

function buildPlan(tasks: PlanData["phases"][number]["tasks"]): string {
  return renderPlan({
    name: "p",
    overview: "ov",
    specRef: "specs/s.md",
    dependencies: [],
    phases: [{ name: "Phase One", number: 1, tasks }],
  });
}

function baseTask(overrides: Partial<PlanData["phases"][number]["tasks"][number]>) {
  return {
    task: "P1.1",
    name: "Task",
    files: ["src/a.ts"],
    owner: "backend",
    parallel: false,
    blockedBy: [],
    implements: ["FR-001"],
    action: "Do the thing in prose.",
    verify: "npm test",
    done: "Done.",
    ...overrides,
  };
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "plan-review-"));
  await mkdir(join(TEST_ROOT, "domains", "it", "projects", PROJECT), { recursive: true });
  await mkdir(plansDir(), { recursive: true });
  await writeFile(
    join(TEST_ROOT, "domains", "it", "projects", PROJECT, "project.md"),
    "# Fixture\n",
    "utf-8",
  );
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("describe-not-prescribe detector", () => {
  test("flags a fenced code block", () => {
    expect(detectCodeInAction("Add this:\n```ts\nconst x = 1;\n```").hasCode).toBe(true);
  });

  test("flags language-specific syntax", () => {
    expect(detectCodeInAction("Define const result = compute() in the handler").hasCode).toBe(true);
    expect(detectCodeInAction("Wire an arrow like (req) => res in the route").hasCode).toBe(true);
  });

  test("passes prose-only action", () => {
    expect(detectCodeInAction("Resolve the plan ref on first touch and persist it.").hasCode).toBe(false);
  });
});

describe("plan-review", () => {
  test("a clean prose-only plan is ready", async () => {
    await writeFile(join(plansDir(), "20260101-p.md"), buildPlan([baseTask({})]), "utf-8");
    const result = await reviewPlan(PROJECT, "20260101-p.md");
    expect(result.ready).toBe(true);
    expect(result.findings).toEqual([]);
  });

  test("flags prose verify and code-in-action, and not the number of files a task touches", async () => {
    const plan = buildPlan([
      baseTask({ task: "P1.1", verify: "make sure it works" }),
      baseTask({ task: "P1.2", action: "Add `const handler = () => {}` to the file." }),
      baseTask({ task: "P1.3", files: ["a/x.ts", "b/y.ts", "c/z.ts", "d/w.ts", "e/v.ts"], verify: "npm test -- p13" }),
    ]);
    await writeFile(join(plansDir(), "20260101-p.md"), plan, "utf-8");
    const result = await reviewPlan(PROJECT, "20260101-p.md");
    expect(result.ready).toBe(false);
    const rules = result.findings.map((finding) => finding.rule);
    expect(rules).toContain("verify-runnable");
    expect(rules).toContain("describe-not-prescribe");
    expect(rules).toHaveLength(2);
  });

  test("reports plan-not-found for a missing plan", async () => {
    const result = await reviewPlan(PROJECT, "nope.md");
    expect(result.ready).toBe(false);
    expect(result.findings[0].rule).toBe("plan-not-found");
  });
});
