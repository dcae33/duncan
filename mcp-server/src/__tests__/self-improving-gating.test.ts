import { gateEvidence, DEFAULT_EVIDENCE_THRESHOLD } from "../self-improving/gating";

describe("evidence gating", () => {
  it("defaults the reinforced-label threshold to 2", () => {
    expect(DEFAULT_EVIDENCE_THRESHOLD).toBe(2);
  });

  it("surfaces a single non-flagged sighting (no pre-add gate)", () => {
    const decision = gateEvidence({ occurrences: 1 });
    expect(decision.surfaced).toBe(true);
    expect(decision.confidence).toBe("single");
    expect(decision.autoEligible).toBe(false);
  });

  it("surfaces an importance-flagged single sighting (still single confidence)", () => {
    const decision = gateEvidence({ occurrences: 1, importanceFlag: true });
    expect(decision.surfaced).toBe(true);
    expect(decision.confidence).toBe("single");
  });

  it("labels a multi-occurrence candidate reinforced and auto-eligible", () => {
    const decision = gateEvidence({ occurrences: 2 });
    expect(decision.surfaced).toBe(true);
    expect(decision.autoEligible).toBe(true);
    expect(decision.confidence).toBe("reinforced");
  });

  it("never hides a candidate purely for being a single occurrence", () => {
    expect(gateEvidence({ occurrences: 1 }).surfaced).toBe(true);
    expect(gateEvidence({ occurrences: 5 }).surfaced).toBe(true);
  });

  it("respects a custom threshold for the reinforced label", () => {
    expect(gateEvidence({ occurrences: 2 }, 3).confidence).toBe("single");
    expect(gateEvidence({ occurrences: 3 }, 3).confidence).toBe("reinforced");
  });
});
