/**
 * Task decomposition signals.
 *
 * A plan task should be a single, followable unit of work. This module detects
 * *oversized* tasks — too many files, too many distinct concerns, or a verify
 * that implies several commands — and proposes a structural split into smaller
 * single-focus subtasks. It produces **suggestions only**; it never rewrites a
 * plan, and the prose for each subtask is left to the operator/`/plan-review`.
 *
 * The detector is deterministic (used as a signal in `/plan-review`); the
 * semantic judgement of *how* best to split is the skill's, guided by it.
 */

import { dirname } from "node:path";
import type { PlanTask } from "../tools/get-next-tasks.js";

/** A task touching more implementation files than this is a size signal. */
const MAX_FILES = 4;
/** A task spanning at least this many distinct implementation concerns (directories) is a signal. */
const MAX_CONCERNS = 3;

/**
 * A file that is the task's own verification, not a separate concern. Test files
 * are excluded from the size assessment: a task legitimately ships one
 * implementation module, wires it in, and tests it — that impl + wiring + test
 * spread must not read as "3 concerns". Only genuine multi-module implementation
 * breadth should flag.
 */
function isTestFile(file: string): boolean {
  return /(^|\/)__tests__\//.test(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
}

export interface SizeAssessment {
  oversized: boolean;
  signals: string[];
}

export interface SubtaskSuggestion {
  /** Short label for what this subtask is scoped to (the concern or file). */
  focus: string;
  /** The subset of the original task's files this subtask covers. */
  files: string[];
  /** A single runnable verify (reused from the task, or a placeholder to fill). */
  verify: string;
}

/** The directory a file lives in, used as a rough "concern" key. */
function concernOf(file: string): string {
  const dir = dirname(file);
  return dir === "." ? "(root)" : dir;
}

/**
 * Whether a verify string implies several *distinct* commands — a sign the task
 * verifies several deliverables. Deliberately conservative: a leading `cd <path>`
 * is setup, not a command, and a single compound assertion (e.g. `test -f X &&
 * grep -q Y X`) is one check. Only 3+ substantive command segments count.
 */
function verifyImpliesMultipleCommands(verify: string): boolean {
  const segments = verify
    .trim()
    .split(/\s&&\s|\s\|\|\s|;\s|\n/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && !/^cd\s/.test(segment));
  return segments.length >= 3;
}

/** Assess whether a task is oversized and why. Test files are not counted — a
 * task's own test is part of the task, never a separate concern or a size unit. */
export function assessTaskSize(task: PlanTask): SizeAssessment {
  const signals: string[] = [];
  const implFiles = task.files.filter((file) => !isTestFile(file));

  if (implFiles.length > MAX_FILES) {
    signals.push(`touches ${implFiles.length} implementation files (> ${MAX_FILES})`);
  }

  const concerns = new Set(implFiles.map(concernOf));
  if (concerns.size >= MAX_CONCERNS) {
    signals.push(`spans ${concerns.size} implementation concerns: ${[...concerns].join(", ")}`);
  }

  if (verifyImpliesMultipleCommands(task.verify)) {
    signals.push("verify implies multiple commands");
  }

  return { oversized: signals.length > 0, signals };
}

/**
 * Propose a structural split of an oversized task into single-focus subtasks.
 * Strategy: group the task's files by concern (directory) and make one subtask
 * per concern; if everything is in one concern, fall back to one subtask per
 * file. Output is a scaffold — focus + files + a single verify — with no code
 * and no prose action (the operator/`/plan-review` writes the action).
 * Returns [] for a task that isn't oversized.
 */
export function suggestSubtasks(task: PlanTask): SubtaskSuggestion[] {
  const assessment = assessTaskSize(task);
  if (!assessment.oversized) return [];

  const singleVerify = verifyImpliesMultipleCommands(task.verify)
    ? "<define a single runnable verify for this subtask>"
    : task.verify;

  // Split over implementation files only — the test rides whichever subtask it belongs to.
  const implFiles = task.files.filter((file) => !isTestFile(file));

  // Group files by concern.
  const byConcern = new Map<string, string[]>();
  for (const file of implFiles) {
    const concern = concernOf(file);
    const group = byConcern.get(concern) ?? [];
    group.push(file);
    byConcern.set(concern, group);
  }

  if (byConcern.size > 1) {
    return [...byConcern.entries()].map(([concern, files]) => ({
      focus: `concern: ${concern}`,
      files,
      verify: singleVerify,
    }));
  }

  // Single concern but oversized (too many files / multi-command verify): split per file.
  if (implFiles.length > 1) {
    return implFiles.map((file) => ({
      focus: `file: ${file}`,
      files: [file],
      verify: singleVerify,
    }));
  }

  // One file, oversized only by a multi-command verify: suggest splitting the verify.
  return [
    { focus: task.files[0] ?? "(no files)", files: task.files, verify: "<split into one verify per check>" },
  ];
}
