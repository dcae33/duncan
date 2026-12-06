import type { ActivityEvent } from "./store.js";
import { ACTIVITY_KINDS } from "./store.js";
import {
  sessionize,
  activeClock,
  elapsedByTask,
  attentionByWindow,
  DEFAULT_IDLE_GAP_MINUTES,
  type ActivityWindow,
  type ActiveTotals,
  type TaskElapsed,
} from "./derive.js";
import { applyCorrections, type Correction } from "./corrections.js";

/**
 * Decision-timeline derivation — the consumer view over the append-only event log.
 *
 * Pure and config-free: events and an idle threshold in, an ordered timeline of
 * labeled decision/protocol moments plus the three clocks out. The CLI command
 * and the web timeline page both consume this, so neither couples to the store.
 * Corrections are reflected at read time (they adjust the active clock) — the
 * log is never edited. Reuses the M1 sessionize / clock / applyCorrections
 * primitives; there is no parallel derivation path.
 */

/** Human labels for each protocol moment; an unknown kind falls back to its raw name. */
const KIND_LABELS: Record<string, string> = {
  [ACTIVITY_KINDS.taskClaimed]: "Task claimed",
  [ACTIVITY_KINDS.taskStatus]: "Task status",
  [ACTIVITY_KINDS.milestoneCompleted]: "Milestone completed",
  [ACTIVITY_KINDS.cardOpened]: "Card opened",
  [ACTIVITY_KINDS.cardAnswered]: "Card answered",
  [ACTIVITY_KINDS.sliceAccepted]: "Slice accepted",
  [ACTIVITY_KINDS.steer]: "Slice steered",
  [ACTIVITY_KINDS.takeOver]: "Operator took over",
  [ACTIVITY_KINDS.lessonAccepted]: "Lesson accepted",
  [ACTIVITY_KINDS.planDrift]: "Drift filed",
  [ACTIVITY_KINDS.correction]: "Correction",
};

/**
 * Events that reflect a human decision or signal, vs the agent's own turns. The
 * split is stated in the attention clock's output, never hidden — the reader can
 * see exactly which kinds were counted as which.
 */
const HUMAN_SIGNAL_KINDS = new Set<string>([
  ACTIVITY_KINDS.cardAnswered,
  ACTIVITY_KINDS.steer,
  ACTIVITY_KINDS.takeOver,
  ACTIVITY_KINDS.correction,
  ACTIVITY_KINDS.lessonAccepted,
]);

export interface TimelineEntry {
  ts: string;
  kind: string;
  label: string;
  ref?: string;
  task?: string;
  /** The activity window this moment fell in (its start ts), or undefined if unsessionized. */
  windowRef?: string;
  /** Kind-specific detail worth showing inline (e.g. a task status, a correction action). */
  detail?: string;
}

export interface AttentionSplit {
  agentTurns: number;
  humanSignals: number;
  byKind: Record<string, number>;
  /** Which kinds were classed as human signals, for honest labeling. */
  humanSignalKinds: string[];
}

export interface TimelineClocks {
  /** Claim → done per task; when it landed, never effort. */
  elapsed: TaskElapsed[];
  /** Summed activity windows, corrections applied; the effort number. */
  active: ActiveTotals;
  /** Within windows: agent turns vs human signals. */
  attention: AttentionSplit;
}

export interface TimelineBasis {
  events: number;
  windows: number;
  idleGapMinutes: number;
  /** Corrections applied to the active clock. */
  corrections: number;
}

export interface TimelineView {
  entries: TimelineEntry[];
  clocks: TimelineClocks;
  basis: TimelineBasis;
}

function detailOf(event: ActivityEvent): string | undefined {
  const meta = event.meta ?? {};
  if (event.kind === ACTIVITY_KINDS.taskStatus && typeof meta.status === "string") return `→ ${meta.status}`;
  if (event.kind === ACTIVITY_KINDS.correction && typeof meta.action === "string") {
    return typeof meta.reason === "string" ? `${meta.action}: ${meta.reason}` : String(meta.action);
  }
  if (event.kind === ACTIVITY_KINDS.cardAnswered && typeof meta.matchedRecommendation === "boolean") {
    return meta.matchedRecommendation ? "matched recommendation" : "diverged from recommendation";
  }
  return undefined;
}

/** Map each event to the window that contains it (by identity within sessionized windows). */
function windowRefByEvent(windows: ActivityWindow[]): Map<ActivityEvent, string> {
  const map = new Map<ActivityEvent, string>();
  for (const window of windows) {
    for (const event of window.events) map.set(event, window.ref);
  }
  return map;
}

export interface TimelineScope {
  milestone?: string;
  task?: string;
  since?: string;
  until?: string;
}

/**
 * Scope a raw event stream to a project (and optionally a milestone/task/range)
 * for a timeline view, always keeping the project's correction events so a scoped
 * view still respects them at read time. Pure — the CLI command and the web route
 * both feed the result to buildTimelineView, so the scoping lives in one place.
 */
export function scopeTimelineEvents(events: ActivityEvent[], project: string, scope: TimelineScope = {}): ActivityEvent[] {
  const { milestone, task, since, until } = scope;
  const inRange = (ts: string): boolean =>
    (since === undefined || ts >= since) && (until === undefined || ts <= until);
  const scoped = events.filter(
    (event) =>
      event.project === project &&
      inRange(event.ts) &&
      (milestone === undefined || event.milestone === milestone) &&
      (task === undefined || event.task === task),
  );
  const corrections = events.filter(
    (event) => event.kind === ACTIVITY_KINDS.correction && event.project === project && inRange(event.ts),
  );
  return [...scoped, ...corrections];
}

/** The ordered, labeled timeline of a milestone's protocol moments. Pure. */
export function deriveTimeline(events: ActivityEvent[], windows: ActivityWindow[]): TimelineEntry[] {
  const windowRef = windowRefByEvent(windows);
  return [...events]
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
    .map((event) => ({
      ts: event.ts,
      kind: event.kind,
      label: KIND_LABELS[event.kind] ?? event.kind,
      ref: event.ref,
      task: event.task,
      windowRef: windowRef.get(event),
      detail: detailOf(event),
    }));
}

/** Aggregate per-window attention into an agent-turns vs human-signals split. */
function attentionSplit(windows: ActivityWindow[]): AttentionSplit {
  const byKind: Record<string, number> = {};
  for (const window of attentionByWindow(windows)) {
    for (const [kind, count] of Object.entries(window.byKind)) {
      byKind[kind] = (byKind[kind] ?? 0) + count;
    }
  }
  let agentTurns = 0;
  let humanSignals = 0;
  for (const [kind, count] of Object.entries(byKind)) {
    if (HUMAN_SIGNAL_KINDS.has(kind)) humanSignals += count;
    else agentTurns += count;
  }
  return { agentTurns, humanSignals, byKind, humanSignalKinds: [...HUMAN_SIGNAL_KINDS].sort() };
}

/**
 * Build the full timeline view — ordered entries plus the three clocks with
 * their basis — for an already-scoped event set (a project, or a project +
 * milestone). Corrections in the set are applied to the active clock at read
 * time. An empty set yields an explicit empty view.
 */
export function buildTimelineView(
  events: ActivityEvent[],
  options: { idleGapMinutes?: number } = {},
): TimelineView {
  const idleGapMinutes = options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES;
  const windows = sessionize(events, { idleGapMinutes });
  const { active, applied } = applyCorrections(windows, events);

  return {
    entries: deriveTimeline(events, windows),
    clocks: {
      elapsed: elapsedByTask(events),
      active,
      attention: attentionSplit(windows),
    },
    basis: {
      events: events.length,
      windows: windows.length,
      idleGapMinutes,
      corrections: applied.length,
    },
  };
}

export type { Correction };
