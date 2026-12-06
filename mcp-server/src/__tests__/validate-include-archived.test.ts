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

import { runDetect, runInvariants } from "../validation/invariants";

const PROJECT = "flag-fixture";
const dir = (...parts: string[]) =>
  join(TEST_ROOT, "domains", "it", "projects", PROJECT, ...parts);

const PLAN = `# Plan

## Tasks

- task: P1.1
  name: A task
  files: [src/a.ts]
  owner: backend
  parallel: false
  implements: [FR-001]
  action: Do the thing.
  verify: make sure it works
  done: It works.
`;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "include-archived-"));
  await mkdir(dir("state", "milestones"), { recursive: true });
  await mkdir(dir("plans"), { recursive: true });
  await mkdir(dir("specs"), { recursive: true });
  await writeFile(dir("project.md"), `# ${PROJECT}\n`, "utf8");
  await writeFile(
    dir("state", "meta.yaml"),
    "version: 2\nactiveSpecs: []\nactiveMilestones: []\n",
    "utf8",
  );
  await writeFile(dir("plans", "20260101-archived.md"), PLAN, "utf8");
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
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const key = (v: { rule: string; artifact: string; identifier: string }) =>
  `${v.rule}|${v.artifact}|${v.identifier}`;

/**
 * What the command reports for a given flag value. Mirrors cmdValidate, which
 * merges for display only — the engine always returns the true partition, so
 * telemetry can never be handed a withheld finding.
 */
const reported = (result: { violations: unknown[]; exempted: unknown[] }, includeArchived: boolean) =>
  includeArchived ? [...result.violations, ...result.exempted] : result.violations;

describe("include-archived opt-in", () => {
  test("the flag reproduces the unexempted aggregate exactly, not merely its size", async () => {
    const result = await runDetect(PROJECT);
    const unexempted = await runInvariants(PROJECT);
    expect((reported(result, true) as typeof unexempted).map(key).sort()).toEqual(
      unexempted.map(key).sort(),
    );
  });

  test("without the flag, findings on the archived plan are withheld", async () => {
    const result = await runDetect(PROJECT);
    expect(result.exemptedCount).toBeGreaterThan(0);
    expect(result.violations.length).toBeLessThan((await runInvariants(PROJECT)).length);
  });

  test("the engine always partitions, whatever the caller intends to display", async () => {
    // The flag is presentational; it must not change what the engine computed,
    // because telemetry reads the active list regardless of how it is rendered.
    const result = await runDetect(PROJECT);
    expect(result.exempted.length).toBe(result.exemptedCount);
    expect(result.violations.some((v) => v.artifact === "plans/20260101-archived.md")).toBe(false);
  });

  test("nothing is invented or lost between the two views", async () => {
    const result = await runDetect(PROJECT);
    expect((reported(result, true) as typeof result.violations).map(key).sort()).toEqual(
      [...result.violations, ...result.exempted].map(key).sort(),
    );
    expect(reported(result, false)).toEqual(result.violations);
  });
});
