-- Self-improving loop — telemetry store schema (documentation mirror).
--
-- This file is the human-readable, reviewable form of the telemetry schema.
-- The RUNTIME source of truth is the MIGRATION constant in telemetry.ts (kept
-- dependency-free so it ships in compiled dist without a file copy step). A test
-- (self-improving-telemetry.test.ts → "schema.sql matches the runtime migration")
-- fails if the two ever drift, so this file is a verified mirror, not a second
-- authority.
--
-- Store contract: append-only event log. Additive and rebuildable, never a
-- parallel source of truth. Personal data — gitignored at runtime; the product
-- branch ships this schema only.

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
