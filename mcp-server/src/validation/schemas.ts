import { z } from "zod";
import { assessProof } from "./verify-quality.js";

// ---------------------------------------------------------------------------
// Spec schemas
// ---------------------------------------------------------------------------

const frIdPattern = /^FR-\d{3}$/;
const scIdPattern = /^SC-\d{3}$/;

const actorSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
});

const requirementSchema = z.object({
  id: z.string().regex(frIdPattern, "Requirement ID must match FR-XXX pattern (e.g. FR-001)"),
  name: z.string().min(1),
  description: z.string().min(1),
  acceptance: z.string().min(1),
});

const interfacesSchema = z.object({
  provides: z.union([z.string(), z.array(z.string())]),
  consumes: z.union([z.string(), z.array(z.string())]),
});

// A spec success criterion: the whole-work outcome the operator judges by, distinct from per-FR
// acceptance. Optional in the schema so specs written before it parse unchanged; the create path
// requires it (see ValidateOptions).
const successCriterionSchema = z.object({
  id: z.string().regex(scIdPattern, "Success criterion ID must match SC-XXX pattern (e.g. SC-001)"),
  outcome: z.string().min(1),
  observedBy: z.string().min(1),
});

const specSchema = z.object({
  objective: z.string().min(1),
  successCriteria: z.array(successCriterionSchema).min(1).optional(),
  actors: z.array(actorSchema).min(1),
  requirements: z.array(requirementSchema).min(1),
  constraints: z.array(z.string()).min(1),
  interfaces: interfacesSchema,
  openQuestions: z.array(z.string()).optional(),
});

/**
 * Validate that FR IDs are sequential starting from FR-001.
 */
function validateFrSequence(requirements: Array<{ id: string }>): string[] {
  const errors: string[] = [];
  for (let i = 0; i < requirements.length; i++) {
    const expected = `FR-${String(i + 1).padStart(3, "0")}`;
    if (requirements[i].id !== expected) {
      errors.push(
        `Requirement at index ${i} has id "${requirements[i].id}", expected "${expected}" (FR IDs must be sequential)`
      );
    }
  }
  return errors;
}

/**
 * Validate that SC IDs are sequential starting from SC-001.
 */
function validateScSequence(criteria: Array<{ id: string }>): string[] {
  const errors: string[] = [];
  for (let i = 0; i < criteria.length; i++) {
    const expected = `SC-${String(i + 1).padStart(3, "0")}`;
    if (criteria[i].id !== expected) {
      errors.push(
        `successCriteria at index ${i} has id "${criteria[i].id}", expected "${expected}" (SC IDs must be sequential)`
      );
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Plan schemas
// ---------------------------------------------------------------------------

const taskIdPattern = /^P\d+\.\d+$/;

/** Control-posture levels (domains/it/control-posture.md). */
export const POSTURE_LEVELS = ["autopilot", "standard", "review", "driver"] as const;

const postureSchema = z.enum(POSTURE_LEVELS, {
  error: `posture must be one of: ${POSTURE_LEVELS.join(", ")}`,
});

/** The longest reason a plan's posture takes, on its one line. */
export const POSTURE_REASON_LIMIT = 600;

const postureReasonSchema = z.string().superRefine((reason, context) => {
  const problem = /[\r\n]/.test(reason)
    ? "holds more than one line: write the reason for the posture on one line"
    : reason.trim() === ""
      ? "holds only blanks: say what the work touches and why the posture fits it"
      : reason.length > POSTURE_REASON_LIMIT
        ? `holds ${reason.length} characters: write the reason for the posture in at most ${POSTURE_REASON_LIMIT}`
        : null;
  if (problem !== null) context.addIssue({ code: "custom", message: `postureReason ${problem}` });
});

/**
 * Whether a plan's work involves UI, so the workflow can load the project's design system and run the
 * adherence check instead of relying on anyone remembering to.
 *
 * `mixed` exists because most real plans are: a task adding a component sits beside one wiring a
 * service. Without it, a plan either overclaims and surfaces a design system to tasks that have no use
 * for it, or underclaims and the mode never fires for the tasks that needed it.
 *
 * `explore` is UI work whose departure from the project's conventions was decided at planning time:
 * the page that should not look like anything else in the project yet and still has to look like the
 * institution. It loads the design system in full and is checked against the families the design
 * system declares as fundamental. It is **not** an opt-out — `none` is how you say the work is not UI,
 * and reaching for it to silence findings on work that is plainly UI both withholds the design system
 * where it is most useful and records something false.
 */
export const UI_WORK_LEVELS = ["none", "mixed", "ui", "explore"] as const;

const uiWorkSchema = z.enum(UI_WORK_LEVELS, {
  error: `uiWork must be one of: ${UI_WORK_LEVELS.join(", ")}`,
});

/**
 * Whether a task writes text for people to read: a page, a guide, a report, a mail, the copy of a
 * screen. Its claim then hands over the guide on writing. Notes, plans, comments and commit messages
 * are no such text. There is no level between the two: a plan of both kinds says it on its tasks.
 */
export const TEXT_WORK_LEVELS = ["none", "text"] as const;
export type TextWorkLevel = (typeof TEXT_WORK_LEVELS)[number];

const textWorkSchema = z.enum(TEXT_WORK_LEVELS, {
  error: `textWork must be one of: ${TEXT_WORK_LEVELS.join(", ")}`,
});

/**
 * What a task does to behaviour. Unsaid, it makes new behaviour. `fix` mends a fault, and its proof is
 * run a second time on the code from before, where it has to fail. `keeps` is a refactor, a clean-up or the update of a package: the tests that
 * were there pass before and after, and the task names its aim apart. `both` does each and proves each.
 */
export const BEHAVIOUR_KINDS = ["new", "fix", "keeps", "both"] as const;
export type BehaviourKind = (typeof BEHAVIOUR_KINDS)[number];
/** The words that leave a task's aim to the second reader's look, in place of a command. */
export const SECOND_READER = "second reader";

const taskSchema = z.object({
  task: z.string().regex(taskIdPattern, "Task ID must match P{n}.{n} pattern (e.g. P1.1)"),
  name: z.string().min(1),
  files: z.array(z.string()),
  owner: z.string().min(1),
  // Per-task UI-work override. Mixed plans are the common case, so the task field is what makes a
  // plan-level declaration usable rather than a blunt instrument.
  uiWork: uiWorkSchema.optional(),
  // Per-task text-work declaration, before the plan's.
  textWork: textWorkSchema.optional(),
  behaviour: z.enum(BEHAVIOUR_KINDS, { error: `behaviour must be one of: ${BEHAVIOUR_KINDS.join(", ")}` }).optional(),
  // What work that keeps behaviour is for, and how that is seen: a command that tells old from new, or the second reader.
  aim: z.string().min(1).optional(),
  aimSeen: z.string().min(1).optional(),
  // Per-task design-system override, for the task built against a partner's system. Same granularity
  // as uiWork above and for the same reason: a plan is a mixed unit of work.
  designSystem: z.string().min(1).optional(),
  // assignee is single-user dead weight (v0.6.2+). Tolerated when present in old
  // plans, never required or emitted.
  assignee: z.string().nullable().optional(),
  parallel: z.boolean(),
  // Optional per-task posture override; absent falls through the resolution
  // chain (task > plan > project.md > standard), so old plans parse unchanged.
  posture: postureSchema.optional(),
  blockedBy: z.array(z.string()),
  implements: z.array(z.string().regex(frIdPattern, "implements entries must match FR-XXX pattern")),
  action: z.string().min(1),
  verify: z.string().min(1),
  done: z.string().min(1),
});

const phaseSchema = z.object({
  name: z.string().min(1),
  tasks: z.array(taskSchema).min(1),
});

// A contracts entry: one named structure or interface with a one-line description.
const contractEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
});

// Both keys optional and empties tolerated — the contracts-first advisory, not
// the schema, is the nudge layer for driver-posture plans.
const contractsSchema = z.object({
  structures: z.array(contractEntrySchema).optional(),
  interfaces: z.array(contractEntrySchema).optional(),
});

// A Done When entry: one observable outcome for this milestone, optionally naming the spec success
// criteria it meets. Optional in the schema so legacy plans parse unchanged; the create path requires it.
const doneWhenEntrySchema = z.object({
  outcome: z.string().min(1),
  meets: z.array(z.string().regex(scIdPattern, "meets entries must match SC-XXX pattern")).optional(),
  command: z.string().min(1).optional(),
  look: z.object({ open: z.string().min(1), see: z.string().min(1) }).optional(),
});

const planSchema = z.object({
  phases: z.array(phaseSchema).min(1),
  doneWhen: z.array(doneWhenEntrySchema).min(1).optional(),
  // Optional plan-level posture; same fall-through as the task field.
  posture: postureSchema.optional(),
  // Optional reason for the plan's posture, written on a line of its own under the Posture line.
  postureReason: postureReasonSchema.optional(),
  // Optional plan-level UI-work declaration; absent parses exactly as before.
  uiWork: uiWorkSchema.optional(),
  // Optional plan-level text-work declaration; absent parses exactly as before.
  textWork: textWorkSchema.optional(),
  // Optional plan-level design-system override, sitting on top of the project's own declaration. A
  // plan naming nothing resolves to the project's design system exactly as today.
  designSystem: z.string().min(1).optional(),
  // Optional contracts-first declaration; absent parses unchanged.
  contracts: contractsSchema.optional(),
  // Must-not-break commands; the create-plan gate rejects prose entries.
  invariants: z.array(z.string().min(1)).optional(),
});

/**
 * Cross-phase validation: unique task IDs, valid blockedBy refs, parallel file safety.
 */
function validatePlanCrossRefs(
  phases: Array<{ name: string; tasks: Array<{ task: string; parallel: boolean; files: string[]; blockedBy: string[]; behaviour?: BehaviourKind; aim?: string; aimSeen?: string }> }>
): string[] {
  const errors: string[] = [];

  for (const t of phases.flatMap((phase) => phase.tasks)) {
    if ((t.behaviour === "keeps" || t.behaviour === "both") && (t.aim === undefined || t.aimSeen === undefined)) {
      errors.push(`Task "${t.task}" keeps behaviour: name its aim and how it is seen (aimSeen: a command that tells old from new, or "${SECOND_READER}")`);
    }
    if (t.aimSeen !== undefined && t.aimSeen !== SECOND_READER) {
      const proof = assessProof(t.aimSeen);
      if (!proof.runnable) errors.push(`Task "${t.task}" aimSeen is refused: ${proof.reason}`);
    }
  }
  const allTaskIds = new Set<string>();
  const duplicates: string[] = [];

  // Collect all task IDs and detect duplicates.
  for (const phase of phases) {
    for (const t of phase.tasks) {
      if (allTaskIds.has(t.task)) {
        duplicates.push(t.task);
      }
      allTaskIds.add(t.task);
    }
  }
  for (const dup of duplicates) {
    errors.push(`Duplicate task ID: "${dup}"`);
  }

  // Validate blockedBy references.
  for (const phase of phases) {
    for (const t of phase.tasks) {
      for (const ref of t.blockedBy) {
        if (!allTaskIds.has(ref)) {
          errors.push(`Task "${t.task}" blockedBy references unknown task "${ref}"`);
        }
      }
    }
  }

  // Parallel file safety: tasks marked parallel within the same phase must not share files.
  for (const phase of phases) {
    const parallelTasks = phase.tasks.filter((t) => t.parallel);
    for (let i = 0; i < parallelTasks.length; i++) {
      for (let j = i + 1; j < parallelTasks.length; j++) {
        const shared = parallelTasks[i].files.filter((f) =>
          parallelTasks[j].files.includes(f)
        );
        if (shared.length > 0) {
          errors.push(
            `Parallel tasks "${parallelTasks[i].task}" and "${parallelTasks[j].task}" share files: ${shared.join(", ")}`
          );
        }
      }
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// State schemas
// ---------------------------------------------------------------------------

const metaStateSchema = z.object({
  version: z.number(),
  lastUpdated: z.string().min(1),
  activeMilestones: z.array(z.string()),
});

const taskStatusSchema = z.enum(["pending", "in_progress", "done"]);

const milestoneTaskStateSchema = z.object({
  status: taskStatusSchema,
  // Tolerated for backward compatibility with pre-v0.6.2 milestone YAMLs; not
  // written by the single-user workflow anymore.
  assignee: z.string().nullable().optional(),
  blocker: z.string().optional(),
});

const milestoneStateSchema = z.object({
  milestone: z.string().min(1),
  plan: z.string().min(1),
  tasks: z.record(z.string(), milestoneTaskStateSchema),
});

// ---------------------------------------------------------------------------
// Exported validation functions
// ---------------------------------------------------------------------------

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function collectZodErrors(result: { success: boolean; error?: z.ZodError }): string[] {
  if (result.success || !result.error) return [];
  return result.error.issues.map((issue: z.ZodIssue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

/**
 * Requiredness of the done-criteria fields. They are required for a new spec or plan only, so the
 * create commands opt in and anything validating an existing artifact's shape does not.
 */
export interface ValidateOptions {
  requireDoneCriteria?: boolean;
}

export function validateSpec(data: unknown, options: ValidateOptions = {}): ValidationResult {
  const result = specSchema.safeParse(data);
  const errors = collectZodErrors(result);

  // Additional FR and SC sequence checks if basic parsing succeeded.
  if (result.success) {
    errors.push(...validateFrSequence(result.data.requirements));
    if (result.data.successCriteria) {
      errors.push(...validateScSequence(result.data.successCriteria));
    } else if (options.requireDoneCriteria) {
      errors.push("successCriteria: required for a new spec (at least one SC-001 entry with outcome and observedBy)");
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validatePlan(data: unknown, options: ValidateOptions = {}): ValidationResult {
  const result = planSchema.safeParse(data);
  const errors = collectZodErrors(result);

  // Cross-reference checks if basic parsing succeeded.
  if (result.success) {
    errors.push(...validatePlanCrossRefs(result.data.phases));
    if (result.data.postureReason !== undefined && result.data.posture === undefined) {
      errors.push(`postureReason is given with no posture: name the level in posture (${POSTURE_LEVELS.join(", ")}) that the reason is for`);
    }
    if (!result.data.doneWhen && options.requireDoneCriteria) {
      errors.push("doneWhen: required for a new plan (at least one entry with an observable outcome)");
    }
    if (options.requireDoneCriteria) {
      for (const [index, entry] of (result.data.doneWhen ?? []).entries()) {
        if (entry.command === undefined && entry.look === undefined) {
          errors.push(`doneWhen.${index}: say how it is seen, a command or a look by the person (look: open and see)`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateMetaState(data: unknown): ValidationResult {
  const result = metaStateSchema.safeParse(data);
  const errors = collectZodErrors(result);
  return { valid: errors.length === 0, errors };
}

export function validateMilestoneState(data: unknown): ValidationResult {
  const result = milestoneStateSchema.safeParse(data);
  const errors = collectZodErrors(result);
  return { valid: errors.length === 0, errors };
}

// Re-export schemas for direct use if needed.
export {
  specSchema,
  planSchema,
  metaStateSchema,
  milestoneStateSchema,
  taskSchema,
  phaseSchema,
  requirementSchema,
  actorSchema,
  successCriterionSchema,
  doneWhenEntrySchema,
};
