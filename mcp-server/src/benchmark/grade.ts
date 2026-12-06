import { checkProperty, type PropertyVerdict } from "../evals/rows.js";
import type { Task } from "./schema.js";

export interface Grade {
  pass: boolean;
  properties: PropertyVerdict[];
}

export type QuestionTask = Extract<Task, { kind: "question" }>;

export type CodeTask = Extract<Task, { kind: "code" }>;

/**
 * Grade a question's answer by its task's properties: deterministic, with a verdict per property
 * and no model consulted. A task passes only when every property does.
 */
export function gradeQuestion(task: QuestionTask, answer: string): Grade {
  const properties = task.grader.properties.map((property) => checkProperty(property, answer));
  return { pass: properties.every((verdict) => verdict.passed), properties };
}
