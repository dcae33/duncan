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

import { runDetect } from "../validation/invariants";
import { openTelemetryDb, queryEvents } from "../self-improving/telemetry.js";
import { recordViolation, VIOLATION_EVENT } from "../self-improving/metrics.js";

const PROJECT = "telemetry-fixture";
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
  TEST_ROOT = await mkdtemp(join(tmpdir(), "archived-telemetry-"));
  await mkdir(dir("state", "milestones"), { recursive: true });
  await mkdir(dir("plans"), { recursive: true });
  await mkdir(dir("specs"), { recursive: true });
  await writeFile(dir("project.md"), `# ${PROJECT}\n`, "utf8");
  await writeFile(
    dir("state", "meta.yaml"),
    "version: 2\nactiveSpecs: []\nactiveMilestones: [live-ms]\n",
    "utf8",
  );
  await writeFile(dir("plans", "20260101-archived.md"), PLAN, "utf8");
  await writeFile(dir("plans", "20260601-live.md"), PLAN, "utf8");
  await writeFile(
    dir("state", "milestones", "live-ms.yaml"),
    "milestone: live-ms\nplan: 20260601-live.md\ntasks:\n  P1.1:\n    status: pending\n",
    "utf8",
  );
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

/**
 * Mirrors what cmdValidate hands the recorder: the active list only, never the
 * withheld one. Recording through the real store proves the contract end to end
 * rather than asserting on an intermediate array.
 */
function recordAsValidateDoes(
  db: ReturnType<typeof openTelemetryDb>,
  violations: Array<{ rule: string; artifact: string }>,
): void {
  for (const violation of violations) {
    recordViolation(db, {
      rule: violation.rule,
      target: violation.artifact,
      timestamp: "2026-08-10T00:00:00Z",
    });
  }
}

describe("archived findings do not accrue violation telemetry", () => {
  test("only active findings are recorded", async () => {
    const result = await runDetect(PROJECT);
    const db = openTelemetryDb(":memory:");
    recordAsValidateDoes(db, result.violations);

    const recorded = queryEvents(db, { event: VIOLATION_EVENT });
    expect(recorded).toHaveLength(result.violations.length);
    db.close();
  });

  test("no event names the archived plan", async () => {
    const result = await runDetect(PROJECT);
    const db = openTelemetryDb(":memory:");
    recordAsValidateDoes(db, result.violations);

    const targets = queryEvents(db, { event: VIOLATION_EVENT }).map((event: any) =>
      typeof event.target === "string" ? event.target : JSON.stringify(event),
    );
    expect(targets.some((target) => target.includes("20260101-archived.md"))).toBe(false);
    db.close();
  });

  test("the live plan still records, so the narrowing is not a blanket mute", async () => {
    const result = await runDetect(PROJECT);
    const db = openTelemetryDb(":memory:");
    recordAsValidateDoes(db, result.violations);

    expect(queryEvents(db, { event: VIOLATION_EVENT }).length).toBeGreaterThan(0);
    expect(result.violations.some((v) => v.artifact === "plans/20260601-live.md")).toBe(true);
    db.close();
  });

  test("the withheld set is non-empty, so the test proves something", async () => {
    const result = await runDetect(PROJECT);
    expect(result.exemptedCount).toBeGreaterThan(0);
    expect(result.exempted.some((v) => v.artifact === "plans/20260101-archived.md")).toBe(true);
  });
});
