import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  openTelemetryDb,
  migrate,
  appendEvent,
  queryEvents,
  MIGRATION,
} from "../self-improving/telemetry";

/** Strip SQL line comments and collapse whitespace for structural comparison. */
function normalizeSql(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

describe("telemetry schema", () => {
  it("creates the events table in a fresh in-memory DB", () => {
    const db = openTelemetryDb(":memory:");
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='events'")
      .get() as { name: string } | undefined;
    expect(row?.name).toBe("events");
    db.close();
  });

  it("schema.sql matches the runtime migration (no drift)", () => {
    const schemaSql = readFileSync(
      join(__dirname, "..", "self-improving", "schema.sql"),
      "utf-8",
    );
    expect(normalizeSql(schemaSql)).toBe(normalizeSql(MIGRATION));
  });

  it("is idempotent — re-running the migration is a no-op", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    expect(() => migrate(db)).not.toThrow();
    // Still exactly one events table.
    const count = db
      .prepare("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name='events'")
      .get() as { c: number };
    expect(count.c).toBe(1);
    db.close();
  });
});

describe("telemetry api", () => {
  function seed(db: DatabaseSync): void {
    appendEvent(db, {
      event: "skill-used",
      timestamp: "2026-06-08T10:00:00Z",
      targetId: "skill:catchup",
      scope: "billing",
      evidenceRef: "session:a#1",
    });
    appendEvent(db, {
      event: "proposal-surfaced",
      timestamp: "2026-06-08T11:00:00Z",
      targetId: "pref:descriptive-names",
      scope: "billing",
    });
    appendEvent(db, {
      event: "skill-used",
      timestamp: "2026-06-08T12:00:00Z",
      targetId: "skill:catchup",
      scope: "crm",
    });
  }

  it("appends events and queries them all back, newest first", () => {
    const db = openTelemetryDb(":memory:");
    seed(db);
    const all = queryEvents(db);
    expect(all).toHaveLength(3);
    // Newest first (id DESC).
    expect(all[0].targetId).toBe("skill:catchup");
    expect(all[0].scope).toBe("crm");
    db.close();
  });

  it("filters by event kind", () => {
    const db = openTelemetryDb(":memory:");
    seed(db);
    const used = queryEvents(db, { event: "skill-used" });
    expect(used).toHaveLength(2);
    expect(used.every((event) => event.event === "skill-used")).toBe(true);
    db.close();
  });

  it("filters by scope", () => {
    const db = openTelemetryDb(":memory:");
    seed(db);
    const billing = queryEvents(db, { scope: "billing" });
    expect(billing).toHaveLength(2);
    expect(billing.every((event) => event.scope === "billing")).toBe(true);
    db.close();
  });

  it("combines event and scope filters", () => {
    const db = openTelemetryDb(":memory:");
    seed(db);
    const result = queryEvents(db, { event: "skill-used", scope: "billing" });
    expect(result).toHaveLength(1);
    expect(result[0].targetId).toBe("skill:catchup");
    db.close();
  });
});
