// metrics -> usage -> metadata -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { openTelemetryDb } from "../self-improving/telemetry";
import { recordFunnel, FUNNEL_EVENTS } from "../self-improving/funnel";
import {
  recordViolation,
  topViolations,
  buildDigest,
} from "../self-improving/metrics";

describe("loop metrics", () => {
  it("records violations and reports the top recurring rules", () => {
    const db = openTelemetryDb(":memory:");
    recordViolation(db, { rule: "no-abbrev-names", target: "a.ts", timestamp: "2026-06-01T00:00:00Z" });
    recordViolation(db, { rule: "no-abbrev-names", target: "b.ts", timestamp: "2026-06-02T00:00:00Z" });
    recordViolation(db, { rule: "describe-not-prescribe", target: "p.md", timestamp: "2026-06-03T00:00:00Z" });

    const top = topViolations(db);
    expect(top[0]).toEqual({ rule: "no-abbrev-names", count: 2 });
    expect(top[1]).toEqual({ rule: "describe-not-prescribe", count: 1 });
    db.close();
  });

  it("builds a digest with funnel rates, promotion/usage totals, and top violations", () => {
    const db = openTelemetryDb(":memory:");
    // Funnel: 2 surfaced, 1 accepted, 1 rejected, 1 persisted.
    const base = { proposalType: "memory-fact" as const, timestamp: "2026-06-08T10:00:00Z" };
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.surfaced, dedupKey: "k1" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.surfaced, dedupKey: "k2" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.accepted, dedupKey: "k1" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.persisted, dedupKey: "k1" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.rejected, dedupKey: "k2" });
    recordViolation(db, { rule: "no-abbrev-names", target: "a.ts", timestamp: "2026-06-08T11:00:00Z" });

    const digest = buildDigest(db);
    expect(digest.proposals.surfaced).toBe(2);
    expect(digest.proposals.accepted).toBe(1);
    expect(digest.proposals.rejected).toBe(1);
    expect(digest.proposals.persisted).toBe(1);
    expect(digest.proposals.acceptanceRate).toBe(0.5);
    expect(digest.proposals.rejectionRate).toBe(0.5);
    expect(digest.topViolations[0].rule).toBe("no-abbrev-names");
    db.close();
  });

  it("yields a zeroed digest for an empty store", () => {
    const db = openTelemetryDb(":memory:");
    const digest = buildDigest(db);
    expect(digest.proposals.surfaced).toBe(0);
    expect(digest.proposals.acceptanceRate).toBe(0);
    expect(digest.promotions).toBe(0);
    expect(digest.usage).toBe(0);
    expect(digest.topViolations).toEqual([]);
    db.close();
  });

  it("keeps rates within [0,1] when surfaced is under-recorded (rates over decided)", () => {
    const db = openTelemetryDb(":memory:");
    const base = { proposalType: "memory-fact" as const, timestamp: "2026-06-09T10:00:00Z" };
    // No surfaced events, but proposals were decided. Dividing by surfaced (the old
    // behavior) produced rates above 1; dividing by decided keeps them in [0,1].
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.accepted, dedupKey: "a" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.accepted, dedupKey: "b" });
    recordFunnel(db, { ...base, event: FUNNEL_EVENTS.rejected, dedupKey: "c" });

    const digest = buildDigest(db);
    expect(digest.proposals.surfaced).toBe(0);
    expect(digest.proposals.decided).toBe(3);
    expect(digest.proposals.acceptanceRate).toBe(0.67);
    expect(digest.proposals.rejectionRate).toBe(0.33);
    expect(digest.proposals.acceptanceRate).toBeLessThanOrEqual(1);
    expect(digest.proposals.rejectionRate).toBeLessThanOrEqual(1);
    db.close();
  });

  it("counts distinct targets per rule, not raw events (no inflation from repeated runs)", () => {
    const db = openTelemetryDb(":memory:");
    // Same (rule, target) recorded three times — e.g. validate re-run thrice.
    recordViolation(db, { rule: "milestone-task-in-plan", target: "m.yaml", timestamp: "2026-06-09T10:00:00Z" });
    recordViolation(db, { rule: "milestone-task-in-plan", target: "m.yaml", timestamp: "2026-06-09T11:00:00Z" });
    recordViolation(db, { rule: "milestone-task-in-plan", target: "m.yaml", timestamp: "2026-06-09T12:00:00Z" });
    // A second rule on two distinct targets.
    recordViolation(db, { rule: "verify-runnable", target: "x.md", timestamp: "2026-06-09T10:00:00Z" });
    recordViolation(db, { rule: "verify-runnable", target: "y.md", timestamp: "2026-06-09T10:00:00Z" });

    const top = topViolations(db);
    const byRule = Object.fromEntries(top.map((violation) => [violation.rule, violation.count]));
    expect(byRule["milestone-task-in-plan"]).toBe(1); // 3 events, 1 distinct target
    expect(byRule["verify-runnable"]).toBe(2); // 2 distinct targets
    db.close();
  });
});
