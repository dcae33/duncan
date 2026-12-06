import { validateCorrection, extractCorrections } from "../activity/corrections";
import type { ActivityEvent } from "../activity/store";

describe("validateCorrection", () => {
  it("accepts a well-formed discard and a well-formed set", () => {
    expect(validateCorrection({ targetKind: "window", target: "2026-07-20T09:00:00.000Z", action: "discard", reason: "stale session" })).toBeNull();
    expect(validateCorrection({ targetKind: "task", target: "demo/m1/P1.1", action: "set", value: 3_600_000, reason: "measured by hand" })).toBeNull();
  });

  it("rejects an unknown targetKind", () => {
    expect(validateCorrection({ targetKind: "milestone", target: "x", action: "discard", reason: "r" })).toContain("meta.targetKind");
  });

  it("rejects an unknown action", () => {
    expect(validateCorrection({ targetKind: "window", target: "x", action: "zero", reason: "r" })).toContain("meta.action");
  });

  it("rejects a set with no numeric value", () => {
    expect(validateCorrection({ targetKind: "task", target: "x", action: "set", reason: "r" })).toContain("meta.value");
  });

  it("rejects a missing reason", () => {
    expect(validateCorrection({ targetKind: "window", target: "x", action: "discard" })).toContain("meta.reason");
  });

  it("rejects a non-object meta and an empty target", () => {
    expect(validateCorrection(null)).toContain("meta:");
    expect(validateCorrection({ targetKind: "window", target: "", action: "discard", reason: "r" })).toContain("meta.target");
  });
});

describe("a validated correction is honored by applyCorrections", () => {
  it("round-trips through the event shape into extractCorrections", () => {
    // The correct command appends exactly this event shape.
    const meta = { targetKind: "window", target: "2026-07-20T09:00:00.000Z", action: "discard", reason: "stale" };
    expect(validateCorrection(meta)).toBeNull();
    const event: ActivityEvent = { v: 1, ts: "2026-07-20T10:00:00.000Z", kind: "correction", project: "demo", ref: "w", meta };
    const corrections = extractCorrections([event]);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({ targetKind: "window", action: "discard", reason: "stale" });
  });
});
