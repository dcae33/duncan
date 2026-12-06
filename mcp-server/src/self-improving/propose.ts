import { validateProposal, type Proposal, type ProposalLayer } from "./proposal.js";
import { routeLayer, isLayerConsistent } from "./routing.js";
import { checkConstitution } from "./constitution.js";
import { classifyAgainstSubstrate, type DedupClass } from "./dedup.js";
import { gateEvidence, type GateDecision, DEFAULT_EVIDENCE_THRESHOLD } from "./gating.js";
import { autonomyFor, type AutonomyConfig, type AutonomyLevel } from "./autonomy.js";

/**
 * The propose pipeline — turns a batch of candidate proposals into a ranked,
 * deduped approve-list the operator can review.
 *
 * Each candidate flows through the Phase 0 contracts in order: validate →
 * route layer → constitution check → dedup classify → evidence gate → autonomy.
 * Invalid candidates are reported with reasons, never dropped. Results are
 * ordered strongest-first so the operator sees the best candidates at the top.
 *
 * This is the producer side of the loop; nothing here writes. Application is
 * apply.ts, gated on explicit operator approval.
 */

export type Disposition =
  | "surfaced"    // ready for operator review (strongest first)
  | "suppressed"  // recently rejected once — held back to avoid nagging (importance-flag can override)
  | "blacklisted" // rejected repeatedly past the threshold — hard-suppressed; the importance-flag does NOT override
  | "duplicate"   // already present in the substrate — skip
  | "rejected";   // invalid / constitution-protected / mis-routed

export interface ProposalEvaluation {
  status: Disposition;
  /** Why it was rejected (validation errors, constitution, mis-route). */
  reason?: string;
  /** The original candidate, for traceability. */
  raw: unknown;
  /** Parsed proposal when valid. */
  proposal?: Proposal;
  /** Canonical destination layer. */
  layer?: ProposalLayer;
  /** new / patch / duplicate against the substrate. */
  classification?: DedupClass;
  /** The existing file this would patch/duplicate, when applicable. */
  match?: string;
  /** Evidence-gating outcome. */
  gate?: GateDecision;
  /** Autonomy level for this proposal's type. */
  autonomy?: AutonomyLevel;
  /** The operator rejected this dedup-key before (still shown if importance-flagged). */
  previouslyRejected?: boolean;
}

/** Anything offering set-membership: a Set, or the Map from rejectedDedupKeys. */
export interface KeyLookup {
  has(key: string): boolean;
}

export interface ProposeOptions {
  /** Existing substrate files to dedup against (memory/profile/skills). */
  substrateFiles?: string[];
  /** Per-type autonomy config (defaults to all always-ask). */
  autonomy?: AutonomyConfig;
  /** Evidence threshold (defaults to the Phase 0 default of 2). */
  threshold?: number;
  /** Dedup-keys the operator recently rejected (from funnel telemetry). */
  rejectedKeys?: KeyLookup;
  /** Dedup-keys blacklisted by repeat rejection — hard-suppressed over the importance-flag. */
  blacklistedKeys?: KeyLookup;
}

export interface ProposeResult {
  items: ProposalEvaluation[];
}

/** A candidate may carry a producer importance flag alongside the proposal fields. */
function readImportanceFlag(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && (raw as { importanceFlag?: unknown }).importanceFlag === true;
}

/** Rank surfaced items strongest-first: auto-eligible, then confidence, then evidence count. */
function strength(item: ProposalEvaluation): number {
  const autoEligible = item.gate?.autoEligible ? 1 : 0;
  const confidence = item.proposal?.confidence ?? 0;
  const occurrences = item.proposal?.evidence.length ?? 0;
  return autoEligible * 1000 + confidence * 100 + occurrences;
}

const STATUS_ORDER: Record<Disposition, number> = {
  surfaced: 0,
  suppressed: 1,
  blacklisted: 2,
  duplicate: 3,
  rejected: 4,
};

/**
 * Evaluate a batch of candidate proposals. Pure: reads substrate files but
 * writes nothing.
 */
export async function propose(
  candidates: unknown[],
  options: ProposeOptions = {},
): Promise<ProposeResult> {
  const substrateFiles = options.substrateFiles ?? [];
  const autonomy: AutonomyConfig = options.autonomy ?? { levels: {} };
  const threshold = options.threshold ?? DEFAULT_EVIDENCE_THRESHOLD;

  const items: ProposalEvaluation[] = [];

  for (const raw of candidates) {
    const validation = validateProposal(raw);
    if (!validation.valid) {
      items.push({ status: "rejected", reason: validation.errors.join("; "), raw });
      continue;
    }
    const proposal = raw as Proposal;

    // Constitution: the loop may never target its own guardrails.
    const constitution = checkConstitution(proposal);
    if (!constitution.allowed) {
      items.push({ status: "rejected", reason: constitution.reason, raw, proposal });
      continue;
    }

    // Layer: the declared layer must agree with canonical routing (no leakage).
    if (!isLayerConsistent(proposal.type, proposal.layer)) {
      const canonical = proposal.type === "decay" ? proposal.layer : routeLayer(proposal.type);
      items.push({
        status: "rejected",
        reason: `layer "${proposal.layer}" does not match the canonical layer "${canonical}" for type "${proposal.type}"`,
        raw,
        proposal,
      });
      continue;
    }
    const layer = proposal.type === "decay" ? proposal.layer : routeLayer(proposal.type);

    // Dedup against the substrate.
    const dedup = await classifyAgainstSubstrate(
      { dedupKey: proposal.dedupKey, change: proposal.change },
      substrateFiles,
    );
    if (dedup.classification === "duplicate") {
      items.push({
        status: "duplicate",
        raw,
        proposal,
        layer,
        classification: dedup.classification,
        match: dedup.match,
      });
      continue;
    }

    // Evidence labeling (usage-earned model): single sightings surface; the gate
    // labels confidence (single vs reinforced) but never hides a candidate.
    const importanceFlag = readImportanceFlag(raw);
    const gate = gateEvidence(
      { occurrences: proposal.evidence.length, importanceFlag },
      threshold,
    );

    // Repeat-rejection blacklist beats everything: a key declined past the
    // threshold is hard-suppressed, and unlike soft suppression the importance-flag
    // does NOT bring it back ("I've said no repeatedly — stop proposing this").
    // Below the blacklist, the existing rejection-aware re-surfacing applies: a
    // single recent rejection is held back unless importance-flagged.
    const previouslyRejected = options.rejectedKeys?.has(proposal.dedupKey) ?? false;
    const blacklisted = options.blacklistedKeys?.has(proposal.dedupKey) ?? false;
    const status: Disposition = blacklisted
      ? "blacklisted"
      : previouslyRejected && !importanceFlag
        ? "suppressed"
        : "surfaced";

    items.push({
      status,
      raw,
      proposal,
      layer,
      classification: dedup.classification,
      match: dedup.match,
      gate,
      autonomy: autonomyFor(autonomy, proposal.type),
      ...(previouslyRejected ? { previouslyRejected: true } : {}),
    });
  }

  // Order: surfaced (strongest first), then gated, duplicate, rejected.
  items.sort((left, right) => {
    if (STATUS_ORDER[left.status] !== STATUS_ORDER[right.status]) {
      return STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
    }
    return strength(right) - strength(left);
  });

  return { items };
}
