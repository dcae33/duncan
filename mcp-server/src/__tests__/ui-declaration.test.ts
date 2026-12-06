import { validatePlan, UI_WORK_LEVELS } from "../validation/schemas";
import { renderPlan } from "../templates/plan";

const task = (overrides: Record<string, unknown> = {}) => ({
  task: "P1.1",
  name: "Build the card",
  files: ["card.css"],
  owner: "frontend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Describe the work.",
  verify: "npm test",
  done: "It works.",
  ...overrides,
});

const plan = (overrides: Record<string, unknown> = {}) => ({
  phases: [{ name: "Phase 1", tasks: [task()] }],
  ...overrides,
});

describe("UI-work declaration on plans", () => {
  it("accepts a plan-level declaration", () => {
    expect(validatePlan(plan({ uiWork: "ui" })).valid).toBe(true);
  });

  it("accepts every declared level", () => {
    for (const level of UI_WORK_LEVELS) {
      expect(validatePlan(plan({ uiWork: level })).valid).toBe(true);
    }
  });

  it("offers a mixed level, because most real plans are", () => {
    expect(UI_WORK_LEVELS).toContain("mixed");
  });

  it("offers an explore level for UI work that departs from the project's conventions", () => {
    expect(UI_WORK_LEVELS).toContain("explore");
    expect(validatePlan(plan({ uiWork: "explore" })).valid).toBe(true);
  });

  it("accepts explore as a per-task override, since a plan is a mixed unit of work", () => {
    const result = validatePlan(
      plan({ phases: [{ name: "Phase 1", tasks: [task({ uiWork: "explore" })] }] }),
    );
    expect(result.valid).toBe(true);
  });

  it("keeps explore distinct from none, so it never reads as an opt-out", () => {
    expect(UI_WORK_LEVELS).toContain("none");
    expect(UI_WORK_LEVELS.indexOf("explore")).not.toBe(UI_WORK_LEVELS.indexOf("none"));
  });

  it("names every level in the error a bad value produces, so the values need not be remembered", () => {
    const result = validatePlan(plan({ uiWork: "freestyle" }));
    expect(result.valid).toBe(false);
    for (const level of UI_WORK_LEVELS) {
      expect(JSON.stringify(result)).toContain(level);
    }
  });

  it("accepts a per-task override", () => {
    const result = validatePlan(
      plan({ phases: [{ name: "Phase 1", tasks: [task({ uiWork: "ui" })] }] }),
    );
    expect(result.valid).toBe(true);
  });

  it("rejects an invalid plan-level value, naming the field", () => {
    const result = validatePlan(plan({ uiWork: "yes" }));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/uiWork/);
  });

  it("rejects an invalid task-level value, naming the field", () => {
    const result = validatePlan(
      plan({ phases: [{ name: "Phase 1", tasks: [task({ uiWork: "maybe" })] }] }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/uiWork/);
  });

  it("leaves a plan that declares nothing valid", () => {
    expect(validatePlan(plan()).valid).toBe(true);
  });
});

describe("rendering", () => {
  const base = {
    name: "demo",
    overview: "An overview.",
    specRef: "specs/demo.md",
    dependencies: [],
    phases: [{ name: "Phase 1", tasks: [task()] }],
  };

  it("renders the plan-level declaration beside the posture line", () => {
    const rendered = renderPlan({ ...base, posture: "standard", uiWork: "ui" } as never);
    expect(rendered).toContain("**Posture**: standard");
    expect(rendered).toContain("**UI work**: ui");
  });

  it("renders a task-level override in the task block", () => {
    const rendered = renderPlan({
      ...base,
      phases: [{ name: "Phase 1", tasks: [task({ uiWork: "none" })] }],
    } as never);
    expect(rendered).toContain("  uiWork: none");
  });

  it("renders a plan without the declaration exactly as before", () => {
    const withField = renderPlan({ ...base, uiWork: undefined } as never);
    const withoutField = renderPlan(base as never);
    expect(withField).toBe(withoutField);
    expect(withField).not.toContain("UI work");
  });
});
