import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * A fault found in work that was closed as proven: the task, who found it and, in one line, what its
 * proof had missed. Kept per project in its state folder, so that the figures of a plan can say how
 * many of its tasks closed as proven and were wrong. A fault in work of a plan that had no task of its
 * own names that work in place of the task, and is counted apart.
 */

export const FOUND_BY = ["later-task", "second-reader", "release-checks", "person"] as const;
export type FoundBy = (typeof FOUND_BY)[number];

export const FOUND_LATER_FILE = "found-later.yaml";
/** What a line holds at most: what the proof missed, said short. */
const MISSED_LIMIT = 300;
/** What the name of the work without a task holds at most. */
const WORK_LIMIT = 120;

export interface FoundLater {
  milestone: string;
  /** The task the fault lay in; absent on a record of work that had no task. */
  task?: string;
  /** The work of the plan the fault lay in, where it had no task of its own. */
  work?: string;
  by: FoundBy;
  missed: string;
  /** YYYY-MM-DD it was recorded. */
  on: string;
}

/** Why a fault cannot be recorded, in words for the agent. */
export class FoundLaterRefusal extends Error {}

export type FoundLaterInput = { project: string; milestone: string; by: FoundBy; missed: string } & ({ task: string; work?: undefined } | { work: string; task?: undefined });

/** The record asked for, checked: every field a text, a task or the work it lay in, who found it one of the four, what was missed one short line. */
export function readFoundLaterInput(data: Record<string, unknown>): FoundLaterInput {
  for (const field of ["project", "milestone", "by", "missed"]) {
    if (typeof data[field] !== "string" || (data[field] as string).trim() === "") throw new FoundLaterRefusal(`Missing required: ${field}, as a text.`);
  }
  const given = (field: string): boolean => data[field] !== undefined;
  const what = "taskId, the task the fault lay in, or work, one line that names the work of the plan the fault lay in when it had no task";
  if (given("taskId") && given("work")) throw new FoundLaterRefusal(`Give one of ${what}; not both.`);
  if (!given("taskId") && !given("work")) throw new FoundLaterRefusal(`Missing required: ${what}.`);
  for (const field of ["taskId", "work"]) {
    if (given(field) && (typeof data[field] !== "string" || (data[field] as string).trim() === "")) throw new FoundLaterRefusal(`Missing required: ${field}, as a text.`);
  }
  const by = data.by as string;
  if (!(FOUND_BY as readonly string[]).includes(by)) throw new FoundLaterRefusal(`Invalid by: "${by}". Who found it is one of: ${FOUND_BY.join(", ")}.`);
  const missed = (data.missed as string).trim();
  if (missed.includes("\n") || missed.length > MISSED_LIMIT) throw new FoundLaterRefusal(`What the proof missed is one line of at most ${MISSED_LIMIT} characters, in the finder's own words.`);
  const asked = { project: data.project as string, milestone: data.milestone as string, by: by as FoundBy, missed };
  if (given("taskId")) return { ...asked, task: data.taskId as string };
  const work = (data.work as string).trim();
  if (work.includes("\n") || work.length > WORK_LIMIT) throw new FoundLaterRefusal(`work is one line of at most ${WORK_LIMIT} characters that names the work the fault lay in.`);
  return { ...asked, work };
}

async function readYamlOrNull(path: string): Promise<Record<string, any> | null> {
  try {
    const parsed: unknown = parseYaml(await readFile(path, "utf-8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

/** The records of a project, from its state folder; none when there is no file. */
export async function readFoundLater(stateDir: string): Promise<FoundLater[]> {
  const read = await readYamlOrNull(join(stateDir, FOUND_LATER_FILE));
  return Array.isArray(read?.found) ? (read.found as FoundLater[]) : [];
}

/** A milestone's tasks with their statuses, from its ledger entry once it is closed, else its state; null when neither is there. */
export async function milestoneTasks(stateDir: string, milestone: string): Promise<Record<string, { status?: string }> | null> {
  const ledger = await readYamlOrNull(join(stateDir, "history.yaml"));
  const entry = (Array.isArray(ledger?.milestones) ? ledger.milestones : []).find((candidate: any) => candidate?.name === milestone);
  return entry?.tasks ?? (await readYamlOrNull(join(stateDir, "milestones", `${milestone}.yaml`)))?.tasks ?? null;
}

/** Whether a status closed a task on its proof: done, or the legacy completed. */
export const isClosedAsProven = (status: string | undefined): boolean => status === "done" || status === "completed";

/** Refuse a task that was never closed as proven, or work of a plan the project does not know; else the record, unless the same one is there already. */
async function foundLaterEntry(stateDir: string, input: FoundLaterInput, today: string): Promise<FoundLater | null> {
  const tasks = await milestoneTasks(stateDir, input.milestone);
  const found = await readFoundLater(stateDir);
  const isSameAnswer = (entry: FoundLater): boolean => entry.milestone === input.milestone && entry.by === input.by && entry.missed === input.missed;
  if (input.work !== undefined) {
    // Work without a task closed on no proof of its own, so a plan open or closed takes it.
    if (tasks === null) throw new FoundLaterRefusal(`The plan "${input.milestone}" is not known to the project, by its state or by the ledger: give a plan of the project.`);
    return found.some((entry) => isSameAnswer(entry) && entry.task === undefined && entry.work === input.work) ? null : { milestone: input.milestone, work: input.work, by: input.by, missed: input.missed, on: today };
  }
  const status = tasks?.[input.task]?.status;
  if (!isClosedAsProven(status)) {
    throw new FoundLaterRefusal(
      status === undefined
        ? `Task "${input.task}" of "${input.milestone}" was never closed: a fault found later is recorded only against work that closed as proven.`
        : `Task "${input.task}" of "${input.milestone}" is ${status}, not closed as proven: a fault found later is recorded only against work that closed as proven.`,
    );
  }
  return found.some((entry) => isSameAnswer(entry) && entry.task === input.task) ? null : { milestone: input.milestone, task: input.task, by: input.by, missed: input.missed, on: today };
}

/** Record a fault found later, under the file's lock; null when the same record is there already. */
export async function recordFoundLater(stateDir: string, input: FoundLaterInput, today: string): Promise<FoundLater | null> {
  const { withFileLock, writeYaml } = await import("../utils/files.js");
  const file = join(stateDir, FOUND_LATER_FILE);
  return withFileLock(file, async () => {
    const entry = await foundLaterEntry(stateDir, input, today);
    if (entry !== null) await writeYaml(file, { found: [...(await readFoundLater(stateDir)), entry] });
    return entry;
  });
}

/** The figures of one plan: how many of its tasks closed as proven, how many of those were found wrong later, and how many records name no task. */
export async function foundLaterFigures(stateDir: string, milestone: string): Promise<{ closedAsProven: number; foundWrong: number; withoutTask: number }> {
  const tasks = (await milestoneTasks(stateDir, milestone)) ?? {};
  const closed = new Set(Object.keys(tasks).filter((task) => isClosedAsProven(tasks[task]?.status)));
  const records = (await readFoundLater(stateDir)).filter((entry) => entry.milestone === milestone);
  const wrong = new Set(records.flatMap((entry) => (entry.task !== undefined && closed.has(entry.task) ? [entry.task] : [])));
  return { closedAsProven: closed.size, foundWrong: wrong.size, withoutTask: records.filter((entry) => entry.task === undefined).length };
}
