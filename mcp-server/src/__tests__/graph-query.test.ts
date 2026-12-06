import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { entityId, makeEntity, makeRelation, type KnowledgeGraph } from "../graph/model";
import { openGraphDb, persistGraph } from "../graph/store";
import {
  DEFAULT_HOPS,
  SEEDS_SHOWN,
  factsWithin,
  lexicalSeeder,
  queryGraph,
  renderFacts,
  walk,
  type Seeder,
} from "../graph/query";
import { HOOK_SEEDS_SHOWN } from "../graph/hook";

const ids = {
  project: entityId("project", "ai-integrations"),
  spec: entityId("spec", "ai-integrations/knowledge-graph"),
  fr: entityId("fr", "ai-integrations/knowledge-graph#FR-003"),
  plan: entityId("plan", "ai-integrations/20260818-knowledge-graph"),
  task: entityId("task", "ai-integrations/20260818-knowledge-graph#P1.1"),
  memory: entityId("memory", "feedback-copy-no-llm-tells"),
};

/**
 * A chain: project → plan → task → FR ← spec, plus one unconnected memory. Small enough to reason
 * about hop by hop, which is what the walk's bound has to be checked against.
 */
const GRAPH: KnowledgeGraph = {
  entities: [
    makeEntity({ type: "project", name: "ai-integrations", source: "project.md" }),
    makeEntity({ type: "spec", name: "ai-integrations/knowledge-graph", source: "specs/knowledge-graph.md" }),
    makeEntity({
      type: "fr",
      name: "ai-integrations/knowledge-graph#FR-003",
      source: "specs/knowledge-graph.md",
      description: "Every fact carries its validity interval",
    }),
    makeEntity({
      type: "plan",
      name: "ai-integrations/20260818-knowledge-graph",
      source: "plans/20260818-knowledge-graph.md",
      validFrom: "2026-08-18",
    }),
    makeEntity({
      type: "task",
      name: "ai-integrations/20260818-knowledge-graph#P1.1",
      source: "plans/20260818-knowledge-graph.md",
      description: "The graph model and computed identity",
    }),
    makeEntity({ type: "memory", name: "feedback-copy-no-llm-tells", source: "assistant/memory/x.md" }),
  ],
  relations: [
    makeRelation({ from: ids.project, to: ids.plan, predicate: "contains", source: "plans/p.md" }),
    makeRelation({ from: ids.plan, to: ids.task, predicate: "contains", source: "plans/p.md" }),
    makeRelation({ from: ids.task, to: ids.fr, predicate: "implements", source: "plans/p.md" }),
    makeRelation({ from: ids.spec, to: ids.fr, predicate: "declares", source: "specs/s.md" }),
  ],
  aliases: [
    { alias: "FR-003", entityId: ids.fr, source: "specs/knowledge-graph.md" },
    { alias: "P1.1", entityId: ids.task, source: "plans/20260818-knowledge-graph.md" },
    { alias: "knowledge-graph", entityId: ids.spec, source: "specs/knowledge-graph.md" },
  ],
};

let db: DatabaseSync;

beforeEach(() => {
  db = openGraphDb(":memory:");
  persistGraph(db, GRAPH);
});

afterEach(() => {
  db.close();
});

function seedIds(question: string): string[] {
  return lexicalSeeder.seed(db, question, {}).map((match) => match.entityId);
}

describe("the lexical seeder", () => {
  it("seeds on an entity name", () => {
    expect(seedIds("what is in ai-integrations/knowledge-graph#FR-003")).toContain(ids.fr);
  });

  it("seeds on an alias, which is how the operator actually writes it", () => {
    expect(seedIds("what does FR-003 require?")).toEqual([ids.fr]);
    expect(seedIds("who owns P1.1?")).toEqual([ids.task]);
  });

  it("matches case-insensitively", () => {
    expect(seedIds("what does fr-003 require?")).toEqual([ids.fr]);
  });

  it("matches on word boundaries, not inside longer identifiers", () => {
    expect(seedIds("what about FR-0031?")).toEqual([]);
    expect(seedIds("tell me about xFR-003")).toEqual([]);
  });

  it("matches a name touching punctuation, which is how questions end", () => {
    expect(seedIds("what about FR-003?")).toEqual([ids.fr]);
    expect(seedIds("(FR-003)")).toEqual([ids.fr]);
  });

  it("returns nothing for a question naming nothing", () => {
    expect(seedIds("how do I make coffee")).toEqual([]);
  });

  it("seeds a multiword name said with spaces, the way a person says it", () => {
    // The questions store's first record: the spoken form of a slug seeded nothing. A hyphen in the
    // stored text now matches hyphen or whitespace, so the spoken form seeds what the slug seeds.
    expect(seedIds("what does the knowledge graph provide?")).toEqual(
      seedIds("what does the knowledge-graph provide?"),
    );
    expect(seedIds("what does FR 003 require?")).toEqual([ids.fr]);
  });

  it("keeps word boundaries around spaced forms", () => {
    expect(seedIds("acknowledge graphs exist")).toEqual([]);
    expect(seedIds("the knowledge graphing session")).toEqual([]);
  });

  it("reports which text matched, preferring the longest account of why a node seeded", () => {
    const matches = lexicalSeeder.seed(db, "about the knowledge-graph spec", {});
    expect(matches).toEqual([{ entityId: ids.spec, matched: "knowledge-graph" }]);
  });

  it("is deterministic across runs", () => {
    const question = "FR-003 and P1.1 and knowledge-graph";
    expect(lexicalSeeder.seed(db, question, {})).toEqual(lexicalSeeder.seed(db, question, {}));
  });
});

describe("the bounded walk", () => {
  it("collects the connected subgraph within the hop bound", () => {
    expect([...walk(db, [ids.task], { hops: 1 })].sort()).toEqual(
      [
        [ids.task, 0],
        [ids.plan, 1],
        [ids.fr, 1],
      ].sort(),
    );
  });

  it("reaches further as the bound rises, and stops there", () => {
    expect(walk(db, [ids.task], { hops: 2 }).size).toBe(5);
    expect(walk(db, [ids.task], { hops: 3 }).size).toBe(5);
    expect(walk(db, [ids.task], { hops: 0 }).size).toBe(1);
  });

  it("records the shortest distance to a seed, not the first one found", () => {
    const reach = walk(db, [ids.task, ids.spec], { hops: 3 });
    expect(reach.get(ids.fr)).toBe(1);
    expect(reach.get(ids.project)).toBe(2);
  });

  it("walks undirected, because the questions are", () => {
    // `spec -declares-> fr` read from the FR's end is the same fact.
    expect(walk(db, [ids.fr], { hops: 1 }).has(ids.spec)).toBe(true);
  });

  it("returns nothing from no seeds", () => {
    expect(walk(db, [], { hops: 3 }).size).toBe(0);
  });

  it("returns only edges with both endpoints inside the walked set", () => {
    const reach = walk(db, [ids.task], { hops: 1 });
    const facts = factsWithin(db, reach);
    expect(facts.map((fact) => fact.predicate).sort()).toEqual(["contains", "implements"]);
    expect(facts.every((fact) => reach.has(fact.subject.id) && reach.has(fact.object.id))).toBe(true);
  });

  it("measures a fact's distance from the nearer of its endpoints", () => {
    const facts = factsWithin(db, walk(db, [ids.task], { hops: 2 }));
    const declares = facts.find((fact) => fact.predicate === "declares");
    expect(declares?.distance).toBe(1);
  });
});

describe("answering a question", () => {
  it("returns facts with their sources and validity attached", () => {
    const answer = queryGraph(db, "what does P1.1 implement?", { hops: 1 });

    expect(answer.matched).toBe(true);
    expect(answer.seeds).toEqual([
      {
        id: ids.task,
        type: "task",
        name: "ai-integrations/20260818-knowledge-graph#P1.1",
        description: "The graph model and computed identity",
        source: "plans/20260818-knowledge-graph.md",
        matched: "P1.1",
      },
    ]);
    const implementsFact = answer.facts.find((fact) => fact.predicate === "implements");
    expect(implementsFact?.object.name).toBe("ai-integrations/knowledge-graph#FR-003");
    expect(implementsFact?.source).toBe("plans/p.md");
    expect(implementsFact?.validFrom).toBe("unknown");
  });

  it("says so plainly when the question names nothing", () => {
    const answer = queryGraph(db, "how do I make coffee");
    expect(answer).toMatchObject({ matched: false, facts: [], seeds: [], total: 0, truncated: false });
  });

  it("defaults to two hops", () => {
    expect(queryGraph(db, "what about FR-003?").hops).toBe(DEFAULT_HOPS);
    expect(DEFAULT_HOPS).toBe(2);
  });

  it("truncates to top-k and says it did", () => {
    const answer = queryGraph(db, "what about FR-003?", { hops: 3, topK: 2 });
    expect(answer.facts).toHaveLength(2);
    expect(answer.total).toBe(4);
    expect(answer.truncated).toBe(true);
  });

  it("gives byte-identical answers to the same question", () => {
    const question = "what does P1.1 implement, and what about FR-003?";
    expect(JSON.stringify(queryGraph(db, question))).toBe(JSON.stringify(queryGraph(db, question)));
  });

  it("returns an isolated seed as a seed, with no facts to walk to", () => {
    const answer = queryGraph(db, "remind me about feedback-copy-no-llm-tells");
    expect(answer.matched).toBe(true);
    expect(answer.seeds.map((seed) => seed.id)).toEqual([ids.memory]);
    expect(answer.facts).toEqual([]);
  });
});

describe("the seeding seam", () => {
  it("takes any seeder that satisfies the interface, without the walker knowing which", () => {
    /** Stands in for the embedding seeder the research record deferred. */
    const alwaysTheSpec: Seeder = {
      name: "stub",
      seed: () => [{ entityId: ids.spec, matched: "(stub)" }],
    };

    const answer = queryGraph(db, "a question naming nothing at all", { seeder: alwaysTheSpec, hops: 1 });
    expect(answer.seeder).toBe("stub");
    expect(answer.matched).toBe(true);
    expect(answer.facts.map((fact) => fact.predicate)).toEqual(["declares"]);
  });

  it("is documented as the extension point on the interface itself", () => {
    const source = readFileSync(join(__dirname, "..", "graph", "query.ts"), "utf-8");
    const seam = source
      .slice(source.indexOf("The seeding seam:"), source.indexOf("export interface Seeder"))
      .replace(/\s*\*\s*/g, " ");
    expect(seam).toMatch(/embedding seeder/);
    expect(seam).toMatch(/not the walk, not the ranking, not the store/);
  });

  it("keeps the walker off everything but the seam's output", () => {
    const source = readFileSync(join(__dirname, "..", "graph", "query.ts"), "utf-8");
    const walker = source.slice(source.indexOf("export function walk("), source.indexOf("export function factsWithin("));
    expect(walker).not.toMatch(/alias|question|lexical/i);
  });
});

describe("as-of questions", () => {
  it("seeds and walks only what was live at the date", () => {
    const closed: KnowledgeGraph = {
      entities: GRAPH.entities.map((entity) =>
        entity.id === ids.fr
          ? { ...entity, validFrom: "2026-08-01", validTo: "2026-08-15", closedBy: "reverted: moved" }
          : entity,
      ),
      relations: GRAPH.relations,
      aliases: GRAPH.aliases,
    };
    const store = openGraphDb(":memory:");
    persistGraph(store, closed);

    expect(queryGraph(store, "what about FR-003?", { asOf: "2026-08-10" }).matched).toBe(true);
    expect(queryGraph(store, "what about FR-003?", { asOf: "2026-08-20" }).matched).toBe(false);
    expect(queryGraph(store, "what about FR-003?").matched).toBe(false);

    // The FR is gone from the walk, so the edges that ran through it are gone with it.
    const later = queryGraph(store, "who owns P1.1?", { asOf: "2026-08-20", hops: 3 });
    expect(later.facts.map((fact) => fact.predicate).sort()).toEqual(["contains", "contains"]);
    store.close();
  });
});

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

describe("query-graph as a command", () => {
  /** Exactly what the command composes: open an index, query it, render the answer. */
  function run(question: string, options: Parameters<typeof queryGraph>[2] = {}): string {
    return renderFacts(queryGraph(db, question, options));
  }

  it("answers with facts, their sources and their validity", () => {
    const output = run("what does P1.1 implement?", { hops: 1 });

    expect(output.split("\n")).toEqual([
      'Knowledge graph: 2 of 2 facts for "what does P1.1 implement?"',
      'Seeds: task ai-integrations/20260818-knowledge-graph#P1.1 (matched "P1.1")',
      "",
      // The question names `implements`, so the asked-for fact leads the tie — the ranking
      // preference, not an ordering accident.
      "- task ai-integrations/20260818-knowledge-graph#P1.1 implements " +
        "fr ai-integrations/knowledge-graph#FR-003 (plans/p.md)",
      "- plan ai-integrations/20260818-knowledge-graph contains " +
        "task ai-integrations/20260818-knowledge-graph#P1.1 (plans/p.md)",
    ]);
  });

  it("says plainly when nothing matched", () => {
    expect(run("how do I make coffee")).toBe('Knowledge graph: no facts for "how do I make coffee"');
  });

  it("says so when a seed matched but connects to nothing", () => {
    const output = run("remind me about feedback-copy-no-llm-tells");
    expect(output).toContain("No facts connect to what the question named.");
  });

  it("marks the facts that connect two things the question named", () => {
    const output = run("how does P1.1 relate to knowledge-graph?", { hops: 1 });
    expect(output).toContain("- [path] ");
  });

  it("honours the hop, top-k and as-of parameters", () => {
    expect(run("what does P1.1 implement?", { hops: 3 })).toContain(" of 4 facts");
    expect(run("what does P1.1 implement?", { hops: 3, topK: 1 })).toContain("1 of 4 facts");
    expect(run("what does P1.1 implement?", { hops: 1, asOf: "2026-08-20" })).toContain(
      "\nAs of 2026-08-20\n",
    );
  });

  it("states a closed fact's window and the cause it closed for", () => {
    const store = openGraphDb(":memory:");
    persistGraph(store, {
      ...GRAPH,
      relations: GRAPH.relations.map((relation) =>
        relation.predicate === "implements"
          ? { ...relation, validFrom: "2026-08-11", validTo: "2026-08-11", closedBy: "reverted: it moved" }
          : relation,
      ),
    });
    const output = renderFacts(queryGraph(store, "what does P1.1 implement?", { hops: 1, asOf: "2026-08-11" }));
    store.close();

    expect(output).toContain("(plans/p.md, 2026-08-11 to 2026-08-11, reverted: it moved)");
  });

  it("renders identically for the same question, so an injected prefix never churns", () => {
    expect(run("what does P1.1 implement?")).toBe(run("what does P1.1 implement?"));
  });

  it("is dispatched, documented in the help, and parity holds", () => {
    const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map(
      (match) => match[1],
    );
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    expect(dispatched).toContain("query-graph");
    expect(documented).toContain("query-graph");
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("refuses a missing index with the command that fixes it, rather than answering emptily", () => {
    const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const handler = source.slice(
      source.indexOf("async function cmdQueryGraph"),
      source.indexOf("async function cmdCreateSpec"),
    );
    expect(handler).toContain("No knowledge-graph index at");
    expect(handler).toContain("refresh-graph");
    expect(handler).toContain("renderFacts");
  });
});

// ---------------------------------------------------------------------------
// The seeds line
// ---------------------------------------------------------------------------

/**
 * The bound the hook measured, now applied wherever an answer is rendered.
 *
 * The command is the path this cost: the rules oblige an agent to ask the graph over Bash, so an
 * ambiguous question spent thousands of bytes naming seeds nobody reads. The red corpus row
 * `graph-cli-seeds-bounded` was written before the fix and asserts the marker below.
 */
describe("bounding the seeds an answer names", () => {
  /** One entity per spec answering to `FR-003`, the shape that produced the measurement. */
  const AMBIGUOUS_SEEDS = 105;

  let ambiguous: DatabaseSync;

  beforeEach(() => {
    const entities = [];
    const relations = [];
    const aliases = [];

    for (let index = 0; index < AMBIGUOUS_SEEDS; index++) {
      const project = `project-${String(index).padStart(3, "0")}`;
      const specName = `${project}/some-reasonably-named-spec`;
      const frName = `${specName}#FR-003`;
      const source = `domains/it/projects/${project}/specs/some-reasonably-named-spec.md`;

      entities.push(makeEntity({ type: "spec", name: specName, source }));
      entities.push(makeEntity({ type: "fr", name: frName, source }));
      relations.push(
        makeRelation({
          from: entityId("spec", specName),
          to: entityId("fr", frName),
          predicate: "declares",
          source,
        }),
      );
      aliases.push({ alias: "FR-003", entityId: entityId("fr", frName), source });
    }

    ambiguous = openGraphDb(":memory:");
    persistGraph(ambiguous, { entities, relations, aliases });
  });

  afterEach(() => {
    ambiguous.close();
  });

  function seedLineOf(output: string): string {
    return output.split("\n").find((line) => line.startsWith("Seeds: "))!;
  }

  it("names a handful and then says how many more matched", () => {
    const seedLine = seedLineOf(renderFacts(queryGraph(ambiguous, "what does FR-003 require?")));

    expect(SEEDS_SHOWN).toBe(3);
    expect(seedLine.match(/\(matched "FR-003"\)/g)).toHaveLength(SEEDS_SHOWN);
    expect(seedLine.endsWith(`, and ${AMBIGUOUS_SEEDS - SEEDS_SHOWN} more matched`)).toBe(true);
  });

  it("costs a fraction of what naming every seed cost", () => {
    const answer = queryGraph(ambiguous, "what does FR-003 require?");
    const bounded = seedLineOf(renderFacts(answer));
    const unbounded = seedLineOf(renderFacts(answer, { seedsShown: Infinity }));

    expect(Buffer.byteLength(unbounded, "utf-8")).toBeGreaterThan(6000);
    expect(Buffer.byteLength(bounded, "utf-8")).toBeLessThan(Buffer.byteLength(unbounded, "utf-8") / 10);
  });

  it("leaves the answer whole: the seeds line pays for the bound, not the facts", () => {
    const answer = queryGraph(ambiguous, "what does FR-003 require?");
    const output = renderFacts(answer);

    expect(output.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(answer.facts.length);
    expect(output).toContain(`${answer.facts.length} of ${answer.total} facts`);
  });

  it("changes nothing for an ordinary question, which names fewer seeds than the bound", () => {
    for (const question of [
      "what does P1.1 implement?",
      "how does P1.1 relate to knowledge-graph?",
      "how do I make coffee",
      "remind me about feedback-copy-no-llm-tells",
    ]) {
      const answer = queryGraph(db, question);
      expect(answer.seeds.length).toBeLessThanOrEqual(SEEDS_SHOWN);
      // Byte-identical to the render before the bound existed.
      expect(renderFacts(answer)).toBe(renderFacts(answer, { seedsShown: Infinity }));
    }
  });

  it("is one bound serving both readers, not two that agree today", () => {
    expect(HOOK_SEEDS_SHOWN).toBe(SEEDS_SHOWN);

    const source = readFileSync(join(__dirname, "..", "graph", "hook.ts"), "utf-8");
    // The hook composes through the shared renderer and adds no seeds treatment of its own.
    expect(source).toContain("renderFacts({");
    expect(source).not.toContain("more matched");
  });
});
