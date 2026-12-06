import type { PlanTask } from "../tools/get-next-tasks.js";
import { renderDoneWhenChecklist, type DoneWhenEntry } from "../templates/plan.js";

/**
 * The working-notes file, state/notes/{milestone}.md: the handoff a context reset rides on.
 *
 * Two parts share the file. Between the markers is what checkpoint regenerates from the plan and
 * the milestone state: progress, blockers and the next actions. Everything outside them is the
 * agent's own (codebase notes, mid-task decisions, drift entries) and is kept verbatim. The
 * generated part holds no timestamp, id or model output, so two checkpoints of the same state
 * write the same bytes and a diff of the file only ever shows real progress.
 */

export const NOTES_START = "<!-- checkpoint:start — generated from the plan and milestone state; edits here are overwritten -->";
export const NOTES_END = "<!-- checkpoint:end -->";

/** A task's entry in the milestone YAML. */
export interface TaskRecord {
  status: string;
  blocker?: string;
  reason?: string;
}

export type NotesTask = Pick<PlanTask, "task" | "name" | "blockedBy" | "verify">;

export interface NotesInput {
  milestone: string;
  /** The plan's filename under plans/. */
  plan: string;
  doneWhen: readonly DoneWhenEntry[];
  /** In plan order. */
  tasks: readonly NotesTask[];
  states: Readonly<Record<string, TaskRecord>>;
}

interface NamedTask {
  id: string;
  name: string;
}

export interface NotesView {
  done: NamedTask[];
  inProgress: (NamedTask & { verify: string })[];
  blocked: (NamedTask & { blocker?: string })[];
  superseded: (NamedTask & { reason?: string })[];
  pending: NamedTask[];
  /** The pending tasks whose dependencies are all done, in plan order. */
  next: (NamedTask & { verify: string })[];
  /** One line naming what to do first: the task in progress, else the first next action. */
  nextAction: string | null;
}

/** Legacy `completed` is the pre-v0.6.2 spelling of done. */
const statusOf = (record: TaskRecord | undefined): string =>
  record === undefined ? "pending" : record.status === "completed" ? "done" : record.status;

/** Sort the tasks into their states, plan order kept; state-only tasks follow the plan's. */
export function buildNotesView(input: NotesInput): NotesView {
  const planIds = new Set(input.tasks.map((task) => task.task));
  const tasks: NotesTask[] = [
    ...input.tasks,
    ...Object.keys(input.states)
      .filter((id) => !planIds.has(id))
      .sort()
      .map((id) => ({ task: id, name: "", blockedBy: [], verify: "" })),
  ];

  const view: NotesView = { done: [], inProgress: [], blocked: [], superseded: [], pending: [], next: [], nextAction: null };
  const doneIds = new Set(tasks.filter((task) => statusOf(input.states[task.task]) === "done").map((task) => task.task));

  for (const task of tasks) {
    const record = input.states[task.task];
    const named = { id: task.task, name: task.name };
    switch (statusOf(record)) {
      case "done":
        view.done.push(named);
        break;
      case "in_progress":
        view.inProgress.push({ ...named, verify: task.verify });
        break;
      case "blocked":
        view.blocked.push({ ...named, ...(record?.blocker ? { blocker: record.blocker } : {}) });
        break;
      case "superseded":
        view.superseded.push({ ...named, ...(record?.reason ? { reason: record.reason } : {}) });
        break;
      default:
        view.pending.push(named);
        if (task.blockedBy.every((dep) => doneIds.has(dep))) view.next.push({ ...named, verify: task.verify });
    }
  }

  // A task in progress comes first: a fresh session finishes what was started before taking new work.
  const first = view.inProgress[0] ?? view.next[0];
  if (first) view.nextAction = `${view.inProgress[0] ? "continue " : ""}${label(first)}`;
  else if (tasks.length > 0 && view.pending.length === 0 && view.blocked.length === 0) {
    view.nextAction = "complete the milestone";
  }
  return view;
}

const label = (task: NamedTask): string => (task.name ? `${task.id} ${task.name}` : task.id);

const verifySuffix = (verify: string): string => (verify ? ` — verify: \`${verify}\`` : "");

/** The generated part, markers included. */
export function renderNotesBlock(input: NotesInput, view: NotesView = buildNotesView(input)): string {
  const lines = [NOTES_START, `## Checkpoint: ${input.milestone}`, "", `Plan: \`plans/${input.plan}\``, ""];

  if (input.doneWhen.length > 0) {
    lines.push("### Done When", ...renderDoneWhenChecklist([...input.doneWhen]), "");
  }

  lines.push("### Tasks");
  lines.push(`- Done (${view.done.length}): ${view.done.map((task) => task.id).join(", ") || "none"}`);
  lines.push(`- In progress: ${view.inProgress.map(label).join("; ") || "none"}`);
  for (const task of view.blocked) lines.push(`- Blocked: ${label(task)} (blocker: ${task.blocker ?? "none recorded"})`);
  for (const task of view.superseded) lines.push(`- Superseded: ${label(task)} (reason: ${task.reason ?? "none recorded"})`);
  lines.push(`- Pending (${view.pending.length}): ${view.pending.map((task) => task.id).join(", ") || "none"}`);
  lines.push("");

  lines.push("### Next actions");
  for (const task of view.inProgress) lines.push(`- continue ${label(task)}${verifySuffix(task.verify)}`);
  for (const task of view.next) lines.push(`- ${label(task)}${verifySuffix(task.verify)}`);
  if (view.inProgress.length === 0 && view.next.length === 0) {
    lines.push(`- ${view.nextAction ?? "none unblocked: clear a blocker first"}`);
  }

  lines.push(NOTES_END);
  return lines.join("\n");
}

/** What a new file holds outside the generated part. */
export function newAgentPart(milestone: string): { before: string; after: string } {
  return {
    before: `# ${milestone}: working notes\n\n`,
    after:
      "\n\n## Agent notes\n\n" +
      "Codebase notes, mid-task decisions and drift go here. checkpoint keeps this part as written.\n",
  };
}

/**
 * Merge a freshly rendered block into the file's current text: the text between the markers is
 * replaced and nothing else is touched. A file without both markers was written by hand, and is
 * kept whole after the block; no file at all gets the new-file frame.
 */
export function mergeNotes(existing: string | null, block: string, milestone: string): string {
  if (existing === null) {
    const { before, after } = newAgentPart(milestone);
    return before + block + after;
  }
  const start = existing.indexOf(NOTES_START);
  const end = start === -1 ? -1 : existing.indexOf(NOTES_END, start);
  if (start === -1 || end === -1) return `${block}\n\n${existing}`;
  return existing.slice(0, start) + block + existing.slice(end + NOTES_END.length);
}
