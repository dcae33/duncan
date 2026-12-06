import { readFileSync } from "node:fs";
import { join } from "node:path";
import { traceDoneWhen } from "../validation/done-criteria";
import { renderSpec } from "../templates/spec";

const specWith = (ids: string[]) =>
  renderSpec({
    name: "feature",
    created: "2026-01-01",
    objective: "Do it.",
    successCriteria: ids.map((id) => ({ id, outcome: `outcome ${id}`, observedBy: "npm test" })),
    actors: [{ name: "Operator", description: "Judges." }],
    requirements: [{ id: "FR-001", name: "It", description: "Does it.", acceptance: "npm test" }],
    constraints: ["None."],
    interfaces: { provides: "a", consumes: "b" },
  });

describe("create-plan traces Done When to the spec", () => {
  it("accepts meets ids the spec declares, alongside entries that meet nothing", () => {
    const doneWhen = [{ outcome: "claim shows it", meets: ["SC-002"] }, { outcome: "npm test passes" }];
    expect(traceDoneWhen(specWith(["SC-001", "SC-002"]), "feature", doneWhen)).toEqual([]);
  });

  it("rejects a meets id the spec does not declare, naming the entry and the spec", () => {
    const errors = traceDoneWhen(specWith(["SC-001"]), "feature", [{ outcome: "x", meets: ["SC-001", "SC-009"] }]);
    expect(errors).toEqual(['doneWhen.0.meets: "SC-009" is not a success criterion of feature']);
  });

  it("rejects a plan meeting none of the criteria of a spec that declares some", () => {
    const errors = traceDoneWhen(specWith(["SC-001", "SC-002"]), "feature", [{ outcome: "npm test passes" }]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^doneWhen: meets none of feature's success criteria; .*SC-001, SC-002/);
  });

  it("imposes nothing under a legacy spec without criteria, except that meets must still resolve", () => {
    const legacy = specWith([]);
    expect(legacy).not.toContain("## Success Criteria");
    expect(traceDoneWhen(legacy, "feature", [{ outcome: "npm test passes" }])).toEqual([]);
    expect(traceDoneWhen(legacy, "feature", [{ outcome: "x", meets: ["SC-001"] }])).toHaveLength(1);
  });
});

describe("the create commands require the fields for new artifacts only", () => {
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
  const handler = (name: string, next: string) => source.slice(source.indexOf(name), source.indexOf(next));

  it("create-spec validates with requiredness on", () => {
    expect(handler("async function cmdCreateSpec", "async function cmdCreatePlan")).toContain(
      "validateSpec(specFields, { requireDoneCriteria: true })",
    );
  });

  it("create-plan validates with requiredness on, traces to the spec, and renders the section", () => {
    const createPlan = handler("async function cmdCreatePlan", "async function runCore");
    expect(createPlan).toContain("{ requireDoneCriteria: true }");
    expect(createPlan).toContain("traceDoneWhen(specContent, normalizedSpecRef, doneWhen)");
    expect(createPlan).toMatch(/renderPlan\(\{[^}]*doneWhen,/);
    // The legacy XML-plan gate still runs before anything else is judged.
    expect(createPlan.indexOf("checkForLegacyPlans(plansDir)")).toBeLessThan(createPlan.indexOf("requireDoneCriteria"));
  });
});
