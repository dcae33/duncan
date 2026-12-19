/** Read by the configuration of every command, so it imports only the list of classes, which imports nothing: the host's runs are loaded only by the host. */
import { DEFAULT_MODEL_CLASS, isModelClass, MODEL_CLASSES, type ModelClass } from "../models/classes.js";

/** The install's setting of how many sessions run at once, in config.json at the root. */
export const SESSIONS_AT_ONCE_KEY = "hostSessionsAtOnce";
export const DEFAULT_SESSIONS_AT_ONCE = 3;

/** The setting as read: a count, or what is wrong with it, which the host refuses to start on. */
export type SessionsAtOnce = { count: number } | { problem: string };

export function resolveSessionsAtOnce(fileValue: unknown): SessionsAtOnce {
  if (fileValue === undefined || fileValue === null) return { count: DEFAULT_SESSIONS_AT_ONCE };
  if (typeof fileValue === "number" && Number.isInteger(fileValue) && fileValue >= 1) return { count: fileValue };
  return { problem: `${SESSIONS_AT_ONCE_KEY} in config.json is ${JSON.stringify(fileValue)}: it must be a whole number of at least 1, the most sessions the host runs at once (${DEFAULT_SESSIONS_AT_ONCE} when it is not set).` };
}

/** The install's default class for the console's sessions of all projects, and the defaults of single projects, in config.json at the root. */
export const SESSION_CLASS_KEY = "hostSessionClass";
export const PROJECT_CLASSES_KEY = "hostProjectClasses";

/** The defaults as read; a project named that the install does not hold is kept, since its workspace may be mounted again. */
export interface SessionClasses {
  install?: ModelClass;
  projects: Record<string, ModelClass>;
}

/** The defaults as read, or what is wrong with them, which the host refuses to start on. */
export type SessionClassesSetting = { classes: SessionClasses } | { problem: string };

const CLASSES_IN_WORDS = MODEL_CLASSES.join(", ");

export function resolveSessionClasses(installValue: unknown, projectValues: unknown): SessionClassesSetting {
  if (installValue !== undefined && installValue !== null && !isModelClass(installValue)) {
    return { problem: `${SESSION_CLASS_KEY} in config.json is ${JSON.stringify(installValue)}: it must be one of ${CLASSES_IN_WORDS}, the class of the console's sessions of every project (${DEFAULT_MODEL_CLASS} when it is not set).` };
  }
  const install = isModelClass(installValue) ? { install: installValue } : {};
  if (projectValues === undefined || projectValues === null) return { classes: { ...install, projects: {} } };
  if (typeof projectValues !== "object" || Array.isArray(projectValues)) {
    return { problem: `${PROJECT_CLASSES_KEY} in config.json is ${JSON.stringify(projectValues)}: it must name, for each project, one of ${CLASSES_IN_WORDS}.` };
  }
  const projects: Record<string, ModelClass> = {};
  for (const [project, value] of Object.entries(projectValues)) {
    if (!isModelClass(value)) return { problem: `${PROJECT_CLASSES_KEY} in config.json gives the project ${project} ${JSON.stringify(value)}: it must be one of ${CLASSES_IN_WORDS}.` };
    projects[project] = value;
  }
  return { classes: { ...install, projects } };
}

/** The class of a new session, in the one order: the class fixed for its project, the class asked for, the project's default, the install's default, standard. */
export function decideSessionClass(given: { project: string | null; asked?: ModelClass; classes: SessionClasses; fixed?: ModelClass }): ModelClass {
  const projectDefault = given.project === null ? undefined : Object.hasOwn(given.classes.projects, given.project) ? given.classes.projects[given.project] : undefined;
  return given.fixed ?? given.asked ?? projectDefault ?? given.classes.install ?? DEFAULT_MODEL_CLASS;
}
