import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * A fault found in work that was closed as proven: the task, who found it and, in one line, what its
 * proof had missed. Kept per project in its state folder, so that the figures of a plan can say how
 * many of its tasks closed as proven and were wrong.
 */

export const FOUND_BY = ["later-task", "second-reader", "release-checks", "person"] as const;
export type FoundBy = (typeof FOUND_BY)[number];

export const FOUND_LATER_FILE = "found-later.yaml";
/** What a line holds at most: what the proof missed, said short. */
const MISSED_LIMIT = 300;

export interface FoundLater {
  milestone: string;
  task: string;
  by: FoundBy;
  missed: string;
  /** YYYY-MM-DD it was recorded. */
  on: string;
}

/** Why a fault cannot be recorded, in words for the agent. */
export class FoundLaterRefusal extends Error {}

/** The record asked for, checked: every field a text, who found it one of the four, what was missed one short line. */
export function readFoundLaterInput(data: Record<string, unknown>): { project: string; milestone: string; task: string; by: FoundBy; missed: string } {
  for (const field of ["project", "milestone", "taskId", "by", "missed"]) {
    if (typeof data[field] !== "string" || (data[field] as string).trim() === "") throw new FoundLaterRefusal(`Missing required: ${field}, as a text.`);
  }
  const by = data.by as string;
  if (!(FOUND_BY as readonly string[]).includes(by)) throw new FoundLaterRefusal(`Invalid by: "${by}". Who found it is one of: ${FOUND_BY.join(", ")}.`);
  const missed = (data.missed as string).trim();
  if (missed.includes("\n") || missed.length > MISSED_LIMIT) throw new FoundLaterRefusal(`What the proof missed is one line of at most ${MISSED_LIMIT} characters, in the finder's own words.`);
  return { project: data.project as string, milestone: data.milestone as string, task: data.taskId as string, by: by as FoundBy, missed };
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

/** Refuse a task that was never closed as proven; else the record, unless the same one is there already. */
async function foundLaterEntry(stateDir: string, input: ReturnType<typeof readFoundLaterInput>, today: string): Promise<FoundLater | null> {
  const status = (await milestoneTasks(stateDir, input.milestone))?.[input.task]?.status;
  if (!isClosedAsProven(status)) {
    throw new FoundLaterRefusal(
      status === undefined
        ? `Task "${input.task}" of "${input.milestone}" was never closed: a fault found later is recorded only against work that closed as proven.`
        : `Task "${input.task}" of "${input.milestone}" is ${status}, not closed as proven: a fault found later is recorded only against work that closed as proven.`,
    );
  }
  const found = await readFoundLater(stateDir);
  const isSame = (entry: FoundLater): boolean => entry.milestone === input.milestone && entry.task === input.task && entry.by === input.by && entry.missed === input.missed;
  return found.some(isSame) ? null : { milestone: input.milestone, task: input.task, by: input.by, missed: input.missed, on: today };
}

/** Record a fault found later, under the file's lock; null when the same record is there already. */
export async function recordFoundLater(stateDir: string, input: ReturnType<typeof readFoundLaterInput>, today: string): Promise<FoundLater | null> {
  const { withFileLock, writeYaml } = await import("../utils/files.js");
  const file = join(stateDir, FOUND_LATER_FILE);
  return withFileLock(file, async () => {
    const entry = await foundLaterEntry(stateDir, input, today);
    if (entry !== null) await writeYaml(file, { found: [...(await readFoundLater(stateDir)), entry] });
    return entry;
  });
}

/** The figures of one plan: how many of its tasks closed as proven, and how many of those were found wrong later. */
export async function foundLaterFigures(stateDir: string, milestone: string): Promise<{ closedAsProven: number; foundWrong: number }> {
  const tasks = (await milestoneTasks(stateDir, milestone)) ?? {};
  const closed = new Set(Object.keys(tasks).filter((task) => isClosedAsProven(tasks[task]?.status)));
  const wrong = new Set((await readFoundLater(stateDir)).filter((entry) => entry.milestone === milestone && closed.has(entry.task)).map((entry) => entry.task));
  return { closedAsProven: closed.size, foundWrong: wrong.size };
}
