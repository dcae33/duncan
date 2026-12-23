jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { resolveDesignSystemOverride, resolveTextWork, resolveUiWork } from "../tasks/plan-fields";
import { renderPlan, type PlanData } from "../templates/plan";
import { parsePlanPosture, parsePlanPostureReason } from "../tools/get-next-tasks";
import { parsePlanUiWork } from "../validation/plan-review";
import { POSTURE_LEVELS, validatePlan } from "../validation/schemas";

/** The reason for a plan's posture: taken on the plan's form, written on a line of its own, read back. */

const task = {
  task: "P1.1",
  name: "Take a delivery in",
  files: ["src/deliveries/take.ts"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Take a delivery in.",
  verify: "npm test",
  done: "A delivery is taken in.",
};

const plan = (overrides: Partial<PlanData> = {}): PlanData => ({
  name: "deliveries",
  overview: "Take each delivery in.",
  specRef: "specs/deliveries.md",
  dependencies: [],
  uiWork: "none",
  textWork: "none",
  phases: [{ name: "Build", number: 1, tasks: [task] }],
  ...overrides,
});

const form = (overrides: Record<string, unknown> = {}) => ({ phases: [{ name: "Build", tasks: [task] }], ...overrides });

/** The plan as the template wrote it before the field, with the Posture line given or not. */
const planOfToday = (postureLine: string): string =>
  `# deliveries\n\n**Status**: planned\n${postureLine}**UI work**: none\n**Text work**: none\n\n## Overview\nTake each delivery in.\n\n## Spec\nspecs/deliveries.md\n\n## Dependencies\n- (none)\n\n---\n\n## Phase 1: Build\n\n- task: P1.1\n  name: Take a delivery in\n  files: [src/deliveries/take.ts]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Take a delivery in.\n  verify: npm test\n  done: A delivery is taken in.\n\n---\n\n## Summary\n\n| Phase | Tasks | Outcome |\n|-------|-------|---------|\n| 1 | 1 | Build |\n\n**Total Tasks**: 1\n`;

const REASON = "Standard, though the work adds a field to the plan's form; the spec settles its shape and its test.";

/** The two reasons written into the overviews of two plans, before the field was there. */
const QUOTED_REASONS = [
  "the spec settles every new field, input and refusal by name and by test, so no shape is left for the operator to decide before the code, and nothing here touches a database, a secret or a release.",
  "Standard, though the work touches the shape of the session's record and a contract a component will use (FR-011), which is where the rules suggest driver. Driver puts each such decision to the operator before the code is written, and tonight nobody answers: the builder would stop at its first card. The spec already holds each of those decisions in writing, for him to overturn, and this plan fixes the shapes in its Contracts section before the first task.",
];

describe("the Posture reason line", () => {
  it("stands straight under the Posture line, before the lines on UI work and text work", () => {
    expect(validatePlan(form({ posture: "standard", postureReason: REASON }))).toEqual({ valid: true, errors: [] });
    const written = renderPlan(plan({ posture: "standard", postureReason: REASON }));
    expect(written).toContain(`\n**Status**: planned\n**Posture**: standard\n**Posture reason**: ${REASON}\n**UI work**: none\n**Text work**: none\n\n`);
  });

  it("is read back word for word, and a plan without it has no reason", () => {
    expect(parsePlanPostureReason(renderPlan(plan({ posture: "standard", postureReason: REASON })))).toBe(REASON);
    expect(parsePlanPostureReason(renderPlan(plan({ posture: "standard" })))).toBeNull();
    expect(parsePlanPostureReason(renderPlan(plan()))).toBeNull();
  });

  it("is not written for a plan with neither field, nor for one with a posture alone: each is the plan of today, byte for byte", () => {
    expect(renderPlan(plan())).toBe(planOfToday(""));
    for (const level of POSTURE_LEVELS) expect(renderPlan(plan({ posture: level }))).toBe(planOfToday(`**Posture**: ${level}\n`));
    expect(validatePlan(form({ posture: "review" }))).toEqual({ valid: true, errors: [] });
  });

  it("is refused when it holds more than one line, only blanks, or more than 600 characters, naming the field", () => {
    for (const reason of ["The first line.\nThe second line.", "The first line.\r\nThe second line.", "   \t ", "x".repeat(601)]) {
      const result = validatePlan(form({ posture: "standard", postureReason: reason }));
      expect(result.valid).toBe(false);
      expect(result.errors).toEqual([expect.stringMatching(/^postureReason: postureReason /)]);
    }
    expect(validatePlan(form({ posture: "standard", postureReason: "x".repeat(600) })).valid).toBe(true);
  });

  it("is refused with no posture, in words that say to name the level", () => {
    const result = validatePlan(form({ postureReason: REASON }));
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([expect.stringContaining("postureReason")]);
    expect(result.errors[0]).toContain("name the level in posture");
  });

  it("takes whole each of the two reasons written into plans before the field", () => {
    for (const reason of QUOTED_REASONS) {
      expect(validatePlan(form({ posture: "standard", postureReason: reason })).valid).toBe(true);
      expect(parsePlanPostureReason(renderPlan(plan({ posture: "standard", postureReason: reason })))).toBe(reason);
    }
    expect(QUOTED_REASONS[1]).toHaveLength(458);
  });

  it("changes nothing that the other readers of a plan's top lines give", () => {
    const declared = { posture: "driver", uiWork: "mixed", textWork: "text", designSystem: "harbour" };
    const without = renderPlan(plan(declared));
    const withReason = renderPlan(plan({ ...declared, postureReason: REASON }));
    expect(withReason).not.toBe(without);
    for (const content of [without, withReason]) {
      expect(parsePlanPosture(content)).toBe("driver");
      expect(parsePlanUiWork(content)).toBe("mixed");
      expect(resolveUiWork(content, "P1.1")).toBe("mixed");
      expect(resolveTextWork(content, "P1.1")).toBe("text");
      expect(resolveDesignSystemOverride(content, "P1.1")).toBe("harbour");
      expect(content.split("\n")[2]).toBe("**Status**: planned");
    }
  });
});
