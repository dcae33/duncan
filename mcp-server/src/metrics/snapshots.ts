import { appendJsonLine, readJsonLines } from "../utils/jsonl-store.js";
import type { UsageFigures, UsageTotals } from "./report/usage-figures.js";

/**
 * Append-only metrics-snapshot store — the repo's dated measurement series.
 *
 * The store's purpose: real
 * metrics stored for future analysis, so features get judged against data rather than assumptions,
 * feelings, and current trends. One JSON object per line at assistant/metrics/snapshots.jsonl —
 * TRACKED, like the eval baselines it complements, because an aggregate measurement series is the
 * kind of record that should travel with the repo; the raw personal stores it reads from stay
 * gitignored. The mechanism ports to the clone; the accumulated series is parent-only.
 *
 * The postures are the shared JSONL ones (utils/jsonl-store.ts). What fills a record lives in
 * metrics/capture.ts; analysis tooling over the series is deliberately absent — the file is the
 * interface.
 */

/** Store home relative to the repo root; tracked (the eval-baselines precedent). */
export const METRICS_PATH = "assistant/metrics/snapshots.jsonl";

/**
 * Snapshot-schema version, stamped on every appended record. Version 2 added the usage block;
 * version-1 records read unchanged, without one.
 */
export const METRICS_SCHEMA_VERSION = 2;

/** What occasioned a snapshot. The approved cadence is wrap-up + complete, plus on demand. */
export type SnapshotTrigger = "on-demand" | "complete" | "wrap-up" | "backfill";

export interface MetricsSnapshot {
  /** Schema version. */
  v: number;
  /** ISO timestamp of the capture (for backfill: midnight of the source baseline's date). */
  ts: string;
  trigger: SnapshotTrigger;
  /** Backfill only: the eval-baseline id this record was derived from — the idempotence key. */
  baseline?: string;
  /** The eval corpus, run live in process (or, for backfill, as its baseline recorded). */
  corpus?: { rows: number; properties: number; passed: number; failed: number; outputBytes: number };
  /** The questions store: how much is asked, and how often the graph path finds anything. */
  questions?: { count: number; matchedRate?: number };
  /** The knowledge-graph index, counted live. */
  graph?: { entities: number; relations: number; aliases: number };
  /** Test cases, counted by the stats module's own counter over the live tree — never a stale file. */
  tests?: { cases: number };
  /** Portfolio validate: every project under the projects directory, summed. */
  validate?: { projects: number; violations: number; exempted: number };
  /** Cumulative sessionized effort over the whole event log. */
  activity?: { windows: number; totalHours: number; byProject: Record<string, number> };
  /** Cumulative routed-run and escalation events. */
  routing?: { routedRuns: number; escalations: number };
  /** Cumulative ledgered milestones per project. */
  milestones?: { total: number; byProject: Record<string, number> };
  /**
   * The context governor's figures from the agent events: over the seven days ending at the capture,
   * and as cumulative sums over every stored event, so any two snapshots difference cleanly. Never
   * on a backfilled record — events were not kept when those baselines were.
   */
  usage?: UsageBlock;
  /** Every source that could not be read this capture, by name. Honesty, not error handling. */
  missing: string[];
}

export interface UsageBlock {
  window: { since: string; until: string };
  figures: UsageFigures;
  totals: UsageTotals;
  /** The transcript import the capture ran before reading; absent when it ran none. */
  import?: { eventsWritten: number; durationMs: number };
}

/** A record as supplied by a caller — the schema version is stamped on append. */
export type MetricsSnapshotInput = Omit<MetricsSnapshot, "v">;

export interface SnapshotsReadResult {
  snapshots: MetricsSnapshot[];
  /** Count of non-blank lines that failed to parse as a valid record. */
  skipped: number;
}

/**
 * Append one snapshot, stamping the schema version. Best-effort by the shared posture — the
 * completion hook shrugs at `false`, the on-demand command reports it.
 */
export async function appendSnapshot(
  storePath: string,
  record: MetricsSnapshotInput,
): Promise<boolean> {
  const stamped: MetricsSnapshot = { v: METRICS_SCHEMA_VERSION, ...record };
  return appendJsonLine(storePath, stamped);
}

/** A line parses to a usable record only if it carries the anchors every snapshot has. */
function isValidSnapshot(value: unknown): value is MetricsSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ts === "string" &&
    typeof candidate.trigger === "string" &&
    Array.isArray(candidate.missing)
  );
}

/** Read the series, tolerantly; a missing file means nothing has been measured yet. */
export async function readSnapshots(storePath: string): Promise<SnapshotsReadResult> {
  const { records, skipped } = await readJsonLines(storePath, isValidSnapshot);
  return { snapshots: records, skipped };
}
