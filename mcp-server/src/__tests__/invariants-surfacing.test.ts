// The parsers are pure, but the module graph reaches config.ts (import.meta),
// so config is mocked like every test importing from tools/.
jest.mock("../config.js", () => ({ config: { rootDir: "/tmp", domain: "it", projectsDir: "/tmp", codebasesDir: "/tmp" } }));

import {
  parsePlanInvariants,
  parsePlanPosture,
  planDeclaresContracts,
  INVARIANTS_REMINDER,
} from "../tools/get-next-tasks";
import { renderPlan, type PlanData, type TaskData } from "../templates/plan";

function makeTask(overrides: Partial<TaskData> = {}): TaskData {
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
    ...overrides,
  };
}

function makePlanData(overrides: Partial<PlanData> = {}): PlanData {
  return {
    name: "demo-plan",
    overview: "A plan used to exercise invariants surfacing.",
    specRef: "specs/demo.md",
    dependencies: [],
    phases: [{ name: "Build", number: 1, tasks: [makeTask()] }],
    ...overrides,
  };
}

describe("parsePlanInvariants", () => {
  it("round-trips invariants rendered by the plan template", () => {
    const commands = ["npx jest --silent", "cd mcp-server && npx tsc --noEmit"];
    const markdown = renderPlan(makePlanData({ invariants: commands }));
    expect(parsePlanInvariants(markdown)).toEqual(commands);
  });

  it("returns an empty list for a plan without the section", () => {
    expect(parsePlanInvariants(renderPlan(makePlanData()))).toEqual([]);
  });

  it("stops at the next heading or separator", () => {
    const content = [
      "## Invariants",
      "",
      "- npx jest --silent",
      "",
      "---",
      "",
      "- not an invariant (after the separator)",
    ].join("\n");
    expect(parsePlanInvariants(content)).toEqual(["npx jest --silent"]);
  });
});

describe("the surfaced checklist contract", () => {
  it("states both protocol points in the one-line reminder", () => {
    expect(INVARIANTS_REMINDER).toContain("claim");
    expect(INVARIANTS_REMINDER).toContain("complete");
  });
});

describe("parsePlanPosture", () => {
  it("reads the plan-level posture line", () => {
    expect(parsePlanPosture(renderPlan(makePlanData({ posture: "driver" })))).toBe("driver");
  });

  it("returns null when no posture is declared", () => {
    expect(parsePlanPosture(renderPlan(makePlanData()))).toBeNull();
  });
});

describe("planDeclaresContracts", () => {
  it("detects a rendered contracts section", () => {
    const markdown = renderPlan(
      makePlanData({
        contracts: { structures: [{ name: "Thing", description: "the shape" }] },
      }),
    );
    expect(planDeclaresContracts(markdown)).toBe(true);
  });

  it("is false when contracts are absent or empty (empty never renders)", () => {
    expect(planDeclaresContracts(renderPlan(makePlanData()))).toBe(false);
    expect(
      planDeclaresContracts(
        renderPlan(makePlanData({ contracts: { structures: [], interfaces: [] } })),
      ),
    ).toBe(false);
  });
});
