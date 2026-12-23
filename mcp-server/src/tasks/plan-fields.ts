import { BEHAVIOUR_KINDS, TEXT_WORK_LEVELS, type BehaviourKind, type TextWorkLevel } from "../validation/schemas.js";

/** The text of one task's block in a plan. */
function taskBlock(planContent: string, taskId: string): string | undefined {
  // Split on task boundaries rather than matching a block with a regex: the plan is YAML-ish text and
  // a lookahead for "the next task or the end" is easy to write in a dialect the runtime does not have.
  return planContent
    .split(/^- task:/m)
    .slice(1)
    .find((candidate) => candidate.trimStart().startsWith(taskId));
}

/**
 * Resolve a declared field for one task: the task's own value if it has one, otherwise the plan's.
 *
 * One implementation for every field that falls through this way. Each new field written as its own
 * copy of this walk is another chance for two surfaces to disagree about what a plan said, which is
 * the defect the shared UI-work resolution exists to close — repeating the pattern per field would
 * reintroduce it one field at a time.
 */
function resolvePlanField(
  planContent: string,
  taskId: string,
  taskKey: string,
  planLabel: string,
): string | null {
  const taskValue = taskBlock(planContent, taskId)?.match(new RegExp(`^\\s+${taskKey}:\\s*(\\S+)`, "m"))?.[1];
  if (taskValue) return taskValue;
  return planContent.match(new RegExp(`^\\*\\*${planLabel}\\*\\*:\\s*(\\S+)`, "m"))?.[1] ?? null;
}

/**
 * Resolve a task's UI-work level: the task's own declaration if it has one, otherwise the plan's.
 *
 * Mirrors how posture falls through, so a reader meets one precedence rule rather than two.
 *
 * Lives here rather than beside `claim-task` because the adherence scan needs the same answer. Two
 * implementations of one precedence rule is how the claim payload and the scan come to disagree about
 * what a task declared, which is exactly the defect this shared home closes.
 */
export function resolveUiWork(planContent: string, taskId: string): string | null {
  return resolvePlanField(planContent, taskId, "uiWork", "UI work");
}

/**
 * Whether a task writes text for people, the task's own declaration before the plan's. Null when
 * neither declares it, or declares what is no level. The claim and the review of a plan both ask here.
 */
export function resolveTextWork(planContent: string, taskId: string): TextWorkLevel | null {
  const declared = resolvePlanField(planContent, taskId, "textWork", "Text work");
  return TEXT_WORK_LEVELS.find((level) => level === declared) ?? null;
}

/** What a task does to behaviour, with the aim of work that keeps it. */
export interface TaskBehaviour {
  kind: BehaviourKind;
  /** Whether the task says its kind; unsaid, it is new. */
  declared: boolean;
  aim?: string;
  aimSeen?: string;
}

/**
 * What a task does to behaviour: its own declaration, else new behaviour or the mending of a fault, as
 * for every plan made before the field. A value that is no kind reads as unsaid. Every reader asks here.
 */
export function resolveBehaviour(planContent: string, taskId: string): TaskBehaviour {
  const block = taskBlock(planContent, taskId) ?? "";
  const line = (key: string): string | undefined => block.match(new RegExp(`^\\s+${key}:[ \\t]*(.+)$`, "m"))?.[1].trim();
  const said = BEHAVIOUR_KINDS.find((candidate) => candidate === line("behaviour"));
  const aim = line("aim");
  const aimSeen = line("aimSeen");
  return { kind: said ?? "new", declared: said !== undefined, ...(aim === undefined ? {} : { aim }), ...(aimSeen === undefined ? {} : { aimSeen }) };
}

/**
 * Resolve the design system a task is checked against, where the plan or task overrides the project's.
 *
 * Returns null when neither declares one, which is the common case: the project's own declaration
 * stands and nothing about it changes. The override exists for the project that builds part of its
 * work against a partner's system, and it resolves through the same chain as the UI level so the two
 * cannot drift apart.
 */
export function resolveDesignSystemOverride(planContent: string, taskId: string): string | null {
  return resolvePlanField(planContent, taskId, "designSystem", "Design system override");
}
