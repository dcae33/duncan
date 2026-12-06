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

import { renderPlan, type PlanData, type TaskData } from "../templates/plan";
import { reviewPlan } from "../validation/plan-review";

const PROJECT = "fixture-proj";

function plansDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT, "plans");
}

function makeTask(): TaskData {
  return {
    task: "P1.1",
    name: "Do the thing",
    files: ["src/thing.ts"],
    owner: "lead",
    parallel: false,
    blockedBy: [],
    implements: ["FR-001"],
    action: "Build the thing as specified.",
    verify: "npm test",
    done: "The thing works",
  };
}

function makePlanData(overrides: Partial<PlanData> = {}): PlanData {
  return {
    name: "demo-plan",
    overview: "A plan used to exercise the contracts-first advisory.",
    specRef: "specs/demo.md",
    dependencies: [],
    phases: [{ name: "Build", number: 1, tasks: [makeTask()] }],
    ...overrides,
  };
}

async function writePlan(fileName: string, data: PlanData): Promise<void> {
  await writeFile(join(plansDir(), fileName), renderPlan(data), "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "plan-review-contracts-"));
  await mkdir(plansDir(), { recursive: true });
});

afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("the contracts-first advisory", () => {
  it("fires for a driver-posture plan without contracts, without blocking", async () => {
    await writePlan("driver-no-contracts.md", makePlanData({ posture: "driver" }));
    const result = await reviewPlan(PROJECT, "driver-no-contracts.md");

    expect(result.advisories).toHaveLength(1);
    expect(result.advisories[0].rule).toBe("contracts-first");
    expect(result.advisories[0].message).toContain("driver");
    // Advisory only: no blocking finding, the plan stays ready.
    expect(result.findings).toHaveLength(0);
    expect(result.ready).toBe(true);
  });

  it("stays silent for non-driver postures and for no posture at all", async () => {
    await writePlan("review-posture.md", makePlanData({ posture: "review" }));
    await writePlan("no-posture.md", makePlanData());

    expect((await reviewPlan(PROJECT, "review-posture.md")).advisories).toHaveLength(0);
    expect((await reviewPlan(PROJECT, "no-posture.md")).advisories).toHaveLength(0);
  });

  it("stays silent for a driver plan that declares contracts", async () => {
    await writePlan(
      "driver-with-contracts.md",
      makePlanData({
        posture: "driver",
        contracts: { structures: [{ name: "Thing", description: "the shape" }] },
      }),
    );
    const result = await reviewPlan(PROJECT, "driver-with-contracts.md");
    expect(result.advisories).toHaveLength(0);
    expect(result.ready).toBe(true);
  });
});
