import { join } from "node:path";

// The classifier is pure, but it reuses milestoneNameFromPlan, whose module
// graph reaches config.ts. Mock config BEFORE importing, as the other suites do.
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: "/nonexistent",
      domain: "it",
      projectsDir: join("/nonexistent", "domains", "it", "projects"),
      codebasesDir: join("/nonexistent", "codebases"),
    };
  },
}));

import { classifyPlanArchival } from "../validation/archived-plans";
import type { ProjectModel, LedgerRef } from "../validation/invariants";

/**
 * The classifier is pure, so these build the model directly rather than laying
 * out a fixture project on disk. Only the fields closure depends on carry
 * meaningful values.
 */
function model(overrides: {
  planFiles: string[];
  ledgerEntries?: LedgerRef[];
  milestones?: Array<{ name: string; plan: string | null }>;
  activeMilestones?: string[];
  ledgeredMilestones?: string[];
}): ProjectModel {
  return {
    project: "fixture",
    specs: [],
    plans: overrides.planFiles.map((file) => ({
      file,
      specRef: "spec.md",
      tasks: [],
      specSnapshot: null,
    })),
    activeMilestones: overrides.activeMilestones ?? [],
    milestones: (overrides.milestones ?? []).map((milestone) => ({
      file: `${milestone.name}.yaml`,
      name: milestone.name,
      plan: milestone.plan,
      taskIds: [],
      supersededTaskIds: [],
      allTasksDone: false,
      allTasksTerminal: false,
    })),
    ledgeredMilestones: new Set(overrides.ledgeredMilestones ?? []),
    ledgerEntries: overrides.ledgerEntries ?? [],
    loadErrors: [],
  };
}

const done = (name: string, plan: string | null): LedgerRef => ({ name, status: "done", plan });

describe("archived-plan classification", () => {
  test("a done ledger entry with an explicit plan pointer archives that plan", () => {
    const result = classifyPlanArchival(
      model({ planFiles: ["20260101-alpha.md"], ledgerEntries: [done("alpha", "20260101-alpha.md")] }),
    );
    expect(result.get("20260101-alpha.md")).toBe(true);
  });

  test("a legacy done entry with no plan pointer is matched by name derivation", () => {
    // The plan filename minus its date prefix is the milestone name — the same
    // derivation sync-history uses to reconcile pre-field ledgers.
    const result = classifyPlanArchival(
      model({ planFiles: ["20260312-unified-logging.md"], ledgerEntries: [done("unified-logging", null)] }),
    );
    expect(result.get("20260312-unified-logging.md")).toBe(true);
  });

  test("a plans/-prefixed pointer resolves to the same plan as a bare one", () => {
    const result = classifyPlanArchival(
      model({ planFiles: ["20260103-beta.md"], ledgerEntries: [done("beta", "plans/20260103-beta.md")] }),
    );
    expect(result.get("20260103-beta.md")).toBe(true);
  });

  test("a ledger entry that is not done leaves its plan live", () => {
    // blog's bitstring-status-list-checker: in the ledger, never started.
    const result = classifyPlanArchival(
      model({
        planFiles: ["bitstring-status-checker.md"],
        ledgerEntries: [
          { name: "bitstring-status-checker", status: "incomplete", plan: "bitstring-status-checker.md" },
        ],
      }),
    );
    expect(result.get("bitstring-status-checker.md")).toBe(false);
  });

  test("milestone state files that are all ledgered and inactive archive the plan", () => {
    const result = classifyPlanArchival(
      model({
        planFiles: ["20260201-gamma.md"],
        milestones: [{ name: "gamma", plan: "20260201-gamma.md" }],
        ledgeredMilestones: ["gamma"],
      }),
    );
    expect(result.get("20260201-gamma.md")).toBe(true);
  });

  test("one still-active referencing milestone keeps the plan live", () => {
    const result = classifyPlanArchival(
      model({
        planFiles: ["20260201-delta.md"],
        milestones: [
          { name: "delta-one", plan: "20260201-delta.md" },
          { name: "delta-two", plan: "20260201-delta.md" },
        ],
        ledgeredMilestones: ["delta-one", "delta-two"],
        activeMilestones: ["delta-two"],
      }),
    );
    expect(result.get("20260201-delta.md")).toBe(false);
  });

  test("a plan referenced by two milestones where only one is ledgered stays live", () => {
    const result = classifyPlanArchival(
      model({
        planFiles: ["20260201-epsilon.md"],
        milestones: [
          { name: "eps-one", plan: "20260201-epsilon.md" },
          { name: "eps-two", plan: "20260201-epsilon.md" },
        ],
        ledgeredMilestones: ["eps-one"],
      }),
    );
    expect(result.get("20260201-epsilon.md")).toBe(false);
  });

  test("a reopened milestone returns its plan to live even though the ledger says done", () => {
    // Ledger closure and an active listing disagree; active wins.
    const result = classifyPlanArchival(
      model({
        planFiles: ["20260301-zeta.md"],
        ledgerEntries: [done("zeta", "20260301-zeta.md")],
        milestones: [{ name: "zeta", plan: "20260301-zeta.md" }],
        ledgeredMilestones: ["zeta"],
        activeMilestones: ["zeta"],
      }),
    );
    expect(result.get("20260301-zeta.md")).toBe(false);
  });

  test("a plan nothing references is live, not archived", () => {
    const result = classifyPlanArchival(model({ planFiles: ["20260401-orphan.md"] }));
    expect(result.get("20260401-orphan.md")).toBe(false);
  });

  test("every plan in the model is classified, so absent means not-a-plan", () => {
    const result = classifyPlanArchival(
      model({
        planFiles: ["20260101-alpha.md", "20260401-orphan.md"],
        ledgerEntries: [done("alpha", "20260101-alpha.md")],
      }),
    );
    expect([...result.keys()].sort()).toEqual(["20260101-alpha.md", "20260401-orphan.md"]);
    expect(result.get("nonexistent.md")).toBeUndefined();
  });

  test("a done entry naming a plan the project does not have affects nothing", () => {
    const result = classifyPlanArchival(
      model({ planFiles: ["20260101-alpha.md"], ledgerEntries: [done("ghost", "20260101-ghost.md")] }),
    );
    expect(result.get("20260101-alpha.md")).toBe(false);
  });
});
