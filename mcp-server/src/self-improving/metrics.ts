import { type DatabaseSync } from "node:sqlite";
import { appendEvent, queryEvents } from "./telemetry.js";
import { queryFunnel, FUNNEL_EVENTS } from "./funnel.js";
import { USAGE_EVENT, PROMOTE_EVENT } from "./usage.js";
import { blacklistEntries, type BlacklistEntry } from "./blacklist.js";
import { EMPTY_POSTURE_METRICS, type PostureMetrics } from "../activity/posture-metrics.js";

/**
 * Loop metrics — the "is it helping?" measurement layer.
 *
 * Records quality-gate/validate findings as violation events, and builds a
 * digest over the telemetry store: the proposal funnel (with acceptance and
 * rejection rates), promotion and usage totals, and the top recurring
 * violations. Read-only over born-structured telemetry; no parallel truth.
 */

export const VIOLATION_EVENT = "violation-detected";
/**
 * Violations sourced from a learned convention rather than a project.md
 * anti-pattern. A distinct event kind is the source tag — it keeps the
 * convention origin distinguishable without widening the telemetry schema (the
 * events table has no spare column, and a DB migration needs operator approval).
 */
export const CONVENTION_VIOLATION_EVENT = "convention-violation-detected";
/** Design-token adherence findings, kept separable from convention findings in the metrics. */
export const ADHERENCE_VIOLATION_EVENT = "design-adherence-detected";

export interface ViolationRecord {
  /** The rule/anti-pattern that was violated (grouped on for recurrence). */
  rule: string;
  /** The file or artifact where it was found. */
  target: string;
  /** Project/domain scope. */
  project?: string | null;
  /** ISO timestamp. */
  timestamp: string;
  /** Origin of the finding; selects the event kind. Defaults to a project anti-pattern. */
  source?: "project" | "convention" | "design-adherence";
}

/** Record one violation event, tagged by source via the event kind. */
export function recordViolation(db: DatabaseSync, record: ViolationRecord): void {
  appendEvent(db, {
    event:
      record.source === "convention"
        ? CONVENTION_VIOLATION_EVENT
        : record.source === "design-adherence"
          ? ADHERENCE_VIOLATION_EVENT
          : VIOLATION_EVENT,
    timestamp: record.timestamp,
    targetId: record.rule,
    scope: record.project ?? null,
    evidenceRef: record.target,
  });
}

export interface ViolationCount {
  rule: string;
  /** Number of DISTINCT targets (artifacts) that violated this rule. */
  count: number;
}

/**
 * Top recurring violations, broadest first. Counts DISTINCT targets per rule,
 * not raw events: a rule re-flagged on the same artifact across repeated validate
 * runs is one problem, not many. A raw event count inflates with how often
 * validate ran rather than the breadth of the drift.
 */
export function topViolations(db: DatabaseSync, limit = 10): ViolationCount[] {
  const targetsByRule = new Map<string, Set<string>>();
  for (const event of queryEvents(db, { event: VIOLATION_EVENT })) {
    const targets = targetsByRule.get(event.targetId) ?? new Set<string>();
    targets.add(event.evidenceRef ?? "");
    targetsByRule.set(event.targetId, targets);
  }
  return [...targetsByRule.entries()]
    .map(([rule, targets]) => ({ rule, count: targets.size }))
    .sort((left, right) => right.count - left.count || left.rule.localeCompare(right.rule))
    .slice(0, limit);
}

export interface LoopDigest {
  proposals: {
    surfaced: number;
    accepted: number;
    rejected: number;
    persisted: number;
    /** Decided = accepted + rejected; the denominator for the rates below. */
    decided: number;
    acceptanceRate: number;
    rejectionRate: number;
    byType: Record<string, number>;
  };
  promotions: number;
  usage: number;
  topViolations: ViolationCount[];
  /** Dedup-keys silenced by repeat rejection (>= threshold), most-rejected first. */
  blacklist: BlacklistEntry[];
  /** Driver-mode health, derived from the activity event log (zeroed when no store). */
  posture: PostureMetrics;
}

/** Round to two decimals; 0 when the denominator is 0. */
function rate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 100) / 100;
}

/**
 * Build the is-it-helping digest from the telemetry store. An empty store yields
 * a fully zeroed digest rather than an error. The posture section derives from a
 * separate store (the activity JSONL log), so the CLI computes it and passes it
 * in; it defaults to the zeroed shape when no activity store is present.
 */
export function buildDigest(db: DatabaseSync, posture: PostureMetrics = EMPTY_POSTURE_METRICS): LoopDigest {
  const funnel = queryFunnel(db);
  const surfaced = funnel.byEvent[FUNNEL_EVENTS.surfaced] ?? 0;
  const accepted = funnel.byEvent[FUNNEL_EVENTS.accepted] ?? 0;
  const rejected = funnel.byEvent[FUNNEL_EVENTS.rejected] ?? 0;
  const persisted = funnel.byEvent[FUNNEL_EVENTS.persisted] ?? 0;
  // Rates are over DECIDED proposals (accepted + rejected), not surfaced. Funnel
  // events are recorded at inconsistent granularity by the skills, so `surfaced`
  // can be smaller than accepted/rejected and would yield rates above 100%.
  // Decided is always a valid denominator and keeps both rates within [0, 1].
  const decided = accepted + rejected;

  return {
    proposals: {
      surfaced,
      accepted,
      rejected,
      persisted,
      decided,
      acceptanceRate: rate(accepted, decided),
      rejectionRate: rate(rejected, decided),
      byType: funnel.byType,
    },
    promotions: queryEvents(db, { event: PROMOTE_EVENT }).length,
    usage: queryEvents(db, { event: USAGE_EVENT }).length,
    topViolations: topViolations(db),
    blacklist: blacklistEntries(db),
    posture,
  };
}
