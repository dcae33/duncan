import type { PlanTask } from "../tools/get-next-tasks.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AvailableTask {
  taskId: string;
  name: string;
  files: string[];
  parallel: boolean;
  blockedBy: string[];
}

export interface ExecutionHints {
  parallelGroups: string[][];
  suggestedApproach: "parallel" | "sequential" | "mixed";
  taskCount: number;
}

export interface RelatedTask {
  taskId: string;
  name: string;
  files: string[];
  canRunInParallel: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hasFileOverlap(filesA: string[], filesB: string[]): boolean {
  const setA = new Set(filesA);
  return filesB.some((f) => setA.has(f));
}

function phasePrefix(taskId: string): string {
  const match = taskId.match(/^(P\d+)\./);
  return match ? match[1] : "";
}

// ---------------------------------------------------------------------------
// Pure functions
// ---------------------------------------------------------------------------

/**
 * Groups tasks where `parallel: true` AND no file overlap between group members.
 * Tasks with `parallel: false` go in singleton groups.
 */
export function computeParallelGroups(tasks: AvailableTask[]): string[][] {
  const groups: { ids: string[]; files: string[] }[] = [];

  for (const task of tasks) {
    if (!task.parallel) {
      groups.push({ ids: [task.taskId], files: [...task.files] });
      continue;
    }

    let placed = false;
    for (const group of groups) {
      // Only add to groups that were started by parallel tasks
      // (singleton groups from parallel:false tasks have exactly one entry
      //  and we skip them by checking the first task's parallel flag)
      const firstTask = tasks.find((t) => t.taskId === group.ids[0]);
      if (!firstTask?.parallel) continue;

      if (!hasFileOverlap(group.files, task.files)) {
        group.ids.push(task.taskId);
        group.files.push(...task.files);
        placed = true;
        break;
      }
    }

    if (!placed) {
      groups.push({ ids: [task.taskId], files: [...task.files] });
    }
  }

  return groups.map((g) => g.ids);
}

/**
 * Computes execution hints for a set of available tasks.
 */
export function computeHints(
  availableTasks: AvailableTask[],
  _allTasks: PlanTask[]
): ExecutionHints {
  const parallelGroups = computeParallelGroups(availableTasks);

  let suggestedApproach: ExecutionHints["suggestedApproach"];
  if (availableTasks.length <= 1 || availableTasks.every((t) => !t.parallel)) {
    suggestedApproach = "sequential";
  } else if (availableTasks.every((t) => t.parallel)) {
    suggestedApproach = "parallel";
  } else {
    suggestedApproach = "mixed";
  }

  return {
    parallelGroups,
    suggestedApproach,
    taskCount: parallelGroups.length,
  };
}

/**
 * Finds same-phase tasks that are available (not done, not claimed, not blocked)
 * and indicates whether they can run in parallel with the given task.
 */
export function findRelatedTasks(
  taskId: string,
  allTasks: PlanTask[],
  taskStates: Record<string, { status: string }>
): RelatedTask[] {
  const prefix = phasePrefix(taskId);
  if (!prefix) return [];

  const currentTask = allTasks.find((t) => t.task === taskId);
  if (!currentTask) return [];

  // Determine which tasks are done for blocked-check
  const doneTasks = new Set<string>();
  for (const [id, ts] of Object.entries(taskStates)) {
    if (ts.status === "done") doneTasks.add(id);
  }

  return allTasks
    .filter((t) => {
      if (t.task === taskId) return false;
      if (!t.task.startsWith(prefix + ".")) return false;

      const state = taskStates[t.task];
      if (state?.status === "done") return false;

      const isBlocked = t.blockedBy.some((dep) => !doneTasks.has(dep));
      if (isBlocked) return false;

      return true;
    })
    .map((t) => ({
      taskId: t.task,
      name: t.name,
      files: t.files,
      canRunInParallel:
        t.parallel &&
        currentTask.parallel &&
        !hasFileOverlap(t.files, currentTask.files),
    }));
}
