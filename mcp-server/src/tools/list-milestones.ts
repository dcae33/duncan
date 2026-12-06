/**
 * Read-only milestone discovery: classify a project's milestones into active,
 * completed, ready-to-complete, and planned-but-not-started, from file-canonical
 * state alone. It performs no writes and never auto-activates a milestone — it
 * only reports. Done-ness is judged against a milestone's full plan (not just the
 * tasks its state file happens to track), and an explicit meta.activeMilestones
 * entry with pending work beats history-ledger membership (reopened milestones).
 *
 * It consumes the same ProjectModel the validate engine loads, so the plans/,
 * state/milestones/, meta.yaml and history.yaml truth is read in one place.
 */

import { type DetectOptions, loadProjectModel, type ProjectModel } from "../validation/invariants.js";
import { milestoneNameFromPlan } from "../utils/history.js";

export interface MilestoneClassification {
  /**
   * In meta.yaml activeMilestones with remaining plan work (any plan task not yet
   * done), or a started milestone with an incomplete task. The next focus of an
   * in-flight session. A reopened (previously-ledgered) milestone that still has
   * pending work lands here too.
   */
  active: string[];
  /**
   * Finished and closed: recorded in state/history.yaml, or every plan task done —
   * and NOT currently in meta.yaml activeMilestones.
   */
  completed: string[];
  /**
   * In meta.yaml activeMilestones but every plan task is already done: finished
   * work awaiting a `complete` call. Surfaced separately so it is never silently
   * treated as done nor wrongly shown as active.
   */
  readyToComplete: string[];
  /**
   * A plan file exists in plans/ with no corresponding milestone state file —
   * planned but not yet claimed (would be lazily bootstrapped on first claim).
   */
  plannedNotStarted: string[];
}

type MilestoneModel = ProjectModel["milestones"][number];
type PlanModel = ProjectModel["plans"][number];

/** Resolve the plan a milestone references, normalizing a leading "plans/" prefix. */
function planForMilestone(model: ProjectModel, milestone: MilestoneModel): PlanModel | undefined {
  if (!milestone.plan) return undefined;
  const planFile = milestone.plan.replace(/^plans\//, "");
  return model.plans.find((plan) => plan.file === planFile);
}

/**
 * A milestone is fully done only when every task in its PLAN is recorded done in
 * its state file — not merely when its recorded tasks are done (the plan can carry
 * tasks the state file never tracked, e.g. a task that was never claimed). Falls
 * back to the recorded-tasks signal when the plan can't be resolved. A milestone
 * with any pending recorded task is never fully done.
 */
function isFullyDone(model: ProjectModel, milestone: MilestoneModel): boolean {
  if (!milestone.allTasksDone) return false; // a recorded task is still pending
  const plan = planForMilestone(model, milestone);
  if (!plan) return true; // no plan to compare against; trust the recorded-done signal
  const recordedDone = new Set(milestone.taskIds); // allTasksDone => every tracked task is done
  return plan.tasks.every((task) => recordedDone.has(task.task));
}

/** Classify the milestones in an already-loaded project model (read-only). */
export function classifyMilestones(model: ProjectModel): MilestoneClassification {
  const active = new Set<string>();
  const completed = new Set<string>();
  const readyToComplete = new Set<string>();
  const metaActive = new Set(model.activeMilestones);
  const stateFileNames = new Set(model.milestones.map((milestone) => milestone.name));

  // Milestones that have a state file.
  for (const milestone of model.milestones) {
    const name = milestone.name;
    const fullyDone = isFullyDone(model, milestone);
    if (metaActive.has(name)) {
      // The operator's explicit in-flight signal wins over ledger membership: a
      // reopened milestone with remaining plan work is active, not completed. When
      // every plan task is done it is ready to complete — never silently completed.
      if (fullyDone) readyToComplete.add(name);
      else active.add(name);
    } else if (fullyDone || model.ledgeredMilestones.has(name)) {
      completed.add(name);
    } else {
      active.add(name);
    }
  }

  // Ledgered milestones with no state file: completed unless re-activated in meta.
  for (const name of model.ledgeredMilestones) {
    if (stateFileNames.has(name)) continue;
    if (metaActive.has(name)) active.add(name);
    else completed.add(name);
  }

  // meta-active names with neither a state file nor a ledger entry: active intent.
  for (const name of metaActive) {
    if (!stateFileNames.has(name) && !model.ledgeredMilestones.has(name)) active.add(name);
  }

  // Plans with no corresponding (already-accounted-for) milestone are planned-but-not-started.
  const accountedFor = new Set<string>([...active, ...completed, ...readyToComplete]);
  const plannedNotStarted = new Set<string>();
  for (const plan of model.plans) {
    const name = milestoneNameFromPlan(plan.file);
    if (!accountedFor.has(name)) plannedNotStarted.add(name);
  }

  return {
    active: [...active].sort(),
    completed: [...completed].sort(),
    readyToComplete: [...readyToComplete].sort(),
    plannedNotStarted: [...plannedNotStarted].sort(),
  };
}

/** Load a project's model and classify its milestones. Read-only. */
export async function listMilestones(
  project: string,
  options: DetectOptions = {},
): Promise<MilestoneClassification> {
  const model = await loadProjectModel(project, options);
  return classifyMilestones(model);
}
