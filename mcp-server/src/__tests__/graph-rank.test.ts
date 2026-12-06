import { DatabaseSync } from "node:sqlite";
import {
  compareByBytes,
  entityId,
  entityLabel,
  makeEntity,
  makeRelation,
  type GraphEntity,
  type GraphRelation,
  type KnowledgeGraph,
} from "../graph/model";
import { openGraphDb, persistGraph } from "../graph/store";
import {
  MAX_BRIDGE_GROUPS,
  MAX_PATH_SEEDS,
  factsWithin,
  groupSeeds,
  lexicalSeeder,
  markSeedPaths,
  queryGraph,
  rankFacts,
  walk,
  type GraphFact,
} from "../graph/query";

/**
 * The hub stress fixture: a dense hub adjacent to one seed, and the answer on the
 * only path between the two seeds.
 *
 * `P1.1` is blocked by thirty other tasks, so thirty facts touch that seed directly. The fact that
 * actually answers "how does P1.1 relate to knowledge-graph" is two edges away from nothing — it is
 * the chain `P1.1 implements FR-001 declared by knowledge-graph`. Under proximity alone the hub wins
 * on distance and then on predicate order, and a top-k of five returns five facts about blocked
 * tasks. That is the crowding this ranking exists to defeat.
 */
const HUB_SIZE = 30;

const ids = {
  task: entityId("task", "demo/20260818-demo#P1.1"),
  spec: entityId("spec", "demo/knowledge-graph"),
  fr: entityId("fr", "demo/knowledge-graph#FR-001"),
};

function hubTaskName(index: number): string {
  return `demo/20260818-demo#P9.${String(index).padStart(2, "0")}`;
}

function buildGraph(): KnowledgeGraph {
  const entities: GraphEntity[] = [
    makeEntity({ type: "task", name: "demo/20260818-demo#P1.1", source: "plans/20260818-demo.md" }),
    makeEntity({ type: "spec", name: "demo/knowledge-graph", source: "specs/knowledge-graph.md" }),
    makeEntity({ type: "fr", name: "demo/knowledge-graph#FR-001", source: "specs/knowledge-graph.md" }),
  ];
  const relations: GraphRelation[] = [
    makeRelation({ from: ids.task, to: ids.fr, predicate: "implements", source: "plans/20260818-demo.md" }),
    makeRelation({ from: ids.spec, to: ids.fr, predicate: "declares", source: "specs/knowledge-graph.md" }),
  ];

  for (let index = 0; index < HUB_SIZE; index++) {
    const name = hubTaskName(index);
    entities.push(makeEntity({ type: "task", name, source: "plans/20260818-demo.md" }));
    relations.push(
      makeRelation({
        from: ids.task,
        to: entityId("task", name),
        predicate: "blockedBy",
        source: "plans/20260818-demo.md",
      }),
    );
  }

  return {
    entities,
    relations,
    aliases: [
      { alias: "P1.1", entityId: ids.task, source: "plans/20260818-demo.md" },
      { alias: "knowledge-graph", entityId: ids.spec, source: "specs/knowledge-graph.md" },
    ],
  };
}

const QUESTION = "how does P1.1 relate to knowledge-graph?";

/** The fact the corpus row asks for by name, in the summarised form these tests read in. */
const WANTED = "demo/20260819-milestone-outcomes#P1.4 -implements-> demo/milestone-outcomes#FR-004";

let db: DatabaseSync;

beforeEach(() => {
  db = openGraphDb(":memory:");
  persistGraph(db, buildGraph());
});

afterEach(() => {
  db.close();
});

/** The ordering the ranker would produce with path membership removed. */
function byProximityAlone(facts: readonly GraphFact[]): GraphFact[] {
  return [...facts].sort(
    (a, b) =>
      a.distance - b.distance ||
      compareByBytes(a.predicate, b.predicate) ||
      compareByBytes(entityLabel(a.subject), entityLabel(b.subject)) ||
      compareByBytes(entityLabel(a.object), entityLabel(b.object)),
  );
}

function summarise(fact: GraphFact): string {
  return `${fact.subject.name} -${fact.predicate}-> ${fact.object.name}`;
}

/**
 * The ranker exactly as it stood before seed groups: path membership, then proximity, then the
 * stated labels. Kept here as the thing "unchanged for a question that named one thing" is measured
 * against — an assertion that the new ranking equals the old one is only worth what the old one is.
 */
function rankAsBefore(facts: readonly GraphFact[], seedIds: readonly string[]): GraphFact[] {
  const onPath = markSeedPaths(facts, seedIds);
  const key = (fact: GraphFact): string => `${fact.subject.id}|${fact.predicate}|${fact.object.id}`;

  return facts
    .map((fact) => ({ ...fact, onSeedPath: onPath.has(key(fact)) }))
    .sort(
      (a, b) =>
        Number(b.onSeedPath) - Number(a.onSeedPath) ||
        a.distance - b.distance ||
        compareByBytes(a.predicate, b.predicate) ||
        compareByBytes(entityLabel(a.subject), entityLabel(b.subject)) ||
        compareByBytes(entityLabel(a.object), entityLabel(b.object)),
    );
}

describe("path membership beats hub adjacency", () => {
  it("puts the seed-to-seed path first, ahead of thirty facts touching a seed", () => {
    const answer = queryGraph(db, QUESTION, { hops: 1, topK: 5 });

    expect(answer.seeds.map((seed) => seed.matched).sort()).toEqual(["P1.1", "knowledge-graph"]);
    expect(answer.facts.slice(0, 2).map(summarise)).toEqual([
      "demo/knowledge-graph -declares-> demo/knowledge-graph#FR-001",
      "demo/20260818-demo#P1.1 -implements-> demo/knowledge-graph#FR-001",
    ]);
    expect(answer.facts.slice(0, 2).every((fact) => fact.onSeedPath)).toBe(true);
  });

  it("survives a top-k that proximity ordering would have cut it below", () => {
    const reach = walk(db, [ids.task, ids.spec], { hops: 1 });
    const facts = factsWithin(db, reach);

    const proximityTop5 = byProximityAlone(facts).slice(0, 5).map(summarise);
    // Every one of the first five is a hub fact: the answer is nowhere near the cut.
    expect(proximityTop5.every((line) => line.includes("-blockedBy->"))).toBe(true);

    const ranked = queryGraph(db, QUESTION, { hops: 1, topK: 5 }).facts.map(summarise);
    expect(ranked).toContain("demo/20260818-demo#P1.1 -implements-> demo/knowledge-graph#FR-001");
    expect(ranked).toContain("demo/knowledge-graph -declares-> demo/knowledge-graph#FR-001");
  });

  it("marks only the facts on the path, not everything near a seed", () => {
    const reach = walk(db, [ids.task, ids.spec], { hops: 1 });
    const ranked = rankFacts(factsWithin(db, reach), [ids.task, ids.spec]);

    expect(ranked.filter((fact) => fact.onSeedPath).map(summarise)).toEqual([
      "demo/knowledge-graph -declares-> demo/knowledge-graph#FR-001",
      "demo/20260818-demo#P1.1 -implements-> demo/knowledge-graph#FR-001",
    ]);
    expect(ranked.filter((fact) => fact.onSeedPath)).toHaveLength(2);
    expect(ranked).toHaveLength(HUB_SIZE + 2);
  });

  it("ranks before it truncates, so the total is the whole walk", () => {
    const answer = queryGraph(db, QUESTION, { hops: 1, topK: 5 });
    expect(answer.total).toBe(HUB_SIZE + 2);
    expect(answer.facts).toHaveLength(5);
    expect(answer.truncated).toBe(true);
  });
});

describe("single-seed questions fall back to proximity", () => {
  it("marks nothing as on a path and orders by distance", () => {
    const answer = queryGraph(db, "what is P1.1 about?", { hops: 2, topK: 8 });

    expect(answer.seeds).toHaveLength(1);
    expect(answer.facts.every((fact) => fact.onSeedPath === false)).toBe(true);
    const distances = answer.facts.map((fact) => fact.distance);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
  });

  it("marks nothing when the ranker is handed one seed directly", () => {
    const facts = factsWithin(db, walk(db, [ids.task], { hops: 1 }));
    expect(rankFacts(facts, [ids.task]).some((fact) => fact.onSeedPath)).toBe(false);
  });

  it("marks nothing when two seeds are not connected inside the walked subgraph", () => {
    const facts = factsWithin(db, walk(db, [ids.task], { hops: 0 }));
    expect(rankFacts(facts, [ids.task, ids.spec]).some((fact) => fact.onSeedPath)).toBe(false);
  });
});

describe("determinism", () => {
  it("gives byte-identical answers to repeated queries", () => {
    const first = JSON.stringify(queryGraph(db, QUESTION, { hops: 2, topK: 10 }));
    const second = JSON.stringify(queryGraph(db, QUESTION, { hops: 2, topK: 10 }));
    expect(second).toBe(first);
  });

  it("does not depend on the order the facts arrive in", () => {
    const facts = factsWithin(db, walk(db, [ids.task, ids.spec], { hops: 1 }));
    const forward = rankFacts(facts, [ids.task, ids.spec]).map(summarise);
    const reverse = rankFacts([...facts].reverse(), [ids.task, ids.spec]).map(summarise);
    expect(reverse).toEqual(forward);
  });

  it("breaks ties by predicate, then subject, then object", () => {
    const hubFacts = rankFacts(
      factsWithin(db, walk(db, [ids.task], { hops: 1 })),
      [ids.task],
    ).filter((fact) => fact.predicate === "blockedBy");

    expect(hubFacts.map((fact) => fact.object.name)).toEqual(
      [...Array(HUB_SIZE).keys()].map(hubTaskName),
    );
  });

  it("caps how many seeds take part in the pairwise check, deterministically", () => {
    expect(MAX_PATH_SEEDS).toBe(24);
    const many = [ids.task, ids.spec, ...Array.from({ length: 40 }, (_, index) => entityId("task", hubTaskName(index)))];
    const facts = factsWithin(db, walk(db, [ids.task, ids.spec], { hops: 1 }));
    expect(rankFacts(facts, many)).toEqual(rankFacts(facts, many));
  });
});

// ---------------------------------------------------------------------------
// The ambiguity the corpus measures
// ---------------------------------------------------------------------------

/**
 * The red row's own shape, at fixture scale.
 *
 * `graph-ranking-seed-pair` asks "which tasks implement FR-004 of the milestone-outcomes spec?" of
 * the repo's real index: one word, `FR-004`, answers to a hundred FRs across a hundred specs, and a
 * second word names three milestone-outcomes entities. Every stranger's `spec declares spec#FR-004`
 * edge sits on a shortest path between two of those hundred aliases, so every one of them earned
 * path membership, `declares` beat `implements` in the alphabet, and the fact the question actually
 * asked about was pushed out of the top six.
 *
 * The fixture reproduces the mechanism rather than the size: strangers that answer to the same word,
 * a project hub they all hang off — which is what puts them on each other's paths — and one named
 * milestone whose plan, spec and milestone entities are a second thing the question named.
 */
const STRANGER_SPECS = 40;

const AMBIGUOUS_QUESTION = "which tasks implement FR-004 of the milestone-outcomes spec?";

const mo = {
  spec: entityId("spec", "demo/milestone-outcomes"),
  milestone: entityId("milestone", "demo/milestone-outcomes"),
  plan: entityId("plan", "demo/20260819-milestone-outcomes"),
};

function strangerSpecName(index: number): string {
  return `demo/stranger-${String(index).padStart(2, "0")}`;
}

function buildAmbiguousGraph(): KnowledgeGraph {
  const source = "domains/it/projects/demo/x.md";
  const project = entityId("project", "demo");
  const entities: GraphEntity[] = [
    makeEntity({ type: "project", name: "demo", source }),
    makeEntity({ type: "spec", name: "demo/milestone-outcomes", source }),
    makeEntity({ type: "milestone", name: "demo/milestone-outcomes", source }),
    makeEntity({ type: "plan", name: "demo/20260819-milestone-outcomes", source }),
  ];
  const relations: GraphRelation[] = [
    makeRelation({ from: project, to: mo.spec, predicate: "contains", source }),
    makeRelation({ from: project, to: mo.milestone, predicate: "contains", source }),
    makeRelation({ from: project, to: mo.plan, predicate: "contains", source }),
    makeRelation({ from: mo.plan, to: mo.spec, predicate: "specRef", source }),
  ];
  const aliases = [
    { alias: "milestone-outcomes", entityId: mo.spec, source },
    { alias: "milestone-outcomes", entityId: mo.milestone, source },
    { alias: "milestone-outcomes", entityId: mo.plan, source },
  ];

  // The named spec's own FRs, one of them the FR-004 the question asks about.
  for (const number of ["FR-001", "FR-002", "FR-003", "FR-004"]) {
    const name = `demo/milestone-outcomes#${number}`;
    entities.push(makeEntity({ type: "fr", name, source }));
    relations.push(
      makeRelation({ from: mo.spec, to: entityId("fr", name), predicate: "declares", source }),
    );
  }
  aliases.push({ alias: "FR-004", entityId: entityId("fr", "demo/milestone-outcomes#FR-004"), source });

  // Its tasks: three implementing the other FRs, two implementing the asked-about one.
  for (const [task, fr] of [
    ["P1.1", "FR-001"],
    ["P1.2", "FR-002"],
    ["P1.3", "FR-003"],
    ["P1.4", "FR-004"],
    ["P2.3", "FR-004"],
  ]) {
    const name = `demo/20260819-milestone-outcomes#${task}`;
    entities.push(makeEntity({ type: "task", name, source }));
    relations.push(
      makeRelation({ from: mo.plan, to: entityId("task", name), predicate: "contains", source }),
      makeRelation({ from: mo.milestone, to: entityId("task", name), predicate: "contains", source }),
      makeRelation({
        from: entityId("task", name),
        to: entityId("fr", `demo/milestone-outcomes#${fr}`),
        predicate: "implements",
        source,
      }),
    );
  }

  // The strangers: one spec each, one FR-004 each, all answering to the same word.
  for (let index = 0; index < STRANGER_SPECS; index++) {
    const specName = strangerSpecName(index);
    const frName = `${specName}#FR-004`;
    entities.push(makeEntity({ type: "spec", name: specName, source }));
    entities.push(makeEntity({ type: "fr", name: frName, source }));
    relations.push(
      makeRelation({ from: project, to: entityId("spec", specName), predicate: "contains", source }),
      makeRelation({
        from: entityId("spec", specName),
        to: entityId("fr", frName),
        predicate: "declares",
        source,
      }),
    );
    aliases.push({ alias: "FR-004", entityId: entityId("fr", frName), source });
  }

  return { entities, relations, aliases };
}

describe("seeds named by one word are one thing the question said", () => {
  let ambiguous: DatabaseSync;

  beforeEach(() => {
    ambiguous = openGraphDb(":memory:");
    persistGraph(ambiguous, buildAmbiguousGraph());
  });

  afterEach(() => {
    ambiguous.close();
  });

  function seedsFor(question: string) {
    return lexicalSeeder.seed(ambiguous, question, {});
  }

  function walkedFacts(question: string): GraphFact[] {
    const matches = seedsFor(question);
    return factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));
  }

  it("groups by the text that matched, not by how many rows answered to it", () => {
    const groups = groupSeeds(seedsFor(AMBIGUOUS_QUESTION));

    expect(groups.map((group) => [group.matched, group.entityIds.length])).toEqual([
      ["FR-004", STRANGER_SPECS + 1],
      ["milestone-outcomes", 3],
    ]);
  });

  it("reproduces the red row: the old ranking fills top-k with strangers", () => {
    const matches = seedsFor(AMBIGUOUS_QUESTION);
    const before = rankAsBefore(
      walkedFacts(AMBIGUOUS_QUESTION),
      matches.map((match) => match.entityId),
    );

    // Most of the answer goes to specs the question never named — they earned path membership by
    // pairing the ambiguous alias group with itself, and then the alphabet ordered them.
    const strangers = before.slice(0, 6).filter((fact) => summarise(fact).includes("stranger-"));
    expect(strangers.length).toBeGreaterThanOrEqual(4);
    // Not one fact of the kind the question asked for, and the one it asked about is nowhere near
    // the cut: exactly what the baseline measured on the real index.
    expect(before.slice(0, 6).some((fact) => fact.predicate === "implements")).toBe(false);
    expect(before.findIndex((fact) => summarise(fact) === WANTED)).toBeGreaterThan(6);
  });

  it("puts the facts crossing two groups above the flood inside one", () => {
    const answer = queryGraph(ambiguous, AMBIGUOUS_QUESTION, { topK: 6 });
    const top = answer.facts.map(summarise);

    expect(top).toContain(WANTED);
    // Not one stranger in the answer: every fact is about the milestone the question named.
    expect(top.every((line) => line.includes("milestone-outcomes"))).toBe(true);
    expect(top.some((line) => line.includes("stranger-"))).toBe(false);
    // The tightest crossing of all: the named spec declaring the named FR.
    expect(top[0]).toBe("demo/milestone-outcomes -declares-> demo/milestone-outcomes#FR-004");
  });

  it("ranks a question naming one thing exactly as it did before groups existed", () => {
    const question = "what does FR-004 require?";
    const matches = seedsFor(question);
    const facts = walkedFacts(question);

    expect(groupSeeds(matches)).toHaveLength(1);
    expect(JSON.stringify(rankFacts(facts, matches))).toBe(
      JSON.stringify(rankAsBefore(facts, matches.map((match) => match.entityId))),
    );
  });

  it("takes bare ids one to a group, so a caller with no matched text ranks as before", () => {
    const matches = seedsFor(AMBIGUOUS_QUESTION);
    const ids = matches.map((match) => match.entityId);
    const facts = walkedFacts(AMBIGUOUS_QUESTION);

    expect(groupSeeds(ids)).toHaveLength(ids.length);
    expect(groupSeeds(ids).every((group) => group.entityIds.length === 1)).toBe(true);
    expect(MAX_BRIDGE_GROUPS).toBe(24);
    expect(rankFacts(facts, ids).map(summarise)).toEqual(rankFacts(facts, ids).map(summarise));
  });
});

describe("the hub fixture, unchanged", () => {
  it("ranks byte-identically to the ranking before groups existed", () => {
    const matches = lexicalSeeder.seed(db, QUESTION, {});
    const facts = factsWithin(db, walk(db, matches.map((match) => match.entityId), { hops: 1 }));

    expect(groupSeeds(matches).map((group) => group.matched)).toEqual(["P1.1", "knowledge-graph"]);
    expect(JSON.stringify(rankFacts(facts, matches))).toBe(
      JSON.stringify(rankAsBefore(facts, matches.map((match) => match.entityId))),
    );
  });
});

describe("a predicate the question named wins the tie", () => {
  let ambiguous: DatabaseSync;

  beforeEach(() => {
    ambiguous = openGraphDb(":memory:");
    persistGraph(ambiguous, buildAmbiguousGraph());
  });

  afterEach(() => {
    ambiguous.close();
  });

  it("moves the asked-for implements facts clear of the top-k boundary", () => {
    const top = queryGraph(ambiguous, AMBIGUOUS_QUESTION, { topK: 6 }).facts.map(summarise);

    // Before the preference the wanted fact sat at position 6 of 6, kept there only by `contains`
    // sorting ahead of `implements` — one more tied fact whose predicate sorts earlier would have
    // pushed it out. The question said "implement", so the implements facts now follow the tightest
    // crossing directly, with the whole tie group beneath them.
    expect(top[0]).toBe("demo/milestone-outcomes -declares-> demo/milestone-outcomes#FR-004");
    expect(top[1]).toBe(WANTED);
    expect(top[2]).toBe(
      "demo/20260819-milestone-outcomes#P2.3 -implements-> demo/milestone-outcomes#FR-004",
    );
  });

  it("leaves a question naming no predicate byte-identical", () => {
    const question = "which tasks touch FR-004 of the milestone-outcomes spec?";
    const matches = lexicalSeeder.seed(ambiguous, question, {});
    const facts = factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));

    expect(JSON.stringify(rankFacts(facts, matches, question))).toBe(
      JSON.stringify(rankFacts(facts, matches)),
    );
  });

  it("takes its candidates from the facts, not from a vocabulary", () => {
    // "supersedes" is a real predicate elsewhere in the repo, but no fact here carries it, so the
    // question naming it must change nothing.
    const question = "what supersedes FR-004 of the milestone-outcomes spec?";
    const matches = lexicalSeeder.seed(ambiguous, question, {});
    const facts = factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));

    expect(JSON.stringify(rankFacts(facts, matches, question))).toBe(
      JSON.stringify(rankFacts(facts, matches)),
    );
  });

  it("is deterministic on the new key: same bytes, no debt to arrival order", () => {
    const first = JSON.stringify(queryGraph(ambiguous, AMBIGUOUS_QUESTION, { topK: 6 }));
    expect(JSON.stringify(queryGraph(ambiguous, AMBIGUOUS_QUESTION, { topK: 6 }))).toBe(first);

    const matches = lexicalSeeder.seed(ambiguous, AMBIGUOUS_QUESTION, {});
    const facts = factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));
    expect(rankFacts([...facts].reverse(), matches, AMBIGUOUS_QUESTION).map(summarise)).toEqual(
      rankFacts(facts, matches, AMBIGUOUS_QUESTION).map(summarise),
    );
  });
});

describe("the path-seed cap fills fairly across groups", () => {
  let ambiguous: DatabaseSync;

  beforeEach(() => {
    ambiguous = openGraphDb(":memory:");
    persistGraph(ambiguous, buildAmbiguousGraph());
  });

  afterEach(() => {
    ambiguous.close();
  });

  const factKeyOf = (fact: GraphFact): string =>
    `${fact.subject.id}|${fact.predicate}|${fact.object.id}`;

  it("lets the small named group take part when a dominant alias group overflows the cap", () => {
    const matches = lexicalSeeder.seed(ambiguous, AMBIGUOUS_QUESTION, {});
    expect(matches.length).toBeGreaterThan(MAX_PATH_SEEDS);

    const facts = factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));
    const ranked = rankFacts(facts, matches, AMBIGUOUS_QUESTION);

    // Under the flat fill the flood's aliases took all 24 places, the milestone-outcomes seeds
    // never took part, and the fact the question asked about carried no path mark while the
    // demoted strangers kept theirs. With a share of the cap guaranteed per group, the asked-for
    // fact lies on a shortest path between the two things the question named.
    const wanted = ranked.find((fact) => summarise(fact) === WANTED);
    expect(wanted?.onSeedPath).toBe(true);
  });

  it("hands bare ids through in arrival order, keeping that selection exactly", () => {
    const matches = lexicalSeeder.seed(ambiguous, AMBIGUOUS_QUESTION, {});
    const ids = matches.map((match) => match.entityId);
    const facts = factsWithin(ambiguous, walk(ambiguous, ids));

    // The exported path marker with the flat cap is the before-behaviour; a bare-id caller of the
    // ranker must produce path marks identical to it, member for member.
    const flat = markSeedPaths(facts, ids);
    for (const fact of rankFacts(facts, ids)) {
      expect(fact.onSeedPath).toBe(flat.has(factKeyOf(fact)));
    }
  });

  it("selects the same set for an under-cap question in any order", () => {
    const question = "which tasks implement FR-001 of the milestone-outcomes spec?";
    const matches = lexicalSeeder.seed(ambiguous, question, {});
    expect(matches.length).toBeLessThanOrEqual(MAX_PATH_SEEDS);

    const facts = factsWithin(ambiguous, walk(ambiguous, matches.map((match) => match.entityId)));
    // Group bridging orders the two calls differently by design; the claim here is about the path
    // marks alone — the same facts carry the same marks whichever way the seeds arrive.
    const marksOf = (ranked: readonly GraphFact[]): Map<string, boolean> =>
      new Map(ranked.map((fact) => [factKeyOf(fact), fact.onSeedPath ?? false]));
    expect(marksOf(rankFacts(facts, matches))).toEqual(
      marksOf(rankFacts(facts, matches.map((match) => match.entityId))),
    );
  });
});
