/**
 * Evidence labeling — usage-earned model.
 *
 * The loop does NOT gate a candidate out for being a single occurrence. Cross-
 * session occurrences are not persisted, so a pre-add count threshold is
 * unreachable and would silently drop first sightings. Instead, every operator-
 * grounded candidate (>= 1 evidence reference) is surfaced; permanence is earned
 * *after* it is added, through real usage (see usage.ts / the provisional flag).
 *
 * The threshold survives only as a confidence *label* (single vs reinforced) and
 * a forward-looking auto-eligibility hint — never as a visibility gate.
 */

/** Threshold at/above which a candidate is labeled "reinforced" (tunable). */
export const DEFAULT_EVIDENCE_THRESHOLD = 2;

export type ConfidenceLabel = "reinforced" | "single";

export interface EvidenceInput {
  /** Number of independent operator-grounded occurrences for this candidate. */
  occurrences: number;
  /**
   * Producer flag marking a high-salience observation. Advisory only now: single
   * sightings already surface, so this no longer affects visibility — callers may
   * use it for ranking. Kept for compatibility.
   */
  importanceFlag?: boolean;
}

export interface GateDecision {
  /** Whether the operator sees this candidate. Always true under the usage-earned model. */
  surfaced: boolean;
  /** Forward-looking hint: reinforced candidates could one day auto-apply. Not a gate. */
  autoEligible: boolean;
  /** Confidence label for the operator: a single sighting or a reinforced one. */
  confidence: ConfidenceLabel;
}

/**
 * Label a candidate by its evidence. Never hides it for being a single
 * occurrence — surfaced is always true.
 */
export function gateEvidence(
  input: EvidenceInput,
  threshold: number = DEFAULT_EVIDENCE_THRESHOLD,
): GateDecision {
  const reinforced = input.occurrences >= threshold;
  return {
    surfaced: true,
    autoEligible: reinforced,
    confidence: reinforced ? "reinforced" : "single",
  };
}
