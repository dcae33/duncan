import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { UsageReading } from "../utils/claude-output.js";
import type { SignIn } from "../workspaces/model-setting.js";
import { NightError, type NightPaths } from "./paths.js";

/**
 * The night's job records. A record is the permanent account of one job, written once with exclusive
 * create; nothing edits or deletes one, and the morning report is recomputed from them.
 */

export type JobKind = "probe" | "benchmark" | "compaction" | "free";

/** How a model job's sessions ran: all inside the sandbox, all open, outside it, or some of each. */
export type JobSandbox = "sandboxed" | "open" | "mixed";

export type JobOutcome = "completed" | "failed" | "timed-out" | "interrupted" | "skipped" | "stale" | "cut";

/** One run of a benchmark job, with the change in usage it caused when both readings were in one window. */
export interface RunFigures {
  runId: string;
  task: string;
  configuration: string;
  outcome: string;
  tokens: number;
  notionalCostUsd?: number;
  fiveHourChange?: number;
  sevenDayChange?: number;
}

/** A compaction job's account, and the one change a night makes outside its own files by design. */
export interface CompactionFigures {
  workspace: string;
  applied: boolean;
  absorbed: number;
  written: number;
  coreChanged: boolean;
  flags: number;
  majors: number;
  /** Relative to the workspace. */
  report?: string;
}

/** Whether a cost figure is what was counted against the limit or the subscription's notional price. */
export type CostBasis = "counted" | "notional";

export interface JobRecord {
  jobId: string;
  kind: JobKind;
  /** The queue entry id, or the standing job id; the probe names itself. */
  source: string;
  startedAt: string;
  endedAt: string;
  outcome: JobOutcome;
  skipRule?: string;
  skipFigures?: Record<string, unknown>;
  /** Why a job that did not complete did not, in a line. */
  detail?: string;
  usageBefore?: UsageReading;
  usageAfter?: UsageReading;
  tokens?: number;
  /** What the CLI reported as cost; counted against the limit on a key or a gateway and notional on the subscription (see costBasis). */
  notionalCostUsd?: number;
  /** Where the job's models came from. Absent from the records of nights before it was recorded, which were the subscription's. */
  signIn?: SignIn;
  costBasis?: CostBasis;
  /** How the job's sessions ran, from their results. Absent from records written before it was recorded, and from a job that started no session. */
  sandbox?: JobSandbox;
  /** Each host the door refused a session of the job, once. */
  refusedHosts?: string[];
  roundId?: string;
  runIds?: string[];
  /** The figures of each run of a benchmark job, from which later nights estimate a run's cost. */
  runs?: RunFigures[];
  exitCode?: number | null;
  outputTail?: string;
  /** A free job's whole output, beside the record in jobs/, when it is longer than the tail. */
  outputFile?: string;
  /** What a compaction job changed in its workspace's memory. */
  compaction?: CompactionFigures;
}

export const OUTPUT_TAIL_CHARS = 2000;
/** The most of a free job's output kept beside its record: the end of it when there is more. */
export const OUTPUT_FILE_CHARS = 1_000_000;

/** A job as the night's plan lists it. A dry run adds the gate's answer. */
export interface PlannedJob {
  jobId: string;
  kind: JobKind;
  source: string;
  detail?: string;
  /** A model job's expected five-hour change, or "unknown" when no past record gives one. */
  estimate?: number | "unknown";
  decision?: "would-run" | "would-skip";
  skipRule?: string;
  skipFigures?: Record<string, unknown>;
}

/** nights/<date>/plan.json: what the night set out to do. */
export interface NightPlan {
  date: string;
  dryRun: boolean;
  plannedAt: string;
  /** Where the night's models come from; absent in a plan written before it was recorded. Of a refused setting, the word as written. */
  signIn?: string;
  signInRefusal?: string;
  /** Set when a skip file for the date planned nothing. */
  skipped?: { reason?: string };
  jobs: PlannedJob[];
  /** Standing jobs left out of tonight, each with why (a weekday filter). */
  excluded: { source: string; reason: string }[];
  /** Files that did not validate; the night ran without them. */
  problems: string[];
}

/** A queue entry is done when a record of one of these outcomes exists for it. */
export const TERMINAL_OUTCOMES: readonly JobOutcome[] = ["completed", "failed", "stale"];

export async function writeJobRecord(paths: NightPaths, date: string, record: JobRecord): Promise<string> {
  const path = paths.jobFile(date, record.jobId);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new NightError(`Job record ${path} already exists; records are written once and never overwritten.`);
    }
    throw error;
  }
  return path;
}

export interface NightRecord {
  date: string;
  record: JobRecord;
}

/** The night dates that have a nights/<date>/ directory, oldest first. */
export async function nightDates(paths: NightPaths): Promise<string[]> {
  const entries = await readdir(paths.nightsDir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)).map((entry) => entry.name).sort();
}

/** One night's records in the order the jobs started. A file that does not parse is left out. */
export async function readNightRecords(paths: NightPaths, date: string): Promise<JobRecord[]> {
  const names = await readdir(paths.jobsDir(date)).catch(() => [] as string[]);
  const records: JobRecord[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    try {
      records.push(JSON.parse(await readFile(join(paths.jobsDir(date), name), "utf-8")) as JobRecord);
    } catch {
      // An unreadable record cannot feed a gate or a report; it stays on disk untouched.
    }
  }
  return records.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.jobId.localeCompare(b.jobId));
}

export async function readAllRecords(paths: NightPaths): Promise<NightRecord[]> {
  const all: NightRecord[] = [];
  for (const date of await nightDates(paths)) {
    for (const record of await readNightRecords(paths, date)) all.push({ date, record });
  }
  return all;
}

/** The most recent reading any record holds, by the time it was taken. */
export function latestReading(records: readonly JobRecord[]): UsageReading | undefined {
  const readings = records.flatMap((record) => [record.usageBefore, record.usageAfter]).filter((reading): reading is UsageReading => reading !== undefined);
  return readings.sort((a, b) => a.takenAt.localeCompare(b.takenAt)).at(-1);
}
