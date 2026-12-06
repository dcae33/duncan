import { renderSpec, extractScIds, type SpecData } from "../templates/spec";
import { renderPlan, parseDoneWhen, type PlanData } from "../templates/plan";
import { extractFrIds } from "../validation/invariants";
import { contentHash } from "../utils/hash";

// invariants -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

const legacySpec: SpecData = {
  name: "legacy",
  created: "2026-01-01",
  objective: "Do the thing.",
  actors: [{ name: "Operator", description: "Runs it." }],
  requirements: [{ id: "FR-001", name: "Thing", description: "It does the thing.", acceptance: "npm test" }],
  constraints: ["None."],
  interfaces: { provides: "a", consumes: "b" },
};

// The exact output the spec template produced before success criteria existed.
const LEGACY_SPEC_MD = [
  "# legacy",
  "",
  "**Status**: draft",
  "**Created**: 2026-01-01",
  "**Plans**: (populated when plans are created)",
  "",
  "## Objective",
  "Do the thing.",
  "",
  "## Actors",
  "- **Operator**: Runs it.",
  "",
  "## Functional Requirements",
  "",
  "### FR-001: Thing",
  "It does the thing.",
  "**Acceptance**: npm test",
  "",
  "## Constraints",
  "- None.",
  "",
  "## Interface Contracts",
  "**Provides**: a",
  "**Consumes**: b",
  "",
  "## Open Questions",
  "- (none)",
  "",
].join("\n");

const legacyPlan: PlanData = {
  name: "legacy",
  overview: "Build it.",
  specRef: "specs/legacy.md",
  specSnapshot: { hash: "abcdef123456", frIds: ["FR-001"] },
  dependencies: [],
  phases: [
    {
      name: "Build",
      number: 1,
      tasks: [
        {
          task: "P1.1",
          name: "Build",
          files: ["a.ts"],
          owner: "backend",
          parallel: false,
          blockedBy: [],
          implements: ["FR-001"],
          action: "Build it.",
          verify: "npm test",
          done: "Built.",
        },
      ],
    },
  ],
};

// The exact output the plan template produced before Done When existed.
const LEGACY_PLAN_MD = [
  "# legacy",
  "",
  "**Status**: planned",
  "",
  "## Overview",
  "Build it.",
  "",
  "## Spec",
  "specs/legacy.md",
  "Spec snapshot: hash=abcdef123456 FRs=[FR-001]",
  "",
  "## Dependencies",
  "- (none)",
  "",
  "---",
  "",
  "## Phase 1: Build",
  "",
  "- task: P1.1",
  "  name: Build",
  "  files: [a.ts]",
  "  owner: backend",
  "  parallel: false",
  "  blockedBy: []",
  "  implements: [FR-001]",
  "  action: Build it.",
  "  verify: npm test",
  "  done: Built.",
  "",
  "---",
  "",
  "## Summary",
  "",
  "| Phase | Tasks | Outcome |",
  "|-------|-------|---------|",
  "| 1 | 1 | Build |",
  "",
  "**Total Tasks**: 1",
  "",
].join("\n");

const criteria = [
  { id: "SC-001", outcome: "A new spec shows its criteria", observedBy: "create-spec on a fixture" },
  { id: "SC-002", outcome: "Claim shows Done When", observedBy: "claim-task JSON" },
];

describe("Success Criteria in specs", () => {
  it("renders a spec without criteria byte-for-byte as before, so its snapshot hash is unchanged", () => {
    const rendered = renderSpec(legacySpec);
    expect(rendered).toBe(LEGACY_SPEC_MD);
    expect(contentHash(rendered)).toBe(contentHash(LEGACY_SPEC_MD));
  });

  it("renders the section directly after the Objective, and adds nothing else", () => {
    const rendered = renderSpec({ ...legacySpec, successCriteria: criteria });
    const lines = rendered.split("\n");
    const objective = lines.indexOf("## Objective");
    expect(lines.slice(objective + 3, objective + 8)).toEqual([
      "## Success Criteria",
      "- **SC-001**: A new spec shows its criteria",
      "  Observed by: create-spec on a fixture",
      "- **SC-002**: Claim shows Done When",
      "  Observed by: claim-task JSON",
    ]);
    const withoutSection = rendered.replace(/## Success Criteria\n(?:.*\n)*?\n/, "");
    expect(withoutSection).toBe(LEGACY_SPEC_MD);
  });

  it("extracts SC ids, and FR extraction ignores them", () => {
    const rendered = renderSpec({ ...legacySpec, successCriteria: criteria });
    expect(extractScIds(rendered)).toEqual(["SC-001", "SC-002"]);
    expect(extractFrIds(rendered)).toEqual(["FR-001"]);
    expect(extractScIds(LEGACY_SPEC_MD)).toEqual([]);
  });
});

describe("Done When in plans", () => {
  const doneWhen = [
    { outcome: "create-plan rejects a plan without it", meets: ["SC-001", "SC-002"] },
    { outcome: "npm test passes in both repos" },
  ];

  it("renders a plan without Done When byte-for-byte as before", () => {
    expect(renderPlan(legacyPlan)).toBe(LEGACY_PLAN_MD);
  });

  it("renders the section directly after the Overview, each entry showing the SC ids it meets", () => {
    const rendered = renderPlan({ ...legacyPlan, doneWhen });
    const lines = rendered.split("\n");
    const overview = lines.indexOf("## Overview");
    expect(lines.slice(overview + 3, overview + 7)).toEqual([
      "## Done When",
      "- create-plan rejects a plan without it (meets: SC-001, SC-002)",
      "- npm test passes in both repos",
      "",
    ]);
    expect(lines[overview + 7]).toBe("## Spec");
  });

  it("parses the rendered section back to the entries, and legacy plans to none", () => {
    expect(parseDoneWhen(renderPlan({ ...legacyPlan, doneWhen }))).toEqual(doneWhen);
    expect(parseDoneWhen(LEGACY_PLAN_MD)).toEqual([]);
  });
});
