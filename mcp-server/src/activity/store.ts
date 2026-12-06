import { appendJsonLine, readJsonLines } from "../utils/jsonl-store.js";

/**
 * Append-only activity-event store — the substrate the effort/decision-timeline
 * views derive from. One JSON object per line at assistant/activity/events.jsonl
 * (personal, gitignored). File-first by design: no DB, trivially greppable, and
 * rebuildable from nothing but itself.
 *
 * The best-effort writer and tolerant reader are the shared JSONL postures
 * (utils/jsonl-store.ts), which this store was the first to need: a store
 * failure must never fail the host command, and one bad line must never poison
 * a whole read.
 *
 * Time is never stored as a duration here; only timestamped events are appended,
 * and durations are derived at read time (see activity/derive.ts).
 */

/** Store home relative to the repo root; personal + gitignored. */
export const ACTIVITY_EVENTS_PATH = "assistant/activity/events.jsonl";

/** Event-schema version, stamped on every appended event. */
export const ACTIVITY_SCHEMA_VERSION = 1;

/**
 * The event vocabulary the workflow CLI emits: the v1 workflow kinds plus the
 * control-posture protocol kinds (emitted via log-activity at each protocol
 * moment). Later surfaces (the web companion's file-activity heartbeats) add
 * their own kinds; those are reserved, not defined here until an emitter exists.
 */
export const ACTIVITY_KINDS = {
  taskClaimed: "task-claimed",
  taskStatus: "task-status",
  milestoneCompleted: "milestone-completed",
  correction: "correction",
  cardOpened: "card-opened",
  cardAnswered: "card-answered",
  sliceAccepted: "slice-accepted",
  steer: "steer",
  takeOver: "take-over",
  lessonAccepted: "lesson-accepted",
  planDrift: "plan-drift",
  /**
   * Model-routing's three moments. They live here, in the append-only log, rather than in the
   * telemetry DB because they are derivable-at-read-time history anchored to a project — the same
   * shape as everything else on this list — and because a savings figure has to be re-derivable from
   * the record that produced it. The log is the record; the report is a reading of it.
   */
  routedRun: "routed-run",
  escalation: "escalation",
  tierChange: "tier-change",
  /**
   * The waiting clock's two moments, emitted by the host hooks rather than any command: the
   * operator acted (UserPromptSubmit) and the agent went quiet (Stop). Attention markers, not work
   * events — they carry the pseudo-project "-" because a hook cannot know which project a session
   * serves, and the derive layer keeps them out of sessionization and project figures entirely.
   */
  turnStart: "turn-start",
  turnEnd: "turn-end",
  /**
   * The context governor's handoff pair: checkpoint with handoff records the resume point under a
   * short id (meta.handoffId, meta.nextAction), and resume records which handoff a fresh session
   * continues (meta.handoffId when it names one, meta.notesBehind). Read-time attribution joins the
   * two, so the fresh session inherits the work it continues.
   */
  sessionHandoff: "session-handoff",
  sessionResumed: "session-resumed",
} as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[keyof typeof ACTIVITY_KINDS] | string;

export interface ActivityEvent {
  /** Schema version. */
  v: number;
  /** ISO timestamp the event occurred. */
  ts: string;
  /** Event kind (see ACTIVITY_KINDS). */
  kind: ActivityKind;
  /** Project anchor — always present; attribution is by construction. */
  project: string;
  milestone?: string;
  task?: string;
  /** Free pointer to grounding evidence (session ref, file, correction target). */
  ref?: string;
  /** Kind-specific payload (e.g. { status } on task-status, correction fields). */
  meta?: Record<string, unknown>;
}

/** An event as supplied by a caller — the schema version is stamped on append. */
export type ActivityEventInput = Omit<ActivityEvent, "v">;

export interface ReadResult {
  events: ActivityEvent[];
  /** Count of non-blank lines that failed to parse as a valid event. */
  skipped: number;
}

/**
 * Append one event, stamping the schema version. Best-effort by the shared posture, and callers
 * are wired to ignore the result.
 */
export async function appendActivityEvent(
  storePath: string,
  event: ActivityEventInput,
): Promise<boolean> {
  const record: ActivityEvent = { v: ACTIVITY_SCHEMA_VERSION, ...event };
  return appendJsonLine(storePath, record);
}

/** A line parses to a usable event only if it carries the required anchors. */
function isValidEvent(value: unknown): value is ActivityEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ts === "string" &&
    typeof candidate.kind === "string" &&
    typeof candidate.project === "string"
  );
}

/** Read every event the store holds, tolerantly; a missing file simply hasn't accrued anything yet. */
export async function readActivityEvents(storePath: string): Promise<ReadResult> {
  const { records, skipped } = await readJsonLines(storePath, isValidEvent);
  return { events: records, skipped };
}
