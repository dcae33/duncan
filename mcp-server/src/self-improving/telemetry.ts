import { DatabaseSync } from "node:sqlite";

/**
 * Scoped telemetry store — an append-only event log.
 *
 * This is the first sanctioned DB under the repo Data & Storage rules. It is
 * *additive and rebuildable*, never a parallel source of truth: it owns
 * born-structured signal (events, with timestamps) that has no file equivalent,
 * and it backs analytics + decay + cross-session repeated-workflow detection.
 *
 * Personal data: the DB file is gitignored on the personal branch; the product
 * branch ships only this schema/migration code, never a populated DB.
 *
 * Engine choice (baked-in): Node's built-in `node:sqlite` (DatabaseSync), zero
 * dependency. It is flagged experimental in Node 22 and emits an
 * ExperimentalWarning on first use — acceptable for a personal, rebuildable store.
 * If it is ever removed or destabilized, swap to `better-sqlite3` (the pre-v0.5.2
 * choice); the append/query surface below is the only thing callers depend on.
 */

/** Canonical telemetry DB path (relative to repo root); personal + gitignored. */
export const TELEMETRY_DB_PATH = "assistant/self-improving/telemetry.db";

/** Use ":memory:" for ephemeral DBs (tests). */
export type TelemetryDbPath = string;

export interface TelemetryEvent {
  /** Event kind (e.g. "proposal-surfaced", "skill-used", "correction-observed"). */
  event: string;
  /** ISO timestamp the event occurred (passed in — no clock here, for determinism). */
  timestamp: string;
  /** The artifact the event is about (skill/memory id, proposal dedup-key, ...). */
  targetId: string;
  /** Scope: project or domain the event belongs to (nullable for global events). */
  scope?: string | null;
  /** Pointer to grounding evidence (session ref, file, ...). */
  evidenceRef?: string | null;
}

export interface EventFilter {
  event?: string;
  scope?: string;
}

/**
 * Runtime source of truth for the telemetry schema. Inlined (not read from a
 * file) so it ships in compiled dist with no copy step. `schema.sql` is the
 * human-readable mirror of these statements; a test guards against drift.
 */
export const MIGRATION = `
CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event        TEXT    NOT NULL,
  timestamp    TEXT    NOT NULL,
  target_id    TEXT    NOT NULL,
  scope        TEXT,
  evidence_ref TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_event ON events(event);
CREATE INDEX IF NOT EXISTS idx_events_scope ON events(scope);
`;

/**
 * Run the create-if-absent migration. Idempotent: every statement uses
 * IF NOT EXISTS, so re-running against an existing DB is a no-op.
 */
export function migrate(db: DatabaseSync): void {
  db.exec(MIGRATION);
}

/**
 * Open (or create) the telemetry DB at the given path and ensure the schema
 * exists. Caller owns closing the returned handle.
 */
export function openTelemetryDb(path: TelemetryDbPath): DatabaseSync {
  const db = new DatabaseSync(path);
  migrate(db);
  return db;
}

/** Append a single event to the log. */
export function appendEvent(db: DatabaseSync, event: TelemetryEvent): void {
  const statement = db.prepare(
    `INSERT INTO events (event, timestamp, target_id, scope, evidence_ref)
     VALUES (?, ?, ?, ?, ?)`,
  );
  statement.run(
    event.event,
    event.timestamp,
    event.targetId,
    event.scope ?? null,
    event.evidenceRef ?? null,
  );
}

interface EventRow {
  id: number;
  event: string;
  timestamp: string;
  target_id: string;
  scope: string | null;
  evidence_ref: string | null;
}

/**
 * Query events, optionally filtered by event kind and/or scope, newest first.
 */
export function queryEvents(db: DatabaseSync, filter: EventFilter = {}): TelemetryEvent[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.event !== undefined) {
    clauses.push("event = ?");
    params.push(filter.event);
  }
  if (filter.scope !== undefined) {
    clauses.push("scope = ?");
    params.push(filter.scope);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const statement = db.prepare(
    `SELECT id, event, timestamp, target_id, scope, evidence_ref
     FROM events ${where} ORDER BY id DESC`,
  );
  const rows = statement.all(...params) as unknown as EventRow[];
  return rows.map((row) => ({
    event: row.event,
    timestamp: row.timestamp,
    targetId: row.target_id,
    scope: row.scope,
    evidenceRef: row.evidence_ref,
  }));
}
