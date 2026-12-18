/**
 * Where a plan's tasks are cut. A task is never held back or cut for how much it touches: a hundred
 * files with one line each are small, and one file can be large. A cut serves a proof or a decision, so
 * the one remark left here is on two tasks that follow each other with the same proof while nothing
 * else waits for the first: they were one task. It informs and holds nothing back.
 */

import type { PlanTask } from "../tools/get-next-tasks.js";

/** Two tasks in a row that share one proof. */
export interface OneProofPair {
  first: string;
  second: string;
}

/** Each pair of tasks that follow each other with the same verify, where no other task waits for the first. */
export function tasksSharingOneProof(tasks: readonly PlanTask[]): OneProofPair[] {
  return tasks.slice(1).flatMap((second, index) => {
    const first = tasks[index];
    const proof = first.verify.trim();
    if (proof === "" || proof !== second.verify.trim()) return [];
    const othersWait = tasks.some((task) => task !== second && task.blockedBy.includes(first.task));
    return othersWait ? [] : [{ first: first.task, second: second.task }];
  });
}
