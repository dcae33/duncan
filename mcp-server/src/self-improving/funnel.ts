import { type DatabaseSync } from "node:sqlite";
import { appendEvent, queryEvents, type TelemetryEvent } from "./telemetry.js";
import { type ProposalType } from "./proposal.js";

/**
 * Proposal-funnel telemetry — the first real consumer of the Phase 0 store.
 *
 * Records the lifecycle of every proposal (surfaced → accepted/rejected →
 * persisted) so the loop's acceptance and rejection rates are measurable from
 * day one, and so propose can suppress recently-rejected proposals (rejection-
 * aware re-surfacing). A thin, additive layer over telemetry.ts — it adds no
 * schema; it just standardizes the event vocabulary and the target-id encoding.
 *
 * Encoding: a funnel event stores its dedup-key and proposal type together in
 * the telemetry `target_id` as `${type}::${dedupKey}`, leaving `scope` free for
 * the real project/domain. The "::" separator avoids colliding with colons that
 * dedup-keys themselves use (e.g. "pref:descriptive-names").
 */

export const FUNNEL_EVENTS = {
  surfaced: "proposal-surfaced",
  accepted: "proposal-accepted",
  rejected: "proposal-rejected",
  persisted: "proposal-persisted",
} as const;

export type FunnelEvent = (typeof FUNNEL_EVENTS)[keyof typeof FUNNEL_EVENTS];

const FUNNEL_EVENT_SET: ReadonlySet<string> = new Set(Object.values(FUNNEL_EVENTS));
const TARGET_SEPARATOR = "::";

export interface FunnelRecord {
  event: FunnelEvent;
  proposalType: ProposalType;
  dedupKey: string;
  timestamp: string;
  /** Optional project/domain scope. */
  scope?: string | null;
  /** Optional evidence reference. */
  evidenceRef?: string | null;
}

function encodeTarget(proposalType: ProposalType, dedupKey: string): string {
  return `${proposalType}${TARGET_SEPARATOR}${dedupKey}`;
}

function decodeTarget(targetId: string): { proposalType: string; dedupKey: string } {
  const index = targetId.indexOf(TARGET_SEPARATOR);
  if (index === -1) return { proposalType: "unknown", dedupKey: targetId };
  return {
    proposalType: targetId.slice(0, index),
    dedupKey: targetId.slice(index + TARGET_SEPARATOR.length),
  };
}

/** Record a single funnel event. */
export function recordFunnel(db: DatabaseSync, record: FunnelRecord): void {
  appendEvent(db, {
    event: record.event,
    timestamp: record.timestamp,
    targetId: encodeTarget(record.proposalType, record.dedupKey),
    scope: record.scope ?? null,
    evidenceRef: record.evidenceRef ?? null,
  });
}

/** All funnel events currently in the store, newest first. */
function allFunnelEvents(db: DatabaseSync): TelemetryEvent[] {
  return queryEvents(db).filter((event) => FUNNEL_EVENT_SET.has(event.event));
}

export interface FunnelCounts {
  byEvent: Record<string, number>;
  byType: Record<string, number>;
}

/** Counts of funnel events grouped by event and by proposal type. */
export function queryFunnel(db: DatabaseSync): FunnelCounts {
  const byEvent: Record<string, number> = {};
  const byType: Record<string, number> = {};
  for (const event of allFunnelEvents(db)) {
    byEvent[event.event] = (byEvent[event.event] ?? 0) + 1;
    const { proposalType } = decodeTarget(event.targetId);
    byType[proposalType] = (byType[proposalType] ?? 0) + 1;
  }
  return { byEvent, byType };
}

/**
 * Dedup-keys the operator has rejected, for rejection-aware re-surfacing. Each
 * key maps to the timestamp of its most recent rejection.
 */
export function rejectedDedupKeys(db: DatabaseSync): Map<string, string> {
  const rejected = new Map<string, string>();
  for (const event of allFunnelEvents(db)) {
    if (event.event !== FUNNEL_EVENTS.rejected) continue;
    const { dedupKey } = decodeTarget(event.targetId);
    // Events come newest-first; keep the first (most recent) seen per key.
    if (!rejected.has(dedupKey)) rejected.set(dedupKey, event.timestamp);
  }
  return rejected;
}

/**
 * Number of `proposal-rejected` events per dedup-key — how many times the
 * operator declined a proposal, not just whether they ever did. The basis for
 * repeat-rejection blacklisting (a key rejected past a threshold is silenced).
 * A key never rejected is absent from the map.
 */
export function rejectionCounts(db: DatabaseSync): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of allFunnelEvents(db)) {
    if (event.event !== FUNNEL_EVENTS.rejected) continue;
    const { dedupKey } = decodeTarget(event.targetId);
    counts.set(dedupKey, (counts.get(dedupKey) ?? 0) + 1);
  }
  return counts;
}

/**
 * Operator un-blacklist (allow) — clears a dedup-key's accrued rejections so it
 * can be proposed again. A distinct event kind (not a lifecycle stage); the
 * dedup-key is stored directly as the target (dedup-keys never contain "::").
 */
export const UNBLACKLIST_EVENT = "proposal-unblacklisted";

/** Record an operator un-blacklist for a dedup-key. */
export function recordUnblacklist(db: DatabaseSync, dedupKey: string, timestamp: string): void {
  appendEvent(db, { event: UNBLACKLIST_EVENT, timestamp, targetId: dedupKey, scope: null, evidenceRef: null });
}

/**
 * Rejection counts that reset on un-blacklist: per dedup-key, the number of
 * `proposal-rejected` events recorded AFTER its most recent un-blacklist (all
 * rejections if it was never un-blacklisted). This is the count blacklist
 * classification uses, so an un-blacklist hands a key a clean slate while later
 * rejections re-accrue toward a fresh threshold.
 */
export function effectiveRejectionCounts(db: DatabaseSync): Map<string, number> {
  const lastUnblacklist = new Map<string, string>();
  for (const event of queryEvents(db, { event: UNBLACKLIST_EVENT })) {
    // newest-first: keep the most recent un-blacklist per key
    if (!lastUnblacklist.has(event.targetId)) lastUnblacklist.set(event.targetId, event.timestamp);
  }
  const counts = new Map<string, number>();
  for (const event of allFunnelEvents(db)) {
    if (event.event !== FUNNEL_EVENTS.rejected) continue;
    const { dedupKey } = decodeTarget(event.targetId);
    const cutoff = lastUnblacklist.get(dedupKey);
    if (cutoff && event.timestamp <= cutoff) continue; // rejected at/before the un-blacklist: cleared
    counts.set(dedupKey, (counts.get(dedupKey) ?? 0) + 1);
  }
  return counts;
}
