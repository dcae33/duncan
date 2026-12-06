import { type ActivityEvent, ACTIVITY_KINDS } from "./store.js";
import { activeClock, type ActivityWindow, type ActiveTotals } from "./derive.js";

/**
 * Operator corrections, applied at read time. A correction is an event like any
 * other (kind "correction"); the log is never edited. Derivations respect
 * corrections when producing numbers, so the human has the last word on any
 * figure while history stays intact. Precedent: the self-improving loop's
 * un-blacklist events, which recompute rejection counts around themselves.
 *
 * Scope of a correction is its `targetKind`:
 *  - window — recomputes the active clock as if the window were discarded, or as
 *    if its whole duration were the given value (attributed to the window's
 *    project);
 *  - task — overrides or removes that task's per-task active figure.
 * The operator corrects at the granularity they care about; later corrections
 * for the same target supersede earlier ones (last-write-wins).
 */

export type CorrectionTargetKind = "window" | "task";
export type CorrectionAction = "discard" | "set";

export const CORRECTION_TARGET_KINDS = ["window", "task"] as const;
export const CORRECTION_ACTIONS = ["discard", "set"] as const;

/**
 * Validate a correction's meta shape before it is appended (the issuing surface,
 * M5). Returns the field-level reason of the first failure, or null when valid.
 * Raw log-activity does not validate this shape, so the `correct` command does:
 * a bad correction must fail loudly rather than sit inert in the log.
 */
export function validateCorrection(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
    return "meta: must be an object with targetKind, target, action, reason";
  }
  const record = meta as Record<string, unknown>;
  if (!CORRECTION_TARGET_KINDS.includes(record.targetKind as CorrectionTargetKind)) {
    return `meta.targetKind: must be one of ${CORRECTION_TARGET_KINDS.join(", ")}`;
  }
  if (typeof record.target !== "string" || record.target === "") {
    return "meta.target: must be a non-empty string (a window ref or a task key)";
  }
  if (!CORRECTION_ACTIONS.includes(record.action as CorrectionAction)) {
    return `meta.action: must be one of ${CORRECTION_ACTIONS.join(", ")}`;
  }
  if (record.action === "set" && typeof record.value !== "number") {
    return "meta.value: a 'set' correction requires a numeric value (milliseconds)";
  }
  if (typeof record.reason !== "string" || record.reason === "") {
    return "meta.reason: must be a non-empty string (the operator's reason is required)";
  }
  return null;
}

export interface Correction {
  ts: string;
  targetKind: CorrectionTargetKind;
  /** Window ref (its start ts) or task key. */
  target: string;
  action: CorrectionAction;
  /** Milliseconds, for a `set`. */
  value?: number;
  reason?: string;
}

function parseCorrection(event: ActivityEvent): Correction | null {
  if (event.kind !== ACTIVITY_KINDS.correction) return null;
  const meta = event.meta ?? {};
  const targetKind = meta.targetKind;
  const target = meta.target;
  const action = meta.action;
  if ((targetKind !== "window" && targetKind !== "task") || typeof target !== "string") return null;
  if (action !== "discard" && action !== "set") return null;
  return {
    ts: event.ts,
    targetKind,
    target,
    action,
    value: typeof meta.value === "number" ? meta.value : undefined,
    reason: typeof meta.reason === "string" ? meta.reason : undefined,
  };
}

/**
 * The corrections in effect, one per target (last-write-wins by timestamp). A
 * `set` without a numeric value is inert and dropped, so it can't zero a figure
 * by accident.
 */
export function extractCorrections(events: ActivityEvent[]): Correction[] {
  const winning = new Map<string, Correction>();
  for (const event of events) {
    const correction = parseCorrection(event);
    if (!correction) continue;
    if (correction.action === "set" && correction.value === undefined) continue;
    const key = `${correction.targetKind}:${correction.target}`;
    const existing = winning.get(key);
    if (!existing || Date.parse(correction.ts) >= Date.parse(existing.ts)) winning.set(key, correction);
  }
  return [...winning.values()];
}

export interface CorrectedActive {
  active: ActiveTotals;
  applied: Correction[];
}

/**
 * Recompute the active clock with corrections applied, leaving windows/events
 * untouched. Window corrections re-run the clock over an adjusted window set;
 * task corrections then override or remove per-task figures.
 */
export function applyCorrections(
  windows: ActivityWindow[],
  events: ActivityEvent[],
): CorrectedActive {
  const corrections = extractCorrections(events);
  const windowCorrections = new Map<string, Correction>();
  const taskCorrections = new Map<string, Correction>();
  for (const correction of corrections) {
    (correction.targetKind === "window" ? windowCorrections : taskCorrections).set(correction.target, correction);
  }

  // Window level: keep untouched and `set` windows aside, recompute the rest.
  const kept: ActivityWindow[] = [];
  const setWindows: Correction[] = [];
  for (const window of windows) {
    const correction = windowCorrections.get(window.ref);
    if (!correction) {
      kept.push(window);
    } else if (correction.action === "set") {
      setWindows.push(correction);
    }
    // discard: dropped entirely
  }

  const active = activeClock(kept);
  // A `set` window contributes its overridden duration to its project anchor.
  for (const correction of setWindows) {
    const window = windows.find((candidate) => candidate.ref === correction.target);
    if (!window || correction.value === undefined) continue;
    active.totalMs += correction.value;
    active.byProject[window.project] = (active.byProject[window.project] ?? 0) + correction.value;
  }

  // Task level: override or remove the per-task figure.
  for (const correction of taskCorrections.values()) {
    if (correction.action === "discard") delete active.byTask[correction.target];
    else if (correction.value !== undefined) active.byTask[correction.target] = correction.value;
  }

  return { active, applied: corrections };
}
