import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing modules that depend on it (mirrors integration.test.ts).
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

import { renderSpec, type SpecData } from "../templates/spec";
import { renderPlan, type PlanData } from "../templates/plan";
import {
  loadProjectModel,
  runInvariants,
  checkImplementsResolves,
  checkActiveMilestoneHasFile,
  checkMilestoneTaskExistsInPlan,
} from "../validation/invariants";
import { checkSpecDrift } from "../validation/invariants";
import { resolvePlanRef } from "../utils/files";
import { contentHash } from "../utils/hash";

const PROJECT = "fixture-proj";

function projectDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT);
}

const SPEC: SpecData = {
  name: "fixture-spec",
  objective: "Fixture objective",
  actors: [{ name: "Operator", description: "Runs things" }],
  requirements: [
    { id: "FR-001", name: "First", description: "First requirement", acceptance: "Works" },
    { id: "FR-002", name: "Second", description: "Second requirement", acceptance: "Works" },
  ],
  constraints: ["Be deterministic"],
  interfaces: { provides: "a thing", consumes: "another thing" },
  openQuestions: [],
};

/** Build a plan with a single phase whose tasks each implement the given FRs. */
function buildPlan(
  name: string,
  specFile: string,
  tasks: Array<{ task: string; implements: string[] }>,
  specSnapshot?: { hash: string; frIds: string[] },
): string {
  const plan: PlanData = {
    name,
    overview: "Fixture plan overview.",
    specRef: `specs/${specFile}`,
    specSnapshot,
    dependencies: [],
    phases: [
      {
        name: "Phase One",
        number: 1,
        tasks: tasks.map((task) => ({
          task: task.task,
          name: `Task ${task.task}`,
          files: [`src/${task.task}.ts`],
          owner: "backend",
          assignee: null,
          parallel: false,
          blockedBy: [],
          implements: task.implements,
          action: "Do the thing described in prose.",
          verify: "npm test",
          done: "It is done.",
        })),
      },
    ],
  };
  return renderPlan(plan);
}

async function writeProjectBase(): Promise<void> {
  await mkdir(join(projectDir(), "specs"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# Fixture Proj\n", "utf-8");
  await writeFile(join(projectDir(), "specs", "fixture-spec.md"), renderSpec(SPEC), "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "validate-engine-"));
  await writeProjectBase();
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("invariants-loader", () => {
  test("loads specs, plans, and state into a model", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-good.md"),
      buildPlan("good", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-01-01'\nactiveMilestones: []\n",
      "utf-8",
    );

    const model = await loadProjectModel(PROJECT);
    expect(model.specs).toHaveLength(1);
    expect(model.specs[0].frIds.has("FR-001")).toBe(true);
    expect(model.specs[0].frIds.has("FR-002")).toBe(true);
    expect(model.plans).toHaveLength(1);
    expect(model.plans[0].specRef).toBe("fixture-spec.md");
    expect(model.plans[0].tasks).toHaveLength(1);
    expect(model.loadErrors).toEqual([]);
  });

  test("records a malformed milestone YAML as a load error, never throws", async () => {
    await writeFile(
      join(projectDir(), "state", "milestones", "broken.yaml"),
      "milestone: [unterminated\n  : : :\n",
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    expect(model.loadErrors.some((violation) => violation.rule === "load-error")).toBe(true);
  });
});

describe("invariants-fr-coverage", () => {
  test("passes when every implements FR exists in the referenced spec", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-good.md"),
      buildPlan("good", "fixture-spec.md", [
        { task: "P1.1", implements: ["FR-001"] },
        { task: "P1.2", implements: ["FR-002"] },
      ]),
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    expect(checkImplementsResolves(model)).toEqual([]);
  });

  test("flags an implements FR that does not exist in the spec", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-bad.md"),
      buildPlan("bad", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-099"] }]),
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    const violations = checkImplementsResolves(model);
    expect(violations).toHaveLength(1);
    expect(violations[0].rule).toBe("implements-fr-resolves");
    expect(violations[0].identifier).toBe("P1.1");
  });

  test("flags a plan whose referenced spec does not exist", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-orphan.md"),
      buildPlan("orphan", "missing-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    const violations = checkImplementsResolves(model);
    expect(violations.some((violation) => violation.rule === "plan-spec-ref-missing")).toBe(true);
  });
});

describe("invariants-milestone-file", () => {
  test("passes when every active milestone has a YAML file", async () => {
    await writeFile(
      join(projectDir(), "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-01-01'\nactiveMilestones: [alpha]\n",
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "milestones", "alpha.yaml"),
      "milestone: alpha\nplan: 20260101-good.md\ntasks: {}\n",
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    expect(checkActiveMilestoneHasFile(model)).toEqual([]);
  });

  test("flags an active milestone with no YAML file", async () => {
    await writeFile(
      join(projectDir(), "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-01-01'\nactiveMilestones: [ghost]\n",
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    const violations = checkActiveMilestoneHasFile(model);
    expect(violations).toHaveLength(1);
    expect(violations[0].identifier).toBe("ghost");
  });
});

describe("invariants-milestone-task", () => {
  test("passes when every milestone task exists in its plan", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-good.md"),
      buildPlan("good", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "milestones", "alpha.yaml"),
      "milestone: alpha\nplan: 20260101-good.md\ntasks:\n  P1.1:\n    status: pending\n    assignee: null\n",
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    expect(checkMilestoneTaskExistsInPlan(model)).toEqual([]);
  });

  test("flags a milestone task absent from its plan", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-good.md"),
      buildPlan("good", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "milestones", "alpha.yaml"),
      "milestone: alpha\nplan: 20260101-good.md\ntasks:\n  P9.9:\n    status: pending\n    assignee: null\n",
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    const violations = checkMilestoneTaskExistsInPlan(model);
    expect(violations).toHaveLength(1);
    expect(violations[0].rule).toBe("milestone-task-in-plan");
    expect(violations[0].identifier).toBe("P9.9");
  });
});

describe("resolve-plan-ref", () => {
  test("matches a dated plan file by milestone name (partial)", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-validate-engine.md"),
      buildPlan("validate-engine", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    expect(await resolvePlanRef(PROJECT, "validate-engine")).toBe("20260101-validate-engine.md");
  });

  test("honors an explicit plan ref with or without .md", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-other.md"),
      buildPlan("other", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    expect(await resolvePlanRef(PROJECT, "anything", "20260101-other.md")).toBe("20260101-other.md");
    expect(await resolvePlanRef(PROJECT, "anything", "20260101-other")).toBe("20260101-other.md");
  });

  test("returns null when no plan matches", async () => {
    expect(await resolvePlanRef(PROJECT, "ghost")).toBeNull();
    expect(await resolvePlanRef(PROJECT, "ghost", "missing.md")).toBeNull();
  });
});

describe("spec-evolution", () => {
  // The fixture spec (SPEC) declares FR-001 and FR-002.
  const specContent = renderSpec(SPEC);
  const currentHash = contentHash(specContent);

  async function writePlanWithSnapshot(snapshot: { hash: string; frIds: string[] }): Promise<void> {
    await writeFile(
      join(projectDir(), "plans", "20260101-snap.md"),
      buildPlan("snap", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }], snapshot),
      "utf-8",
    );
  }

  test("parses the stamped snapshot from the plan", async () => {
    await writePlanWithSnapshot({ hash: "deadbeef0000", frIds: ["FR-001"] });
    const model = await loadProjectModel(PROJECT);
    expect(model.plans[0].specSnapshot).toEqual({ hash: "deadbeef0000", frIds: ["FR-001"] });
  });

  test("no drift when the snapshot hash matches the current spec", async () => {
    await writePlanWithSnapshot({ hash: currentHash, frIds: ["FR-001", "FR-002"] });
    const model = await loadProjectModel(PROJECT);
    expect(checkSpecDrift(model)).toEqual([]);
  });

  test("flags an FR added since the plan was authored", async () => {
    await writePlanWithSnapshot({ hash: "aaaaaaaaaaaa", frIds: ["FR-001"] });
    const model = await loadProjectModel(PROJECT);
    const drift = checkSpecDrift(model);
    expect(drift.some((violation) => violation.rule === "spec-drift-fr-added" && violation.identifier === "FR-002")).toBe(true);
  });

  test("flags an FR removed since the plan was authored", async () => {
    await writePlanWithSnapshot({ hash: "aaaaaaaaaaaa", frIds: ["FR-001", "FR-002", "FR-003"] });
    const model = await loadProjectModel(PROJECT);
    const drift = checkSpecDrift(model);
    expect(drift.some((violation) => violation.rule === "spec-drift-fr-removed" && violation.identifier === "FR-003")).toBe(true);
  });

  test("flags a content change when the FR set is unchanged", async () => {
    await writePlanWithSnapshot({ hash: "aaaaaaaaaaaa", frIds: ["FR-001", "FR-002"] });
    const model = await loadProjectModel(PROJECT);
    const drift = checkSpecDrift(model);
    expect(drift).toHaveLength(1);
    expect(drift[0].rule).toBe("spec-drift-content");
  });

  test("skips plans with no snapshot (no baseline)", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-nosnap.md"),
      buildPlan("nosnap", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    const model = await loadProjectModel(PROJECT);
    expect(checkSpecDrift(model)).toEqual([]);
  });
});

describe("validate-engine aggregate", () => {
  test("runInvariants returns no violations for a clean project", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-good.md"),
      buildPlan("good", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-001"] }]),
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-01-01'\nactiveMilestones: []\n",
      "utf-8",
    );
    expect(await runInvariants(PROJECT)).toEqual([]);
  });

  test("runInvariants aggregates violations across invariants", async () => {
    await writeFile(
      join(projectDir(), "plans", "20260101-bad.md"),
      buildPlan("bad", "fixture-spec.md", [{ task: "P1.1", implements: ["FR-099"] }]),
      "utf-8",
    );
    await writeFile(
      join(projectDir(), "state", "meta.yaml"),
      "version: 2\nlastUpdated: '2026-01-01'\nactiveMilestones: [ghost]\n",
      "utf-8",
    );
    const violations = await runInvariants(PROJECT);
    expect(violations.some((violation) => violation.rule === "implements-fr-resolves")).toBe(true);
    expect(violations.some((violation) => violation.rule === "active-milestone-has-file")).toBe(true);
  });
});
