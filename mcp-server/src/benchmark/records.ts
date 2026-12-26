import { mkdir, open, readdir, rm, type FileHandle } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { isFullDisk } from "../utils/plain-write.js";
import { sumTokens, type AgentEventTokens } from "../utils/token-counts.js";
import { BenchmarkError, type MediaLeftOut } from "./run-dir.js";
import type { Figure, Figures } from "./figures.js";
import type { Grade } from "./grade.js";
import type { HelperAgents } from "./agent.js";
import type { CodeGrade } from "./grade-code.js";
import { RUNS_DIR, placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import type { Configuration } from "./schema.js";
import type { UsageReading } from "../utils/claude-output.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The run records. A record is the permanent result of one run, so it is written once with exclusive
 * create and no command edits or deletes one: a number that changed after the fact is not a result.
 */

export const RECORD_SCHEMA_VERSION = 1;

export { RUNS_DIR };

export const ANSWER_CAP_CHARS = 4000;

export type RecordOutcome = "graded" | "agent-failed" | "timed-out" | "capped" | "interrupted";

/** One start of the agent: a session of its own, or a conversation continued with a correction. */
export interface SessionRecord {
  sessionId?: string;
  isContinued?: true;
  /** With those of its helper agents, where they could be read. */
  tokens: AgentEventTokens;
  helperAgents?: Figure<HelperAgents>;
  wallMs: number;
  /** The tokens in the context at the session's first answer. */
  contextAtFirstAnswer?: Figure<number>;
  transcriptPath?: string;
}

/** One grading of a run whose task has corrections. */
export interface AttemptRecord {
  grade: Grade | CodeGrade;
  /** Of a graded fail: whether the answer claimed success. */
  claimedSuccess?: Figure<boolean>;
}

export interface RunRecord {
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  roundId: string;
  runId: string;
  planId: string;
  task: string;
  configuration: string;
  configurationResolved: Configuration;
  repeat: number;
  harnessCommit?: string;
  /** The version of the engine in use, where the round had no harness commit. */
  engineVersion?: string;
  startedAt: string;
  endedAt: string;
  outcome: RecordOutcome;
  /** Why a run ended after its first session, when it did not come to its last grade. */
  failure?: string;
  /** Each start of the agent in order; the run's tokens, time and cost are those of all of them. */
  sessions?: SessionRecord[];
  /** For a task with corrections: each grading in order, and how many corrections a pass took. */
  attempts?: AttemptRecord[];
  corrections?: number | "never";
  /** For a task that says not to commit: whether a commit was made in the run directory. */
  committed?: Figure<boolean>;
  /** A task that completed: a question's property verdicts, or a code task's hidden-test result. */
  grade?: Grade | CodeGrade;
  /** What could not be read of what the run left, a sentence each. */
  unread?: string[];
  /** Why a graded run's change stands in no file of its run directory. */
  changeNotKept?: string;
  answer: string;
  tokens: AgentEventTokens;
  /** The helper agents of all its sessions, whose tokens are in the run's; unmeasured when those of one could not be read. Absent from a record written before they were counted. */
  helperAgents?: Figure<HelperAgents>;
  reportedCost?: { usd: number; basis: "notional" };
  turns?: number;
  /** The subscription's usage after the run, when the agent's stream had a reading. */
  usage?: UsageReading;
  wallMs: number;
  /** How the run's session ran. Absent from a record written before it was recorded, which says nothing of it. */
  sandbox?: "sandboxed" | "open";
  /** Each host the door of the sandbox refused the session, once. */
  refusedHosts?: string[];
  /** Of the last session. */
  sessionId?: string;
  transcriptPath?: string;
  runDir: string;
  /** Per source, the binary media left out of the run directory, so a missing screenshot reads as a removal. */
  mediaLeftOut?: MediaLeftOut[];
  figures: Figures;
}

/** Where a run's record is written. */
export const recordPath = (location: BenchmarkLocation, roundId: string, runId: string): string =>
  join(placesOf(location).runsWrite, roundId, `${runId}.json`);

/** Whether a record of the run exists in any place records are read from. */
export const recordExists = (location: BenchmarkLocation, roundId: string, runId: string): boolean =>
  placesOf(location).runs.some((folder) => existsSync(join(folder, roundId, `${runId}.json`)));

/** An error in words for a record, where a full disk or quota is named as such. */
export const inWords = (error: unknown): string =>
  isFullDisk(error) ? "the disk is full" : (error as Error).message;

/** Write a record once. An existing file is an error: the first record stands. A write that fails leaves no file. */
export async function writeRecord(location: BenchmarkLocation, record: RunRecord): Promise<string> {
  const path = recordPath(location, record.roundId, record.runId);
  let file: FileHandle | undefined;
  try {
    await mkdir(dirname(path), { recursive: true });
    file = await open(path, "wx");
    await file.writeFile(`${JSON.stringify(record, null, 2)}\n`);
    await file.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new BenchmarkError(`Record ${path} already exists; records are written once and never overwritten.`);
    }
    // Only what this call made is taken away.
    if (file !== undefined) {
      await file.close().catch(() => undefined);
      await rm(path, { force: true }).catch(() => undefined);
    }
    throw new BenchmarkError(`The record ${path} could not be written: ${inWords(error)}. What the run did is in its folder, ${record.runDir}.`);
  }
  return path;
}

/** Every readable record in the places records are read from, the first place holding a run standing for it. A file that does not parse is left out. */
export async function readRecords(location: BenchmarkLocation): Promise<RunRecord[]> {
  const records: RunRecord[] = [];
  const seen = new Set<string>();
  for (const root of placesOf(location).runs) {
    const rounds = await readdir(root).catch(() => [] as string[]);
    for (const round of rounds.sort()) {
      const names = await readdir(join(root, round)).catch(() => [] as string[]);
      for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
        try {
          const record = JSON.parse(readInstallText(join(root, round, name))) as RunRecord;
          if (record.schemaVersion !== RECORD_SCHEMA_VERSION || seen.has(`${record.roundId}/${record.runId}`)) continue;
          seen.add(`${record.roundId}/${record.runId}`);
          records.push(record);
        } catch {
          // An unreadable record cannot feed an estimate; it stays on disk untouched.
        }
      }
    }
  }
  return records;
}

/** The median total tokens of past records for a task and configuration, or null when there are none. */
export function medianTokens(records: readonly RunRecord[], task: string, configuration: string): number | null {
  const totals = records
    .filter((record) => record.task === task && record.configuration === configuration)
    .map((record) => sumTokens(record.tokens))
    .filter((total) => total > 0)
    .sort((a, b) => a - b);
  if (totals.length === 0) return null;
  const middle = Math.floor(totals.length / 2);
  return totals.length % 2 === 1 ? totals[middle] : Math.round((totals[middle - 1] + totals[middle]) / 2);
}
