import { extractCorrections, applyCorrections } from "../activity/corrections";
import { sessionize, activeClock, taskKey } from "../activity/derive";
import { type ActivityEvent } from "../activity/store";

// Pure module — corrections are ordinary events; the log is never mutated.

const MIN = 60_000;

function event(ts: string, over: Partial<ActivityEvent> = {}): ActivityEvent {
  return { v: 1, ts, kind: "task-status", project: "demo", ...over };
}

function correction(ts: string, meta: Record<string, unknown>): ActivityEvent {
  return { v: 1, ts, kind: "correction", project: "demo", meta };
}

// Two 10-minute windows separated by a long gap, then correction events.
function baseEvents(): ActivityEvent[] {
  return [
    event("2026-07-14T10:00:00.000Z", { milestone: "m1", task: "P1.1", kind: "task-claimed" }),
    event("2026-07-14T10:10:00.000Z", { milestone: "m1", task: "P1.1", meta: { status: "done" } }),
    event("2026-07-14T14:00:00.000Z", { milestone: "m1", task: "P1.2", kind: "task-claimed" }),
    event("2026-07-14T14:10:00.000Z", { milestone: "m1", task: "P1.2", meta: { status: "done" } }),
  ];
}

describe("extractCorrections", () => {
  it("keeps one correction per target, last-write-wins", () => {
    const events = [
      correction("2026-07-15T09:00:00.000Z", { targetKind: "task", target: "demo/m1/P1.1", action: "set", value: 3 * MIN }),
      correction("2026-07-15T10:00:00.000Z", { targetKind: "task", target: "demo/m1/P1.1", action: "set", value: 7 * MIN }),
    ];
    const corrections = extractCorrections(events);
    expect(corrections).toHaveLength(1);
    expect(corrections[0].value).toBe(7 * MIN);
  });

  it("ignores malformed corrections and value-less sets", () => {
    const events = [
      correction("2026-07-15T09:00:00.000Z", { targetKind: "task", target: "demo/m1/P1.1", action: "set" }),
      correction("2026-07-15T09:00:00.000Z", { targetKind: "bogus", target: "x", action: "discard" }),
    ];
    expect(extractCorrections(events)).toHaveLength(0);
  });
});

describe("applyCorrections", () => {
  it("removes a discarded window from active totals", () => {
    const events = baseEvents();
    const windows = sessionize(events);
    const uncorrected = activeClock(windows);
    expect(uncorrected.totalMs).toBe(20 * MIN);

    // Discard the first window (its ref is its start ts).
    const withCorrection = [...events, correction("2026-07-15T09:00:00.000Z", {
      targetKind: "window",
      target: "2026-07-14T10:00:00.000Z",
      action: "discard",
      reason: "sparse attention, over-counted",
    })];
    const { active } = applyCorrections(sessionize(withCorrection), withCorrection);
    expect(active.totalMs).toBe(10 * MIN);
    expect(active.byTask[taskKey("demo", "m1", "P1.1")]).toBeUndefined();
  });

  it("applies a set-value override to a task figure", () => {
    const events = [...baseEvents(), correction("2026-07-15T09:00:00.000Z", {
      targetKind: "task",
      target: taskKey("demo", "m1", "P1.2"),
      action: "set",
      value: 25 * MIN,
    })];
    const { active } = applyCorrections(sessionize(events), events);
    expect(active.byTask[taskKey("demo", "m1", "P1.2")]).toBe(25 * MIN);
    // The untouched task keeps its derived figure.
    expect(active.byTask[taskKey("demo", "m1", "P1.1")]).toBe(10 * MIN);
  });

  it("lets a later correction supersede an earlier one for the same target", () => {
    const key = taskKey("demo", "m1", "P1.1");
    const events = [
      ...baseEvents(),
      correction("2026-07-15T09:00:00.000Z", { targetKind: "task", target: key, action: "set", value: 2 * MIN }),
      correction("2026-07-15T11:00:00.000Z", { targetKind: "task", target: key, action: "discard" }),
    ];
    const { active, applied } = applyCorrections(sessionize(events), events);
    expect(applied).toHaveLength(1);
    expect(active.byTask[key]).toBeUndefined();
  });

  it("never mutates the underlying events — the array stays byte-identical", () => {
    const events = [...baseEvents(), correction("2026-07-15T09:00:00.000Z", {
      targetKind: "window",
      target: "2026-07-14T10:00:00.000Z",
      action: "discard",
    })];
    const snapshot = JSON.stringify(events);
    applyCorrections(sessionize(events), events);
    expect(JSON.stringify(events)).toBe(snapshot);
  });
});
