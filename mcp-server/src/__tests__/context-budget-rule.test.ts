import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUDGET_STEP,
  CONTEXT_BUDGET_WARNING_ENV,
  CONTEXT_SOFT_CAP_ENV,
  DEFAULT_CONTEXT_BUDGET_WARNING,
  DEFAULT_CONTEXT_SOFT_CAP,
  WARNING_LINE_MAX_CHARS,
  decideBudget,
  resolveContextBudgetWarning,
  resolveContextSoftCap,
  stepReached,
  warningLine,
} from "../governor/budget";

const cap = 300_000;

describe("the budget rule", () => {
  it("gives nothing below the cap", () => {
    expect(decideBudget({ context: 120_000, cap, highestWarned: null })).toEqual({ warn: false, step: null });
  });

  it("gives nothing at exactly the cap", () => {
    expect(decideBudget({ context: cap, cap, highestWarned: null })).toEqual({ warn: false, step: null });
  });

  it("warns at the first crossing, naming the cap as the step", () => {
    expect(decideBudget({ context: cap + 1, cap, highestWarned: null })).toEqual({ warn: true, step: cap });
  });

  it("does not warn again within the same step", () => {
    expect(decideBudget({ context: 360_000, cap, highestWarned: cap })).toEqual({ warn: false, step: cap });
    expect(decideBudget({ context: 400_000, cap, highestWarned: cap })).toEqual({ warn: false, step: cap });
  });

  it("warns once at the next 100k step", () => {
    expect(decideBudget({ context: 400_001, cap, highestWarned: cap })).toEqual({ warn: true, step: 400_000 });
    expect(decideBudget({ context: 450_000, cap, highestWarned: 400_000 })).toEqual({ warn: false, step: 400_000 });
  });

  it("after a drop and a climb, warns only past a step not yet warned", () => {
    const warned = 400_000;
    expect(decideBudget({ context: 90_000, cap, highestWarned: warned }).warn).toBe(false);
    expect(decideBudget({ context: 310_000, cap, highestWarned: warned }).warn).toBe(false);
    expect(decideBudget({ context: 420_000, cap, highestWarned: warned }).warn).toBe(false);
    expect(decideBudget({ context: 510_000, cap, highestWarned: warned })).toEqual({ warn: true, step: 500_000 });
  });

  it("skips straight to the highest step a jump crosses", () => {
    expect(stepReached(cap + 2 * BUDGET_STEP + 5, cap)).toBe(500_000);
    expect(decideBudget({ context: 650_000, cap, highestWarned: null })).toEqual({ warn: true, step: 600_000 });
  });

  it("follows a configured cap", () => {
    expect(stepReached(50_000, 40_000)).toBe(40_000);
    expect(stepReached(140_001, 40_000)).toBe(140_000);
  });
});

describe("the warning line", () => {
  const longMilestone = "governor-output-budgets-and-compact-cli-output";

  it("is one line within its length budget, with and without a milestone", () => {
    const lines = [
      warningLine({ context: 312_400, cap }),
      warningLine({ context: 1_312_400, cap: 1_000_000 }),
      warningLine({ context: 312_400, cap, milestone: "governor-budget-sensor" }),
      warningLine({ context: 1_312_400, cap: 1_000_000, milestone: longMilestone }),
    ];
    expect(WARNING_LINE_MAX_CHARS).toBeLessThanOrEqual(260);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(WARNING_LINE_MAX_CHARS);
      expect(line).not.toContain("\n");
    }
  });

  it("gives the size, the cap and the checkpoint handoff instruction for a milestone", () => {
    const line = warningLine({ context: 312_400, cap, milestone: "governor-budget-sensor" });
    expect(line).toContain("312k");
    expect(line).toContain("300k");
    expect(line).toContain("working-notes");
    expect(line).toContain("checkpoint with handoff true for governor-budget-sensor");
    expect(line).toContain("resumePrompt");
    expect(line).toMatch(/stop\.$/);
  });

  it("without a milestone, also says to stop at a natural point and suggest a fresh session", () => {
    const line = warningLine({ context: 312_400, cap });
    expect(line).toContain("312k");
    expect(line).toContain("checkpoint with handoff true");
    expect(line).toContain("stop at a natural point and suggest a fresh session");
  });
});

describe("the soft-cap setting", () => {
  it("defaults to 300k", () => {
    expect(DEFAULT_CONTEXT_SOFT_CAP).toBe(300_000);
    expect(resolveContextSoftCap(undefined, undefined)).toBe(300_000);
  });

  it("reads the file value", () => {
    expect(resolveContextSoftCap(450_000, undefined)).toBe(450_000);
  });

  it("lets the environment override the file", () => {
    expect(resolveContextSoftCap(450_000, "40000")).toBe(40_000);
    expect(resolveContextSoftCap(undefined, " 40000 ")).toBe(40_000);
  });

  it("falls back past unusable values to the default", () => {
    for (const unusable of ["", "abc", "-5", "0", "12.5", "1e999"]) {
      expect(resolveContextSoftCap(undefined, unusable)).toBe(DEFAULT_CONTEXT_SOFT_CAP);
    }
    for (const unusable of [null, "lots", -1, 0, 2.5, true, {}]) {
      expect(resolveContextSoftCap(unusable, undefined)).toBe(DEFAULT_CONTEXT_SOFT_CAP);
    }
  });

  it("falls back from an unusable environment value to a usable file value", () => {
    expect(resolveContextSoftCap(450_000, "abc")).toBe(450_000);
  });

  it("is read by the configuration from the file's contextSoftCap and the environment", () => {
    // config.ts cannot load under ts-jest (import.meta), so its wiring is asserted on its source.
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(CONTEXT_SOFT_CAP_ENV).toBe("AI_CONTEXT_SOFT_CAP");
    expect(source).toMatch(/resolveContextSoftCap\(\s*overrides\.contextSoftCap,\s*process\.env\[CONTEXT_SOFT_CAP_ENV\],?\s*\)/);
  });
});

describe("the warning setting", () => {
  it("is off by default", () => {
    expect(DEFAULT_CONTEXT_BUDGET_WARNING).toBe("off");
    expect(resolveContextBudgetWarning(undefined, undefined)).toBe("off");
  });

  it("reads the file value, a boolean as on or off", () => {
    expect(resolveContextBudgetWarning("subagents", undefined)).toBe("subagents");
    expect(resolveContextBudgetWarning("on", undefined)).toBe("on");
    expect(resolveContextBudgetWarning(true, undefined)).toBe("on");
    expect(resolveContextBudgetWarning(false, undefined)).toBe("off");
  });

  it("lets the environment override the file, ignoring case and spaces", () => {
    expect(resolveContextBudgetWarning("off", " ON ")).toBe("on");
    expect(resolveContextBudgetWarning("on", "subagents")).toBe("subagents");
  });

  it("skips unusable values at either layer", () => {
    expect(resolveContextBudgetWarning("subagents", "loud")).toBe("subagents");
    for (const unusable of [null, "yes", 1, {}, ""]) {
      expect(resolveContextBudgetWarning(unusable, undefined)).toBe("off");
    }
  });

  it("is read by the configuration from the file's contextBudgetWarning and the environment", () => {
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(CONTEXT_BUDGET_WARNING_ENV).toBe("AI_CONTEXT_BUDGET_WARNING");
    expect(source).toMatch(
      /resolveContextBudgetWarning\(\s*overrides\.contextBudgetWarning,\s*process\.env\[CONTEXT_BUDGET_WARNING_ENV\],?\s*\)/,
    );
  });
});
