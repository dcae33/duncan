import { type SkillEntry } from "./skills-map.js";

/**
 * Deterministic similarity flagger — the cheap pre-filter before semantic judgment.
 *
 * Given a candidate skill, it flags existing skills that look similar by keyword
 * overlap (Jaccard over the derived keyword sets) plus a bonus when they share a
 * dedup-key sub-namespace (e.g. `skill:port-check` and `skill:port-parity`). It
 * only *flags candidates for the agent to compare* — it never decides a duplicate.
 * No ML or external index here; an FTS5 backend is a documented future upgrade.
 */

/**
 * What the flagger reads off a skill. A narrow slice of SkillEntry on purpose: the routing
 * declaration says nothing about whether two skills overlap, and a candidate being compared is not a
 * skill yet and has no declaration to give.
 */
export type Comparable = Pick<SkillEntry, "name" | "dedupKey" | "description" | "keywords">;

export const DEFAULT_SIMILARITY_THRESHOLD = 0.2;
const NAMESPACE_BONUS = 0.3;

export interface SimilarityMatch {
  entry: Comparable;
  /** Combined overlap score (keyword Jaccard + namespace bonus). */
  score: number;
  /** Whether the two dedup-keys share a sub-namespace. */
  sharedNamespace: boolean;
}

export interface FlagOptions {
  threshold?: number;
}

/** Jaccard similarity between two keyword lists. */
function jaccard(left: string[], right: string[]): number {
  if (left.length === 0 && right.length === 0) return 0;
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  let intersection = 0;
  for (const token of leftSet) {
    if (rightSet.has(token)) intersection += 1;
  }
  const union = new Set([...left, ...right]).size;
  return union === 0 ? 0 : intersection / union;
}

/** Split a dedup-key into its meaningful tokens (across `:` and `-`). */
function namespaceTokens(dedupKey: string): string[] {
  return dedupKey.toLowerCase().split(/[:\-]+/).filter(Boolean);
}

/**
 * Two keys share a sub-namespace when their first two tokens match (e.g.
 * `skill:port-check` and `skill:port-parity` → [skill, port]). The shared
 * top-level type alone (just `skill`) is not enough.
 */
function sharesNamespace(left: string, right: string): boolean {
  const leftTokens = namespaceTokens(left);
  const rightTokens = namespaceTokens(right);
  return (
    leftTokens.length >= 2 &&
    rightTokens.length >= 2 &&
    leftTokens[0] === rightTokens[0] &&
    leftTokens[1] === rightTokens[1]
  );
}

/**
 * Flag existing skills similar to the candidate, ranked strongest-first.
 * Deterministic: identical inputs produce identical output (score then name).
 */
export function flagSimilar(
  candidate: Comparable,
  existing: Comparable[],
  options: FlagOptions = {},
): SimilarityMatch[] {
  const threshold = options.threshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const matches: SimilarityMatch[] = [];

  for (const entry of existing) {
    if (entry.dedupKey === candidate.dedupKey) continue; // never flag itself
    const sharedNamespace = sharesNamespace(candidate.dedupKey, entry.dedupKey);
    const score = jaccard(candidate.keywords, entry.keywords) + (sharedNamespace ? NAMESPACE_BONUS : 0);
    if (score >= threshold) {
      matches.push({ entry, score, sharedNamespace });
    }
  }

  matches.sort((left, right) => right.score - left.score || left.entry.name.localeCompare(right.entry.name));
  return matches;
}
