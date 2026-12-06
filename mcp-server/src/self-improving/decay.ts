/**
 * Stale detection — the detect half of decay (the retire/archive half lives in
 * retire.ts + apply.ts).
 *
 * Flags decay candidates deterministically from lifecycle fields and a reference
 * date: a provisional item that never earned its place (use-count 0 past a trial
 * age), and an established item gone cold (unused past a staleness window). It
 * only flags — removal happens through propose/approve, never automatically.
 */

export const DEFAULT_PROVISIONAL_TRIAL_DAYS = 30;
export const DEFAULT_STALENESS_DAYS = 90;

export interface StaleItem {
  /** Path/identifier of the accreted item. */
  path: string;
  /** ISO date the item was added. */
  added?: string;
  /** ISO date the item was last used. */
  lastUsed?: string;
  /** Number of recorded uses. */
  useCount: number;
  /** Whether the item is still on trial. */
  provisional: boolean;
}

export interface DecayCandidate {
  path: string;
  reason: string;
  /** Days idle (age for never-used provisional; idle time for established). */
  idleDays: number;
}

export interface DetectOptions {
  /** Reference "now" date (passed in — no clock here, for determinism). */
  now: string;
  provisionalTrialDays?: number;
  stalenessDays?: number;
}

/** Whole days between two ISO dates; 0 if either is unparseable. */
function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.floor((to - from) / 86_400_000);
}

/**
 * Flag stale decay candidates, most-idle first. Removes nothing.
 */
export function detectStale(items: StaleItem[], options: DetectOptions): DecayCandidate[] {
  const trialDays = options.provisionalTrialDays ?? DEFAULT_PROVISIONAL_TRIAL_DAYS;
  const stalenessDays = options.stalenessDays ?? DEFAULT_STALENESS_DAYS;
  const now = options.now;

  const candidates: DecayCandidate[] = [];
  for (const item of items) {
    if (item.provisional && item.useCount === 0) {
      // Provisional that never got used: did it outlive its trial?
      const age = daysBetween(item.added ?? now, now);
      if (age > trialDays) {
        candidates.push({
          path: item.path,
          reason: `provisional: never used in ${age}d (trial ${trialDays}d)`,
          idleDays: age,
        });
      }
      continue;
    }
    if (!item.provisional) {
      // Established but cold: idle since last-used (or added if never used).
      const reference = item.lastUsed ?? item.added ?? now;
      const idle = daysBetween(reference, now);
      if (idle > stalenessDays) {
        candidates.push({
          path: item.path,
          reason: `unused for ${idle}d (staleness ${stalenessDays}d)`,
          idleDays: idle,
        });
      }
    }
  }

  candidates.sort((left, right) => right.idleDays - left.idleDays || left.path.localeCompare(right.path));
  return candidates;
}
