/**
 * The derived graph, persisted.
 *
 * Three tables — entities, relations, aliases — plus a small key/value table holding the stamp the
 * refresh command compares against. The engine is `node:sqlite`, already the telemetry store's
 * choice, so this adds no dependency.
 *
 * The file is a regenerable projection, not state. That distinction is the one v0.5.2 made when it
 * removed SQLite as a source of truth, and this store stays on the right side of it: the markdown and
 * YAML files remain canonical, the index is derived from them by command, and deleting it costs
 * nothing but the seconds it takes to derive again. It lives under the assistant tree and is
 * gitignored for exactly that reason — each install derives its own.
 *
 * There is no query logic here. Seeding, walking and ranking are the walker's, and keeping them out
 * means a change to how questions are answered never risks how facts are stored.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type GraphAlias,
  type GraphEntity,
  type GraphRelation,
  type KnowledgeGraph,
  type EntityType,
  type RelationType,
  UNDATED,
  sortGraph,
} from "./model.js";

/** Canonical index path, relative to the repo root. Regenerable, gitignored, disposable. */
export const GRAPH_DB_PATH = "assistant/graph/graph.db";

/** Use ":memory:" for an ephemeral index (tests). */
export type GraphDbPath = string;

/**
 * Runtime source of truth for the schema. Inlined rather than read from a `.sql` file so it ships in
 * compiled `dist` with no copy step, following the telemetry store.
 *
 * Every table is create-if-absent and every write replaces the whole graph, so there is no migration
 * story to get wrong: a schema change is a rebuild.
 */
export const MIGRATION = `
CREATE TABLE IF NOT EXISTS entities (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT,
  source      TEXT NOT NULL,
  valid_from  TEXT NOT NULL,
  valid_to    TEXT,
  closed_by   TEXT,
  title       TEXT,
  workspace   TEXT
);
CREATE TABLE IF NOT EXISTS relations (
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  predicate  TEXT NOT NULL,
  source     TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to   TEXT,
  closed_by  TEXT,
  PRIMARY KEY (from_id, predicate, to_id)
);
CREATE TABLE IF NOT EXISTS aliases (
  alias     TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  source    TEXT NOT NULL,
  PRIMARY KEY (alias, entity_id)
);
CREATE TABLE IF NOT EXISTS graph_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(type);
CREATE INDEX IF NOT EXISTS idx_relations_from ON relations(from_id);
CREATE INDEX IF NOT EXISTS idx_relations_to ON relations(to_id);
CREATE INDEX IF NOT EXISTS idx_aliases_alias ON aliases(alias);
`;

/** Run the create-if-absent migration. Idempotent by construction. */
export function migrate(db: DatabaseSync): void {
  db.exec(MIGRATION);
}

const hasEntityColumn = (db: DatabaseSync, name: string): boolean =>
  (db.prepare("PRAGMA table_info(entities)").all() as unknown as { name: string }[]).some((column) => column.name === name);

const hasTitleColumn = (db: DatabaseSync): boolean => hasEntityColumn(db, "title");

/**
 * Give an index built before topics existed its title column. Called only by the write path, inside
 * the transaction that replaces the graph: a read (the prompt hook, query-graph, a metrics capture)
 * never alters a file it opened to read, and every reader treats a missing column as an untitled
 * entity until the next refresh adds it. The one column ever added in place.
 *
 * Two refreshes can race to add it. The write lock makes the check and the change one step, and a
 * duplicate-column error from a writer that got there some other way is checked against the schema
 * and taken as the work already done.
 */
function ensureTitleColumn(db: DatabaseSync): void {
  if (hasTitleColumn(db)) return;
  try {
    db.exec("ALTER TABLE entities ADD COLUMN title TEXT");
  } catch (error) {
    if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error)) || !hasTitleColumn(db)) {
      throw error;
    }
  }
}

/**
 * Give an index built before workspaces existed its workspace column, the same way and for the same
 * reasons as the title column: only the write path alters the file, and a reader treats a missing
 * column as no workspace until the next refresh adds it.
 */
function ensureWorkspaceColumn(db: DatabaseSync): void {
  if (hasEntityColumn(db, "workspace")) return;
  try {
    db.exec("ALTER TABLE entities ADD COLUMN workspace TEXT");
  } catch (error) {
    if (!/duplicate column name/i.test(error instanceof Error ? error.message : String(error)) || !hasEntityColumn(db, "workspace")) {
      throw error;
    }
  }
}

/**
 * Open (or create) the index and ensure the schema exists. The containing directory is created too:
 * a fresh clone has never derived a graph, and refusing to make one directory would turn the first
 * refresh into a two-step ritual. Caller owns closing the handle.
 */
export function openGraphDb(path: GraphDbPath): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  migrate(db);
  return db;
}

/**
 * Replace the stored graph with this one, in a single transaction.
 *
 * Whole-graph replacement rather than a diff: the graph is derived from the files in one pass, and a
 * partial update would leave rows behind from a source that no longer exists — which is precisely the
 * stale-index failure the refresh command exists to prevent. An interrupted write rolls back to the
 * previous graph rather than leaving half of two.
 */
export function persistGraph(db: DatabaseSync, graph: KnowledgeGraph): void {
  const ordered = sortGraph(graph);

  // Immediate, so the schema check, the column and the rows are written under one lock.
  db.exec("BEGIN IMMEDIATE");
  try {
    ensureTitleColumn(db);
    ensureWorkspaceColumn(db);
    writeRows(db, ordered);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** The graph's rows, replacing whatever the tables held. Runs inside `persistGraph`'s transaction. */
function writeRows(db: DatabaseSync, ordered: KnowledgeGraph): void {
  const insertEntity = db.prepare(
    `INSERT INTO entities (id, type, name, description, source, valid_from, valid_to, closed_by, title, workspace)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertRelation = db.prepare(
    `INSERT OR REPLACE INTO relations (from_id, to_id, predicate, source, valid_from, valid_to, closed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertAlias = db.prepare(
    `INSERT OR REPLACE INTO aliases (alias, entity_id, source) VALUES (?, ?, ?)`,
  );

  db.exec("DELETE FROM aliases");
  db.exec("DELETE FROM relations");
  db.exec("DELETE FROM entities");

  for (const entity of ordered.entities) {
    insertEntity.run(
      entity.id,
      entity.type,
      entity.name,
      entity.description ?? null,
      entity.source,
      entity.validFrom,
      entity.validTo ?? null,
      entity.closedBy ?? null,
      entity.title ?? null,
      entity.workspace ?? null,
    );
  }
  for (const relation of ordered.relations) {
    insertRelation.run(
      relation.from,
      relation.to,
      relation.predicate,
      relation.source,
      relation.validFrom,
      relation.validTo ?? null,
      relation.closedBy ?? null,
    );
  }
  for (const alias of ordered.aliases) {
    insertAlias.run(alias.alias, alias.entityId, alias.source);
  }
}

interface EntityRow {
  id: string;
  type: string;
  name: string;
  description: string | null;
  source: string;
  valid_from: string;
  valid_to: string | null;
  closed_by: string | null;
  /** Absent from rows read through a column list that does not name it, and from a pre-topic index. */
  title?: string | null;
  /** Absent from an index built before workspaces existed. */
  workspace?: string | null;
}

interface RelationRow {
  from_id: string;
  to_id: string;
  predicate: string;
  source: string;
  valid_from: string;
  valid_to: string | null;
  closed_by: string | null;
}

interface AliasRow {
  alias: string;
  entity_id: string;
  source: string;
}

/** A stored row back into an entity. Absent columns stay absent rather than becoming nulls. */
export function toEntity(row: EntityRow): GraphEntity {
  return {
    id: row.id,
    type: row.type as EntityType,
    name: row.name,
    ...(row.description === null ? {} : { description: row.description }),
    ...(row.title === null || row.title === undefined ? {} : { title: row.title }),
    ...(row.workspace === null || row.workspace === undefined ? {} : { workspace: row.workspace }),
    source: row.source,
    validFrom: row.valid_from,
    ...(row.valid_to === null ? {} : { validTo: row.valid_to, closedBy: row.closed_by ?? "" }),
  };
}

/** A stored row back into a relation. */
export function toRelation(row: RelationRow): GraphRelation {
  return {
    from: row.from_id,
    to: row.to_id,
    predicate: row.predicate as RelationType,
    source: row.source,
    validFrom: row.valid_from,
    ...(row.valid_to === null ? {} : { validTo: row.valid_to, closedBy: row.closed_by ?? "" }),
  };
}

/** A stored row back into an alias. */
export function toAlias(row: AliasRow): GraphAlias {
  return { alias: row.alias, entityId: row.entity_id, source: row.source };
}

/**
 * The SQL that decides whether a row was true at a moment, for a table aliased as `alias`.
 *
 * Written as a fragment rather than as a JavaScript predicate because the walk is a recursive query:
 * filtering after the walk would let a closed fact pull live facts into the answer through edges that
 * are no longer true. One definition, used by every read.
 *
 * With no date, live means not closed. That is the same answer a clock would give — a closing is only
 * ever recorded for something that has already happened — without putting a clock inside the store,
 * where it would make every query's result depend on the day it ran.
 *
 * With a date, both ends are inclusive. The ledger records days, not instants, and the case that
 * settles it is real: a milestone shipped and reverted on the same day. Exclusive ends would say it
 * was never true, which is not what happened.
 */
export function validityClause(alias: string, asOf?: string): { sql: string; params: string[] } {
  if (asOf === undefined) return { sql: `${alias}.valid_to IS NULL`, params: [] };
  return {
    sql:
      `(${alias}.valid_from = '${UNDATED}' OR ${alias}.valid_from <= ?) ` +
      `AND (${alias}.valid_to IS NULL OR ? <= ${alias}.valid_to)`,
    params: [asOf, asOf],
  };
}

export interface ReadOptions {
  /** Answer as of this date (YYYY-MM-DD). Absent means now. */
  readonly asOf?: string;
}

/**
 * The stored graph, in canonical order, filtered to what was true.
 *
 * Ordering is applied in JavaScript with the same comparator the deriver uses rather than in SQL,
 * because SQL's collation and the deriver's are two implementations of one rule and would eventually
 * disagree on some name nobody thought about — at which point a lossless round-trip would stop
 * looking lossless for reasons that have nothing to do with the data.
 *
 * An edge whose endpoints did not both survive the filter is dropped with them. An edge to a node
 * that is not in the answer is not a fact anyone can read.
 */
export function readGraph(db: DatabaseSync, options: ReadOptions = {}): KnowledgeGraph {
  const entityWindow = validityClause("entities", options.asOf);
  const relationWindow = validityClause("relations", options.asOf);

  const entities = (
    db.prepare(`SELECT * FROM entities WHERE ${entityWindow.sql}`).all(...entityWindow.params) as
      unknown as EntityRow[]
  ).map(toEntity);

  const live = new Set(entities.map((entity) => entity.id));
  const relations = (
    db.prepare(`SELECT * FROM relations WHERE ${relationWindow.sql}`).all(...relationWindow.params) as
      unknown as RelationRow[]
  )
    .map(toRelation)
    .filter((relation) => live.has(relation.from) && live.has(relation.to));

  const aliases = (db.prepare("SELECT * FROM aliases").all() as unknown as AliasRow[])
    .map(toAlias)
    .filter((alias) => live.has(alias.entityId));

  return sortGraph({ entities, relations, aliases });
}

/** Row counts per table, for a report that names what it wrote. */
export function graphCounts(db: DatabaseSync): {
  entities: number;
  relations: number;
  aliases: number;
} {
  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as { n: number }).n;
  return { entities: count("entities"), relations: count("relations"), aliases: count("aliases") };
}

/** Read one stamp. Absent is null, never an error — a graph that has never been stamped is normal. */
export function readMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM graph_meta WHERE key = ?").get(key) as unknown as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

/** Write one stamp, replacing any previous value. */
export function writeMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare("INSERT OR REPLACE INTO graph_meta (key, value) VALUES (?, ?)").run(key, value);
}
