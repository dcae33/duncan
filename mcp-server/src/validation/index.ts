export {
  validateSpec,
  validatePlan,
  validateMetaState,
  validateMilestoneState,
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
} from "./schemas.js";
export type { ValidateOptions } from "./schemas.js";

export { checkForLegacyPlans } from "./legacy-gate.js";
