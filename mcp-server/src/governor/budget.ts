/**
 * The context governor's budget rule — the neutral half of the budget trigger.
 *
 * A session's context (input plus cache read plus cache creation of its latest API message) is
 * compared against the soft cap. The steps are the cap and every further 100k above it; a context
 * past a step not yet warned warns once, naming the step reached. Below or at the cap nothing
 * happens, the same step never warns twice, and a context that drops (the host compacted) and
 * climbs again warns only past a step it has not warned yet.
 *
 * Pure on purpose: the host adapter owns reading the live context and remembering the highest step
 * warned; this module owns only the decision and the one line the agent is shown.
 */

/** The distance between warning steps above the cap. */
export const BUDGET_STEP = 100_000;

/** The warning line's length budget: about 60 tokens of English prose (a little over four characters a token). */
export const WARNING_LINE_MAX_CHARS = 260;

/** The soft cap when neither the file nor the environment sets a usable one. */
export const DEFAULT_CONTEXT_SOFT_CAP = 300_000;

/** The environment variable that overrides the file's soft cap for one session. */
export const CONTEXT_SOFT_CAP_ENV = "AI_CONTEXT_SOFT_CAP";

/** A usable cap is a positive whole number of tokens, given as a number or a numeric string. */
function usableCap(value: unknown): number | null {
  const parsed =
    typeof value === "number" ? value
    : typeof value === "string" && value.trim() !== "" ? Number(value)
    : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * The soft cap: the environment value when usable, else the file's when usable, else the default.
 * An unusable value at either layer is skipped rather than failing, since a hook reads this.
 */
export function resolveContextSoftCap(fileValue: unknown, envValue: string | undefined): number {
  return usableCap(envValue) ?? usableCap(fileValue) ?? DEFAULT_CONTEXT_SOFT_CAP;
}

export interface BudgetInput {
  /** The current context in tokens. */
  context: number;
  /** The soft cap in tokens. */
  cap: number;
  /** The highest step already warned in this session, or null when none has been. */
  highestWarned: number | null;
}

export interface BudgetDecision {
  warn: boolean;
  /** The highest step the context is past, or null when it is not past the cap. */
  step: number | null;
}

/** The highest step a context is past: the cap or a further 100k above it, or null at or below the cap. */
export function stepReached(context: number, cap: number): number | null {
  if (!(context > cap)) return null;
  return cap + (Math.ceil((context - cap) / BUDGET_STEP) - 1) * BUDGET_STEP;
}

/** Warn when the context is past a step higher than any already warned. */
export function decideBudget(input: BudgetInput): BudgetDecision {
  const step = stepReached(input.context, input.cap);
  if (step === null) return { warn: false, step: null };
  const warn = input.highestWarned === null || step > input.highestWarned;
  return { warn, step };
}

export interface WarningLineInput {
  context: number;
  cap: number;
  /** The milestone being worked on, when the adapter knows it. */
  milestone?: string;
}

const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`;

/**
 * The one line injected at a crossing. With a milestone it names it; without one the adapter cannot
 * tell whether the agent is on a milestone, so the line carries both instructions and the agent,
 * which knows, follows the one that applies.
 */
export function warningLine(input: WarningLineInput): string {
  const head = `Context ${thousands(input.context)}, past the ${thousands(input.cap)} soft cap:`;
  if (input.milestone !== undefined && input.milestone !== "") {
    return (
      `${head} add pending notes to your part of the working-notes file, run checkpoint with ` +
      `handoff true for ${input.milestone}, give the operator its resumePrompt, then stop.`
    );
  }
  return (
    `${head} on a milestone, add pending notes to your part of its working-notes file, run ` +
    `checkpoint with handoff true, give the operator its resumePrompt and stop; otherwise stop at ` +
    `a natural point and suggest a fresh session.`
  );
}

/**
 * Who sees the warning line. Off by default (operator decision 2026-10-19: organic session growth
 * is acceptable and the status line is the governor's main surface); `subagents` warns only
 * subagents, which the implementer context budget in agent-rules relies on; `on` warns every session.
 */
export type ContextBudgetWarning = "off" | "subagents" | "on";

/** The warning setting when neither the file nor the environment sets a usable one. */
export const DEFAULT_CONTEXT_BUDGET_WARNING: ContextBudgetWarning = "off";

/** The environment variable that overrides the file's warning setting for one session. */
export const CONTEXT_BUDGET_WARNING_ENV = "AI_CONTEXT_BUDGET_WARNING";

/** A usable setting is one of the three names; a boolean reads as on or off. */
function usableWarning(value: unknown): ContextBudgetWarning | null {
  if (value === true) return "on";
  if (value === false) return "off";
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return name === "off" || name === "subagents" || name === "on" ? name : null;
}

/**
 * The warning setting: the environment value when usable, else the file's when usable, else off.
 * As with the cap, an unusable value at either layer is skipped rather than failing.
 */
export function resolveContextBudgetWarning(fileValue: unknown, envValue: string | undefined): ContextBudgetWarning {
  return usableWarning(envValue) ?? usableWarning(fileValue) ?? DEFAULT_CONTEXT_BUDGET_WARNING;
}
