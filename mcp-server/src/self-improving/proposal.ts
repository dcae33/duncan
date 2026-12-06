import { z } from "zod";

/**
 * The single structure every self-improvement proposal uses.
 *
 * Phase-0 contract only: this defines and validates the shape that producers
 * (wrap-up, validate, plan-review, ...) will later emit against and the approval
 * surface will consume uniformly. Nothing here observes, proposes, or persists.
 */

/** The closed set of proposal types. Extending it is a constitution-level change. */
export const PROPOSAL_TYPES = [
  "skill-create",
  "skill-patch",
  "memory-fact",
  "profile-fact",
  "convention-rule",
  "decay",
] as const;

export type ProposalType = (typeof PROPOSAL_TYPES)[number];

/** Which substrate layer a proposal belongs to (see routing.ts for the mapping). */
export const PROPOSAL_LAYERS = ["product", "personal"] as const;
export type ProposalLayer = (typeof PROPOSAL_LAYERS)[number];

/**
 * A single operator-grounded evidence reference. Evidence is always grounded in
 * something the operator did or said (a correction, an approval, a repeated
 * workflow) — never in the agent's own assertions.
 */
const evidenceSchema = z.object({
  /** What kind of signal this is (e.g. "operator-correction", "repeated-workflow"). */
  kind: z.string().min(1),
  /** A pointer to where the signal came from (session id, file, telemetry event ref). */
  ref: z.string().min(1),
  /** Optional human-readable note describing the observation. */
  note: z.string().optional(),
});

export type ProposalEvidence = z.infer<typeof evidenceSchema>;

/**
 * How a skill-patch lands on the existing playbook body. A patch is additive by
 * default: a one-paragraph amendment must never replace a whole playbook (the
 * 2026-09-25 /wrap-up clobber). `replace` is the only destructive mode and must
 * be asked for explicitly; it still refuses to shrink the body by more than half
 * unless `allowShrink` is also set.
 */
export const PATCH_MODES = ["append", "section", "replace"] as const;
export type PatchMode = (typeof PATCH_MODES)[number];

const patchSchema = z
  .object({
    /** append (absent = append) adds at the end; section adds at the end of `anchor`'s section; replace swaps the body. */
    mode: z.enum(PATCH_MODES).optional(),
    /** Heading text (with or without the leading #s) that a `section` patch lands under. */
    anchor: z.string().min(1).optional(),
    /** Lets a `replace` patch shrink the body below half its original length. */
    allowShrink: z.boolean().optional(),
  })
  .refine((patch) => patch.mode !== "section" || patch.anchor !== undefined, {
    message: "a section patch needs an anchor heading",
    path: ["anchor"],
  });

export type ProposalPatch = z.infer<typeof patchSchema>;

export const proposalSchema = z.object({
  /** The proposal type — one of the closed PROPOSAL_TYPES set. */
  type: z.enum(PROPOSAL_TYPES),
  /** The file or identifier the proposal acts on. */
  target: z.string().min(1),
  /** The proposed change: full content for a create, or a patch/diff for an edit. */
  change: z.string().min(1),
  /** Operator-grounded evidence; at least one reference is required. */
  evidence: z.array(evidenceSchema).min(1, "a proposal needs at least one evidence reference"),
  /** Stable key used to dedupe repeated proposals across sessions. */
  dedupKey: z.string().min(1),
  /** Confidence in [0, 1]. Labeling is refined by evidence gating (gating.ts). */
  confidence: z.number().min(0).max(1),
  /** Destination layer. Must agree with routing.ts; personal never resolves to product. */
  layer: z.enum(PROPOSAL_LAYERS),
  /** skill-patch only: where the change lands. Absent = append. */
  patch: patchSchema.optional(),
  /** skill-create only: the discovery description written to the skill's frontmatter (required there). */
  description: z.string().min(1).optional(),
});

export type Proposal = z.infer<typeof proposalSchema>;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/** Flatten a Zod error into the project's `path: message` string list. */
function collectZodErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

/**
 * Validate an unknown value against the proposal schema.
 * Returns the project-standard { valid, errors } result.
 */
export function validateProposal(data: unknown): ValidationResult {
  const result = proposalSchema.safeParse(data);
  if (result.success) return { valid: true, errors: [] };
  return { valid: false, errors: collectZodErrors(result.error) };
}
