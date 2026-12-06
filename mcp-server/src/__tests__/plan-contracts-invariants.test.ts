import { validatePlan } from "../validation/schemas";
import { assessInvariants } from "../validation/verify-quality";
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
    overview: "A plan used to exercise contracts and invariants.",
    specRef: "specs/demo.md",
    dependencies: [],
    phases: [{ name: "Build", number: 1, tasks: [makeTask()] }],
    ...overrides,
  };
}

const CONTRACTS = {
  structures: [{ name: "PostureMetrics", description: "Derived figures with basis counts" }],
  interfaces: [{ name: "derivePostureMetrics", description: "explicit store path in, metrics out" }],
};

describe("contracts and invariants in the plan schema", () => {
  const phases = [{ name: "Build", tasks: [makeTask()] }];

  it("accepts a plan declaring contracts and invariants", () => {
    const result = validatePlan({
      phases,
      contracts: CONTRACTS,
      invariants: ["npx jest --silent", "npx tsc --noEmit"],
    });
    expect(result.valid).toBe(true);
  });

  it("accepts contracts with either key alone, and with empty lists", () => {
    expect(validatePlan({ phases, contracts: { structures: CONTRACTS.structures } }).valid).toBe(true);
    expect(validatePlan({ phases, contracts: { interfaces: CONTRACTS.interfaces } }).valid).toBe(true);
    expect(validatePlan({ phases, contracts: {} }).valid).toBe(true);
    expect(validatePlan({ phases, contracts: { structures: [], interfaces: [] } }).valid).toBe(true);
  });

  it("keeps a plan without either field valid, unchanged", () => {
    expect(validatePlan({ phases }).valid).toBe(true);
  });

  it("rejects a malformed contract entry with the field path", () => {
    const result = validatePlan({
      phases,
      contracts: { structures: [{ name: "MissingDescription" }] },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("contracts.structures.0.description");
  });

  it("rejects a non-list contracts shape with a field-level error", () => {
    const result = validatePlan({ phases, contracts: { structures: "PostureMetrics" } });
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("contracts.structures");
  });

  it("rejects empty-string and non-string invariants", () => {
    expect(validatePlan({ phases, invariants: [""] }).valid).toBe(false);
    const result = validatePlan({ phases, invariants: [42] });
    expect(result.valid).toBe(false);
    expect(result.errors.join("\n")).toContain("invariants.0");
  });
});

describe("the invariants runnable gate", () => {
  it("passes runnable commands through with no failures", () => {
    expect(assessInvariants(["npx jest --silent", "cd mcp-server && npx tsc --noEmit"])).toEqual([]);
  });

  it("rejects a prose invariant naming the entry", () => {
    const failures = assessInvariants(["npx jest --silent", "make sure nothing broke"]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('invariants[1] "make sure nothing broke"');
  });
});

describe("contracts and invariants in the plan template", () => {
  it("renders declared contracts as a YAML block before the phases", () => {
    const markdown = renderPlan(makePlanData({ contracts: CONTRACTS }));
    expect(markdown).toContain("## Contracts");
    expect(markdown).toContain("structures:\n  - name: PostureMetrics\n    description: Derived figures with basis counts");
    expect(markdown).toContain("interfaces:\n  - name: derivePostureMetrics");
    expect(markdown.indexOf("## Contracts")).toBeLessThan(markdown.indexOf("## Phase 1"));
  });

  it("renders declared invariants as a list before the phases", () => {
    const markdown = renderPlan(makePlanData({ invariants: ["npx jest --silent"] }));
    expect(markdown).toContain("## Invariants\n\n- npx jest --silent");
    expect(markdown.indexOf("## Invariants")).toBeLessThan(markdown.indexOf("## Phase 1"));
  });

  it("renders neither section when the fields are absent, byte-identical to today", () => {
    const markdown = renderPlan(makePlanData());
    expect(markdown).not.toContain("## Contracts");
    expect(markdown).not.toContain("## Invariants");
  });

  it("renders neither section for explicitly empty declarations", () => {
    const withEmpties = renderPlan(
      makePlanData({ contracts: { structures: [], interfaces: [] }, invariants: [] }),
    );
    expect(withEmpties).toBe(renderPlan(makePlanData()));
  });
});
