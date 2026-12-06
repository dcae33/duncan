import { type ActivityEvent, ACTIVITY_KINDS } from "./store.js";

/**
 * Pure derivation over an activity-event stream — durations are computed here,
 * never stored. Sessionization turns events into activity windows; three labeled
 * clocks answer three different questions; nothing in this module touches the
 * filesystem or a clock.
 *
 * The three clocks are deliberately distinct (conflating them is why effort
 * reporting is usually garbage):
 *  - elapsed  — first claim → done per task ("when it landed", never effort);
 *  - active   — summed activity-window durations ("the effort number");
 *  - attention-split — a per-window event-kind scaffold; richer human-vs-agent
 *    signals arrive once later emitters (cards, file-activity) exist.
 *
 * Stale-session inertness is a property, not a special case: only events carry
 * time, so a window contributes nothing beyond its last event and a multi-day
 * silent gap adds zero active time.
 */

export const DEFAULT_IDLE_GAP_MINUTES = 15;

export interface SessionizeOptions {
  /** Minutes of inter-event silence that closes a window. Query-time, never persisted. */
  idleGapMinutes?: number;
}

export interface ActivityWindow {
  /** Stable-enough window id: the ISO timestamp of its first event. */
  ref: string;
  /** Project anchor — a window is project-pure (split on a project change). */
  project: string;
  start: string;
  end: string;
  durationMs: number;
  events: ActivityEvent[];
}

export interface ActiveTotals {
  totalMs: number;
  byProject: Record<string, number>;
  byMilestone: Record<string, number>;
  byTask: Record<string, number>;
}

export interface TaskElapsed {
  key: string;
  project: string;
  milestone?: string;
  task: string;
  claimedTs?: string;
  doneTs?: string;
  /** Present only when both a claim and a done are observed for the task. */
  elapsedMs?: number;
}

export interface WindowAttention {
  ref: string;
  byKind: Record<string, number>;
}

/** Anchor keys — stable string forms the clocks group by and corrections target. */
export function milestoneKey(project: string, milestone?: string): string {
  return `${project}/${milestone ?? "-"}`;
}
export function taskKey(project: string, milestone: string | undefined, task: string): string {
  return `${project}/${milestone ?? "-"}/${task}`;
}

function ms(ts: string): number {
  return Date.parse(ts);
}

/** Sort a copy of the stream oldest-first; ties keep input order (stable). */
function sortedByTime(events: ActivityEvent[]): ActivityEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => ms(a.event.ts) - ms(b.event.ts) || a.index - b.index)
    .map((entry) => entry.event);
}

/**
 * Cluster events into activity windows. A window closes when the gap to the next
 * event exceeds the threshold, or when the project anchor changes (windows stay
 * project-pure so active time attributes cleanly). Threshold is a parameter with
 * a default, never read from storage.
 */
export function sessionize(events: ActivityEvent[], options: SessionizeOptions = {}): ActivityWindow[] {
  const gapMs = (options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES) * 60_000;
  // Attention markers describe the operator's presence, not work on a project — inside a window
  // build they would mint "-" windows and shift real ones. They are read by the waiting clock
  // below, and only there.
  const ordered = sortedByTime(events.filter((event) => !TURN_MARKER_KINDS.has(event.kind)));
  const windows: ActivityWindow[] = [];

  let current: ActivityEvent[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    const first = current[0];
    const last = current[current.length - 1];
    windows.push({
      ref: first.ts,
      project: first.project,
      start: first.ts,
      end: last.ts,
      durationMs: ms(last.ts) - ms(first.ts),
      events: current,
    });
    current = [];
  };

  for (const event of ordered) {
    if (current.length > 0) {
      const previous = current[current.length - 1];
      const gapExceeded = ms(event.ts) - ms(previous.ts) > gapMs;
      const projectChanged = event.project !== previous.project;
      if (gapExceeded || projectChanged) flush();
    }
    current.push(event);
  }
  flush();
  return windows;
}

/**
 * Active clock via interval attribution: each adjacent pair of events within a
 * window contributes its gap to the anchors of the earlier event (the work in
 * flight leading into the next signal). Summed intervals equal window durations,
 * so nothing is double-counted and single-event windows contribute zero.
 */
export function activeClock(windows: ActivityWindow[]): ActiveTotals {
  const totals: ActiveTotals = { totalMs: 0, byProject: {}, byMilestone: {}, byTask: {} };
  for (const window of windows) {
    for (let index = 0; index < window.events.length - 1; index++) {
      const from = window.events[index];
      const span = ms(window.events[index + 1].ts) - ms(from.ts);
      if (span <= 0) continue;
      totals.totalMs += span;
      totals.byProject[from.project] = (totals.byProject[from.project] ?? 0) + span;
      totals.byMilestone[milestoneKey(from.project, from.milestone)] =
        (totals.byMilestone[milestoneKey(from.project, from.milestone)] ?? 0) + span;
      if (from.task) {
        const key = taskKey(from.project, from.milestone, from.task);
        totals.byTask[key] = (totals.byTask[key] ?? 0) + span;
      }
    }
  }
  return totals;
}

function isDoneStatus(event: ActivityEvent): boolean {
  return event.kind === ACTIVITY_KINDS.taskStatus && event.meta?.status === "done";
}

/**
 * Elapsed clock: per task, the wall-clock span from its first claim to its done
 * transition. Divorced from active time on purpose — an interrupted task can
 * elapse for days while accruing minutes of active work.
 */
export function elapsedByTask(events: ActivityEvent[]): TaskElapsed[] {
  const ordered = sortedByTime(events);
  const byKey = new Map<string, TaskElapsed>();

  for (const event of ordered) {
    if (!event.task) continue;
    const key = taskKey(event.project, event.milestone, event.task);
    let record = byKey.get(key);
    if (!record) {
      record = { key, project: event.project, milestone: event.milestone, task: event.task };
      byKey.set(key, record);
    }
    if (event.kind === ACTIVITY_KINDS.taskClaimed && record.claimedTs === undefined) {
      record.claimedTs = event.ts;
    }
    if (isDoneStatus(event)) {
      record.doneTs = event.ts;
    }
  }

  for (const record of byKey.values()) {
    if (record.claimedTs && record.doneTs) {
      record.elapsedMs = ms(record.doneTs) - ms(record.claimedTs);
    }
  }
  return [...byKey.values()];
}

/**
 * Attention-split scaffold: per-window event-kind tallies. A minimal v1 signal
 * (which kinds happened, how often); it becomes a true human-vs-agent split once
 * card-latency and file-activity emitters feed the stream.
 */
export function attentionByWindow(windows: ActivityWindow[]): WindowAttention[] {
  return windows.map((window) => {
    const byKind: Record<string, number> = {};
    for (const event of window.events) byKind[event.kind] = (byKind[event.kind] ?? 0) + 1;
    return { ref: window.ref, byKind };
  });
}

// ---------------------------------------------------------------------------
// The waiting clock
// ---------------------------------------------------------------------------

/** The attention markers the host hooks emit; excluded from sessionization by kind. */
export const TURN_MARKER_KINDS: ReadonlySet<string> = new Set([
  ACTIVITY_KINDS.turnStart,
  ACTIVITY_KINDS.turnEnd,
]);

/** A closed span in which the agent had answered and the operator had not yet acted. */
export interface WaitingInterval {
  start: string;
  end: string;
  durationMs: number;
}

/**
 * The waiting the markers close: turn-end to the next turn-start, paired within one session.
 *
 * Sessions pair by their `ref` (the harness session id; markers without one share the empty
 * bucket, which is exact in the single-session common case). Repeated stops before a start mean
 * the agent continued itself — waiting truly begins at the LAST stop, so later ends overwrite
 * earlier ones. A trailing end with no start is a wait still open when the log was read; only
 * closed waits are measured, because an open one has no honest duration yet.
 */
export function waitingIntervals(events: ActivityEvent[]): WaitingInterval[] {
  const bySession = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    if (!TURN_MARKER_KINDS.has(event.kind)) continue;
    const session = event.ref ?? "";
    const list = bySession.get(session);
    if (list) list.push(event);
    else bySession.set(session, [event]);
  }

  const intervals: WaitingInterval[] = [];
  for (const markers of bySession.values()) {
    const ordered = sortedByTime(markers);
    let pendingEnd: string | undefined;
    for (const marker of ordered) {
      if (marker.kind === ACTIVITY_KINDS.turnEnd) {
        pendingEnd = marker.ts;
      } else if (pendingEnd !== undefined) {
        if (ms(marker.ts) > ms(pendingEnd)) {
          intervals.push({ start: pendingEnd, end: marker.ts, durationMs: ms(marker.ts) - ms(pendingEnd) });
        }
        pendingEnd = undefined;
      }
    }
  }
  return intervals.sort((a, b) => ms(a.start) - ms(b.start));
}

/**
 * Merge intervals into a non-overlapping union. Two sessions waiting through the same minutes are
 * one minute of waiting, not two — coverage arithmetic needs the union, never the sum.
 */
export function mergeIntervals(intervals: readonly WaitingInterval[]): WaitingInterval[] {
  const ordered = [...intervals].sort((a, b) => ms(a.start) - ms(b.start));
  const merged: WaitingInterval[] = [];
  for (const interval of ordered) {
    const last = merged[merged.length - 1];
    if (last !== undefined && ms(interval.start) <= ms(last.end)) {
      if (ms(interval.end) > ms(last.end)) {
        last.end = interval.end;
        last.durationMs = ms(last.end) - ms(last.start);
      }
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/**
 * The dead time inside windows: waiting during which nothing at all was running.
 *
 * Subtracting whole waiting intervals from windows would erase real work — while the operator is
 * away a delegated implementer keeps emitting events, and the stretch between its signals is
 * attributed work by the window model's own rule. So the test is interior events: a wait with any
 * workflow event strictly inside it means something was running through it, and it subtracts
 * NOTHING — conservative on purpose, since misclassifying dead time as work costs a little
 * accuracy while misclassifying work as dead time falsifies the effort record. Only waits that
 * contain no event at all are dead where they overlap a window.
 */
export function waitingWithinWindows(
  windows: readonly ActivityWindow[],
  intervals: readonly WaitingInterval[],
  events: readonly ActivityEvent[],
): number {
  const signals = sortedByTime(
    [...events].filter((event) => !TURN_MARKER_KINDS.has(event.kind)),
  ).map((event) => ms(event.ts));
  const quiet = mergeIntervals(intervals).filter(
    (interval) =>
      !signals.some((signal) => signal > ms(interval.start) && signal < ms(interval.end)),
  );

  let covered = 0;
  for (const window of windows) {
    const windowStart = ms(window.start);
    const windowEnd = ms(window.end);
    for (const interval of quiet) {
      const start = Math.max(windowStart, ms(interval.start));
      const end = Math.min(windowEnd, ms(interval.end));
      if (end > start) covered += end - start;
    }
  }
  return covered;
}
