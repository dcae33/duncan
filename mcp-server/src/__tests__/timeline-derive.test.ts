import { buildTimelineView, deriveTimeline } from "../activity/timeline";
import { sessionize } from "../activity/derive";
import type { ActivityEvent } from "../activity/store";

function event(kind: string, ts: string, extra: Partial<ActivityEvent> = {}): ActivityEvent {
  return { v: 1, kind, ts, project: "demo", milestone: "m1", ...extra };
}

// A small milestone story: claim → card opened → answered → slice accepted → done.
function story(): ActivityEvent[] {
  return [
    event("task-claimed", "2026-07-20T09:00:00.000Z", { task: "P1.1" }),
    event("card-opened", "2026-07-20T09:00:30.000Z", { task: "P1.1", ref: "C1" }),
    event("card-answered", "2026-07-20T09:01:00.000Z", { task: "P1.1", ref: "C1", meta: { matchedRecommendation: true } }),
    event("slice-accepted", "2026-07-20T09:03:00.000Z", { task: "P1.1", ref: "S1" }),
    event("task-status", "2026-07-20T09:05:00.000Z", { task: "P1.1", meta: { status: "done" } }),
  ];
}

describe("deriveTimeline", () => {
  it("orders and labels the moments, associating each with its window", () => {
    const events = story();
    const windows = sessionize(events);
    const entries = deriveTimeline(events, windows);

    expect(entries.map((entry) => entry.label)).toEqual([
      "Task claimed",
      "Card opened",
      "Card answered",
      "Slice accepted",
      "Task status",
    ]);
    // All within one window (30s–2m gaps < 15m default) → same windowRef.
    const refs = new Set(entries.map((entry) => entry.windowRef));
    expect(refs.size).toBe(1);
    expect([...refs][0]).toBe("2026-07-20T09:00:00.000Z");
    // Inline detail surfaces the status and the recommendation match.
    expect(entries.find((entry) => entry.kind === "task-status")?.detail).toBe("→ done");
    expect(entries.find((entry) => entry.kind === "card-answered")?.detail).toBe("matched recommendation");
  });

  it("labels an unknown kind with its raw name rather than dropping it", () => {
    const entries = deriveTimeline([event("some-future-kind", "2026-07-20T09:00:00.000Z")], []);
    expect(entries).toHaveLength(1);
    expect(entries[0].label).toBe("some-future-kind");
  });
});

describe("buildTimelineView", () => {
  it("returns entries plus the three clocks with basis", () => {
    const view = buildTimelineView(story());
    expect(view.entries).toHaveLength(5);
    // active clock accumulated the window duration (claim→done = 5m).
    expect(view.clocks.active.totalMs).toBe(5 * 60_000);
    // elapsed = claim→done for the task.
    const elapsed = view.clocks.elapsed.find((entry) => entry.task === "P1.1");
    expect(elapsed?.elapsedMs).toBe(5 * 60_000);
    // attention split: card-answered is a human signal; the rest are agent turns.
    expect(view.clocks.attention.humanSignals).toBe(1);
    expect(view.clocks.attention.agentTurns).toBe(4);
    expect(view.clocks.attention.humanSignalKinds).toContain("card-answered");
    expect(view.basis).toMatchObject({ events: 5, windows: 1, corrections: 0 });
  });

  it("reflects a correction on the active clock at read time", () => {
    const events = story();
    // Discard the window → active time zeroed, without editing any event.
    events.push(event("correction", "2026-07-20T10:00:00.000Z", {
      meta: { targetKind: "window", target: "2026-07-20T09:00:00.000Z", action: "discard", reason: "stale session" },
    }));
    const view = buildTimelineView(events);
    expect(view.clocks.active.totalMs).toBe(0);
    expect(view.basis.corrections).toBe(1);
    // The correction itself appears in the timeline with its reason.
    expect(view.entries.find((entry) => entry.kind === "correction")?.detail).toContain("stale session");
  });

  it("yields an explicit empty view for an empty log", () => {
    const view = buildTimelineView([]);
    expect(view.entries).toEqual([]);
    expect(view.clocks.active.totalMs).toBe(0);
    expect(view.clocks.attention).toMatchObject({ agentTurns: 0, humanSignals: 0 });
    expect(view.basis).toMatchObject({ events: 0, windows: 0 });
  });
});
