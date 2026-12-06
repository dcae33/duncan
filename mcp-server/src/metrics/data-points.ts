/**
 * The data-point registry — every field and event kind the agent-event record captures, every
 * usage-report section and the snapshot's usage block, with the date each was introduced and the
 * date it comes up for review.
 *
 * Measurement accretes: each field is cheap to add and nobody removes one, until the record costs
 * more to keep and read than it tells anyone. The review date is what stops that — sixty days after
 * a data point arrives it is offered for keep or drop, on what it was actually used for. The
 * registry is the source of truth for that review, so a field cannot enter the record without an
 * entry here (the registry test enforces it).
 */

/** How long a data point runs before it is reviewed. */
export const REVIEW_AFTER_DAYS = 60;

export interface DataPoint {
  /**
   * An agent-event field name (`workflow.<name>` for a field of a workflow call), `kind:<name>` for
   * an event kind, `section:<name>` for a usage-report section, `snapshot:usage` for the snapshot's
   * usage block. Prefixed because a section can share a field's name (`images`).
   */
  name: string;
  /** YYYY-MM-DD. */
  introduced: string;
  /** YYYY-MM-DD: introduced plus REVIEW_AFTER_DAYS. */
  review: string;
  /** `capture` for record fields; the section's name for a section; `snapshot-metrics` for the block. */
  owner: string;
}

/** The review date of a data point introduced on `introduced` (YYYY-MM-DD). */
export function reviewDateOf(introduced: string): string {
  const date = new Date(`${introduced}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + REVIEW_AFTER_DAYS);
  return date.toISOString().slice(0, 10);
}

function dataPoint(name: string, introduced: string, owner: string): DataPoint {
  return { name, introduced, review: reviewDateOf(introduced), owner };
}

/**
 * Listed one by one rather than mapped from the field list, so a field added later has to be added
 * here with its own date instead of inheriting the first version's.
 */
export const DATA_POINTS: readonly DataPoint[] = [
  dataPoint("v", "2026-10-13", "capture"),
  dataPoint("kind", "2026-10-13", "capture"),
  dataPoint("host", "2026-10-13", "capture"),
  dataPoint("sessionId", "2026-10-13", "capture"),
  dataPoint("parentSessionId", "2026-10-13", "capture"),
  dataPoint("ts", "2026-10-13", "capture"),
  dataPoint("cwd", "2026-10-13", "capture"),
  dataPoint("tool", "2026-10-13", "capture"),
  dataPoint("target", "2026-10-13", "capture"),
  dataPoint("commandHash", "2026-10-13", "capture"),
  dataPoint("workflow", "2026-10-13", "capture"),
  dataPoint("tokens", "2026-10-13", "capture"),
  dataPoint("contextSize", "2026-10-13", "capture"),
  dataPoint("images", "2026-10-13", "capture"),
  dataPoint("resultTokens", "2026-10-14", "capture"),
  dataPoint("resultTokensBasis", "2026-10-14", "capture"),
  dataPoint("durationMs", "2026-10-13", "capture"),
  dataPoint("status", "2026-10-13", "capture"),
  dataPoint("messageId", "2026-10-13", "capture"),
  dataPoint("toolUseId", "2026-10-13", "capture"),
  dataPoint("workflow.handoff", "2026-10-16", "capture"),
  dataPoint("kind:tool-call", "2026-10-13", "capture"),
  dataPoint("kind:message", "2026-10-13", "capture"),
  dataPoint("kind:session-start", "2026-10-13", "capture"),
  dataPoint("kind:session-end", "2026-10-13", "capture"),
  dataPoint("kind:subagent-start", "2026-10-13", "capture"),
  dataPoint("kind:subagent-end", "2026-10-13", "capture"),
  dataPoint("section:hotspots", "2026-10-14", "hotspots"),
  dataPoint("section:rediscovery", "2026-10-14", "rediscovery"),
  dataPoint("section:cost", "2026-10-14", "cost"),
  dataPoint("section:images", "2026-10-14", "images"),
  dataPoint("section:subagents", "2026-10-14", "subagents"),
  dataPoint("section:steps", "2026-10-14", "steps"),
  dataPoint("section:quality", "2026-10-14", "quality"),
  dataPoint("section:context", "2026-10-15", "context"),
  dataPoint("section:hours", "2026-11-16", "hours"),
  dataPoint("section:review", "2026-10-15", "review"),
  dataPoint("snapshot:usage", "2026-10-15", "snapshot-metrics"),
];

