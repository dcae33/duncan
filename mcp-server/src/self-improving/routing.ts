import { type ProposalType, type ProposalLayer } from "./proposal.js";

/**
 * Layer routing — the uniquely-ours safeguard.
 *
 * The product layer (codebases/main) and the personal layer (the operator's
 * parent repo: profile + memory) must never re-entangle. This module makes the
 * type→layer mapping deterministic and total, and makes it *structurally*
 * impossible for a personal-typed proposal to resolve to product: personal types
 * are a frozen set, and the only code path for them returns "personal".
 */

/** Proposal types whose output is personal data. This set is the boundary. */
const PERSONAL_TYPES: ReadonlySet<ProposalType> = new Set<ProposalType>([
  "memory-fact",
  "profile-fact",
]);

/** Proposal types whose output is product (skills / conventions / quality rules). */
const PRODUCT_TYPES: ReadonlySet<ProposalType> = new Set<ProposalType>([
  "skill-create",
  "skill-patch",
  "convention-rule",
]);

/**
 * Resolve the destination layer for a proposal type. Total over the closed
 * ProposalType set. `decay` is meta — it acts on an existing item, so it routes
 * to wherever that item already lives; callers must pass the decayed item's own
 * layer. We surface that by requiring an explicit layer for `decay` and refusing
 * to guess.
 */
export function routeLayer(type: ProposalType, decayTargetLayer?: ProposalLayer): ProposalLayer {
  if (PERSONAL_TYPES.has(type)) {
    // The only return path for personal types — there is no branch that yields "product".
    return "personal";
  }
  if (PRODUCT_TYPES.has(type)) {
    return "product";
  }
  // type === "decay": follow the target item's existing layer.
  if (decayTargetLayer) {
    return decayTargetLayer;
  }
  throw new Error(`routeLayer: "decay" proposals require the target item's layer to be supplied`);
}

/**
 * Validate that a proposal's declared `layer` agrees with the canonical routing
 * for its type. Guards against a producer hand-setting layer="product" on a
 * personal-typed proposal.
 */
export function isLayerConsistent(
  type: ProposalType,
  declaredLayer: ProposalLayer,
  decayTargetLayer?: ProposalLayer,
): boolean {
  if (type === "decay") {
    // decay inherits the target's layer; the declared layer must match it when known.
    return decayTargetLayer ? declaredLayer === decayTargetLayer : true;
  }
  return routeLayer(type) === declaredLayer;
}
