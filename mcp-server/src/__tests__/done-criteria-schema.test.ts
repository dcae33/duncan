import { validateSpec, validatePlan } from "../validation/schemas";

const spec = (overrides: Record<string, unknown> = {}) => ({
  objective: "Give specs a done-criterion.",
  actors: [{ name: "Operator", description: "Judges the work." }],
  requirements: [{ id: "FR-001", name: "Fields", description: "Add them.", acceptance: "They validate." }],
  constraints: ["Legacy parses unchanged."],
  interfaces: { provides: "fields", consumes: "schemas" },
  ...overrides,
});

const criterion = (id: string) => ({
  id,
  outcome: "A new spec shows a Success Criteria section.",
  observedBy: "node mcp-server/dist/cli.js create-spec on a fixture",
});

const plan = (overrides: Record<string, unknown> = {}) => ({
  phases: [
    {
      name: "Phase 1",
      tasks: [
        {
          task: "P1.1",
          name: "Fields",
          files: ["schemas.ts"],
          owner: "backend",
          parallel: false,
          blockedBy: [],
          implements: ["FR-001"],
          action: "Add the fields.",
          verify: "npm test",
          done: "They validate.",
        },
      ],
    },
  ],
  ...overrides,
});

const create = { requireDoneCriteria: true };

describe("spec successCriteria", () => {
  it("accepts sequential SC entries with outcome and observedBy", () => {
    const result = validateSpec(spec({ successCriteria: [criterion("SC-001"), criterion("SC-002")] }), create);
    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("names the field when a new spec omits it", () => {
    const result = validateSpec(spec(), create);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/^successCriteria: required/);
  });

  it("rejects non-sequential SC ids, naming the index and the expected id", () => {
    const result = validateSpec(spec({ successCriteria: [criterion("SC-001"), criterion("SC-003")] }), create);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'successCriteria at index 1 has id "SC-003", expected "SC-002" (SC IDs must be sequential)',
    );
  });

  it("rejects a malformed id, an empty list and a missing observedBy with field paths", () => {
    expect(validateSpec(spec({ successCriteria: [criterion("SC-1")] }), create).errors.join(" ")).toMatch(
      /successCriteria\.0\.id: .*SC-XXX/,
    );
    expect(validateSpec(spec({ successCriteria: [] }), create).errors.join(" ")).toMatch(/successCriteria/);
    const { observedBy: _dropped, ...partial } = criterion("SC-001");
    expect(validateSpec(spec({ successCriteria: [partial] }), create).errors.join(" ")).toMatch(
      /successCriteria\.0\.observedBy/,
    );
  });

  it("leaves a spec without the field valid when requiredness is not asked for (existing specs)", () => {
    expect(validateSpec(spec())).toEqual({ valid: true, errors: [] });
  });
});

describe("plan doneWhen", () => {
  it("accepts entries with and without meets", () => {
    const doneWhen = [
      { outcome: "create-plan rejects a plan without Done When", meets: ["SC-001"], command: "npm test -- create" },
      { outcome: "npm test passes in both repos", command: "npm test" },
      { outcome: "the guide reads plainly", look: { open: "docs/guide.md", see: "each step in one sentence" } },
    ];
    expect(validatePlan(plan({ doneWhen }), create)).toEqual({ valid: true, errors: [] });
  });

  it("names the field when a new plan omits it", () => {
    const result = validatePlan(plan(), create);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/^doneWhen: required/);
  });

  it("rejects malformed meets ids, empty outcomes and an empty list with field paths", () => {
    expect(validatePlan(plan({ doneWhen: [{ outcome: "x", meets: ["FR-001"], command: "npm test" }] }), create).errors.join(" ")).toMatch(
      /doneWhen\.0\.meets\.0: meets entries must match SC-XXX/,
    );
    expect(validatePlan(plan({ doneWhen: [{ outcome: "" }] }), create).errors.join(" ")).toMatch(/doneWhen\.0\.outcome/);
    expect(validatePlan(plan({ doneWhen: [] }), create).errors.join(" ")).toMatch(/doneWhen/);
  });

  it("leaves a plan without the field valid when requiredness is not asked for (legacy plans)", () => {
    expect(validatePlan(plan())).toEqual({ valid: true, errors: [] });
    expect(validatePlan(plan({ doneWhen: [{ outcome: "npm test passes" }] }))).toEqual({ valid: true, errors: [] });
  });

  it("holds a new plan back on an entry that names neither a command nor a look, and on a look half named", () => {
    expect(validatePlan(plan({ doneWhen: [{ outcome: "npm test passes" }] }), create).errors).toEqual([
      "doneWhen.0: say how it is seen, a command or a look by the person (look: open and see)",
    ]);
    expect(validatePlan(plan({ doneWhen: [{ outcome: "x", look: { open: "docs/a.md", see: "" } }] }), create).errors.join(" ")).toMatch(/doneWhen\.0\.look\.see/);
  });
});
