import { openTelemetryDb } from "../self-improving/telemetry";
import {
  recordFunnel,
  queryFunnel,
  rejectedDedupKeys,
  FUNNEL_EVENTS,
} from "../self-improving/funnel";

describe("funnel telemetry", () => {
  it("records funnel events and groups counts by event and by type", () => {
    const db = openTelemetryDb(":memory:");

    recordFunnel(db, {
      event: FUNNEL_EVENTS.surfaced,
      proposalType: "memory-fact",
      dedupKey: "pref:descriptive-names",
      timestamp: "2026-06-08T10:00:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.accepted,
      proposalType: "memory-fact",
      dedupKey: "pref:descriptive-names",
      timestamp: "2026-06-08T10:01:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.persisted,
      proposalType: "memory-fact",
      dedupKey: "pref:descriptive-names",
      timestamp: "2026-06-08T10:02:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.surfaced,
      proposalType: "skill-create",
      dedupKey: "skill:port-check",
      timestamp: "2026-06-08T11:00:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.rejected,
      proposalType: "skill-create",
      dedupKey: "skill:port-check",
      timestamp: "2026-06-08T11:01:00Z",
    });

    const counts = queryFunnel(db);
    expect(counts.byEvent[FUNNEL_EVENTS.surfaced]).toBe(2);
    expect(counts.byEvent[FUNNEL_EVENTS.accepted]).toBe(1);
    expect(counts.byEvent[FUNNEL_EVENTS.rejected]).toBe(1);
    expect(counts.byEvent[FUNNEL_EVENTS.persisted]).toBe(1);
    expect(counts.byType["memory-fact"]).toBe(3);
    expect(counts.byType["skill-create"]).toBe(2);

    db.close();
  });

  it("reports rejected dedup-keys with their most recent rejection time", () => {
    const db = openTelemetryDb(":memory:");
    recordFunnel(db, {
      event: FUNNEL_EVENTS.rejected,
      proposalType: "memory-fact",
      dedupKey: "pref:tabs",
      timestamp: "2026-06-01T10:00:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.rejected,
      proposalType: "memory-fact",
      dedupKey: "pref:tabs",
      timestamp: "2026-06-08T10:00:00Z",
    });
    recordFunnel(db, {
      event: FUNNEL_EVENTS.accepted,
      proposalType: "memory-fact",
      dedupKey: "pref:kept",
      timestamp: "2026-06-08T10:00:00Z",
    });

    const rejected = rejectedDedupKeys(db);
    expect(rejected.has("pref:tabs")).toBe(true);
    expect(rejected.get("pref:tabs")).toBe("2026-06-08T10:00:00Z"); // most recent
    expect(rejected.has("pref:kept")).toBe(false);

    db.close();
  });

  it("preserves dedup-keys that contain colons", () => {
    const db = openTelemetryDb(":memory:");
    recordFunnel(db, {
      event: FUNNEL_EVENTS.rejected,
      proposalType: "memory-fact",
      dedupKey: "pref:a:b:c",
      timestamp: "2026-06-08T10:00:00Z",
    });
    expect(rejectedDedupKeys(db).has("pref:a:b:c")).toBe(true);
    db.close();
  });
});
