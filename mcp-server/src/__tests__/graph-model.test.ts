import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ENTITY_TYPES,
  RELATION_TYPES,
  UNDATED,
  entityId,
  isEntityType,
  isRelationType,
  makeEntity,
  makeRelation,
  normalizeEntityName,
  relationKey,
} from "../graph/model";

describe("the closed type sets", () => {
  it("names the entity types the spec declares, and nothing else", () => {
    expect([...ENTITY_TYPES]).toEqual([
      "project",
      "spec",
      "fr",
      "plan",
      "task",
      "milestone",
      "decision",
      "memory",
      "convention",
      "topic",
      "codepath",
    ]);
  });

  it("names the relation predicates the spec declares, and nothing else", () => {
    expect([...RELATION_TYPES]).toEqual([
      "declares",
      "implements",
      "blockedBy",
      "specRef",
      "contains",
      "wikilink",
      "ledgered-as",
      "describes",
      "cites",
      "connects",
    ]);
  });

  it("recognises members and refuses non-members", () => {
    expect(isEntityType("spec")).toBe(true);
    expect(isEntityType("epic")).toBe(false);
    expect(isRelationType("blockedBy")).toBe(true);
    expect(isRelationType("relatesTo")).toBe(false);
  });
});

describe("name normalisation covers the variants the repo actually contains", () => {
  it("folds case", () => {
    expect(normalizeEntityName("FR-003")).toBe(normalizeEntityName("fr-003"));
  });

  it("folds underscores onto hyphens, so a kebab frontmatter name and a snake filename agree", () => {
    expect(normalizeEntityName("feedback-copy-no-llm-tells")).toBe(
      normalizeEntityName("feedback_copy_no_llm_tells"),
    );
  });

  it("drops a markdown extension, so a bare spec name and a filename agree", () => {
    expect(normalizeEntityName("knowledge-graph.md")).toBe(normalizeEntityName("knowledge-graph"));
  });

  it("keeps dots, so P1.1 and P11 stay apart", () => {
    expect(normalizeEntityName("P1.1")).toBe("p1.1");
    expect(normalizeEntityName("P1.1")).not.toBe(normalizeEntityName("P11"));
  });

  it("keeps the qualification separators, so a/b-c and a-b/c stay apart", () => {
    expect(normalizeEntityName("ai-integrations/knowledge-graph#FR-003")).toBe(
      "ai-integrations/knowledge-graph#fr-003",
    );
    expect(normalizeEntityName("a/b-c")).not.toBe(normalizeEntityName("a-b/c"));
  });

  it("collapses punctuation and surrounding whitespace into single separators", () => {
    expect(normalizeEntityName("  Floating panels vs stacking contexts (learned 2026-07-16, shop) ")).toBe(
      "floating-panels-vs-stacking-contexts-learned-2026-07-16-shop",
    );
  });
});

describe("computed identity", () => {
  it("is a valid RFC 4122 v5 uuid", () => {
    expect(entityId("spec", "knowledge-graph")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("gives one id to the same name written differently in two files", () => {
    // FR-003 as a plan writes it and as its spec declares it — one node, no matching service.
    expect(entityId("fr", "FR-003")).toBe(entityId("fr", "fr-003"));
    expect(entityId("memory", "feedback-copy-no-llm-tells")).toBe(
      entityId("memory", "feedback_copy_no_llm_tells"),
    );
  });

  it("keeps distinct types with the same name distinct", () => {
    expect(entityId("spec", "knowledge-graph")).not.toBe(entityId("plan", "knowledge-graph"));
    expect(entityId("milestone", "knowledge-graph")).not.toBe(entityId("spec", "knowledge-graph"));
  });

  it("is stable across calls", () => {
    expect(entityId("task", "knowledge-graph:P1.1")).toBe(entityId("task", "knowledge-graph:P1.1"));
  });
});

describe("record construction", () => {
  it("computes the id and leaves an unstated interval open", () => {
    const entity = makeEntity({ type: "spec", name: "knowledge-graph", source: "specs/knowledge-graph.md" });
    expect(entity.id).toBe(entityId("spec", "knowledge-graph"));
    expect(entity.validFrom).toBe(UNDATED);
    expect(entity.validTo).toBeUndefined();
    expect(entity.closedBy).toBeUndefined();
  });

  it("carries a closing cause alongside a closing date", () => {
    const entity = makeEntity({
      type: "milestone",
      name: "fixtures-and-mount-contract",
      source: "state/history.yaml",
      validFrom: "2026-08-11",
      validTo: "2026-08-11",
      closedBy: "reverted: the mount contract changed",
    });
    expect(entity.validTo).toBe("2026-08-11");
    expect(entity.closedBy).toBe("reverted: the mount contract changed");
  });

  it("builds relations with the same interval defaults", () => {
    const relation = makeRelation({
      from: entityId("plan", "knowledge-graph"),
      to: entityId("task", "knowledge-graph:P1.1"),
      predicate: "contains",
      source: "plans/20260818-knowledge-graph.md",
    });
    expect(relation.validFrom).toBe(UNDATED);
    expect(relation.validTo).toBeUndefined();
  });

  it("keys an edge by its endpoints and predicate, not by where it was read", () => {
    const base = {
      from: entityId("task", "knowledge-graph:P1.2"),
      to: entityId("task", "knowledge-graph:P1.1"),
      predicate: "blockedBy" as const,
    };
    expect(relationKey(makeRelation({ ...base, source: "plans/a.md" }))).toBe(
      relationKey(makeRelation({ ...base, source: "plans/b.md" })),
    );
  });
});

describe("the module stays pure", () => {
  it("imports nothing that touches the filesystem, a clock or a network", () => {
    const source = readFileSync(join(__dirname, "..", "graph", "model.ts"), "utf-8");
    const imports = [...source.matchAll(/^import .*? from "(.+?)";$/gm)].map((match) => match[1]);
    expect(imports).toEqual(["node:crypto"]);
    expect(source).not.toMatch(/\bDate\.now\b|\bnew Date\b|readFile|writeFile|process\.env/);
  });
});
