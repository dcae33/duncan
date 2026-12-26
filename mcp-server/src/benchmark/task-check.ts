import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { gradedParts, type CodeTask, type GradedPart } from "./grade.js";
import { runGraderCommand, writeHiddenTests, type CommandResult, type GraderView } from "./grade-code.js";
import { runsOutsideForTests, type ModelInstall } from "../models/session.js";
import { realPathOf } from "../sandbox/rules.js";
import { BenchmarkError, assertRunsRootIsolated, exportSource, headCommit, leaveOut, linkDependencyPaths } from "./run-dir.js";
import { CHECKS_DIR, placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import { HEAD_COMMIT, loadTasks } from "./schema.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Checking that a code task measures something: its hidden tests must fail at the base and pass at the
 * shipped commit, or a grade says nothing about the agent. The check runs the task's own command
 * twice, starts no agent and spends no model token.
 */

export { CHECKS_DIR };

type PartResults = Record<"base" | "shipped", CommandResult>;

export interface TaskCheckRecord {
  taskId: string;
  /** Of the task file's content, so an edited task is no longer the one that was checked. */
  taskHash: string;
  base: CommandResult;
  shipped: CommandResult;
  /** Each repository's own two results, for a task graded in several; base and shipped are then the first one's. */
  parts?: ({ repo: string } & PartResults)[];
  verdict: "measures" | "refused";
  /** Why a refused task was refused. */
  reason?: string;
  checkedAt: string;
  /** How the commands ran. A record without it was made outside the sandbox. */
  sandbox?: "sandboxed" | "open";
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
export async function checkRefusal(location: BenchmarkLocation, task: CodeTask, { isOpen = false }: { isOpen?: boolean } = {}): Promise<string | null> {
  const record = await readCheckRecord(location, task.id);
  if (record === null) return `Task "${task.id}" has no check record; run benchmark-task-check first.`;
  if (record.sandbox !== "sandboxed" && !(isOpen && record.sandbox === "open")) {
    return `The check of task "${task.id}" does not say it ran inside the sandbox. Make it again with node mcp-server/dist/cli.js benchmark-task-check '{"task":"${task.id}"}', which starts no model.`;
  }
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
  /** For the product's own tests only: its switch runs the commands outside the sandbox. */
  install?: ModelInstall;
}

const CHECKS_SCRATCH = ".task-checks";

/** Run one repository's hidden tests at its base and at its shipped commit, both without the files a run of the task is not given. */
async function checkPart(task: CodeTask, part: GradedPart, scratch: string, context: CheckContext): Promise<PartResults> {
  const source = task.sources.find((entry) => entry.repo === part.repo)!;
  const repositoryDir = part.repo === "harness" ? context.harnessDir : join(context.codebasesDir, part.repo);
  const baseCommit = source.commit === HEAD_COMMIT ? await headCommit(context.harnessDir) : source.commit;
  const results = {} as PartResults;
  let leftOut: string[] = [];
  for (const [label, commit] of [["base", baseCommit], ["shipped", part.shippedCommit]] as const) {
    // Laid out as in a run directory, since the task names what it leaves out by its place there.
    const directory = join(scratch, label, source.at);
    await exportSource(repositoryDir, { repo: part.repo, commit, at: source.at }, directory, { keep: task.keepMedia });
    // Only what a run would have lost: a file the shipped change adds is one a run can add too.
    if (label === "base") leftOut = await leaveOut(join(scratch, label), task.omit);
    else await Promise.all(leftOut.map((entry) => rm(join(scratch, label, entry), { recursive: true, force: true })));
    await linkDependencyPaths(directory, repositoryDir, part.linkDependencies);
    await writeHiddenTests(repositoryDir, part.shippedCommit, directory, part.hiddenTests);
    const view: GraderView =
      runsOutsideForTests(context.install)
        ? { isOpen: true }
        : { writable: join(scratch, label), readable: part.linkDependencies.map((path) => realPathOf(join(repositoryDir, path))) };
    results[label] = await runGraderCommand(part.command, directory, task.grader.timeoutMinutes * 60 * 1000, view);
  }
  return results;
}

/** Why a repository's hidden tests measure nothing, or undefined when they do. */
function partRefusal(results: PartResults, isOpen: boolean): string | undefined {
  if (results.base.exitCode === 0) return "the hidden tests already pass at the base, so the task measures nothing";
  if (results.shipped.exitCode === 0) return undefined;
  const refusal = "the hidden tests do not pass at the shipped commit, so the task cannot be solved as graded";
  return isOpen ? refusal : [refusal, `. It ran in the sandbox, which has no network, not your home and no variable of your shell. `, ...(results.shipped.notes ?? []).map((note) => `${note} `), `Its output ended: ${lastLines(results.shipped.outputTail)}`].join("");
}

const TOLD_LINES = 5;
const TOLD_CHARS = 500;

const lastLines = (output: string): string => output.trimEnd().split("\n").slice(-TOLD_LINES).join(" / ").slice(-TOLD_CHARS) || "with nothing";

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

  const scratchRoot = join(resolve(context.runsRoot), CHECKS_SCRATCH);
  await mkdir(scratchRoot, { recursive: true });
  const scratch = await mkdtemp(join(scratchRoot, `${taskId}-`));
  try {
    const parts: NonNullable<TaskCheckRecord["parts"]> = [];
    for (const [index, part] of gradedParts(task).entries()) {
      parts.push({ repo: part.repo, ...(await checkPart(task, part, join(scratch, String(index)), context)) });
    }
    const refusals = parts.flatMap((part) => {
      const refusal = partRefusal(part, runsOutsideForTests(context.install));
      return refusal === undefined ? [] : [parts.length === 1 ? refusal : `in ${part.repo}, ${refusal}`];
    });
    const refusal = refusals.length === 0 ? undefined : refusals.join("; ");
    const record: TaskCheckRecord = {
      taskId,
      taskHash: (await readTaskFile(context.benchmarksDir, taskId)).hash,
      base: parts[0].base,
      shipped: parts[0].shipped,
      ...(parts.length === 1 ? {} : { parts }),
      verdict: refusal === undefined ? "measures" : "refused",
      ...(refusal === undefined ? {} : { reason: refusal }),
      checkedAt: (context.now ?? (() => new Date()))().toISOString(),
      sandbox: runsOutsideForTests(context.install) ? "open" : "sandboxed",
    };
    const path = checkRecordPath(context.benchmarksDir, taskId);
    await mkdir(dirname(path), { recursive: true });
    writePlain(path, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
