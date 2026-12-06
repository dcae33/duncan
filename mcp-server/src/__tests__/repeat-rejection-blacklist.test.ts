// funnel -> telemetry/proposal -> ... -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { openTelemetryDb } from "../self-improving/telemetry";
import { recordFunnel, FUNNEL_EVENTS, rejectionCounts, recordUnblacklist } from "../self-improving/funnel";
import { classifyBlacklist, blacklistedKeys } from "../self-improving/blacklist";
import { buildDigest } from "../self-improving/metrics";
import { propose } from "../self-improving/propose";

/** A minimal valid proposal, parameterized (mirrors self-improving-propose.test.ts). */
function makeProposal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "memory-fact",
    target: "memory/some-fact.md",
    change: "operator prefers descriptive variable names",
    evidence: [{ kind: "operator-correction", ref: "session:a#1" }],
    dedupKey: "pref:descriptive-names",
    confidence: 0.9,
    layer: "personal",
    ...overrides,
  };
}

function reject(db: ReturnType<typeof openTelemetryDb>, dedupKey: string, timestamp: string): void {
  recordFunnel(db, { event: FUNNEL_EVENTS.rejected, proposalType: "memory-fact", dedupKey, timestamp });
}

describe("rejectionCounts (FR-001)", () => {
  it("counts proposal-rejected events per dedup-key", () => {
    const db = openTelemetryDb(":memory:");
    reject(db, "k1", "2026-06-01T00:00:00Z");
    reject(db, "k1", "2026-06-02T00:00:00Z");
    reject(db, "k1", "2026-06-03T00:00:00Z");
    reject(db, "k2", "2026-06-01T00:00:00Z");

    const counts = rejectionCounts(db);
    expect(counts.get("k1")).toBe(3);
    expect(counts.get("k2")).toBe(1);
    expect(counts.has("k3")).toBe(false);
    db.close();
  });

  it("an empty store yields no counts", () => {
    const db = openTelemetryDb(":memory:");
    expect(rejectionCounts(db).size).toBe(0);
    db.close();
  });
});

describe("classifyBlacklist (FR-002)", () => {
  it("blacklists keys at or above the default threshold (2)", () => {
    const blacklisted = classifyBlacklist(new Map([["twice", 2], ["once", 1], ["thrice", 3]]));
    expect(blacklisted.has("twice")).toBe(true);
    expect(blacklisted.has("thrice")).toBe(true);
    expect(blacklisted.has("once")).toBe(false);
  });

  it("respects a custom threshold", () => {
    expect(classifyBlacklist(new Map([["twice", 2]]), 3).has("twice")).toBe(false);
    expect(classifyBlacklist(new Map([["thrice", 3]]), 3).has("thrice")).toBe(true);
  });

  it("empty counts yield an empty blacklist", () => {
    expect(classifyBlacklist(new Map()).size).toBe(0);
  });
});

describe("un-blacklist clears, later rejections re-accrue (FR-004)", () => {
  it("a key blacklisted by two rejections drops off after an un-blacklist", () => {
    const db = openTelemetryDb(":memory:");
    reject(db, "k1", "2026-06-01T00:00:00Z");
    reject(db, "k1", "2026-06-02T00:00:00Z");
    expect(blacklistedKeys(db).has("k1")).toBe(true);

    recordUnblacklist(db, "k1", "2026-06-03T00:00:00Z");
    expect(blacklistedKeys(db).has("k1")).toBe(false); // prior rejections cleared
    db.close();
  });

  it("rejections recorded after an un-blacklist re-accrue toward a fresh threshold", () => {
    const db = openTelemetryDb(":memory:");
    reject(db, "k1", "2026-06-01T00:00:00Z");
    reject(db, "k1", "2026-06-02T00:00:00Z");
    recordUnblacklist(db, "k1", "2026-06-03T00:00:00Z");

    reject(db, "k1", "2026-06-04T00:00:00Z");
    expect(blacklistedKeys(db).has("k1")).toBe(false); // only 1 post-clear rejection
    reject(db, "k1", "2026-06-05T00:00:00Z");
    expect(blacklistedKeys(db).has("k1")).toBe(true); // 2 post-clear → blacklisted again
    db.close();
  });
});

describe("propose hard-suppresses blacklisted keys, over the importance-flag (FR-003)", () => {
  it("a blacklisted, importance-flagged candidate is blacklisted, not surfaced", async () => {
    const candidate = makeProposal({ dedupKey: "pref:nope", importanceFlag: true });
    const { items } = await propose([candidate], { blacklistedKeys: new Set(["pref:nope"]) });
    expect(items[0].status).toBe("blacklisted");
  });

  it("a once-rejected, importance-flagged candidate still surfaces (soft suppression unchanged)", async () => {
    const candidate = makeProposal({ dedupKey: "pref:maybe", importanceFlag: true });
    const { items } = await propose([candidate], { rejectedKeys: new Set(["pref:maybe"]) });
    expect(items[0].status).toBe("surfaced");
  });

  it("a never-rejected candidate surfaces", async () => {
    const { items } = await propose([makeProposal({ dedupKey: "pref:fresh" })], {
      blacklistedKeys: new Set(["other-key"]),
    });
    expect(items[0].status).toBe("surfaced");
  });
});

describe("loop-metrics surfaces the blacklist (FR-005)", () => {
  it("the digest lists blacklisted dedup-keys with counts, most-rejected first", () => {
    const db = openTelemetryDb(":memory:");
    reject(db, "k-bad", "2026-06-01T00:00:00Z");
    reject(db, "k-bad", "2026-06-02T00:00:00Z");
    reject(db, "k-bad", "2026-06-03T00:00:00Z");
    reject(db, "k-mid", "2026-06-01T00:00:00Z");
    reject(db, "k-mid", "2026-06-02T00:00:00Z");
    reject(db, "k-once", "2026-06-01T00:00:00Z"); // below threshold — not blacklisted

    const digest = buildDigest(db);
    expect(digest.blacklist.map((entry) => entry.dedupKey)).toEqual(["k-bad", "k-mid"]);
    expect(digest.blacklist[0].rejections).toBe(3);
    expect(digest.blacklist.some((entry) => entry.dedupKey === "k-once")).toBe(false);
    db.close();
  });

  it("an empty store yields an empty blacklist (existing digest fields intact)", () => {
    const db = openTelemetryDb(":memory:");
    const digest = buildDigest(db);
    expect(digest.blacklist).toEqual([]);
    expect(digest.proposals.surfaced).toBe(0);
    expect(digest.topViolations).toEqual([]);
    db.close();
  });
});
