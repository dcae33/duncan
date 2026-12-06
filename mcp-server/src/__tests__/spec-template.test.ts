import { renderSpec, type SpecData } from "../templates/spec";

const base: SpecData = {
  name: "thing",
  objective: "do a thing",
  actors: [{ name: "User", description: "uses it" }],
  requirements: [{ id: "FR-001", name: "Do", description: "does the thing", acceptance: "it does" }],
  constraints: ["fast"],
  interfaces: { provides: "API", consumes: "DB" },
};

describe("renderSpec — openQuestions is optional (regression)", () => {
  it("renders without throwing when openQuestions is omitted, showing (none)", () => {
    const markdown = renderSpec(base); // no openQuestions key at all
    expect(markdown).toContain("## Open Questions");
    expect(markdown).toContain("- (none)");
  });

  it("renders provided open questions when present", () => {
    const markdown = renderSpec({ ...base, openQuestions: ["Skip or reject duplicates?"] });
    expect(markdown).toContain("[NEEDS CLARIFICATION] Skip or reject duplicates?");
  });
});
