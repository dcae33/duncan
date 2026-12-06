import {
  sessionize,
  activeClock,
  elapsedByTask,
  attentionByWindow,
  taskKey,
  milestoneKey,
  DEFAULT_IDLE_GAP_MINUTES,
} from "../activity/derive";
import { type ActivityEvent } from "../activity/store";

// Pure module — no config, no IO. Events are hand-built streams.

function event(ts: string, over: Partial<ActivityEvent> = {}): ActivityEvent {
  return { v: 1, ts, kind: "task-status", project: "demo", ...over };
}

const MIN = 60_000;

describe("sessionize", () => {
  it("closes a window when the inter-event gap exceeds the threshold", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString()),
      event(new Date(base + 5 * MIN).toISOString()),
      // 20-minute gap > 15 default → new window
      event(new Date(base + 25 * MIN).toISOString()),
    ];
    const windows = sessionize(events);
    expect(windows).toHaveLength(2);
    expect(windows[0].events).toHaveLength(2);
    expect(windows[1].events).toHaveLength(1);
  });

  it("splits a window on a project-anchor change even within the gap threshold", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString(), { project: "alpha" }),
      event(new Date(base + 2 * MIN).toISOString(), { project: "beta" }),
    ];
    const windows = sessionize(events);
    expect(windows).toHaveLength(2);
    expect(windows[0].project).toBe("alpha");
    expect(windows[1].project).toBe("beta");
  });

  it("treats a multi-day silent gap as inert — separate windows, zero bridging time", () => {
    const events = [
      event("2026-07-14T10:00:00.000Z"),
      event("2026-07-14T10:10:00.000Z"),
      event("2026-07-17T09:00:00.000Z"),
      event("2026-07-17T09:05:00.000Z"),
    ];
    const windows = sessionize(events);
    expect(windows).toHaveLength(2);
    const active = activeClock(windows);
    // 10 min + 5 min of real windows; the 3-day gap contributes nothing.
    expect(active.totalMs).toBe(15 * MIN);
  });

  it("recomputes windows when the threshold changes — the knob is query-time", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString()),
      event(new Date(base + 20 * MIN).toISOString()),
    ];
    // Default 15 → the 20-min gap splits into two windows.
    expect(sessionize(events)).toHaveLength(2);
    // A wider 30-min threshold keeps them in one window.
    const merged = sessionize(events, { idleGapMinutes: 30 });
    expect(merged).toHaveLength(1);
    expect(activeClock(merged).totalMs).toBe(20 * MIN);
  });

  it("defaults the threshold to DEFAULT_IDLE_GAP_MINUTES", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString()),
      event(new Date(base + (DEFAULT_IDLE_GAP_MINUTES + 1) * MIN).toISOString()),
    ];
    expect(sessionize(events)).toHaveLength(2);
  });
});

describe("activeClock", () => {
  it("attributes interval time to project, milestone, and task anchors without double-counting", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString(), { milestone: "m1", task: "P1.1", kind: "task-claimed" }),
      event(new Date(base + 6 * MIN).toISOString(), { milestone: "m1", task: "P1.1", meta: { status: "done" } }),
    ];
    const active = activeClock(sessionize(events));
    expect(active.totalMs).toBe(6 * MIN);
    expect(active.byProject.demo).toBe(6 * MIN);
    expect(active.byMilestone[milestoneKey("demo", "m1")]).toBe(6 * MIN);
    expect(active.byTask[taskKey("demo", "m1", "P1.1")]).toBe(6 * MIN);
  });

  it("gives a single-event window zero active time", () => {
    const active = activeClock(sessionize([event("2026-07-14T10:00:00.000Z")]));
    expect(active.totalMs).toBe(0);
  });
});

describe("elapsedByTask vs active", () => {
  it("diverges on an interrupted task — elapsed spans the gap, active does not", () => {
    const events = [
      event("2026-07-14T10:00:00.000Z", { milestone: "m1", task: "P1.1", kind: "task-claimed" }),
      event("2026-07-14T10:05:00.000Z", { milestone: "m1", task: "P1.1" }),
      // long interruption
      event("2026-07-16T14:00:00.000Z", { milestone: "m1", task: "P1.1", meta: { status: "done" } }),
    ];
    const elapsed = elapsedByTask(events);
    expect(elapsed).toHaveLength(1);
    const task = elapsed[0];
    expect(task.claimedTs).toBe("2026-07-14T10:00:00.000Z");
    expect(task.doneTs).toBe("2026-07-16T14:00:00.000Z");
    // elapsed spans the full ~52h wall clock…
    expect(task.elapsedMs).toBe(Date.parse("2026-07-16T14:00:00.000Z") - Date.parse("2026-07-14T10:00:00.000Z"));

    // …while active time is just the one 5-minute window before the interruption.
    const active = activeClock(sessionize(events));
    expect(active.totalMs).toBe(5 * MIN);
    expect(task.elapsedMs).toBeGreaterThan(active.totalMs);
  });

  it("leaves elapsedMs undefined when a task never reaches done", () => {
    const events = [event("2026-07-14T10:00:00.000Z", { task: "P1.1", kind: "task-claimed" })];
    expect(elapsedByTask(events)[0].elapsedMs).toBeUndefined();
  });
});

describe("attentionByWindow", () => {
  it("tallies event kinds per window", () => {
    const base = Date.parse("2026-07-14T10:00:00.000Z");
    const events = [
      event(new Date(base).toISOString(), { kind: "task-claimed" }),
      event(new Date(base + MIN).toISOString(), { kind: "task-status" }),
      event(new Date(base + 2 * MIN).toISOString(), { kind: "task-status" }),
    ];
    const attention = attentionByWindow(sessionize(events));
    expect(attention).toHaveLength(1);
    expect(attention[0].byKind).toEqual({ "task-claimed": 1, "task-status": 2 });
  });
});
