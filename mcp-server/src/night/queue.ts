import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import type { BenchmarkRunContext } from "../benchmark/runner.js";
import { loadPlan } from "../benchmark/runner.js";
import { issueLines } from "../utils/errors.js";
import { localDateOf, minutesOfDay } from "./clock.js";
import { NightError, type NightPaths } from "./paths.js";
import { TERMINAL_OUTCOMES, latestReading, readAllRecords, type JobOutcome, type NightRecord } from "./records.js";
import { parseQueueEntry, parseSkip, queueEntrySchema, type QueueEntry } from "./schema.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The commands the operator runs to shape tonight: queue a benchmark plan, skip a night, raise the
 * weekly ceiling. None starts anything. The runner never edits or deletes a queue file; only remove,
 * which the operator runs, does.
 */

export interface NightFilesContext {
  paths: NightPaths;
  now: () => Date;
}

export interface QueueContext extends NightFilesContext, Pick<BenchmarkRunContext, "benchmarksDir" | "harnessDir" | "engineVersion"> {}

/** A night starts after midnight: tonight is today until 00:50, and tomorrow from then on. */
export const NIGHT_START_MINUTES = 50;

export function tonightDate(now: Date): string {
  if (minutesOfDay(now) < NIGHT_START_MINUTES) return localDateOf(now);
  return localDateOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

export interface QueueEntryStatus {
  entry: QueueEntry;
  state: "pending" | "done";
  /** For a done entry, the night and outcome of the record that closed it. */
  night?: string;
  outcome?: JobOutcome;
}

/**
 * An entry is done when a job record for it ended it: completed, failed or stale. A round that ran some
 * of its runs before stopping is done as well, because a plan runs once and cannot be tried again.
 */
export function closingRecord(entry: QueueEntry, records: readonly NightRecord[]): NightRecord | undefined {
  return records.find(
    ({ record }) => record.source === entry.id && (TERMINAL_OUTCOMES.includes(record.outcome) || (record.runIds ?? []).length > 0),
  );
}

export async function readQueue(paths: NightPaths): Promise<{ entries: QueueEntry[]; problems: string[] }> {
  const names = (await readdir(paths.queueDir).catch(() => [] as string[])).filter((name) => /\.ya?ml$/.test(name)).sort();
  const entries: QueueEntry[] = [];
  const problems: string[] = [];
  for (const name of names) {
    const parsed = parseQueueEntry(await readFile(join(paths.queueDir, name), "utf-8"), name);
    if (parsed.item === undefined) problems.push(...parsed.problems);
    else entries.push(parsed.item);
  }
  return { entries, problems };
}

/** The entries the runner will try tonight: not closed by a record. */
export async function pendingEntries(paths: NightPaths): Promise<QueueEntry[]> {
  const [{ entries }, records] = await Promise.all([readQueue(paths), readAllRecords(paths)]);
  return entries.filter((entry) => closingRecord(entry, records) === undefined);
}

function stringInput(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new NightError(`Missing required: ${field}`);
  return value.trim();
}

export interface QueueInput {
  action?: unknown;
  kind?: unknown;
  planId?: unknown;
  note?: unknown;
  id?: unknown;
}

export async function nightQueue(input: QueueInput, context: QueueContext): Promise<unknown> {
  const { paths } = context;
  switch (input.action) {
    case "add": {
      const planId = stringInput(input.planId, "planId");
      const candidate = {
        id: planId.toLowerCase(),
        kind: stringInput(input.kind, "kind"),
        planId,
        queuedAt: context.now().toISOString(),
        ...(input.note === undefined ? {} : { note: stringInput(input.note, "note") }),
      };
      const checked = queueEntrySchema.safeParse(candidate);
      if (!checked.success) throw new NightError(`Cannot queue: ${issueLines(checked.error).join("; ")}`);
      try {
        await loadPlan(planId, context);
      } catch (error) {
        throw new NightError(`Cannot queue ${planId}: ${(error as Error).message}`);
      }
      const path = join(paths.queueDir, `${checked.data.id}.yaml`);
      await mkdir(paths.queueDir, { recursive: true });
      try {
        await writeFile(path, stringify(checked.data), { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new NightError(`${planId} is already queued as ${checked.data.id}.`);
        throw error;
      }
      return { queued: checked.data, path, note: "Nothing was started. The plan runs in the next night shift, inside its budget." };
    }
    case "list": {
      const [{ entries, problems }, records] = await Promise.all([readQueue(paths), readAllRecords(paths)]);
      const statuses: QueueEntryStatus[] = entries.map((entry) => {
        const closing = closingRecord(entry, records);
        return closing === undefined
          ? { entry, state: "pending" }
          : { entry, state: "done", night: closing.date, outcome: closing.record.outcome };
      });
      return {
        pending: statuses.filter((status) => status.state === "pending").map((status) => status.entry),
        done: statuses.filter((status) => status.state === "done"),
        ...(problems.length === 0 ? {} : { problems }),
      };
    }
    case "remove": {
      const id = stringInput(input.id, "id");
      const path = join(paths.queueDir, `${id}.yaml`);
      const text = await readFile(path, "utf-8").catch(() => null);
      if (text === null) throw new NightError(`Unknown queue entry "${id}".`);
      await rm(path);
      return { removed: id };
    }
    default:
      throw new NightError("Invalid action: expected add, list or remove");
  }
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface SkipInput {
  date?: unknown;
  reason?: unknown;
  undo?: unknown;
}

export async function nightSkip(input: SkipInput, context: NightFilesContext): Promise<unknown> {
  if (input.date !== undefined && (typeof input.date !== "string" || !DATE_PATTERN.test(input.date))) {
    throw new NightError("Invalid date: expected YYYY-MM-DD");
  }
  if (input.undo !== undefined && typeof input.undo !== "boolean") throw new NightError("Invalid undo: expected true or false");
  if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.trim() === "")) throw new NightError("Invalid reason: expected text");

  const now = context.now();
  const date = input.date ?? tonightDate(now);
  const path = context.paths.skipFile(date);
  const existing = await readFile(path, "utf-8").catch(() => null);

  if (input.undo === true) {
    if (existing === null) return { date, skipped: false, note: `${date} was not skipped.` };
    await rm(path);
    return { date, skipped: false, note: `The skip for ${date} is removed.` };
  }
  if (existing !== null) {
    return { date, skipped: true, alreadySkipped: true, ...(parseSkip(existing, `${date}.yaml`).item ?? {}), path };
  }
  const file = { date, ...(input.reason === undefined ? {} : { reason: (input.reason as string).trim() }), setAt: now.toISOString() };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, stringify(file), { flag: "wx" });
  return { ...file, skipped: true, path };
}

export interface OverrideInput {
  ceiling?: unknown;
}

/** The weekly ceiling for the current seven-day window, which the latest reading on file names. */
export async function nightWeeklyOverride(input: OverrideInput, context: NightFilesContext): Promise<unknown> {
  const ceiling = input.ceiling;
  if (typeof ceiling !== "number" || !(ceiling >= 0 && ceiling <= 1)) throw new NightError("Invalid ceiling: expected a number from 0 to 1");

  const reading = latestReading((await readAllRecords(context.paths)).map(({ record }) => record));
  if (reading === undefined) {
    throw new NightError("No usage reading is on file from an earlier night or probe, so the current weekly window is unknown. Run a night first.");
  }
  const now = context.now();
  if (reading.sevenDay.resetsAt * 1000 <= now.getTime()) {
    throw new NightError(`The latest reading on file (${reading.takenAt}) is from a weekly window that has ended, so the current one is unknown. Run a night first.`);
  }
  const path = context.paths.overrideFile(reading.sevenDay.resetsAt);
  const file = { ceiling, setAt: now.toISOString() };
  await mkdir(context.paths.overridesDir, { recursive: true });
  writePlain(path, stringify(file));
  return { ...file, window: { resetsAt: reading.sevenDay.resetsAt }, path, note: "The override ends with its window." };
}
