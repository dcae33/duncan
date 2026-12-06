/**
 * Archived-plan classification for the validate detect engine.
 *
 * Some validate rules describe a plan's own prose — a verify that reads as
 * prose, a spec that has moved on since the plan was authored. Once a plan's
 * work is finished and recorded, those findings cannot be resolved without
 * rewriting the plan, which would falsify the record. They then re-fire on
 * every detect run forever, and the noise floor rises with each milestone that
 * closes while the actionable set does not.
 *
 * This module decides, per plan file, whether a plan is closed. It is pure: it
 * reads nothing, and derives everything from the already-loaded project model.
 *
 * Closure has two recorded forms, and both count:
 *
 *   1. A history-ledger entry whose status is `done` points at the plan. The
 *      ledger is the system of record. Newer entries carry an explicit `plan`
 *      field; entries backfilled before that field existed are matched by the
 *      same plan-name derivation `sync-history` uses.
 *   2. Every milestone state file referencing the plan is ledgered and none is
 *      active. State files only exist for milestones run through the current
 *      workflow, so this alone would miss everything older.
 *
 * Three things deliberately mean *live*:
 *   - A ledger entry whose status is not `done`. Presence is not closure: an
 *     entry can sit in the ledger having never been started.
 *   - Any referencing milestone in `activeMilestones`. A reopened milestone
 *     returns its plan to live, and this always wins over an archived signal.
 *   - A plan nothing references at all. That is unstarted work, and its
 *     findings are actionable.
 */

import type { ProjectModel } from "./invariants.js";
import { milestoneNameFromPlan } from "../utils/history.js";

/** Strip a leading "plans/" so bare and prefixed references compare equal. */
function normalizePlanRef(ref: string): string {
  return ref.replace(/^plans\//, "");
}

/**
 * Classify every plan in the model as archived (true) or live (false).
 *
 * Returns a map keyed by plan filename. Every plan in the model appears, so a
 * caller can treat a missing key as "not a plan of this project" rather than
 * having to distinguish absent from live.
 */
export function classifyPlanArchival(model: ProjectModel): Map<string, boolean> {
  const archived = new Set<string>();

  // (1) Closure recorded in the ledger, which covers the legacy eras too.
  const doneNames = new Set<string>();
  for (const entry of model.ledgerEntries) {
    if (entry.status !== "done") continue;
    doneNames.add(entry.name);
    if (entry.plan) archived.add(normalizePlanRef(entry.plan));
  }
  // Legacy entries carry no plan pointer; recover the link by the same name
  // derivation sync-history matches on (filename minus date prefix and suffix).
  for (const plan of model.plans) {
    if (doneNames.has(milestoneNameFromPlan(plan.file))) archived.add(plan.file);
  }

  // (2) Closure recorded in milestone state files, and (3) the active override.
  // Collected in one pass so an active milestone can veto an archived signal
  // from either source.
  const referencingMilestones = new Map<string, string[]>();
  for (const milestone of model.milestones) {
    if (!milestone.plan) continue;
    const ref = normalizePlanRef(milestone.plan);
    const names = referencingMilestones.get(ref);
    if (names) names.push(milestone.name);
    else referencingMilestones.set(ref, [milestone.name]);
  }

  const activeMilestones = new Set(model.activeMilestones);
  for (const [planRef, names] of referencingMilestones) {
    if (names.some((name) => activeMilestones.has(name))) {
      archived.delete(planRef); // reopened or still running — always wins
      continue;
    }
    if (names.every((name) => model.ledgeredMilestones.has(name))) archived.add(planRef);
  }

  return new Map(model.plans.map((plan) => [plan.file, archived.has(plan.file)]));
}
