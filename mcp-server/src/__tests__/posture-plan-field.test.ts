import { validatePlan, POSTURE_LEVELS } from "../validation/schemas";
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
    overview: "A plan used to exercise the posture field.",
    specRef: "specs/demo.md",
    dependencies: [],
    phases: [{ name: "Build", number: 1, tasks: [makeTask()] }],
    ...overrides,
  };
}

describe("posture in the plan schema", () => {
  it("accepts a plan-level posture", () => {
    const result = validatePlan({
      phases: [{ name: "Build", tasks: [makeTask()] }],
      posture: "driver",
    });
    expect(result.valid).toBe(true);
  });

  it("accepts a per-task posture", () => {
    for (const level of POSTURE_LEVELS) {
      const result = validatePlan({
        phases: [{ name: "Build", tasks: [makeTask({ posture: level })] }],
      });
      expect(result.valid).toBe(true);
    }
  });

  it("keeps a plan without any posture field valid, unchanged", () => {
    const result = validatePlan({ phases: [{ name: "Build", tasks: [makeTask()] }] });
    expect(result.valid).toBe(true);
  });

  it("rejects an unknown plan-level value with a field-level error naming the allowed set", () => {
    const result = validatePlan({
      phases: [{ name: "Build", tasks: [makeTask()] }],
      posture: "turbo",
    });
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("posture");
    for (const level of POSTURE_LEVELS) {
      expect(result.errors.join("\n")).toContain(level);
    }
  });

  it("rejects an unknown task-level value with the task field path", () => {
    const result = validatePlan({
      phases: [{ name: "Build", tasks: [{ ...makeTask(), posture: "turbo" }] }],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("phases.0.tasks.0.posture");
  });
});

describe("posture in the plan template", () => {
  it("renders the plan-level posture line where set", () => {
    const markdown = renderPlan(makePlanData({ posture: "review" }));
    expect(markdown).toContain("**Posture**: review");
  });

  it("renders the task posture field where set", () => {
    const markdown = renderPlan(
      makePlanData({
        phases: [{ name: "Build", number: 1, tasks: [makeTask({ posture: "driver" })] }],
      }),
    );
    expect(markdown).toContain("  posture: driver");
  });

  it("renders no posture line at all when the field is absent", () => {
    const markdown = renderPlan(makePlanData());
    expect(markdown).not.toContain("**Posture**");
    expect(markdown).not.toContain("\n  posture:");
  });
});
