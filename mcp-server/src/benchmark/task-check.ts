import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { CodeTask } from "./grade.js";
import { runGraderCommand, writeHiddenTests, type CommandResult } from "./grade-code.js";
import { BenchmarkError, assertRunsRootIsolated, exportSource, headCommit, linkDependencyPaths } from "./run-dir.js";
import { CHECKS_DIR, placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import { HEAD_COMMIT, loadTasks } from "./schema.js";

/**
 * Checking that a code task measures something: its hidden tests must fail at the base and pass at the
 * shipped commit, or a grade says nothing about the agent. The check runs the task's own command
 * twice, starts no agent and spends no model token.
 */

export { CHECKS_DIR };

export interface TaskCheckRecord {
  taskId: string;
  /** Of the task file's content, so an edited task is no longer the one that was checked. */
  taskHash: string;
  base: CommandResult;
  shipped: CommandResult;
  verdict: "measures" | "refused";
  /** Why a refused task was refused. */
  reason?: string;
  checkedAt: string;
}

/** Where a task's check record is written. */
export const checkRecordPath = (location: BenchmarkLocation, taskId: string): string => join(placesOf(location).checksWrite, `${taskId}.json`);

export const hashTaskText = (content: string): string => createHash("sha256").update(content).digest("hex");

/** The task file's text and its hash; the file is whichever of the two YAML extensions exists. */
export async function readTaskFile(location: BenchmarkLocation, taskId: string): Promise<{ text: string; hash: string }> {
  const folders = placesOf(location).tasks.map((folder) => folder.dir);
  for (const folder of folders) {
    for (const extension of ["yaml", "yml"]) {
      try {
        const content = await readFile(join(folder, `${taskId}.${extension}`), "utf-8");
        return { text: content, hash: hashTaskText(content) };
      } catch {
        // Not this extension or folder; another may hold it.
      }
    }
  }
  throw new BenchmarkError(`No task file for "${taskId}" in ${folders.join(", ")}.`);
}

/** The task's check record from the first place that holds one. */
export async function readCheckRecord(location: BenchmarkLocation, taskId: string): Promise<TaskCheckRecord | null> {
  for (const folder of placesOf(location).checks) {
    try {
      return JSON.parse(await readFile(join(folder, `${taskId}.json`), "utf-8")) as TaskCheckRecord;
    } catch {
      // Not in this place; the old folder may hold it.
    }
  }
  return null;
}

/** Why a code task may not run, or null when its check record is current and measures. */
export async function checkRefusal(location: BenchmarkLocation, task: CodeTask): Promise<string | null> {
  const record = await readCheckRecord(location, task.id);
  if (record === null) return `Task "${task.id}" has no check record; run benchmark-task-check first.`;
  if (record.verdict !== "measures") return `Task "${task.id}" was refused by its check: ${record.reason ?? "no reason recorded"}.`;
  if (record.taskHash !== (await readTaskFile(location, task.id)).hash) {
    return `Task "${task.id}" changed since its check; run benchmark-task-check again.`;
  }
  return null;
}

export interface CheckContext {
  benchmarksDir: BenchmarkLocation;
  codebasesDir: string;
  harnessDir: string;
  runsRoot: string;
  now?: () => Date;
}

const CHECKS_SCRATCH = ".task-checks";

/** Check a code task: red at its base and green when shipped, both with the hidden tests written in. */
export async function checkTask(input: { task?: unknown }, context: CheckContext): Promise<TaskCheckRecord> {
  if (typeof input.task !== "string" || input.task.trim() === "") throw new BenchmarkError("Missing required: task");
  const taskId = input.task.trim();
  assertRunsRootIsolated(context.runsRoot);

  const { items, problems } = await loadTasks(context.benchmarksDir);
  const task = items.find((entry) => entry.id === taskId);
  if (task === undefined) {
    throw new BenchmarkError(`Unknown task "${taskId}"${problems.length > 0 ? `; the task files have problems:\n${problems.join("\n")}` : "."}`);
  }
  if (task.kind !== "code") throw new BenchmarkError(`Task "${taskId}" is a ${task.kind} task; only code tasks are checked.`);

  const source = task.sources.find((entry) => entry.repo === task.grader.repo)!;
  const repositoryDir = task.grader.repo === "harness" ? context.harnessDir : join(context.codebasesDir, task.grader.repo);
  const baseCommit = source.commit === HEAD_COMMIT ? await headCommit(context.harnessDir) : source.commit;
  const timeoutMs = task.grader.timeoutMinutes * 60 * 1000;

  const scratchRoot = join(resolve(context.runsRoot), CHECKS_SCRATCH);
  await mkdir(scratchRoot, { recursive: true });
  const scratch = await mkdtemp(join(scratchRoot, `${taskId}-`));
  try {
    const results: Record<"base" | "shipped", CommandResult> = {} as Record<"base" | "shipped", CommandResult>;
    for (const [label, commit] of [["base", baseCommit], ["shipped", task.grader.shippedCommit]] as const) {
      const directory = join(scratch, label);
      await exportSource(repositoryDir, { repo: task.grader.repo, commit, at: "." }, directory);
      await linkDependencyPaths(directory, repositoryDir, task.linkDependencies);
      await writeHiddenTests(repositoryDir, task.grader.shippedCommit, directory, task.grader.hiddenTests);
      results[label] = await runGraderCommand(task.grader.command, directory, timeoutMs);
    }

    const refusal =
      results.base.exitCode === 0
        ? "the hidden tests already pass at the base, so the task measures nothing"
        : results.shipped.exitCode !== 0
          ? "the hidden tests do not pass at the shipped commit, so the task cannot be solved as graded"
          : undefined;
    const record: TaskCheckRecord = {
      taskId,
      taskHash: (await readTaskFile(context.benchmarksDir, taskId)).hash,
      base: results.base,
      shipped: results.shipped,
      verdict: refusal === undefined ? "measures" : "refused",
      ...(refusal === undefined ? {} : { reason: refusal }),
      checkedAt: (context.now ?? (() => new Date()))().toISOString(),
    };
    const path = checkRecordPath(context.benchmarksDir, taskId);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
