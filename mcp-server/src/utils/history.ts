import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectPath, fileExists, readYaml, readMarkdown, writeYaml, withFileLock } from "./files.js";
import { parsePlanTasks, type PlanTask } from "../tools/get-next-tasks.js";
import type { DoneWhenEntry } from "../templates/plan.js";

/**
 * The milestone history ledger (state/history.yaml). It is a structured record
 * of completed milestones — what / when / status — owned from v0.6.2 onward by
 * the `complete` and `sync-history` commands. Narrative lives in summary.md.
 *
 * Serialization is canonical block-style YAML (via the shared writer). The
 * pre-v0.6.2 hand-formatting (flow-style task maps and `# N` count comments) is
 * cosmetic and intentionally not preserved once a write touches the file.
 */
export interface HistoryTaskEntry {
  status: string;
  name: string;
  /** Why a superseded task was closed without being run. Absent on every other status. */
  reason?: string;
}

/**
 * How a milestone closed. `completed` is every task finished; `superseded` is a
 * milestone closed with work deliberately left unrun because the question changed.
 * A ledger entry written before this field existed carries no outcome, and an
 * absent outcome means `completed` — the only thing the old writer could record.
 */
export type MilestoneOutcome = "completed" | "superseded";

export interface HistoryMilestoneEntry {
  name: string;
  started: string;
  completed: string;
  /** That the milestone is closed and recorded. How it closed is `outcome`. */
  status: string;
  outcome?: MilestoneOutcome;
  /** Date a ledgered milestone was reverted, set by revert-milestone. */
  revertedOn?: string;
  /** Why it was reverted. Required alongside revertedOn; a bare revert says nothing. */
  revertedReason?: string;
  plan: string;
  tasks: Record<string, HistoryTaskEntry>;
  /**
   * The plan's Done When entries this completion claims, recorded by `complete`. Absent on
   * entries from plans without the section and on entries written before it existed.
   */
  doneWhen?: DoneWhenEntry[];
}

export interface HistoryLedger {
  project: string;
  milestones: HistoryMilestoneEntry[];
}

/**
 * Shape of a milestone YAML the ledger is built from. Old YAMLs may still carry
 * a per-task `assignee`; it is tolerated on read and never written.
 */
export interface MilestoneState {
  milestone: string;
  plan?: string;
  started?: string;
  completed?: string;
  tasks: Record<string, { status: string; assignee?: string | null; reason?: string }>;
}

/**
 * The task statuses that close a task. `done` is work finished; `superseded` is work
 * deliberately closed without being run. Completion asks whether anything is still
 * open, and both answer no — which of the two happened is carried by the outcome, not
 * by whether the milestone may close.
 */
export const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(["done", "superseded"]);

/**
 * The statuses that mean work is still open, and so the only ones a one-move close
 * may rewrite. Anything else is a record rather than an opening — a finished task, an
 * already-recorded supersession, the legacy `completed`, or a status some hand edit
 * invented — and closing a milestone must not overwrite any of them.
 */
export const OPEN_TASK_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "blocked"]);

/**
 * Record a milestone's start date on first touch only — sets `started` when it
 * is not already present and never overwrites an existing value. Mutates and
 * returns the milestone state. Shared by claim-task and update-status.
 */
export function stampStartDate<T extends { started?: string }>(milestoneState: T, today: string): T {
  if (!milestoneState.started) milestoneState.started = today;
  return milestoneState;
}

/** Today's date as YYYY-MM-DD. */
export function todayDate(): string {
  return new Date().toISOString().split("T")[0];
}

/**
 * Explicit placeholder for a date that is genuinely not known — used by
 * sync-history when reconciling a milestone whose real closure date was never
 * recorded. Preferred over fabricating today's date, which reads as fact.
 */
export const UNKNOWN_DATE = "unknown";

/** Derive a YYYY-MM-DD date from a plan filename's YYYYMMDD- prefix, or null. */
export function planDateFromFilename(filename: string): string | null {
  const match = filename.match(/^(\d{4})(\d{2})(\d{2})-/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The milestone name a plan file belongs to: filename without date prefix or extension. */
export function milestoneNameFromPlan(filename: string): string {
  return filename.replace(/^\d{8}-/, "").replace(/\.md$/, "");
}

/** Result of a sync-history reconciliation pass (no writes beyond the ledger itself). */
export interface ReconcileResult {
  project: string;
  /** Milestone names newly written to the ledger this pass. */
  added: string[];
  /** Milestones needing operator confirmation before they can be recorded. */
  pending: { milestone: string; plan: string | null; reason: string }[];
  /** Milestones intentionally left untouched (active, or already ledgered). */
  skipped: string[];
}

function ledgerPath(project: string, projectsDir?: string): string {
  return projectsDir === undefined
    ? projectPath(project, "state", "history.yaml")
    : join(projectsDir, project, "state", "history.yaml");
}

/**
 * Read the project's ledger, or return a well-formed empty skeleton when the
 * file does not exist yet. The skeleton carries the standard header fields so a
 * first write produces a valid, parseable ledger.
 *
 * `projectsDir` is for readers that were handed a root rather than detecting one — the read-only
 * detect path the eval surface runs. Omitted, it resolves through the repo config exactly as it
 * always has, which is what every writing caller does.
 */
export async function readOrInitLedger(project: string, projectsDir?: string): Promise<HistoryLedger> {
  const path = ledgerPath(project, projectsDir);
  if (await fileExists(path)) {
    // Old ledgers may carry a top-level `assignee`; it is left untouched on disk
    // (read tolerantly) but no longer maintained by the single-user workflow.
    const ledger = await readYaml<HistoryLedger>(path);
    ledger.milestones = ledger.milestones ?? [];
    return ledger;
  }
  return { project, milestones: [] };
}

/** Canonical task status: legacy `completed` normalizes to `done`. */
function normalizeStatus(status: string): string {
  return status === "completed" ? "done" : status;
}

/**
 * Whether a recorded status closes a task, as the reconciler and the validate rule
 * that checks it both read it. `done` and `superseded` are the current vocabulary;
 * `completed` is the pre-v0.6.2 spelling of done, accepted on read here as it always
 * has been.
 *
 * The two callers share this one definition rather than each carrying its own: they
 * ask the same question of the same files, and when their answers drift validate
 * demands a ledger entry sync-history has already declined to write.
 */
export function isTerminalTaskStatus(status: string | undefined): boolean {
  return status !== undefined && TERMINAL_TASK_STATUSES.has(normalizeStatus(status));
}

/**
 * Build a ledger entry from a milestone's state and its plan. Task names come
 * from the plan (the plan owns names; milestone YAMLs store only status); a task
 * present in the milestone YAML but absent from the plan falls back to its id so
 * no name is ever blank. A milestone with no recorded start date falls back to
 * the completed date.
 */
export function buildMilestoneEntry(
  milestoneState: MilestoneState,
  planTasks: PlanTask[],
  completedDate: string,
  options: { outcome?: MilestoneOutcome; doneWhen?: DoneWhenEntry[] } = {},
): HistoryMilestoneEntry {
  const namesById = new Map(planTasks.map((task) => [task.task, task.name]));

  const tasks: Record<string, HistoryTaskEntry> = {};
  let anySuperseded = false;
  for (const [taskId, taskState] of Object.entries(milestoneState.tasks ?? {})) {
    const planName = namesById.get(taskId);
    const status = normalizeStatus(taskState.status);
    if (status === "superseded") anySuperseded = true;
    tasks[taskId] = {
      status,
      name: planName && planName.length > 0 ? planName : taskId,
      // The reason travels with the task into the ledger: the record of why something
      // closed belongs where the record of what closed already lives.
      ...(status === "superseded" && taskState.reason ? { reason: taskState.reason } : {}),
    };
  }

  // The task list decides the floor. A caller may name the outcome — that is how a
  // milestone with nothing left open still closes as superseded — but no caller can
  // record a milestone with a superseded task as plainly completed, which would leave
  // the entry disagreeing with its own tasks.
  const outcome: MilestoneOutcome =
    anySuperseded || options.outcome === "superseded" ? "superseded" : "completed";

  return {
    name: milestoneState.milestone,
    started: milestoneState.started || completedDate,
    completed: completedDate,
    status: "done",
    outcome,
    plan: milestoneState.plan || "unknown",
    tasks,
    ...(options.doneWhen && options.doneWhen.length > 0 ? { doneWhen: options.doneWhen } : {}),
  };
}

/**
 * Upsert a milestone entry into the ledger, keyed by milestone name: an existing
 * entry is replaced in place (keeping its position); a new name is appended after
 * existing entries. Mutates and returns the ledger.
 */
export function upsertMilestoneEntry(
  ledger: HistoryLedger,
  entry: HistoryMilestoneEntry,
): HistoryLedger {
  const index = ledger.milestones.findIndex((milestone) => milestone.name === entry.name);
  if (index >= 0) {
    ledger.milestones[index] = entry;
  } else {
    ledger.milestones.push(entry);
  }
  return ledger;
}

/** Write the ledger back as canonical block-style YAML. */
export async function writeLedger(project: string, ledger: HistoryLedger): Promise<void> {
  await writeYaml(ledgerPath(project), ledger);
}

/**
 * High-level record path used by both `complete` and `sync-history`: read (or
 * init) the ledger, build and upsert the milestone entry, and write.
 * Returns whether the entry was newly added (true) or was there already (false),
 * together with the outcome it was recorded under. With `onlyNew` an entry that
 * is there already stays as it is.
 */
export async function recordMilestone(
  project: string,
  milestoneState: MilestoneState,
  planTasks: PlanTask[],
  completedDate: string,
  options: { outcome?: MilestoneOutcome; doneWhen?: DoneWhenEntry[]; onlyNew?: boolean } = {},
): Promise<{ added: boolean; outcome: MilestoneOutcome }> {
  const entry = buildMilestoneEntry(milestoneState, planTasks, completedDate, options);
  return withFileLock(ledgerPath(project), async () => {
    const ledger = await readOrInitLedger(project);
    const existed = ledger.milestones.some((milestone) => milestone.name === milestoneState.milestone);
    if (!(existed && options.onlyNew)) await writeLedger(project, upsertMilestoneEntry(ledger, entry));
    return { added: !existed, outcome: entry.outcome ?? "completed" };
  });
}

/**
 * Annotate a ledgered milestone as reverted, in place.
 *
 * The entry is edited, never removed and never reordered: the work happened, and a
 * revert is an outcome rather than an erasure — a deleted entry would leave the
 * ledger claiming the milestone never ran, which is a worse record than one that
 * says it ran and was undone. Everything else on the entry is left exactly as it
 * was, including fields this module does not know about.
 *
 * Returns the annotated entry, or null when the milestone is not in the ledger at
 * all — an unledgered milestone has no record to annotate, and the caller is the
 * one that knows how to say so.
 */
export async function revertMilestone(
  project: string,
  milestone: string,
  options: { reason: string; date: string },
): Promise<HistoryMilestoneEntry | null> {
  // Without a ledger there may be no folder to lock in.
  if (!(await fileExists(ledgerPath(project)))) return null;
  return withFileLock(ledgerPath(project), async () => {
    const ledger = await readOrInitLedger(project);
    const entry = ledger.milestones.find((candidate) => candidate.name === milestone);
    if (!entry) return null;

    entry.revertedOn = options.date;
    entry.revertedReason = options.reason;
    await writeLedger(project, ledger);
    return entry;
  });
}

async function planTasksFor(project: string, planFile: string | null): Promise<PlanTask[]> {
  if (!planFile) return [];
  const planPath = projectPath(project, "plans", planFile.replace(/^plans\//, ""));
  if (!(await fileExists(planPath))) return [];
  return parsePlanTasks(await readMarkdown(planPath));
}

/**
 * Reconcile the ledger against the project's milestones and plans without ever
 * inferring completion silently. Milestones confirmably complete from execution
 * state (a milestone YAML, not active, all tasks done) and missing from the ledger
 * are recorded automatically. Plan-only milestones (a plan exists, no execution
 * YAML) are returned as pending candidates and not written, unless named in
 * `confirm`, in which case they are recorded from their plans (date from the
 * plan's prefix). Only ever adds entries; never rewrites or prunes existing ones.
 */
export async function reconcileHistory(project: string, confirm: string[] = []): Promise<ReconcileResult> {
  // What is active (in progress) and what is already ledgered.
  let activeMilestones: string[] = [];
  const metaPath = projectPath(project, "state", "meta.yaml");
  if (await fileExists(metaPath)) {
    const meta = await readYaml<{ activeMilestones?: string[] }>(metaPath);
    activeMilestones = meta.activeMilestones ?? [];
  }
  const ledger = await readOrInitLedger(project);
  const ledgered = new Set(ledger.milestones.map((milestone) => milestone.name));

  // Index plans by the milestone name they belong to.
  let planFiles: string[] = [];
  try {
    planFiles = (await readdir(projectPath(project, "plans"))).filter((file) => file.endsWith(".md"));
  } catch { /* no plans dir */ }
  const planByMilestone = new Map<string, string>();
  for (const file of planFiles) planByMilestone.set(milestoneNameFromPlan(file), file);

  const added: string[] = [];
  const pending: ReconcileResult["pending"] = [];
  const skipped: string[] = [];

  // 1. Execution-state milestones (those with a milestone YAML).
  const milestonesWithYaml = new Set<string>();
  let milestoneFiles: string[] = [];
  try {
    milestoneFiles = (await readdir(projectPath(project, "state", "milestones"))).filter((file) =>
      file.endsWith(".yaml"),
    );
  } catch { /* no milestones dir */ }

  for (const file of milestoneFiles) {
    const milestoneState = await readYaml<MilestoneState>(
      projectPath(project, "state", "milestones", file),
    );
    const name = milestoneState.milestone ?? file.replace(/\.yaml$/, "");
    milestonesWithYaml.add(name);
    if (activeMilestones.includes(name) || ledgered.has(name)) { skipped.push(name); continue; }
    const taskEntries = Object.values(milestoneState.tasks ?? {});
    // Recordable means nothing is still open, not that everything was run: a milestone
    // closed early has superseded tasks, and refusing to ledger it would leave the
    // record of a real closure permanently missing.
    const allTerminal = taskEntries.length > 0 &&
      taskEntries.every((task) => isTerminalTaskStatus(task.status));
    if (!allTerminal) {
      pending.push({ milestone: name, plan: milestoneState.plan ?? null, reason: "execution state has tasks not done" });
      continue;
    }
    // The milestone is execution-complete (nothing left open), but if neither a
    // completed nor a started date was ever stamped, the real closure date is
    // unknown — record it as such rather than fabricating today.
    const completedDate = milestoneState.completed || milestoneState.started || UNKNOWN_DATE;
    const planRef = milestoneState.plan ?? planByMilestone.get(name) ?? null;
    const recorded = await recordMilestone(project, milestoneState, await planTasksFor(project, planRef), completedDate, { onlyNew: true });
    (recorded.added ? added : skipped).push(name);
    ledgered.add(name);
  }

  // 2. Plan-only milestones — confirmation candidates (not written here).
  for (const [name, planFile] of planByMilestone) {
    if (milestonesWithYaml.has(name) || activeMilestones.includes(name) || ledgered.has(name)) continue;
    if (confirm.includes(name)) continue; // handled in step 3
    pending.push({ milestone: name, plan: planFile, reason: "plan-only: confirm to record from its plan" });
  }

  // 3. Operator-confirmed candidates: record from their plans.
  for (const name of confirm) {
    if (ledgered.has(name)) { skipped.push(name); continue; }
    const planFile = planByMilestone.get(name);
    if (!planFile) { pending.push({ milestone: name, plan: null, reason: "confirmed but no matching plan found" }); continue; }
    const tasks = await planTasksFor(project, planFile);
    // A plan-only confirm has no execution record: the plan's filename-prefix date
    // is a legitimate authoring/start date, but the real completion date is unknown
    // — never stamp today (or the authoring date) into `completed` as if factual.
    const startedDate = planDateFromFilename(planFile) || UNKNOWN_DATE;
    const completedDate = UNKNOWN_DATE;
    const synthetic: MilestoneState = {
      milestone: name,
      plan: planFile,
      started: startedDate,
      tasks: Object.fromEntries(tasks.map((task) => [task.task, { status: "done" }])),
    };
    const recorded = await recordMilestone(project, synthetic, tasks, completedDate, { onlyNew: true });
    (recorded.added ? added : skipped).push(name);
    ledgered.add(name);
  }

  return { project, added, pending, skipped };
}
