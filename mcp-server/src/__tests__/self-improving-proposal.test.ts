import { validateProposal, PROPOSAL_TYPES, type Proposal } from "../self-improving/proposal";

/** A minimal well-formed proposal, parameterized by type. */
function makeProposal(overrides: Partial<Proposal> = {}): Record<string, unknown> {
  return {
    type: "memory-fact",
    target: "memory/some-fact.md",
    change: "the operator prefers descriptive variable names",
    evidence: [{ kind: "operator-correction", ref: "session:abc#3" }],
    dedupKey: "pref:descriptive-names",
    confidence: 0.8,
    layer: "personal",
    ...overrides,
  };
}

describe("proposal schema", () => {
  it("validates a well-formed proposal of each type", () => {
    for (const type of PROPOSAL_TYPES) {
      const layer = type === "memory-fact" || type === "profile-fact" ? "personal" : "product";
      const result = validateProposal(makeProposal({ type, layer }));
      expect(result).toEqual({ valid: true, errors: [] });
    }
  });

  it("accepts a skill-patch placement and rejects a section patch with no anchor", () => {
    const patch = { type: "skill-patch" as const, layer: "product" as const };
    expect(validateProposal(makeProposal({ ...patch, patch: { mode: "section", anchor: "## 4. Summary" } })).valid).toBe(true);
    expect(validateProposal(makeProposal({ ...patch, patch: { mode: "replace", allowShrink: true } })).valid).toBe(true);
    const result = validateProposal(makeProposal({ ...patch, patch: { mode: "section" } }));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/anchor/);
  });

  it("rejects a proposal with an unknown type", () => {
    const result = validateProposal(makeProposal({ type: "delete-everything" as never }));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/type/);
  });

  it("rejects a proposal missing type", () => {
    const proposal = makeProposal();
    delete proposal.type;
    const result = validateProposal(proposal);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/type/);
  });

  it("rejects a proposal missing target", () => {
    const proposal = makeProposal();
    delete proposal.target;
    const result = validateProposal(proposal);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/target/);
  });

  it("rejects a proposal with no evidence", () => {
    const result = validateProposal(makeProposal({ evidence: [] }));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/evidence/);
  });

  it("rejects a proposal missing layer", () => {
    const proposal = makeProposal();
    delete proposal.layer;
    const result = validateProposal(proposal);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/layer/);
  });

  it("rejects an out-of-range confidence", () => {
    const result = validateProposal(makeProposal({ confidence: 1.5 }));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/confidence/);
  });
});
