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

import {
  computeTally,
  firstProse,
  shapeDecision,
  rollUp,
  buildDashboardModel,
  type ProjectView,
} from "../dashboard/model";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "dashboard-model-"));
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("pure shaping helpers", () => {
  it("tallies plan tasks by recorded status, unrecorded as pending", () => {
    const tally = computeTally(["P1.1", "P1.2", "P1.3", "P1.4"], {
      "P1.1": "done",
      "P1.2": "in_progress",
      "P1.3": "blocked",
    });
    expect(tally).toEqual({ total: 4, done: 1, inProgress: 1, pending: 1, blocked: 1, superseded: 0 });
  });

  it("pulls the first prose paragraph, skipping headings and blockquotes", () => {
    expect(firstProse("# Title\n\n> a note\n\nThe real description here.\nSecond line.\n\nlater")).toBe(
      "The real description here. Second line.",
    );
  });

  it("parses a dated decision filename into date + readable title", () => {
    expect(shapeDecision("2026-07-13-accreted-data-split.md")).toEqual({
      file: "2026-07-13-accreted-data-split.md",
      date: "2026-07-13",
      title: "accreted data split",
    });
    expect(shapeDecision("freeform-note.md").date).toBe("");
  });

  it("rolls project views into portfolio totals", () => {
    const projects: ProjectView[] = [
      {
        slug: "a", title: "a", context: "", completedCount: 2, plannedNotStarted: [], ledger: [], decisions: [], summary: "",
        active: [{ name: "m1", status: "active", plan: null, tally: { total: 3, done: 1, inProgress: 1, pending: 1, blocked: 0, superseded: 0 } }],
        readyToComplete: [],
      },
      {
        slug: "b", title: "b", context: "", completedCount: 1, plannedNotStarted: ["m9"], ledger: [], decisions: [], summary: "",
        active: [], readyToComplete: [],
      },
    ];
    expect(rollUp(projects)).toEqual({ projects: 2, activeMilestones: 1, completedMilestones: 3, openTasks: 2 });
  });
});

describe("buildDashboardModel (config-based load over fixtures)", () => {
  async function writeProject(slug: string): Promise<void> {
    const dir = projDir(slug);
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await mkdir(join(dir, "plans"), { recursive: true });
    await writeFile(join(dir, "project.md"), `# ${slug}\n\nA fixture project for the dashboard.\n`, "utf-8");
    await writeFile(join(dir, "summary.md"), "# Summary\n\nDid things.\n", "utf-8");
    await writeFile(
      join(dir, "plans", "20260101-m1.md"),
      "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n\n- task: P1.2\n  name: b\n  files: [y]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
      "utf-8",
    );
    await writeFile(
      join(dir, "state", "milestones", "m1.yaml"),
      "milestone: m1\nplan: 20260101-m1.md\ntasks:\n  P1.1:\n    status: done\n  P1.2:\n    status: in_progress\n",
      "utf-8",
    );
    await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: 2026-01-01\nactiveMilestones:\n  - m1\n", "utf-8");
  }

  it("builds a project view with a task tally from file-canonical state", async () => {
    await writeProject("demo");
    const model = await buildDashboardModel();
    expect(model.projects).toHaveLength(1);
    const project = model.projects[0];
    expect(project.slug).toBe("demo");
    expect(project.context).toBe("A fixture project for the dashboard.");
    expect(project.active).toHaveLength(1);
    expect(project.active[0].tally).toEqual({ total: 2, done: 1, inProgress: 1, pending: 0, blocked: 0, superseded: 0 });
    expect(model.totals.projects).toBe(1);
    expect(model.totals.openTasks).toBe(1);
    expect(model.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("skips a directory with no project.md and tolerates missing optional sections", async () => {
    await mkdir(projDir("not-a-project"), { recursive: true });
    await mkdir(join(projDir("bare"), "state", "milestones"), { recursive: true });
    await writeFile(join(projDir("bare"), "project.md"), "# bare\n\nMinimal.\n", "utf-8");
    await writeFile(join(projDir("bare"), "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");

    const model = await buildDashboardModel();
    expect(model.projects.map((p) => p.slug)).toEqual(["bare"]);
    expect(model.projects[0].ledger).toEqual([]);
    expect(model.projects[0].decisions).toEqual([]);
  });
});
