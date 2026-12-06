/**
 * Repeat-rejection blacklist — the escalation layer over rejection-aware
 * re-surfacing.
 *
 * A proposal dedup-key the operator rejects once is softly suppressed (but can
 * still re-surface if importance-flagged). A key rejected *more than once*
 * crosses the blacklist threshold and is hard-suppressed — the blacklist beats
 * the importance-flag. The whole thing is DERIVED from funnel telemetry
 * (rejection counts + un-blacklist events); there is no separate blacklist store.
 *
 * This module holds the pure classifier; the un-blacklist-aware effective counts
 * and the operator un-blacklist action live alongside the funnel events.
 */

import { type DatabaseSync } from "node:sqlite";
import { effectiveRejectionCounts } from "./funnel.js";

export const DEFAULT_BLACKLIST_THRESHOLD = 2;

/**
 * The dedup-keys whose rejection count meets the blacklist threshold (default 2,
 * i.e. rejected more than once). Pure: a function of the counts + threshold, with
 * no IO. Below the threshold a key is not blacklisted.
 */
export function classifyBlacklist(
  counts: Map<string, number>,
  threshold: number = DEFAULT_BLACKLIST_THRESHOLD,
): Set<string> {
  const blacklisted = new Set<string>();
  for (const [dedupKey, count] of counts) {
    if (count >= threshold) blacklisted.add(dedupKey);
  }
  return blacklisted;
}

/**
 * The currently-blacklisted dedup-keys, honoring un-blacklist clears (reads
 * telemetry). The pure classification stays in classifyBlacklist; this is the
 * telemetry-backed convenience propose and loop-metrics consume.
 */
export function blacklistedKeys(
  db: DatabaseSync,
  threshold: number = DEFAULT_BLACKLIST_THRESHOLD,
): Set<string> {
  return classifyBlacklist(effectiveRejectionCounts(db), threshold);
}

export interface BlacklistEntry {
  dedupKey: string;
  /** Effective rejections (since the last un-blacklist) backing the blacklisting. */
  rejections: number;
}

/** Blacklisted keys with their effective rejection counts, most-rejected first. */
export function blacklistEntries(
  db: DatabaseSync,
  threshold: number = DEFAULT_BLACKLIST_THRESHOLD,
): BlacklistEntry[] {
  const counts = effectiveRejectionCounts(db);
  return [...classifyBlacklist(counts, threshold)]
    .map((dedupKey) => ({ dedupKey, rejections: counts.get(dedupKey) ?? 0 }))
    .sort((left, right) => right.rejections - left.rejections || left.dedupKey.localeCompare(right.dedupKey));
}
