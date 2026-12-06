import { join } from "node:path";
import { ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS, appendActivityEvent } from "./store.js";

/**
 * The turn-marker emitter — the waiting clock's measurement point.
 *
 * The requirement this serves: measure the
 * window from when the agent has responded and needs human action until that action arrives, "as to
 * eliminate the gaps that are actually not work." The harness already announces both ends of that
 * window — UserPromptSubmit when the operator acts, Stop when the agent goes quiet — so this module
 * turns each announcement into one activity event and nothing more. Pairing and arithmetic live in
 * the derive layer; emission stays dumb on purpose.
 *
 * The posture is the graph hook's, exactly: this runs on every prompt and every stop, so it must be
 * impossible to trip over. Malformed stdin, an absent session id, an unwritable store — every
 * failure appends what it can or nothing, and none of them ever reaches the harness as anything but
 * quiet success. The marker carries the session id as `ref` so parallel sessions pair their own
 * ends and starts, and the pseudo-project "-" because a hook cannot know what a session serves.
 */

/** The project a marker carries: a convention meaning "no attribution", never a real project. */
export const MARKER_PROJECT = "-";

/**
 * The session id, if the harness's stdin JSON offers one. Tolerant by construction: anything that
 * is not an object with a string `session_id` reads as no session, and pairing then falls back to
 * the shared empty bucket — right for the single-session common case, harmless otherwise.
 */
export function sessionOf(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed === "object" && parsed !== null) {
      const candidate = (parsed as Record<string, unknown>).session_id;
      if (typeof candidate === "string") return candidate;
    }
  } catch {
    // Malformed stdin is a fact of hook life, not an error.
  }
  return "";
}

export interface TurnMarkerOptions {
  rootDir: string;
  /** Injected by tests; the entry passes the wall clock. */
  ts?: string;
}

/**
 * Append one marker. Returns whether the store took it — informational only; no caller may treat
 * `false` as anything but a shrug.
 */
export async function emitTurnMarker(
  kind: "turn-start" | "turn-end",
  input: string,
  options: TurnMarkerOptions,
): Promise<boolean> {
  try {
    if (kind !== ACTIVITY_KINDS.turnStart && kind !== ACTIVITY_KINDS.turnEnd) return false;
    const session = sessionOf(input);
    return await appendActivityEvent(join(options.rootDir, ACTIVITY_EVENTS_PATH), {
      ts: options.ts ?? new Date().toISOString(),
      kind,
      project: MARKER_PROJECT,
      ...(session === "" ? {} : { ref: session }),
    });
  } catch {
    return false;
  }
}
