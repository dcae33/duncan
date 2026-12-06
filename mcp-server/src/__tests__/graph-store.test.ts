import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  GRAPH_DB_PATH,
  graphCounts,
  openGraphDb,
  persistGraph,
  readGraph,
  readMeta,
  writeMeta,
} from "../graph/store";
import { entityId, makeEntity, makeRelation, sortGraph, type KnowledgeGraph } from "../graph/model";

const specId = entityId("spec", "ai-integrations/knowledge-graph");
const frId = entityId("fr", "ai-integrations/knowledge-graph#FR-001");
const planId = entityId("plan", "ai-integrations/20260818-knowledge-graph");

const GRAPH: KnowledgeGraph = {
  entities: [
    makeEntity({
      type: "spec",
      name: "ai-integrations/knowledge-graph",
      source: "specs/knowledge-graph.md",
      description: "knowledge-graph",
    }),
    makeEntity({
      type: "fr",
      name: "ai-integrations/knowledge-graph#FR-001",
      source: "specs/knowledge-graph.md",
      description: "The graph is derived from structured fields",
    }),
    makeEntity({
      type: "plan",
      name: "ai-integrations/20260818-knowledge-graph",
      source: "plans/20260818-knowledge-graph.md",
      validFrom: "2026-08-18",
      validTo: "2026-08-19",
      closedBy: "superseded: the question changed",
    }),
  ],
  relations: [
    makeRelation({ from: specId, to: frId, predicate: "declares", source: "specs/knowledge-graph.md" }),
    makeRelation({
      from: planId,
      to: specId,
      predicate: "specRef",
      source: "plans/20260818-knowledge-graph.md",
      validFrom: "2026-08-18",
    }),
  ],
  aliases: [
    { alias: "FR-001", entityId: frId, source: "specs/knowledge-graph.md" },
    { alias: "knowledge-graph", entityId: specId, source: "specs/knowledge-graph.md" },
  ],
};

/** Every row of every table as text, which is what "identical at the row level" means. */
function dumpRows(db: DatabaseSync): string {
  return ["entities", "relations", "aliases", "graph_meta"]
    .map((table) => `${table}\n${JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all(), null, 1)}`)
    .join("\n");
}

describe("the three-table store", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openGraphDb(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  // The fixture holds a closed fact, so reads that want the whole graph back ask as of a date inside
  // its window. A read with no date answers what is live now, which is the temporal layer's default.
  const WITHIN_WINDOW = { asOf: "2026-08-18" };

  it("round-trips a derived graph losslessly", () => {
    persistGraph(db, GRAPH);
    // Canonical order is part of the contract, so what comes back is the graph as the deriver would
    // have ordered it — the fixture is deliberately written in a different order to prove it.
    expect(readGraph(db, WITHIN_WINDOW)).toEqual(sortGraph(GRAPH));
    expect(readGraph(db, WITHIN_WINDOW).entities.map((entity) => entity.type)).toEqual([
      "fr",
      "plan",
      "spec",
    ]);
  });

  it("keeps an absent description absent rather than turning it into a null", () => {
    persistGraph(db, GRAPH);
    const plan = readGraph(db, WITHIN_WINDOW).entities.find((entity) => entity.type === "plan");
    expect(plan).not.toHaveProperty("description");
    expect(plan?.validTo).toBe("2026-08-19");
    expect(plan?.closedBy).toBe("superseded: the question changed");
  });

  it("counts what it stored", () => {
    persistGraph(db, GRAPH);
    expect(graphCounts(db)).toEqual({ entities: 3, relations: 2, aliases: 2 });
  });

  it("replaces the whole graph rather than accumulating rows", () => {
    persistGraph(db, GRAPH);
    persistGraph(db, {
      entities: [makeEntity({ type: "project", name: "ai-integrations", source: "project.md" })],
      relations: [],
      aliases: [],
    });
    expect(graphCounts(db)).toEqual({ entities: 1, relations: 0, aliases: 0 });
  });

  it("re-persists identically whatever order the graph arrives in", () => {
    persistGraph(db, GRAPH);
    const first = dumpRows(db);

    const shuffled: KnowledgeGraph = {
      entities: [...GRAPH.entities].reverse(),
      relations: [...GRAPH.relations].reverse(),
      aliases: [...GRAPH.aliases].reverse(),
    };
    persistGraph(db, shuffled);
    expect(dumpRows(db)).toBe(first);
  });
});

describe("the index is disposable by construction", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "graph-store-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("creates its own directory on a tree that has never derived a graph", () => {
    const db = openGraphDb(join(dir, "assistant", "graph", "graph.db"));
    expect(graphCounts(db)).toEqual({ entities: 0, relations: 0, aliases: 0 });
    db.close();
  });

  it("reproduces the identical index after the file is deleted and rewritten", async () => {
    const path = join(dir, "graph.db");

    const first = openGraphDb(path);
    persistGraph(first, GRAPH);
    const before = dumpRows(first);
    first.close();

    await rm(path, { force: true });

    const second = openGraphDb(path);
    persistGraph(second, GRAPH);
    expect(dumpRows(second)).toBe(before);
    second.close();
  });
});

describe("the stamp table", () => {
  it("reads absent as null and round-trips a written value", () => {
    const db = openGraphDb(":memory:");
    expect(readMeta(db, "sourceFingerprint")).toBeNull();
    writeMeta(db, "sourceFingerprint", "abc123");
    expect(readMeta(db, "sourceFingerprint")).toBe("abc123");
    writeMeta(db, "sourceFingerprint", "def456");
    expect(readMeta(db, "sourceFingerprint")).toBe("def456");
    db.close();
  });

  it("survives a graph being replaced — the stamp is about the sources, not the rows", () => {
    const db = openGraphDb(":memory:");
    writeMeta(db, "sourceFingerprint", "abc123");
    persistGraph(db, GRAPH);
    expect(readMeta(db, "sourceFingerprint")).toBe("abc123");
    db.close();
  });
});

describe("the index is not committed", () => {
  it("is gitignored where the store puts it", () => {
    const ignored = readFileSync(join(__dirname, "..", "..", "..", ".gitignore"), "utf-8");
    expect(GRAPH_DB_PATH).toBe("assistant/graph/graph.db");
    expect(ignored).toContain("/assistant/graph/");
  });
});
