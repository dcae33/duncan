import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { ACTIVITY_EVENTS_PATH, type ActivityEvent, readActivityEvents } from "../../activity/store.js";
import { MARKS_DIR } from "../../annotate/store.js";
import { toKebabCase } from "../../utils/naming.js";
import { projectsDirAmong, type WorkspaceFolder } from "../../workspaces/resolve.js";
import type { AttributedEvent } from "../attribution.js";
import { FOUND_LATER_FILE, isClosedAsProven, readFoundLater } from "../found-later.js";
import type { ReportRow, SectionContext, SectionDraft } from "./index.js";

/**
 * Workflow steps and quality: how large context is when work starts and ends, and what the
 * workflow's own records say about how the work went.
 *
 * Quality figures are joined from three places the agent-event store does not hold — the activity
 * log, the history ledger with each milestone's state, and the annotation marks — plus the store's
 * own failed gate commands. Each figure names where it came from, because the sources differ in
 * what they can see: the activity log only knows what the workflow CLI logged, the ledger only
 * knows closed milestones, and marks only know what the operator pointed at.
 */

const percentile50 = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

/**
 * The context size each workflow call was issued at, median and maximum per command. A message's
 * tokens sit on its first call only, so a workflow call made later in the same message reads its
 * context size from that first call.
 */
export function stepsSection(context: SectionContext): SectionDraft {
  const byMessage = new Map<string, number>();
  for (const event of context.window) {
    if (event.contextSize !== undefined && event.messageId !== undefined) {
      byMessage.set(`${event.sessionId}\u0000${event.messageId}`, event.contextSize);
    }
  }

  const sizes = new Map<string, number[]>();
  let unsized = 0;
  for (const event of context.events) {
    if (event.workflow === undefined) continue;
    const size = event.contextSize ?? byMessage.get(`${event.sessionId}\u0000${event.messageId}`);
    for (const call of event.workflow) {
      if (size === undefined) {
        unsized++;
        continue;
      }
      sizes.set(call.command, [...(sizes.get(call.command) ?? []), size]);
    }
  }

  const rows: ReportRow[] = [...sizes]
    .map(([command, values]) => ({ command, calls: values.length, median: percentile50(values), max: Math.max(...values) }))
    .sort((a, b) => b.calls - a.calls || a.command.localeCompare(b.command));
  const notes = ["context size is input plus cache read plus cache creation of the message that made the call"];
  if (unsized > 0) notes.push(`${unsized} calls had no context size recorded`);
  return { rows, basis: "measured", notes };
}

/** A program or subcommand that runs a test, a build or a check. */
const GATE_WORD = /^(test|jest|vitest|pytest|tsc|build|lint|check|typecheck|validate)(:[\w-]+)*$|:(test|build|lint|check)$/;

/** Whether a shell command head names a gate: any of its words, the program by its file name. */
export function isGateHead(head: string): boolean {
  return head.split(" ").some((word) => GATE_WORD.test(word.split("/").pop() ?? word));
}

interface Scope {
  project: string;
  milestone: string;
}

/** The milestones the report covers: the one filtered for, or every one the events were attributed to. */
function scopesOf(context: SectionContext): Scope[] {
  const scopes = new Map<string, Scope>();
  for (const event of context.events) {
    const { project, milestone } = event.attribution;
    if (project !== undefined && milestone !== undefined) scopes.set(`${project}\u0000${milestone}`, { project, milestone });
  }
  const { project, milestone } = context.filters;
  if (milestone !== undefined && project !== undefined) {
    scopes.set(`${project}\u0000${toKebabCase(milestone)}`, { project, milestone: toKebabCase(milestone) });
  }
  return [...scopes.values()].sort((a, b) => a.project.localeCompare(b.project) || a.milestone.localeCompare(b.milestone));
}

async function readYamlFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = parseYaml(await readFile(path, "utf-8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type Tasks = Record<string, { status?: string }>;

interface MilestoneRecord {
  source: "ledger" | "milestone state";
  tasks: Tasks;
  outcome?: string;
}

/** The ledger's entry for a milestone when it is closed, else its working state. */
async function milestoneRecord(fallbackDir: string, workspaces: readonly WorkspaceFolder[] | undefined, scope: Scope): Promise<MilestoneRecord | null> {
  // The project's own workspace holds its ledger; legacy mode has the one folder.
  const projectsDir = projectsDirAmong(scope.project, fallbackDir, workspaces);
  const ledger = await readYamlFile(join(projectsDir, scope.project, "state", "history.yaml"));
  const entries = Array.isArray(ledger?.milestones) ? (ledger.milestones as Record<string, unknown>[]) : [];
  const entry = entries.find((candidate) => candidate?.name === scope.milestone);
  if (entry) {
    return {
      source: "ledger",
      tasks: (entry.tasks ?? {}) as Tasks,
      ...(typeof entry.outcome === "string" ? { outcome: entry.outcome } : {}),
    };
  }
  const state = await readYamlFile(join(projectsDir, scope.project, "state", "milestones", `${scope.milestone}.yaml`));
  return state === null ? null : { source: "milestone state", tasks: (state.tasks ?? {}) as Tasks };
}

/** Marks that record a milestone, keyed project and milestone; the rest are counted as unplaced. */
async function readMarks(rootDir: string): Promise<{ placed: Map<string, number>; unplaced: Map<string, number> }> {
  const placed = new Map<string, number>();
  const unplaced = new Map<string, number>();
  let files: string[] = [];
  try {
    files = (await readdir(join(rootDir, MARKS_DIR))).filter((file) => file.endsWith(".json"));
  } catch {
    // No marks directory: no marks.
  }
  for (const file of files) {
    try {
      const mark = JSON.parse(await readFile(join(rootDir, MARKS_DIR, file), "utf-8")) as Record<string, unknown>;
      if (typeof mark.project !== "string") continue;
      if (typeof mark.milestone === "string") {
        const key = `${mark.project}\u0000${toKebabCase(mark.milestone)}`;
        placed.set(key, (placed.get(key) ?? 0) + 1);
      } else unplaced.set(mark.project, (unplaced.get(mark.project) ?? 0) + 1);
    } catch {
      // An unreadable mark counts nowhere.
    }
  }
  return { placed, unplaced };
}

const inWindow = (ts: string, context: SectionContext): boolean => {
  const { since, until } = context.filters;
  const ms = Date.parse(ts);
  return (since === undefined || ms >= Date.parse(since)) && (until === undefined || ms < Date.parse(until));
};

/**
 * Quality signals per milestone in the report: corrections and take-overs, superseded tasks and a
 * superseded milestone, the tasks closed as proven and how many of them were found wrong later, the
 * faults found later in work of the plan that had no task, tasks claimed more than once, gate commands that failed, and annotation marks. A figure no source could
 * give is reported as unmeasured, with a null count.
 */
export async function qualitySection(context: SectionContext): Promise<SectionDraft> {
  const activity = (await readActivityEvents(join(context.rootDir, ACTIVITY_EVENTS_PATH))).events.filter((event) =>
    inWindow(event.ts, context),
  );
  const marks = await readMarks(context.rootDir);
  const rows: ReportRow[] = [];

  for (const scope of scopesOf(context)) {
    const row = (signal: string, count: number | null, source: string): ReportRow => ({
      project: scope.project,
      milestone: scope.milestone,
      signal,
      count,
      source,
      basis: count === null ? "unmeasured" : "measured",
    });
    const logged = activity.filter(
      (event: ActivityEvent) =>
        event.project === scope.project && event.milestone !== undefined && toKebabCase(event.milestone) === scope.milestone,
    );
    const ofKind = (kind: string): ActivityEvent[] => logged.filter((event) => event.kind === kind);

    rows.push(row("corrections", ofKind("correction").length, "activity log: correction"));
    rows.push(row("take-overs", ofKind("take-over").length, "activity log: take-over"));

    const claims = new Map<string, number>();
    for (const event of ofKind("task-claimed")) {
      if (event.task !== undefined) claims.set(event.task, (claims.get(event.task) ?? 0) + 1);
    }
    rows.push(row("reopened tasks", [...claims.values()].filter((count) => count > 1).length, "activity log: task-claimed more than once"));

    const record = await milestoneRecord(context.projectsDir, context.workspaces, scope);
    if (record === null) {
      rows.push(row("superseded tasks", null, "no ledger entry or milestone state"));
      rows.push(row("superseded milestone", null, "no ledger entry"));
      rows.push(row("closed as proven", null, "no ledger entry or milestone state"));
      rows.push(row("closed as proven, found wrong later", null, "no ledger entry or milestone state"));
      rows.push(row("found wrong later, without a task", null, "no ledger entry or milestone state"));
    } else {
      const superseded = Object.values(record.tasks).filter((task) => task?.status === "superseded").length;
      rows.push(row("superseded tasks", superseded, record.source));
      rows.push(
        record.source === "ledger"
          ? row("superseded milestone", record.outcome === "superseded" ? 1 : 0, "ledger: outcome")
          : row("superseded milestone", null, "not closed: no ledger entry"),
      );
      const closed = new Set(Object.keys(record.tasks).filter((task) => isClosedAsProven(record.tasks[task]?.status)));
      const stateDir = join(projectsDirAmong(scope.project, context.projectsDir, context.workspaces), scope.project, "state");
      const found = (await readFoundLater(stateDir)).filter((entry) => entry.milestone === scope.milestone);
      const wrong = new Set(found.flatMap((entry) => (entry.task !== undefined && closed.has(entry.task) ? [entry.task] : [])));
      rows.push(row("closed as proven", closed.size, record.source));
      rows.push(row("closed as proven, found wrong later", wrong.size, `state/${FOUND_LATER_FILE}`));
      rows.push(row("found wrong later, without a task", found.filter((entry) => entry.task === undefined).length, `state/${FOUND_LATER_FILE}`));
    }

    const gateFailures = context.events.filter(
      (event: AttributedEvent) =>
        event.attribution.project === scope.project &&
        event.attribution.milestone === scope.milestone &&
        event.commandHash !== undefined &&
        event.status === "error" &&
        isGateHead(event.target ?? ""),
    ).length;
    rows.push(row("gate failures", gateFailures, "agent events: test, build or check command with status error"));

    const placed = marks.placed.get(`${scope.project}\u0000${scope.milestone}`);
    rows.push(
      placed === undefined
        ? row("annotation marks", null, `${MARKS_DIR}: marks record no milestone`)
        : row("annotation marks", placed, MARKS_DIR),
    );
  }

  const notes = ["counts are read from the source each row names; a null count is a figure no source records"];
  const scoped = new Set([...scopesOf(context).map((scope) => scope.project), ...(context.filters.project ? [context.filters.project] : [])]);
  const unplaced = [...marks.unplaced].filter(([project]) => scoped.has(project));
  if (unplaced.length > 0) {
    notes.push(
      `annotation marks without a milestone: ${unplaced.map(([project, count]) => `${project} ${count}`).join(", ")} (not attributable to a milestone)`,
    );
  }
  // Per signal, the milestones with most first, so the cap keeps each signal's worst rather than
  // the first milestones alphabetically.
  const signals = [...new Set(rows.map((row) => row.signal))];
  rows.sort(
    (a, b) =>
      signals.indexOf(a.signal) - signals.indexOf(b.signal) || ((b.count as number) ?? -1) - ((a.count as number) ?? -1),
  );
  return { rows, basis: "measured", notes, groupBy: ["signal"] };
}
