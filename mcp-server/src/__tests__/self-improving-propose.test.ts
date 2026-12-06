import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// propose -> dedup -> metadata -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { propose } from "../self-improving/propose";

/** A minimal valid proposal, parameterized. */
function makeProposal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "memory-fact",
    target: "memory/some-fact.md",
    change: "operator prefers descriptive variable names",
    evidence: [
      { kind: "operator-correction", ref: "session:a#1" },
      { kind: "operator-correction", ref: "session:b#2" },
    ],
    dedupKey: "pref:descriptive-names",
    confidence: 0.9,
    layer: "personal",
    ...overrides,
  };
}

describe("propose pipeline", () => {
  it("rejects malformed and constitution-targeting candidates with reasons", async () => {
    const malformed = makeProposal({ type: "nonsense" });
    const constitution = makeProposal({
      type: "skill-patch",
      target: "mcp-server/src/self-improving/proposal.ts",
      layer: "product",
      dedupKey: "evil",
    });

    const { items } = await propose([malformed, constitution]);
    const byReason = items.map((item) => item.status);
    expect(byReason.every((status) => status === "rejected")).toBe(true);
    expect(items.find((item) => item.raw === constitution)?.reason).toMatch(/constitution/);
    expect(items.find((item) => item.raw === malformed)?.reason).toMatch(/type/);
  });

  it("rejects a proposal whose declared layer is mis-routed", async () => {
    const misrouted = makeProposal({ layer: "product" }); // memory-fact must be personal
    const { items } = await propose([misrouted]);
    expect(items[0].status).toBe("rejected");
    expect(items[0].reason).toMatch(/layer/);
  });

  it("orders surfaced items strongest-first and assigns layer + disposition", async () => {
    const strong = makeProposal({ confidence: 0.95, dedupKey: "k-strong" });
    const weak = makeProposal({
      confidence: 0.4,
      dedupKey: "k-weak",
      evidence: [{ kind: "operator-correction", ref: "session:c#1" }],
      importanceFlag: true, // single occurrence, surfaced as one-off
    });

    const { items } = await propose([weak, strong]);
    const surfaced = items.filter((item) => item.status === "surfaced");
    expect(surfaced).toHaveLength(2);
    // Strong (reinforced, higher confidence) ranks first.
    expect(surfaced[0].proposal?.dedupKey).toBe("k-strong");
    expect(surfaced[0].gate?.autoEligible).toBe(true);
    expect(surfaced[0].gate?.confidence).toBe("reinforced");
    expect(surfaced[0].layer).toBe("personal");
    // Weak is a single sighting — still surfaced under the usage-earned model.
    expect(surfaced[1].gate?.confidence).toBe("single");
  });

  it("surfaces a non-flagged single-occurrence candidate (no pre-add gate)", async () => {
    const single = makeProposal({
      dedupKey: "k-single",
      evidence: [{ kind: "operator-correction", ref: "session:d#1" }],
    });
    const { items } = await propose([single]);
    expect(items[0].status).toBe("surfaced");
    expect(items[0].gate?.confidence).toBe("single");
  });

  describe("rejection-aware re-surfacing", () => {
    it("suppresses a recently-rejected dedup-key on the next run", async () => {
      const candidate = makeProposal({ dedupKey: "pref:descriptive-names" });
      const { items } = await propose([candidate], {
        rejectedKeys: new Set(["pref:descriptive-names"]),
      });
      expect(items[0].status).toBe("suppressed");
      expect(items[0].previouslyRejected).toBe(true);
    });

    it("still surfaces a rejected key when importance-flagged, marked as returned", async () => {
      const candidate = makeProposal({ dedupKey: "pref:descriptive-names", importanceFlag: true });
      const { items } = await propose([candidate], {
        rejectedKeys: new Set(["pref:descriptive-names"]),
      });
      expect(items[0].status).toBe("surfaced");
      expect(items[0].previouslyRejected).toBe(true);
    });

    it("leaves a never-rejected key unaffected", async () => {
      const candidate = makeProposal({ dedupKey: "pref:fresh" });
      const { items } = await propose([candidate], {
        rejectedKeys: new Set(["some-other-key"]),
      });
      expect(items[0].status).toBe("surfaced");
      expect(items[0].previouslyRejected).toBeUndefined();
    });
  });

  it("classifies a candidate matching the substrate as duplicate and skips it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "si-propose-"));
    try {
      const body = "operator prefers descriptive variable names";
      const existing = join(dir, "fact.md");
      await writeFile(
        existing,
        ["---", "dedup-key: pref:descriptive-names", "source: operator", "---", body].join("\n"),
        "utf-8",
      );

      const { items } = await propose([makeProposal({ change: body })], {
        substrateFiles: [existing],
      });
      expect(items[0].status).toBe("duplicate");
      expect(items[0].match).toBe(existing);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
