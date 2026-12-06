import { join } from "node:path";
import {
  appendActivityEvent,
  ACTIVITY_EVENTS_PATH,
  ACTIVITY_KINDS,
  type ActivityKind,
} from "./store.js";

/**
 * Ambient emitters for the workflow CLI's state commands. Emission is fire-and-
 * forget: the store append is already non-fatal, and this wrapper adds a second
 * guard so nothing here — path resolution included — can ever change a host
 * command's exit code or output. Same posture as violation telemetry.
 *
 * `rootDir` is passed in (the CLI supplies config.rootDir) so this stays free of
 * the config module and unit-testable against a temp root.
 */

export interface EventAnchors {
  project: string;
  milestone?: string;
  task?: string;
  meta?: Record<string, unknown>;
}

export async function emitStateEvent(
  rootDir: string,
  kind: ActivityKind,
  anchors: EventAnchors,
  now: () => string = () => new Date().toISOString(),
): Promise<boolean> {
  try {
    const storePath = join(rootDir, ACTIVITY_EVENTS_PATH);
    return await appendActivityEvent(storePath, {
      ts: now(),
      kind,
      project: anchors.project,
      milestone: anchors.milestone,
      task: anchors.task,
      meta: anchors.meta,
    });
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// log-activity — the terminal head's explicit emitter
// ---------------------------------------------------------------------------

/** Every kind the CLI knows how to emit — the closed log-activity vocabulary. */
export const LOGGABLE_KINDS: readonly string[] = Object.values(ACTIVITY_KINDS);

export interface LogActivityInput {
  kind: string;
  project: string;
  milestone?: string;
  task?: string;
  /** Free pointer to the protocol artifact (card id, slice id, lesson card). */
  ref?: string;
  meta?: Record<string, unknown>;
}

export interface LogActivityResult {
  kind: string;
  project: string;
  milestone?: string;
  task?: string;
  ref?: string;
  /** Stamped by the emitter — a caller-supplied timestamp is never accepted. */
  ts: string;
  appended: boolean;
  /** Present when the store append failed; the command still succeeds. */
  note?: string;
}

/**
 * Validate a log-activity input against the contract: a known kind (unknown is
 * rejected here, at the command layer, to keep the vocabulary honest) and the
 * project anchor. Returns the rejection reason, or null when valid.
 */
export function validateLogActivity(input: Partial<LogActivityInput>): string | null {
  if (typeof input.kind !== "string" || input.kind === "") {
    return "Missing required: kind";
  }
  if (!LOGGABLE_KINDS.includes(input.kind)) {
    return `Unknown kind "${input.kind}". Known kinds: ${LOGGABLE_KINDS.join(", ")}`;
  }
  if (typeof input.project !== "string" || input.project === "") {
    return "Missing required: project";
  }
  if (input.meta !== undefined && (typeof input.meta !== "object" || input.meta === null || Array.isArray(input.meta))) {
    return "meta must be an object when present";
  }
  return null;
}

/**
 * Append one validated event, stamping the timestamp. The append itself stays
 * best-effort and non-fatal: a store failure is reported as appended=false with
 * a note, never an error — a broken store must not break the session.
 */
export async function logActivityEvent(
  rootDir: string,
  input: LogActivityInput,
  now: () => string = () => new Date().toISOString(),
): Promise<LogActivityResult> {
  const ts = now();
  let appended = false;
  try {
    const storePath = join(rootDir, ACTIVITY_EVENTS_PATH);
    appended = await appendActivityEvent(storePath, {
      ts,
      kind: input.kind,
      project: input.project,
      milestone: input.milestone,
      task: input.task,
      ref: input.ref,
      meta: input.meta,
    });
  } catch {
    appended = false;
  }

  return {
    kind: input.kind,
    project: input.project,
    milestone: input.milestone,
    task: input.task,
    ref: input.ref,
    ts,
    appended,
    ...(appended ? {} : { note: "store append failed; event not recorded (non-fatal)" }),
  };
}
