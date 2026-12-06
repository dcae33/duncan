import { mkdtemp, rm, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

// ---------------------------------------------------------------------------
// Mock config BEFORE importing any module that depends on it
// ---------------------------------------------------------------------------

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

// Now import the modules under test
import { validateSpec, validatePlan } from "../validation/schemas";
import { renderSpec, type SpecData } from "../templates/spec";
import { renderPlan, type PlanData } from "../templates/plan";
import { renderProjectMd, getProjectStructure } from "../templates/project";
import { checkForLegacyPlans } from "../validation/legacy-gate";
import {
  projectPath,
  codebasePath,
  fileExists,
  writeMarkdown,
  readMarkdown,
  writeYaml,
  readYaml,
  ensureDir,
} from "../utils/files";
import { parsePlanTasks } from "../tools/get-next-tasks";
import { extractConventions } from "../tools/sync-conventions";
import {
  extractContextHints,
  matchContextHints,
} from "../utils/context-hints";
import {
  computeParallelGroups,
  computeHints,
  findRelatedTasks,
  type AvailableTask,
} from "../utils/task-hints";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TEST_PROJECT = "test-proj";

function specFixture(overrides: Partial<SpecData> = {}): SpecData {
  return {
    name: "test-feature",
    objective: "Allow users to upload CSV files for batch import",
    actors: [
      { name: "Admin", description: "Uploads CSV files via the portal" },
    ],
    requirements: [
      {
        id: "FR-001",
        name: "Upload CSV",
        description: "The system must accept CSV uploads up to 10MB",
        acceptance: "POST /api/import returns 201 with a job ID",
      },
      {
        id: "FR-002",
        name: "Validate Rows",
        description: "Each row must be validated for email format",
        acceptance: "Invalid rows return 422 with row numbers listed",
      },
    ],
    constraints: ["Response time < 200ms for 95th percentile"],
    interfaces: {
      provides: "REST endpoint POST /api/import",
      consumes: "PostgreSQL users table",
    },
    openQuestions: ["Should duplicate emails be skipped or rejected?"],
    ...overrides,
  };
}

async function initTestProject(): Promise<void> {
  const projDir = projectPath(TEST_PROJECT);
  const dirs = [
    projDir,
    join(projDir, "state", "milestones"),
    join(projDir, "specs"),
    join(projDir, "plans"),
    join(projDir, "plan-groups"),
    join(projDir, "research"),
    join(projDir, "resources"),
  ];
  for (const d of dirs) {
    await ensureDir(d);
  }

  // project.md
  const content = renderProjectMd({
    name: TEST_PROJECT,
    vision: "A test project for integration tests",
    stack: "TypeScript, Node.js",
  });
  await writeMarkdown(projectPath(TEST_PROJECT, "project.md"), content);

  // meta.yaml
  await writeYaml(projectPath(TEST_PROJECT, "state", "meta.yaml"), {
    version: 2,
    lastUpdated: "2026-04-02",
    activeMilestones: [],
  });

  // summary.md
  await writeMarkdown(
    projectPath(TEST_PROJECT, "summary.md"),
    `# ${TEST_PROJECT} Summary\n\n`
  );
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

beforeAll(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "mcp-test-"));
  // Create the base structure
  await ensureDir(join(TEST_ROOT, "domains", "it", "projects"));
  await ensureDir(join(TEST_ROOT, "codebases"));
});

afterAll(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("init_project flow", () => {
  test("creates all expected files and directories", async () => {
    await initTestProject();

    // Verify project.md exists and contains vision
    const projMd = await readMarkdown(
      projectPath(TEST_PROJECT, "project.md")
    );
    expect(projMd).toContain("Test Proj");
    expect(projMd).toContain("A test project for integration tests");

    // Verify meta.yaml
    const meta = await readYaml<{
      version: number;
      lastUpdated: string;
      activeMilestones: string[];
    }>(projectPath(TEST_PROJECT, "state", "meta.yaml"));
    expect(meta.version).toBe(2);
    expect(meta.activeMilestones).toEqual([]);

    // Verify directories exist
    expect(await fileExists(projectPath(TEST_PROJECT, "specs"))).toBe(true);
    expect(await fileExists(projectPath(TEST_PROJECT, "plans"))).toBe(true);
    expect(
      await fileExists(projectPath(TEST_PROJECT, "state", "milestones"))
    ).toBe(true);
  });

  test("getProjectStructure returns expected entries", () => {
    const structure = getProjectStructure("my-proj");
    expect(structure).toContain("project.md");
    expect(structure).toContain("state/meta.yaml");
    expect(structure).toContain("specs/");
    expect(structure).toContain("plans/");
    expect(structure).toContain("roadmap.md");
  });

  test("codebasePath resolves correctly", () => {
    const p = codebasePath("my-app", "src");
    expect(p).toBe(join(TEST_ROOT, "codebases", "my-app", "src"));
  });
});

describe("create_spec flow", () => {
  test("validates and renders a valid spec", () => {
    const data = specFixture();
    const validation = validateSpec({
      objective: data.objective,
      actors: data.actors,
      requirements: data.requirements,
      constraints: data.constraints,
      interfaces: data.interfaces,
      openQuestions: data.openQuestions,
    });
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    const md = renderSpec(data);
    expect(md).toContain("# test-feature");
    expect(md).toContain("## Objective");
    expect(md).toContain("FR-001");
    expect(md).toContain("FR-002");
    expect(md).toContain("POST /api/import returns 201");
    expect(md).toContain("**Admin**");
  });

  test("writes spec file and verifies content", async () => {
    const data = specFixture();
    const md = renderSpec(data);
    const specPath = projectPath(TEST_PROJECT, "specs", "test-feature.md");
    await writeMarkdown(specPath, md);

    expect(await fileExists(specPath)).toBe(true);
    const content = await readMarkdown(specPath);
    expect(content).toContain("FR-001");
    expect(content).toContain("FR-002");
  });

  test("rejects spec with missing acceptance criteria", () => {
    const result = validateSpec({
      objective: "Test",
      actors: [{ name: "User", description: "Does stuff" }],
      requirements: [
        {
          id: "FR-001",
          name: "Do thing",
          description: "The system does a thing",
          acceptance: "", // empty
        },
      ],
      constraints: ["Must be fast"],
      interfaces: { provides: "API", consumes: "DB" },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  test("rejects spec with non-sequential FR IDs", () => {
    const result = validateSpec({
      objective: "Test",
      actors: [{ name: "User", description: "Does stuff" }],
      requirements: [
        {
          id: "FR-001",
          name: "First",
          description: "First req",
          acceptance: "test passes",
        },
        {
          id: "FR-003", // skipped FR-002
          name: "Third",
          description: "Third req",
          acceptance: "test passes",
        },
      ],
      constraints: ["Must be fast"],
      interfaces: { provides: "API", consumes: "DB" },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("FR-002"))).toBe(true);
  });

  test("rejects spec with missing actors", () => {
    const result = validateSpec({
      objective: "Test",
      actors: [], // empty
      requirements: [
        {
          id: "FR-001",
          name: "Do thing",
          description: "Description",
          acceptance: "works",
        },
      ],
      constraints: ["constraint"],
      interfaces: { provides: "API", consumes: "DB" },
    });
    expect(result.valid).toBe(false);
  });
});

describe("create_plan flow", () => {
  const validPlanInput = {
    phases: [
      {
        name: "Setup",
        tasks: [
          {
            task: "P1.1",
            name: "Create scaffold",
            files: ["src/index.ts"],
            owner: "backend",
            assignee: null,
            parallel: false,
            blockedBy: [],
            implements: ["FR-001"],
            action: "Create the initial project scaffold",
            verify: "npm run build",
            done: "Project compiles successfully",
          },
          {
            task: "P1.2",
            name: "Add validation",
            files: ["src/validation.ts"],
            owner: "backend",
            assignee: null,
            parallel: true,
            blockedBy: ["P1.1"],
            implements: ["FR-002"],
            action: "Add Zod validation schemas",
            verify: "npm test",
            done: "All validation tests pass",
          },
        ],
      },
    ],
  };

  test("validates a valid plan", () => {
    const result = validatePlan(validPlanInput);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("renders and writes a plan file", async () => {
    const planData: PlanData = {
      name: "test-plan",
      overview: "Test plan for integration tests.",
      specRef: "specs/test-feature.md",
      dependencies: [],
      phases: [
        {
          name: "Setup",
          number: 1,
          tasks: validPlanInput.phases[0].tasks.map((t) => ({
            ...t,
            assignee: null,
          })),
        },
      ],
    };

    const md = renderPlan(planData);
    expect(md).toContain("# test-plan");
    expect(md).toContain("## Phase 1: Setup");
    expect(md).toContain("- task: P1.1");
    expect(md).toContain("- task: P1.2");

    const planPath = projectPath(
      TEST_PROJECT,
      "plans",
      "20260402-test-plan.md"
    );
    await writeMarkdown(planPath, md);
    expect(await fileExists(planPath)).toBe(true);
  });

  test("rejects plan with duplicate task IDs", () => {
    const result = validatePlan({
      phases: [
        {
          name: "Phase 1",
          tasks: [
            {
              task: "P1.1",
              name: "Task A",
              files: ["a.ts"],
              owner: "backend",
              assignee: null,
              parallel: false,
              blockedBy: [],
              implements: ["FR-001"],
              action: "do A",
              verify: "npm test",
              done: "A done",
            },
            {
              task: "P1.1", // duplicate
              name: "Task B",
              files: ["b.ts"],
              owner: "backend",
              assignee: null,
              parallel: false,
              blockedBy: [],
              implements: ["FR-001"],
              action: "do B",
              verify: "npm test",
              done: "B done",
            },
          ],
        },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("Duplicate"))).toBe(true);
  });

  test("rejects plan with invalid blockedBy reference", () => {
    const result = validatePlan({
      phases: [
        {
          name: "Phase 1",
          tasks: [
            {
              task: "P1.1",
              name: "Task A",
              files: ["a.ts"],
              owner: "backend",
              assignee: null,
              parallel: false,
              blockedBy: ["P9.9"], // does not exist
              implements: ["FR-001"],
              action: "do A",
              verify: "npm test",
              done: "A done",
            },
          ],
        },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("unknown task"))).toBe(true);
  });

  test("rejects parallel tasks sharing files", () => {
    const result = validatePlan({
      phases: [
        {
          name: "Phase 1",
          tasks: [
            {
              task: "P1.1",
              name: "Task A",
              files: ["shared.ts"],
              owner: "backend",
              assignee: null,
              parallel: true,
              blockedBy: [],
              implements: ["FR-001"],
              action: "do A",
              verify: "npm test",
              done: "A done",
            },
            {
              task: "P1.2",
              name: "Task B",
              files: ["shared.ts"], // conflict!
              owner: "backend",
              assignee: null,
              parallel: true,
              blockedBy: [],
              implements: ["FR-001"],
              action: "do B",
              verify: "npm test",
              done: "B done",
            },
          ],
        },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("share files"))).toBe(true);
  });
});

describe("state management", () => {
  const milestone = "test-milestone";

  test("creates and reads milestone state", async () => {
    const msDir = projectPath(TEST_PROJECT, "state", "milestones");
    await ensureDir(msDir);

    const msPath = projectPath(
      TEST_PROJECT,
      "state",
      "milestones",
      `${milestone}.yaml`
    );

    const state = {
      milestone,
      plan: "20260402-test-plan.md",
      tasks: {
        "P1.1": { status: "in_progress", assignee: "dev@example.com" },
        "P1.2": { status: "pending", assignee: null },
      },
    };

    await writeYaml(msPath, state);

    const read = await readYaml<typeof state>(msPath);
    expect(read.milestone).toBe(milestone);
    expect(read.tasks["P1.1"].status).toBe("in_progress");
    expect(read.tasks["P1.1"].assignee).toBe("dev@example.com");
    expect(read.tasks["P1.2"].status).toBe("pending");
  });

  test("updates task status in existing milestone state", async () => {
    const msPath = projectPath(
      TEST_PROJECT,
      "state",
      "milestones",
      `${milestone}.yaml`
    );

    const state = await readYaml<{
      milestone: string;
      plan: string;
      tasks: Record<string, { status: string; assignee: string | null }>;
    }>(msPath);

    state.tasks["P1.1"] = { status: "done", assignee: "dev@example.com" };
    await writeYaml(msPath, state);

    const updated = await readYaml<typeof state>(msPath);
    expect(updated.tasks["P1.1"].status).toBe("done");
  });

  test("non-existent milestone file is detected", async () => {
    const missing = projectPath(
      TEST_PROJECT,
      "state",
      "milestones",
      "nonexistent.yaml"
    );
    expect(await fileExists(missing)).toBe(false);
  });
});

describe("get_next_tasks", () => {
  test("parsePlanTasks extracts tasks from rendered plan markdown", async () => {
    const planPath = projectPath(
      TEST_PROJECT,
      "plans",
      "20260402-test-plan.md"
    );
    const content = await readMarkdown(planPath);
    const tasks = parsePlanTasks(content);

    expect(tasks.length).toBe(2);
    expect(tasks[0].task).toBe("P1.1");
    expect(tasks[1].task).toBe("P1.2");
    expect(tasks[1].blockedBy).toContain("P1.1");
    expect(tasks[0].implements).toContain("FR-001");
  });

  test("filters available tasks based on state", async () => {
    const planPath = projectPath(
      TEST_PROJECT,
      "plans",
      "20260402-test-plan.md"
    );
    const content = await readMarkdown(planPath);
    const allTasks = parsePlanTasks(content);

    // Simulate: P1.1 is done, P1.2 should now be available
    const taskStates: Record<
      string,
      { status: string; assignee: string | null }
    > = {
      "P1.1": { status: "done", assignee: "dev@example.com" },
    };

    const doneTasks = new Set<string>();
    for (const [id, ts] of Object.entries(taskStates)) {
      if (ts.status === "done") doneTasks.add(id);
    }

    const available = allTasks.filter((task) => {
      const state = taskStates[task.task];
      if (state?.status === "done") return false;
      if (state?.status === "in_progress" && state.assignee) return false;
      const isBlocked = task.blockedBy.some((dep) => !doneTasks.has(dep));
      if (isBlocked) return false;
      return true;
    });

    expect(available.length).toBe(1);
    expect(available[0].task).toBe("P1.2");
  });

  test("all tasks blocked when none are done", async () => {
    const planPath = projectPath(
      TEST_PROJECT,
      "plans",
      "20260402-test-plan.md"
    );
    const content = await readMarkdown(planPath);
    const allTasks = parsePlanTasks(content);

    const doneTasks = new Set<string>();
    const available = allTasks.filter((task) => {
      const isBlocked = task.blockedBy.some((dep) => !doneTasks.has(dep));
      if (isBlocked) return false;
      return true;
    });

    // P1.1 has no blockers, P1.2 is blocked by P1.1
    expect(available.length).toBe(1);
    expect(available[0].task).toBe("P1.1");
  });
});

describe("legacy gate", () => {
  test("detects XML content in plan files", async () => {
    const legacyDir = join(TEST_ROOT, "legacy-plans");
    await ensureDir(legacyDir);

    // Write a plan with XML task markers
    await writeFile(
      join(legacyDir, "old-plan.md"),
      "# Old Plan\n\n<task>Do something</task>\n",
      "utf-8"
    );

    const result = await checkForLegacyPlans(legacyDir);
    expect(result.hasLegacy).toBe(true);
    expect(result.legacyFiles).toContain("old-plan.md");
  });

  test("passes when no XML markers present", async () => {
    const cleanDir = join(TEST_ROOT, "clean-plans");
    await ensureDir(cleanDir);

    await writeFile(
      join(cleanDir, "good-plan.md"),
      "# Good Plan\n\n- task: P1.1\n  name: Do something\n",
      "utf-8"
    );

    const result = await checkForLegacyPlans(cleanDir);
    expect(result.hasLegacy).toBe(false);
    expect(result.legacyFiles).toEqual([]);
  });

  test("handles non-existent directory gracefully", async () => {
    const result = await checkForLegacyPlans(
      join(TEST_ROOT, "nonexistent-dir")
    );
    expect(result.hasLegacy).toBe(false);
    expect(result.legacyFiles).toEqual([]);
  });

  test("does not flag a non-plan document with no markers", async () => {
    const notesDir = join(TEST_ROOT, "notes-plans");
    await ensureDir(notesDir);

    // A planning-context doc that lives in plans/ but is not a plan: it has
    // neither legacy XML markers nor current YAML task markers. It must not be
    // treated as a legacy plan (regression for the false-positive gate bug).
    await writeFile(
      join(notesDir, "next-session-context.md"),
      "# Next Session Context\n\nIdeas to consider before writing the spec.\n",
      "utf-8"
    );

    const result = await checkForLegacyPlans(notesDir);
    expect(result.hasLegacy).toBe(false);
    expect(result.legacyFiles).toEqual([]);
  });

  test("does not flag a current plan that mentions legacy markers in code", async () => {
    const docDir = join(TEST_ROOT, "marker-mention-plans");
    await ensureDir(docDir);

    // A current YAML plan whose prose documents the legacy markers inside
    // Markdown code (inline span and fenced block). Code is documentation, not
    // structure — it must not be flagged (regression for the code-span gate bug).
    await writeFile(
      join(docDir, "describes-the-gate.md"),
      "# Plan\n\n- task: P1.1\n  action: Scan for `<task>` and `<phase>` markers.\n\n```\n<milestone>example</milestone>\n```\n",
      "utf-8"
    );

    const result = await checkForLegacyPlans(docDir);
    expect(result.hasLegacy).toBe(false);
    expect(result.legacyFiles).toEqual([]);
  });
});

describe("complete_milestone flow", () => {
  const milestone = "complete-test";

  test("verifies all tasks must be done before completion", async () => {
    const msDir = projectPath(TEST_PROJECT, "state", "milestones");
    await ensureDir(msDir);

    // Create milestone with one task not done
    const msPath = join(msDir, `${milestone}.yaml`);
    await writeYaml(msPath, {
      milestone,
      plan: "20260402-test-plan.md",
      tasks: {
        "P1.1": { status: "done", assignee: "dev@example.com" },
        "P1.2": { status: "in_progress", assignee: "dev@example.com" },
      },
    });

    const state = await readYaml<{
      tasks: Record<string, { status: string; assignee: string | null }>;
    }>(msPath);

    const remaining = Object.entries(state.tasks).filter(
      ([, ts]) => ts.status !== "done"
    );
    expect(remaining.length).toBe(1);
    expect(remaining[0][0]).toBe("P1.2");
  });

  test("completes milestone when all tasks are done and updates meta.yaml", async () => {
    const msDir = projectPath(TEST_PROJECT, "state", "milestones");
    const msPath = join(msDir, `${milestone}.yaml`);

    // Mark all tasks done
    await writeYaml(msPath, {
      milestone,
      plan: "20260402-test-plan.md",
      tasks: {
        "P1.1": { status: "done", assignee: "dev@example.com" },
        "P1.2": { status: "done", assignee: "dev@example.com" },
      },
    });

    // Add milestone to active milestones in meta.yaml
    const metaPath = projectPath(TEST_PROJECT, "state", "meta.yaml");
    const meta = await readYaml<{
      version: number;
      lastUpdated: string;
      activeMilestones: string[];
    }>(metaPath);
    meta.activeMilestones.push(milestone);
    await writeYaml(metaPath, meta);

    // Verify all tasks are done
    const state = await readYaml<{
      tasks: Record<string, { status: string }>;
    }>(msPath);
    const allDone = Object.values(state.tasks).every(
      (t) => t.status === "done"
    );
    expect(allDone).toBe(true);

    // Simulate milestone completion: remove from activeMilestones
    const updatedMeta = await readYaml<typeof meta>(metaPath);
    updatedMeta.activeMilestones = updatedMeta.activeMilestones.filter(
      (m) => m !== milestone
    );
    updatedMeta.lastUpdated = "2026-04-02";
    await writeYaml(metaPath, updatedMeta);

    // Verify meta.yaml updated
    const finalMeta = await readYaml<typeof meta>(metaPath);
    expect(finalMeta.activeMilestones).not.toContain(milestone);
    expect(finalMeta.lastUpdated).toBe("2026-04-02");
  });

  test("appends summary notes to summary.md", async () => {
    const summaryPath = projectPath(TEST_PROJECT, "summary.md");
    const existing = await readMarkdown(summaryPath);

    const completionBlock = [
      "",
      `## ${milestone} (completed 2026-04-02)`,
      "",
      "Implemented test features successfully.",
      "",
      "Tasks completed: 2",
      "",
    ].join("\n");

    await writeMarkdown(summaryPath, existing + completionBlock);

    const updated = await readMarkdown(summaryPath);
    expect(updated).toContain("complete-test (completed 2026-04-02)");
    expect(updated).toContain("Tasks completed: 2");
  });
});

describe("execution hints", () => {
  // -- computeParallelGroups -------------------------------------------------

  test("groups parallel tasks without file overlap", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["b.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.3", name: "C", files: ["c.ts"], parallel: true, blockedBy: [] },
    ];
    const groups = computeParallelGroups(tasks);
    // All should land in a single group since no file overlap
    expect(groups.length).toBe(1);
    expect(groups[0]).toEqual(["P1.1", "P1.2", "P1.3"]);
  });

  test("separates tasks with shared files", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["shared.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["shared.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.3", name: "C", files: ["other.ts"], parallel: true, blockedBy: [] },
    ];
    const groups = computeParallelGroups(tasks);
    // P1.1 and P1.2 overlap on shared.ts, P1.3 can go with P1.1
    expect(groups.length).toBe(2);
    expect(groups[0]).toContain("P1.1");
    expect(groups[0]).toContain("P1.3");
    expect(groups[1]).toEqual(["P1.2"]);
  });

  test("singleton groups for parallel:false", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: false, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["b.ts"], parallel: false, blockedBy: [] },
    ];
    const groups = computeParallelGroups(tasks);
    expect(groups.length).toBe(2);
    expect(groups[0]).toEqual(["P1.1"]);
    expect(groups[1]).toEqual(["P1.2"]);
  });

  // -- computeHints ----------------------------------------------------------

  test("returns 'parallel' when all tasks are parallel-eligible", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["b.ts"], parallel: true, blockedBy: [] },
    ];
    const hints = computeHints(tasks, []);
    expect(hints.suggestedApproach).toBe("parallel");
    expect(hints.parallelGroups.length).toBe(1);
    expect(hints.taskCount).toBe(1);
  });

  test("returns 'sequential' for single task", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: true, blockedBy: [] },
    ];
    const hints = computeHints(tasks, []);
    expect(hints.suggestedApproach).toBe("sequential");
  });

  test("returns 'sequential' when all tasks are parallel:false", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: false, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["b.ts"], parallel: false, blockedBy: [] },
    ];
    const hints = computeHints(tasks, []);
    expect(hints.suggestedApproach).toBe("sequential");
  });

  test("returns 'mixed' when some tasks are parallel and some are not", () => {
    const tasks: AvailableTask[] = [
      { taskId: "P1.1", name: "A", files: ["a.ts"], parallel: true, blockedBy: [] },
      { taskId: "P1.2", name: "B", files: ["b.ts"], parallel: false, blockedBy: [] },
    ];
    const hints = computeHints(tasks, []);
    expect(hints.suggestedApproach).toBe("mixed");
  });

  // -- findRelatedTasks ------------------------------------------------------

  test("returns same-phase available tasks", () => {
    const allTasks = [
      { task: "P1.1", name: "A", files: ["a.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P1.2", name: "B", files: ["b.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P1.3", name: "C", files: ["c.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P2.1", name: "D", files: ["d.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
    ];
    const states: Record<string, { status: string; assignee: string | null }> = {
      "P1.1": { status: "in_progress", assignee: "dev@test.com" },
    };

    const related = findRelatedTasks("P1.1", allTasks, states);
    // P1.2 and P1.3 are same-phase and available; P2.1 is different phase
    expect(related.length).toBe(2);
    expect(related.map((r) => r.taskId).sort()).toEqual(["P1.2", "P1.3"]);
    // P2.1 should not appear
    expect(related.find((r) => r.taskId === "P2.1")).toBeUndefined();
  });

  test("correctly sets canRunInParallel", () => {
    const allTasks = [
      { task: "P1.1", name: "A", files: ["shared.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P1.2", name: "B", files: ["shared.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P1.3", name: "C", files: ["other.ts"], owner: "be", assignee: null, parallel: true, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
      { task: "P1.4", name: "D", files: ["d.ts"], owner: "be", assignee: null, parallel: false, blockedBy: [] as string[], implements: [], action: "", verify: "", done: "" },
    ];
    const states: Record<string, { status: string; assignee: string | null }> = {};

    const related = findRelatedTasks("P1.1", allTasks, states);

    const p12 = related.find((r) => r.taskId === "P1.2");
    expect(p12?.canRunInParallel).toBe(false); // shared files

    const p13 = related.find((r) => r.taskId === "P1.3");
    expect(p13?.canRunInParallel).toBe(true); // no overlap, both parallel

    const p14 = related.find((r) => r.taskId === "P1.4");
    expect(p14?.canRunInParallel).toBe(false); // parallel:false
  });
});

describe("convention lifecycle", () => {
  test("extractConventions extracts ## Conventions section from markdown", () => {
    const markdown = [
      "# my-project",
      "",
      "## Vision",
      "A great project.",
      "",
      "## Conventions",
      "- Use barrel exports",
      "- Prefer named exports over default",
      "- ESLint + Prettier with project config",
      "",
      "## Stack",
      "TypeScript, Node.js",
    ].join("\n");

    const result = extractConventions(markdown);
    expect(result).toContain("Use barrel exports");
    expect(result).toContain("Prefer named exports over default");
    expect(result).not.toContain("## Stack");
    expect(result).not.toContain("A great project");
  });

  test("extractConventions returns empty string when no Conventions section", () => {
    const markdown = "# my-project\n\n## Vision\nSome vision.\n";
    expect(extractConventions(markdown)).toBe("");
  });

  test("convention trigger patterns detect config file changes", () => {
    const CONVENTION_TRIGGER_PATTERNS = [
      "package.json", "tsconfig.json", "angular.json", "nest-cli.json",
      ".eslintrc", ".prettierrc", "jest.config", "webpack.config",
      "tailwind.config", "vite.config", "nx.json",
    ];

    // Files that include convention-relevant configs
    const filesWithConfigs = ["src/index.ts", "package.json", "src/app.module.ts"];
    const triggers = CONVENTION_TRIGGER_PATTERNS.filter(pattern =>
      filesWithConfigs.some(f => f.includes(pattern))
    );
    expect(triggers.length).toBeGreaterThan(0);
    expect(triggers).toContain("package.json");

    // Files with only .ts sources
    const filesWithoutConfigs = ["src/index.ts", "src/app.ts", "src/utils/helper.ts"];
    const noTriggers = CONVENTION_TRIGGER_PATTERNS.filter(pattern =>
      filesWithoutConfigs.some(f => f.includes(pattern))
    );
    expect(noTriggers.length).toBe(0);
  });

  test("init suggestions: detects convention files in codebase directory", async () => {
    // Create a mock codebase with package.json
    const cbDir = codebasePath("conv-test-proj");
    await ensureDir(cbDir);
    await writeFile(join(cbDir, "package.json"), JSON.stringify({
      name: "conv-test",
      dependencies: { express: "^4.18.0" },
    }), "utf-8");

    const conventionFiles = [
      { file: "package.json", purpose: "Stack: frameworks, dependencies, scripts" },
      { file: "tsconfig.json", purpose: "TypeScript: strict mode, paths, target" },
      { file: "angular.json", purpose: "Angular workspace config" },
    ];

    const found: Array<{ file: string; purpose: string }> = [];
    for (const cf of conventionFiles) {
      if (await fileExists(codebasePath("conv-test-proj", cf.file))) {
        found.push(cf);
      }
    }

    expect(found.length).toBe(1);
    expect(found[0].file).toBe("package.json");
    expect(found[0].purpose).toContain("Stack");
  });

  test("sync fingerprint: extracts dependencies from package.json", async () => {
    // Create a mock codebase with package.json
    const cbDir = codebasePath("fingerprint-test");
    await ensureDir(cbDir);

    const pkgContent = {
      name: "fingerprint-test",
      dependencies: { "@angular/core": "^17.0.0", rxjs: "^7.8.0" },
      devDependencies: { typescript: "^5.3.0" },
      scripts: { build: "ng build", test: "ng test" },
    };
    await writeFile(join(cbDir, "package.json"), JSON.stringify(pkgContent), "utf-8");

    // Also create a subdirectory to verify folder structure scan
    await ensureDir(join(cbDir, "src"));
    await ensureDir(join(cbDir, "libs"));

    // Read and parse package.json like sync-conventions does
    const raw = await readMarkdown(codebasePath("fingerprint-test", "package.json"));
    const parsed = JSON.parse(raw);
    const stack = {
      dependencies: parsed.dependencies ?? {},
      devDependencies: parsed.devDependencies ?? {},
      scripts: parsed.scripts ?? {},
    };

    expect(stack.dependencies).toHaveProperty("@angular/core");
    expect(stack.devDependencies).toHaveProperty("typescript");
    expect(stack.scripts).toHaveProperty("build");

    // Verify folder structure scan
    const { readdir: rd } = await import("node:fs/promises");
    const entries = await rd(cbDir, { withFileTypes: true });
    const folders = entries
      .filter(e => e.isDirectory() && !e.name.startsWith("."))
      .map(e => e.name)
      .sort();
    expect(folders).toContain("src");
    expect(folders).toContain("libs");
  });
});

// ---------------------------------------------------------------------------
// Context Hints
// ---------------------------------------------------------------------------

describe("context hints", () => {
  const HINTS_MD = `# project

## Context Hints

- \`my-app/projects/**\` → ui-library.md | confidence: certain | reason: Angular component work
- \`my-app/projects/**/services/**\` → conventions.md | confidence: likely | reason: Service layer conventions
- \`my-app/e2e/**\` → (none) | confidence: skip | reason: E2E tests need no extra context
`;

  test("extractContextHints parses rules correctly", () => {
    const rules = extractContextHints(HINTS_MD);
    expect(rules).toHaveLength(3);

    expect(rules[0]).toEqual({
      pattern: "my-app/projects/**",
      resource: "ui-library.md",
      confidence: "certain",
      reason: "Angular component work",
    });
    expect(rules[1]).toEqual({
      pattern: "my-app/projects/**/services/**",
      resource: "conventions.md",
      confidence: "likely",
      reason: "Service layer conventions",
    });
    expect(rules[2]).toEqual({
      pattern: "my-app/e2e/**",
      resource: null,
      confidence: "skip",
      reason: "E2E tests need no extra context",
    });
  });

  test("extractContextHints returns empty when section missing", () => {
    const md = "# project\n\n## Stack\n\nTypeScript, Node.js\n";
    expect(extractContextHints(md)).toEqual([]);
  });

  test("matchContextHints matches prefix patterns", () => {
    const rules = extractContextHints(HINTS_MD);
    const hints = matchContextHints(
      ["my-app/projects/company/src/foo.ts"],
      rules,
    );
    expect(hints.length).toBeGreaterThanOrEqual(1);
    expect(hints.find((h) => h.resource === "ui-library.md")).toBeDefined();
  });

  test("matchContextHints matches interior wildcards", () => {
    const rules = extractContextHints(HINTS_MD);
    const hints = matchContextHints(
      ["my-app/projects/company/src/app/services/auth.service.ts"],
      rules,
    );
    expect(hints.find((h) => h.resource === "conventions.md")).toBeDefined();
  });

  test("matchContextHints skips 'skip' confidence rules", () => {
    const rules = extractContextHints(HINTS_MD);
    const hints = matchContextHints(
      ["my-app/e2e/some-test.spec.ts"],
      rules,
    );
    // The e2e rule has confidence skip and resource null — no hint emitted
    expect(hints).toEqual([]);
  });

  test("matchContextHints deduplicates by resource keeping highest confidence", () => {
    const rules = [
      {
        pattern: "src/**",
        resource: "conventions.md",
        confidence: "likely" as const,
        reason: "General source",
      },
      {
        pattern: "src/services/**",
        resource: "conventions.md",
        confidence: "certain" as const,
        reason: "Service layer",
      },
    ];
    const hints = matchContextHints(
      ["src/services/auth.ts"],
      rules,
    );
    expect(hints).toHaveLength(1);
    expect(hints[0].confidence).toBe("certain");
    expect(hints[0].reason).toBe("Service layer");
  });

  test("matchContextHints returns empty for non-matching files", () => {
    const rules = extractContextHints(HINTS_MD);
    const hints = matchContextHints(
      ["totally/unrelated/file.py"],
      rules,
    );
    expect(hints).toEqual([]);
  });
});
