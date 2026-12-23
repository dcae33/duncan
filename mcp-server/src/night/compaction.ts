import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DUE_DAYS, readArchiveMap, scanMemory, type MemoryScan } from "../memory/scan.js";
import type { Configuration } from "../benchmark/schema.js";
import type { ModelClass } from "../utils/model-classes.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";
import { readAllRecords, type JobRecord } from "./records.js";
import type { NightPaths } from "./paths.js";

/**
 * Memory compaction as a night job. A model reads one workspace's memory and writes a plan; plain code
 * then checks and applies it. The model's settings let it read only that memory and write only its own
 * working directory, so a draft that goes wrong changes nothing, and it cannot see another workspace.
 */

export const COMPACTION_TIMEOUT_MS = 45 * 60 * 1000;
export const COMPACTION_PLAN_FILE = "plan.json";
export const COMPACTION_SCAN_FILE = "scan.json";

/** After a job that failed or ran out of time, this long before the night spends on that workspace again. */
const RETRY_AFTER_DAYS = 7;
const DAY_MS = 86_400_000;

export const COMPACTION_CONFIGURATION: Configuration = {
  name: "night-compaction",
  description: "The night's memory compaction: a model drafts a plan, code applies it",
  off: [],
  guardUsd: 5,
};

export const COMPACTION_MODEL_CLASS: ModelClass = "standard";

export interface CompactionContext {
  instance: LoadedInstance;
  /** The built CLI, which the job may call only to check its plan. */
  cliPath: string;
  playbookPath: string;
  /** Replaces the claude command: the tests give a stub. */
  agentCommand?: string[];
}

export interface DueCompaction {
  workspace: LoadedWorkspace;
  scan: MemoryScan;
  /** Set when the workspace is due but the night should not spend on it now. */
  refusal?: { rule: "recent-failure"; why: string };
}

export const compactionJobId = (workspace: string): string => `compact-${workspace}`;

/** The workspaces whose memory a night should compact, from the scan alone. Starts nothing. */
export async function dueCompactions(context: CompactionContext | undefined, paths: NightPaths, now: Date): Promise<DueCompaction[]> {
  if (context === undefined) return [];
  const records = await readAllRecords(paths);
  const due: DueCompaction[] = [];
  for (const workspace of context.instance.workspaces) {
    let scan: MemoryScan;
    try {
      scan = scanMemory(context.instance, workspace, now);
    } catch {
      // A folder that cannot be read must not cost the night its other jobs; the session-start line still says so.
      continue;
    }
    if (!scan.due) continue;
    due.push({ workspace, scan, ...recentFailure(records.map((entry) => entry.record), workspace.name, now) });
  }
  return due;
}

export interface DueFold {
  workspace: LoadedWorkspace;
  uses: number;
}

export const foldJobId = (workspace: string): string => `free-fold-${workspace}`;
export const foldSource = (workspace: string): string => `fold-${workspace}`;

/**
 * The workspaces whose waiting uses the night counts without a model: uses are waiting, no compaction job
 * is planned for the workspace tonight, and neither a run nor a fold happened in the last seven days.
 */
export function dueFolds(context: CompactionContext | undefined, compactions: DueCompaction[], now: Date): DueFold[] {
  if (context === undefined) return [];
  const folds: DueFold[] = [];
  for (const workspace of context.instance.workspaces) {
    if (compactions.some((due) => due.workspace.name === workspace.name)) continue;
    try {
      const scan = scanMemory(context.instance, workspace, now);
      if (scan.unfoldedUses === 0) continue;
      const lastFold = readArchiveMap(join(workspace.personalDir, "memory")).lastFold;
      const foldedAt = lastFold === undefined ? Number.NaN : Date.parse(lastFold);
      const sinceFold = Number.isNaN(foldedAt) ? null : Math.floor((Date.parse(now.toISOString().slice(0, 10)) - foldedAt) / DAY_MS);
      if ((scan.daysSinceLastRun ?? Infinity) < DUE_DAYS || (sinceFold ?? Infinity) < DUE_DAYS) continue;
      folds.push({ workspace, uses: scan.unfoldedUses });
    } catch {
      // A folder that cannot be read must not cost the night its other jobs.
      continue;
    }
  }
  return folds;
}

function recentFailure(records: JobRecord[], workspace: string, now: Date): Pick<DueCompaction, "refusal"> {
  const failed = records.filter((record) => record.jobId === compactionJobId(workspace) && (record.outcome === "failed" || record.outcome === "timed-out")).at(-1);
  if (failed === undefined) return {};
  const age = (now.getTime() - Date.parse(failed.endedAt)) / DAY_MS;
  if (age >= RETRY_AFTER_DAYS) return {};
  return { refusal: { rule: "recent-failure", why: `the job ${failed.outcome} ${Math.floor(age)} days ago: ${failed.detail ?? "no detail"}` } };
}

/** The job's prompt: the operator-run playbook, with the one difference that code applies the plan. */
export function compactionInstruction(context: CompactionContext, due: DueCompaction, workDir: string): string {
  const memoryDir = join(due.workspace.personalDir, "memory");
  const planPath = join(workDir, COMPACTION_PLAN_FILE);
  const check = `node ${context.cliPath} memory-compact-check '${JSON.stringify({ workspace: due.workspace.name, plan: planPath })}'`;
  // A real run was due on 21 changed files and read none of them, so the files to read are named here.
  const toRead = [...(due.scan.changedSinceLastRun ?? []), ...(due.scan.newSinceLastRun ?? [])];
  return [
    `You are the night shift's memory compaction for workspace ${due.workspace.name}. Nobody is there to answer.`,
    `Memory folder: ${memoryDir}, with its files listed in MEMORY.md. The scan has already run and is at ${join(workDir, COMPACTION_SCAN_FILE)}, so do not run memory-scan. Why it is due: ${due.scan.dueReasons.join("; ")}.`,
    ...(toRead.length === 0
      ? []
      : [`These files changed or are new since the last run: ${toRead.join(", ")}. Read every one of them before you write the plan, and CORE.md with them. A scan with no clusters does not mean nothing overlaps: a rule added to one file can repeat or contradict a rule in another, and only reading shows it.`]),
    "Read files with the Read tool and write the plan with the Write tool. You can run exactly one shell command, the check below, as written and on its own: no cd, no pipes, no chaining. Every other shell command is refused, and a refusal says nothing about this one, so run the check whatever else was refused.",
    "You cannot edit memory files. Any change to a topic, even one line, goes in the plan's writes as the whole file with your change in it. This is the job's normal work, so do not leave a merge for a later run because it means rewriting a topic: only a file already over the size the scan reports stays out, with a flag.",
    `Do not apply anything. Write the plan as JSON to ${planPath}, then run:`,
    check,
    `Fix what it refuses and run it again, and stop when it passes. The runner applies a plan that passes, and refuses the whole job for a plan that does not. If there is nothing worth merging, write {"workspace":"${due.workspace.name}"}.`,
    "Follow the playbook below, skipping its steps about scanning, checking with its relative path, applying and asking the operator: anything you would ask goes in the plan as a flag or a major.",
    "",
    readFileSync(context.playbookPath, "utf-8"),
  ].join("\n");
}
