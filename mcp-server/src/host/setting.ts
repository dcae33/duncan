import { DEFAULT_MODEL_CLASS, type ModelClass } from "../utils/model-classes.js";
import type { SessionClasses } from "../workspaces/part-settings.js";

/** The class of a new session, in the one order: the class fixed for its project, the class asked for, the project's default, the install's default, standard. */
export function decideSessionClass(given: { project: string | null; asked?: ModelClass; classes: SessionClasses; fixed?: ModelClass }): ModelClass {
  const projectDefault = given.project === null ? undefined : Object.hasOwn(given.classes.projects, given.project) ? given.classes.projects[given.project] : undefined;
  return given.fixed ?? given.asked ?? projectDefault ?? given.classes.install ?? DEFAULT_MODEL_CLASS;
}
