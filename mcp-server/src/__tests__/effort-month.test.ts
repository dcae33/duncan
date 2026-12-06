import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The milestone classification reaches config.ts through the model loader, and import.meta cannot
 * load under the test transform; the getter over a mutable root is the core tests' pattern.
 */
let TEST_ROOT = "/nonexistent";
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

import { effortMonth, splitDays } from "../activity/effort-month";

let home: string;
const projectsDir = (): string => join(home, "domains", "it", "projects");

async function project(name: string, ledger = "milestones: []\n", active = "[]"): Promise<void> {
  const dir = join(projectsDir(), name);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${name}\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), `version: 2\nlastUpdated: 2026-08-01T00:00:00.000Z\nactiveMilestones: ${active}\n`, "utf-8");
  await writeFile(join(dir, "state", "history.yaml"), `project: ${name}\n${ledger}`, "utf-8");
}

function event(ts: string, project: string, kind = "task-status", extra: object = {}): string {
  return JSON.stringify({ v: 1, ts, kind, project, ...extra });
}

async function log(lines: string[]): Promise<void> {
  await mkdir(join(home, "assistant", "activity"), { recursive: true });
  await writeFile(join(home, "assistant", "activity", "events.jsonl"), lines.join("\n") + "\n", "utf-8");
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "effort-"));
  TEST_ROOT = home;
});

afterEach(async () => {
  TEST_ROOT = "/nonexistent";
  await rm(home, { recursive: true, force: true });
});

describe("splitting days", () => {
  it("allocates in proportion, in half days, summing to the total exactly", () => {
    const split = splitDays(21, new Map([["a", 6], ["b", 2]]));
    expect([...split.values()].reduce((s, v) => s + v, 0)).toBe(21);
    expect(split.get("a")).toBe(16);
    expect(split.get("b")).toBe(5);
  });

  it("gives nobody anything when nothing was measured", () => {
    const split = splitDays(21, new Map([["a", 0]]));
    expect(split.get("a")).toBe(0);
  });
});

describe("a month's effort", () => {
  it("splits working days across measured projects, names shipped work, lists the unmeasured", async () => {
    await project("alpha", "milestones:\n  - name: m1\n    started: 2026-08-03\n    completed: 2026-08-14\n    status: done\n    plan: p.md\n    tasks: {}\n", "[m2]");
    await project("beta");
    await project("gamma");
    // Events inside the idle gap form one window each: alpha 30 minutes, beta 10. A quiet wait
    // of 8 minutes sits inside alpha's window with nothing running — not alpha's work.
    await log([
      event("2026-08-03T09:00:00.000Z", "alpha", "task-claimed"),
      event("2026-08-03T09:10:00.000Z", "alpha"),
      event("2026-08-03T09:20:00.000Z", "alpha"),
      event("2026-08-03T09:30:00.000Z", "alpha"),
      event("2026-08-03T09:21:00.000Z", "-", "turn-end", { ref: "s" }),
      event("2026-08-03T09:29:00.000Z", "-", "turn-start", { ref: "s" }),
      event("2026-08-04T09:00:00.000Z", "beta", "task-claimed"),
      event("2026-08-04T09:10:00.000Z", "beta"),
    ]);

    const report = await effortMonth({ rootDir: home, projectsDir: projectsDir(), month: "2026-08" });
    expect(report.weekdays).toBe(21);
    expect(report.workingDays).toBe(21);
    const alpha = report.projects.find((p) => p.project === "alpha")!;
    const beta = report.projects.find((p) => p.project === "beta")!;
    expect(alpha.attendedHours).toBeCloseTo(0.37, 2);
    expect(beta.attendedHours).toBeCloseTo(0.17, 2);
    expect(alpha.days + beta.days).toBe(21);
    expect(alpha.days).toBe(14.5);
    expect(report.projects[0].project).toBe("alpha");
    expect(alpha.shipped).toEqual([{ milestone: "m1", completed: "2026-08-14", outcome: "completed" }]);
    expect(alpha.active).toEqual(["m2"]);
    expect(report.unmeasured).toEqual(["gamma"]);
    expect(report.basis.waitingRemovedHours).toBeCloseTo(0.13, 2);
  });

  it("removes holidays that fall on weekdays and ignores the rest", async () => {
    await project("alpha");
    await log([event("2026-08-03T09:00:00.000Z", "alpha"), event("2026-08-03T09:10:00.000Z", "alpha")]);
    const report = await effortMonth({
      rootDir: home,
      projectsDir: projectsDir(),
      month: "2026-08",
      holidays: ["2026-08-17", "2026-08-15", "2026-09-01"],
    });
    expect(report.holidays).toEqual(["2026-08-17"]);
    expect(report.workingDays).toBe(20);
    expect(report.projects[0].days).toBe(20);
  });

  it("folds a named addition into the split and echoes it", async () => {
    await project("alpha");
    await project("beta");
    await log([event("2026-08-03T09:00:00.000Z", "alpha"), event("2026-08-03T09:10:00.000Z", "alpha")]);
    const report = await effortMonth({
      rootDir: home,
      projectsDir: projectsDir(),
      month: "2026-08",
      additions: [{ project: "beta", hours: 2, reason: "partner meeting, 2026-08-20" }],
    });
    const alpha = report.projects.find((p) => p.project === "alpha")!;
    const beta = report.projects.find((p) => p.project === "beta")!;
    expect(beta.manualHours).toBe(2);
    expect(beta.attendedHours).toBe(0);
    expect(beta.additions[0].reason).toContain("partner meeting");
    expect(beta.days).toBeGreaterThan(alpha.days);
    expect(alpha.days + beta.days).toBe(21);
    expect(report.unmeasured).toEqual([]);
  });

  it("is deterministic", async () => {
    await project("alpha");
    await log([event("2026-08-03T09:00:00.000Z", "alpha"), event("2026-08-03T09:10:00.000Z", "alpha")]);
    const a = JSON.stringify(await effortMonth({ rootDir: home, projectsDir: projectsDir(), month: "2026-08" }));
    const b = JSON.stringify(await effortMonth({ rootDir: home, projectsDir: projectsDir(), month: "2026-08" }));
    expect(a).toBe(b);
  });
});
