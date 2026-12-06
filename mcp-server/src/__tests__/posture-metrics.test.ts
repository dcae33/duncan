import {
  derivePostureMetrics,
  EMPTY_POSTURE_METRICS,
  RUBBER_STAMP_THRESHOLD,
  RUBBER_STAMP_MIN_BASIS,
  UNKNOWN_CLASS,
} from "../activity/posture-metrics";
import type { ActivityEvent } from "../activity/store";

function event(overrides: Partial<ActivityEvent>): ActivityEvent {
  return {
    v: 1,
    ts: "2026-07-20T09:00:00.000Z",
    kind: "card-answered",
    project: "demo",
    ...overrides,
  };
}

function answered(ref: string, meta: Record<string, unknown>, ts = "2026-07-20T09:00:00.000Z"): ActivityEvent {
  return event({ kind: "card-answered", ref, meta, ts });
}

describe("an empty store", () => {
  it("yields a fully zeroed posture shape", () => {
    const metrics = derivePostureMetrics([]);
    expect(metrics).toEqual(EMPTY_POSTURE_METRICS);
    expect(metrics.acceptance.matchedRecommendation).toEqual({ rate: 0, matched: 0, basis: 0, unknown: 0 });
    expect(metrics.acceptance.byClass).toEqual([]);
    expect(metrics.timeToAnswer).toEqual({ perCard: [], averageMs: 0, basis: 0 });
    expect(metrics.steersPerSlice).toEqual({ steers: 0, slices: 0, ratio: 0 });
    expect(metrics.takeOverRate).toEqual({ takeOvers: 0, steeringEvents: 0, rate: 0 });
    expect(metrics.rubberStamp.raised).toBe(false);
  });
});

describe("acceptance rates with basis and unknowns", () => {
  it("counts flag-less answered cards as unknown, never guessed", () => {
    const events = [
      answered("C1", { matchedRecommendation: true, matchedDefault: true, class: "data-shape" }),
      answered("C2", { matchedRecommendation: false, matchedDefault: true, class: "data-shape" }),
      answered("C3", { class: "pattern" }), // no flags — unknown
    ];
    const { matchedRecommendation, matchedDefault, byClass } = derivePostureMetrics(events).acceptance;

    expect(matchedRecommendation).toEqual({ rate: 0.5, matched: 1, basis: 2, unknown: 1 });
    expect(matchedDefault).toEqual({ rate: 1, matched: 2, basis: 2, unknown: 1 });

    const dataShape = byClass.find((c) => c.class === "data-shape")!;
    expect(dataShape.matchedRecommendation).toEqual({ rate: 0.5, matched: 1, basis: 2, unknown: 0 });
    const pattern = byClass.find((c) => c.class === "pattern")!;
    expect(pattern.matchedRecommendation.unknown).toBe(1);
  });

  it("buckets classless answered cards under the unknown class", () => {
    const events = [answered("C1", { matchedRecommendation: true, matchedDefault: true })];
    const { byClass } = derivePostureMetrics(events).acceptance;
    expect(byClass).toHaveLength(1);
    expect(byClass[0].class).toBe(UNKNOWN_CLASS);
  });
});

describe("time-to-answer", () => {
  it("pairs card-opened to card-answered on the same ref", () => {
    const events = [
      event({ kind: "card-opened", ref: "C1", ts: "2026-07-20T09:00:00.000Z" }),
      answered("C1", { matchedRecommendation: true, matchedDefault: true }, "2026-07-20T09:00:05.000Z"),
      event({ kind: "card-opened", ref: "C2", ts: "2026-07-20T09:00:00.000Z" }),
      answered("C2", { matchedRecommendation: true, matchedDefault: true }, "2026-07-20T09:00:15.000Z"),
    ];
    const { perCard, averageMs, basis } = derivePostureMetrics(events).timeToAnswer;
    expect(perCard).toEqual([{ ref: "C1", ms: 5000 }, { ref: "C2", ms: 15000 }]);
    expect(averageMs).toBe(10000);
    expect(basis).toBe(2);
  });

  it("skips a card opened but never answered", () => {
    const events = [event({ kind: "card-opened", ref: "C9", ts: "2026-07-20T09:00:00.000Z" })];
    expect(derivePostureMetrics(events).timeToAnswer.basis).toBe(0);
  });
});

describe("steers-per-slice and take-over rate", () => {
  it("counts distinct slices and the steering verbs", () => {
    const events = [
      event({ kind: "slice-accepted", ref: "S1" }),
      event({ kind: "steer", ref: "S2" }),
      event({ kind: "steer", ref: "S2" }),
      event({ kind: "take-over", ref: "S3" }),
    ];
    const metrics = derivePostureMetrics(events);
    // 2 steers over 3 distinct slices (S1, S2, S3).
    expect(metrics.steersPerSlice).toEqual({ steers: 2, slices: 3, ratio: 0.67 });
    // 1 take-over over 4 steering-verb events.
    expect(metrics.takeOverRate).toEqual({ takeOvers: 1, steeringEvents: 4, rate: 0.25 });
  });
});

describe("the rubber-stamp flag", () => {
  function matchedRun(count: number): ActivityEvent[] {
    return Array.from({ length: count }, (_, i) =>
      answered(`C${i}`, { matchedRecommendation: true, matchedDefault: true, class: "data-shape" }),
    );
  }

  it("raises above the threshold once the basis is large enough", () => {
    const flag = derivePostureMetrics(matchedRun(RUBBER_STAMP_MIN_BASIS)).rubberStamp;
    expect(flag.raised).toBe(true);
    expect(flag.rate).toBe(1);
    expect(flag.threshold).toBe(RUBBER_STAMP_THRESHOLD);
    expect(flag.signal).toContain("rubber-stamp");
  });

  it("stays down on a thin basis even at a perfect rate", () => {
    const flag = derivePostureMetrics(matchedRun(RUBBER_STAMP_MIN_BASIS - 1)).rubberStamp;
    expect(flag.raised).toBe(false);
    expect(flag.signal).toContain("Too few");
  });

  it("stays down when the rate is below the threshold", () => {
    const events = [
      ...matchedRun(3),
      answered("Cx", { matchedRecommendation: false, matchedDefault: false, class: "pattern" }),
      answered("Cy", { matchedRecommendation: false, matchedDefault: false, class: "pattern" }),
    ];
    const flag = derivePostureMetrics(events).rubberStamp;
    expect(flag.raised).toBe(false);
    expect(flag.rate).toBeLessThan(RUBBER_STAMP_THRESHOLD);
  });
});
