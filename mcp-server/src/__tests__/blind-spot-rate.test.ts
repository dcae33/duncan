import { derivePostureMetrics, EMPTY_POSTURE_METRICS } from "../activity/posture-metrics";
import type { ActivityEvent } from "../activity/store";

function opened(ref: string, milestone: string, origin?: "filed" | "audit"): ActivityEvent {
  return {
    v: 1,
    ts: "2026-07-20T09:00:00.000Z",
    kind: "card-opened",
    project: "demo",
    milestone,
    ref,
    ...(origin ? { meta: { origin } } : {}),
  };
}

describe("the blind-spot rate", () => {
  it("is zero with an honest empty reading when the store is empty", () => {
    expect(derivePostureMetrics([]).blindSpot).toEqual(EMPTY_POSTURE_METRICS.blindSpot);
    expect(derivePostureMetrics([]).blindSpot.rate).toBe(0);
    expect(derivePostureMetrics([]).blindSpot.total).toBe(0);
  });

  it("counts audit-origin cards over total, per milestone and overall", () => {
    const events = [
      opened("C1", "m1", "filed"),
      opened("C2", "m1", "audit"),
      opened("C3", "m1"), // origin-less → filed
      opened("C4", "m2", "audit"),
    ];
    const { blindSpot } = derivePostureMetrics(events);
    expect(blindSpot).toMatchObject({ audit: 2, total: 4, rate: 0.5 });
    expect(blindSpot.byMilestone).toEqual([
      { milestone: "m1", audit: 1, total: 3, rate: 0.33 },
      { milestone: "m2", audit: 1, total: 1, rate: 1 },
    ]);
    expect(blindSpot.signal).toContain("caught 2");
  });

  it("treats every origin-less card as filed (rate zero) and flags the ambiguity when slices exist", () => {
    const events: ActivityEvent[] = [
      opened("C1", "m1"),
      opened("C2", "m1"),
      { v: 1, ts: "2026-07-20T09:01:00.000Z", kind: "slice-accepted", project: "demo", milestone: "m1", ref: "S1" },
    ];
    const { blindSpot } = derivePostureMetrics(events);
    expect(blindSpot).toMatchObject({ audit: 0, total: 2, rate: 0 });
    expect(blindSpot.signal).toContain("either good filing coverage or a lazy audit");
  });
});
