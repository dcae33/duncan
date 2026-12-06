/**
 * Spec template engine.
 * Renders structured spec data into markdown matching the create-spec.md format.
 */

export interface RequirementData {
  /** FR-XXX identifier (e.g. "FR-001") */
  id: string;
  /** Short name for the requirement */
  name: string;
  /** Description of what the system must do */
  description: string;
  /** Verification criteria — specific, testable */
  acceptance: string;
}

/** A whole-work outcome the operator judges the spec by, distinct from per-FR acceptance. */
export interface SuccessCriterionData {
  /** SC-XXX identifier (e.g. "SC-001") */
  id: string;
  /** The outcome, stated so the operator can observe it */
  outcome: string;
  /** How it is observed: a command, a route, a capture, a document */
  observedBy: string;
}

export interface InterfaceContracts {
  /** What this exposes to other features/systems */
  provides: string;
  /** What this depends on from other features/systems */
  consumes: string;
}

export interface SpecData {
  /** Spec title */
  name: string;
  /** Status: draft | approved | implemented */
  status?: string;
  /** Created date string (defaults to today) */
  created?: string;
  /** Plans reference (populated when plans are created) */
  plans?: string;
  /** 1-2 sentences: what this feature achieves */
  objective: string;
  /** Success criteria (optional: specs written before them have none, and render unchanged) */
  successCriteria?: SuccessCriterionData[];
  /** Actors with role/description */
  actors: Array<{ name: string; description: string }>;
  /** Functional requirements with FR-XXX IDs */
  requirements: RequirementData[];
  /** Non-functional requirements */
  constraints: string[];
  /** Interface contracts */
  interfaces: InterfaceContracts;
  /** Open questions needing clarification (optional — a spec may have none). */
  openQuestions?: string[];
}

const SC_DECLARATION = /^- \*\*(SC-\d{3})\*\*:/gm;

/** Extract the success-criterion ids a spec declares (e.g. `- **SC-001**: ...`). */
export function extractScIds(specContent: string): string[] {
  return [...specContent.matchAll(SC_DECLARATION)].map((match) => match[1]);
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function renderSpec(data: SpecData): string {
  const lines: string[] = [];

  lines.push(`# ${data.name}`);
  lines.push("");
  lines.push(`**Status**: ${data.status ?? "draft"}`);
  lines.push(`**Created**: ${data.created ?? todayDate()}`);
  lines.push(`**Plans**: ${data.plans ?? "(populated when plans are created)"}`);
  lines.push("");

  // Objective
  lines.push("## Objective");
  lines.push(data.objective);
  lines.push("");

  // Success Criteria render only when present, so a spec without them renders exactly as before.
  const criteria = data.successCriteria ?? [];
  if (criteria.length > 0) {
    lines.push("## Success Criteria");
    for (const criterion of criteria) {
      lines.push(`- **${criterion.id}**: ${criterion.outcome}`);
      lines.push(`  Observed by: ${criterion.observedBy}`);
    }
    lines.push("");
  }

  // Actors
  lines.push("## Actors");
  if (data.actors.length === 0) {
    lines.push("- (none specified)");
  } else {
    for (const actor of data.actors) {
      lines.push(`- **${actor.name}**: ${actor.description}`);
    }
  }
  lines.push("");

  // Functional Requirements
  lines.push("## Functional Requirements");
  lines.push("");
  for (const req of data.requirements) {
    lines.push(`### ${req.id}: ${req.name}`);
    lines.push(req.description);
    lines.push(`**Acceptance**: ${req.acceptance}`);
    lines.push("");
  }

  // Constraints
  lines.push("## Constraints");
  if (data.constraints.length === 0) {
    lines.push("- (none specified)");
  } else {
    for (const constraint of data.constraints) {
      lines.push(`- ${constraint}`);
    }
  }
  lines.push("");

  // Interface Contracts
  lines.push("## Interface Contracts");
  lines.push(`**Provides**: ${data.interfaces.provides || "(none)"}`);
  lines.push(`**Consumes**: ${data.interfaces.consumes || "(none)"}`);
  lines.push("");

  // Open Questions
  lines.push("## Open Questions");
  const openQuestions = data.openQuestions ?? [];
  if (openQuestions.length === 0) {
    lines.push("- (none)");
  } else {
    for (const question of openQuestions) {
      lines.push(`- [NEEDS CLARIFICATION] ${question}`);
    }
  }
  lines.push("");

  return lines.join("\n");
}
