/**
 * Answering a question from the index: seed, walk, rank, truncate.
 *
 * The order matters and is the whole design. Seeding decides where to start; the walk decides what is
 * reachable; ranking decides what is worth reading; truncation happens last. Doing it in any other
 * order is how a dense hub floods an answer — at thirteen entities that is a footnote, and at this
 * repo's scale it is the difference between the chain link that answers the question and twenty facts
 * about the project node.
 *
 * Nothing here involves a model. Seeding is word-boundary matching against names and aliases, the walk
 * is a recursive query, ranking is set logic over the walked subgraph. Same question, same graph, same
 * answer, every time.
 */

import { DatabaseSync } from "node:sqlite";
import {
  type EntityType,
  type GraphEntity,
  type RelationType,
  UNDATED,
  compareByBytes,
  entityLabel,
} from "./model.js";
import { toEntity, validityClause } from "./store.js";

/** How far the walk goes by default. Two hops reaches a task's FR and that FR's spec. */
export const DEFAULT_HOPS = 2;

/**
 * How many facts an answer carries by default. A fact renders as one line, so this is the size of
 * what a reader actually reads before deciding whether to open a file.
 */
export const DEFAULT_TOP_K = 20;

// ---------------------------------------------------------------------------
// The seeding seam
// ---------------------------------------------------------------------------

/** One entity a question named, and the text that named it. */
export interface SeedMatch {
  readonly entityId: string;
  /** The name or alias that matched, as stored. */
  readonly matched: string;
}

/**
 * The seeding seam: question text in, entity ids out.
 *
 * This interface is the extension point, and it is deliberately the only thing the walker sees. An
 * embedding seeder — the one thing vectors would genuinely fix, since a question like "who approves
 * big payouts" names no entity — slots in here beside the alias table and changes nothing else: not
 * the walk, not the ranking, not the store. That was the recorded verdict on vectors, and this
 * interface is what makes it a later decision rather than a rewrite.
 *
 * A seeder must be deterministic and must return an empty list rather than a guess. Everything
 * downstream reports an honest no-match from that empty list.
 */
export interface Seeder {
  /** Named so an answer can say how it was seeded. */
  readonly name: string;
  seed(db: DatabaseSync, question: string, options: { asOf?: string }): SeedMatch[];
}

/** Regex-safe form of a stored name, which may contain `.`, `-`, `/` and `#`. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a question names this text on word boundaries.
 *
 * The boundaries are explicit lookarounds rather than `\b` because entity names end in characters
 * `\b` does not treat as word characters: `FR-003` ends in a digit but `knowledge-graph` ends after a
 * hyphenated word, and `P1.1` contains a dot. Asking for "no alphanumeric either side" is the rule
 * that actually holds for all of them — and it is what keeps `FR-003` from matching inside `FR-0031`.
 *
 * A hyphen in the stored text matches hyphen or whitespace in the question, because names are stored
 * as slugs and asked about as words: the questions store's very first record was "what does the
 * annotation proxy provide?" seeding nothing while `annotation-proxy` answered 408 facts. Additive
 * by construction — a spaced form can only gain matches, and the hyphenated spelling matches exactly
 * as before.
 */
function namesIt(question: string, text: string): boolean {
  // A cheap necessary condition first: the regex can only match where the text's first segment
  // appears literally. Seeding tests every entity and alias, and compiling a regex for each one was
  // most of the prompt hook's time.
  const head = text.split("-", 1)[0];
  if (!upperCased(question).includes(head.toUpperCase())) return false;
  const spoken = escapeRegex(text).replace(/-/g, "[-\\s]+");
  return new RegExp(`(?<![A-Za-z0-9])${spoken}(?![A-Za-z0-9])`, "i").test(question);
}

let lastQuestion = "";
let lastQuestionUpper = "";

/** The question upper-cased once per seeding pass rather than once per entity. */
function upperCased(question: string): string {
  if (question !== lastQuestion) {
    lastQuestion = question;
    lastQuestionUpper = question.toUpperCase();
  }
  return lastQuestionUpper;
}

/** Names and aliases too short or too generic to seed on. One or two characters match everything. */
const MIN_SEED_LENGTH = 3;

/**
 * The lexical seeder: the question's own words, matched against entity names and aliases.
 *
 * It works here because this repo's entity names are identifiers — `FR-003`, `P1.1`, milestone slugs
 * — and they appear literally in the questions people ask about them. That is exactly the property
 * that made an embedding seeder a later extension rather than a v1 requirement.
 */
export const lexicalSeeder: Seeder = {
  name: "lexical",
  seed(db, question, options) {
    const window = validityClause("entities", options.asOf);
    const names = db
      .prepare(`SELECT id, name FROM entities WHERE ${window.sql}`)
      .all(...window.params) as unknown as { id: string; name: string }[];
    const aliases = db
      .prepare(
        `SELECT a.alias AS alias, a.entity_id AS id FROM aliases a
         JOIN entities ON entities.id = a.entity_id WHERE ${window.sql}`,
      )
      .all(...window.params) as unknown as { alias: string; id: string }[];

    // One seed per entity, keeping the longest text that named it: "knowledge-graph" is a better
    // account of why a node seeded than "graph" would be.
    const best = new Map<string, string>();
    const consider = (id: string, text: string): void => {
      if (text.length < MIN_SEED_LENGTH || !namesIt(question, text)) return;
      const existing = best.get(id);
      if (existing === undefined || text.length > existing.length) best.set(id, text);
    };

    for (const row of names) consider(row.id, row.name);
    for (const row of aliases) consider(row.id, row.alias);

    return [...best.entries()]
      .map(([entityId, matched]) => ({ entityId, matched }))
      .sort((a, b) => compareByBytes(a.matched, b.matched) || compareByBytes(a.entityId, b.entityId));
  },
};

/**
 * The seeder, minus the topics a question named only in passing.
 *
 * Topic aliases are the words people use, and one-word ones are common words: "pipeline" in a
 * question about something unknown would otherwise answer with three projects' stack pages, and
 * "local" in a prompt that names shop with shop's stack page. So a topic seeds only when the question
 * says enough to mean it: it names the topic by a phrase of more than one word (its title or an
 * alias), or by two of its words or more, or by its own one-word name together with its project
 * ("which roles does shop have?"). A lone one-word alias seeds nothing, with or without the project.
 * When the question names a project, one-word matches count only for that project's topics, so
 * "which pipeline deploys blog?" does not answer with shop's page. A topic that does not pass
 * contributes nothing, not even its facts. A question that names no topic seeds exactly as before.
 * Both query-graph and the prompt hook seed through this gate.
 */
export function topicGate(base: Seeder): Seeder {
  return {
    name: base.name,
    seed(db, question, options) {
      const matches = base.seed(db, question, options);
      const named = namedEntities(db, matches);
      const topics = named.filter((entity) => entity.type === "topic");
      if (topics.length === 0) return matches;
      const projects = new Set(named.filter((entity) => entity.type === "project").map((entity) => entity.name));
      const dropped = new Set(
        topics
          .filter((topic) => !namedOnPurpose(db, question, topic, matches.find((match) => match.entityId === topic.id)?.matched ?? "", projects))
          .map((topic) => topic.id),
      );
      return matches.filter((match) => !dropped.has(match.entityId));
    },
  };
}

/** The seeder query-graph and the prompt hook use unless a caller passes its own. */
export const gatedLexicalSeeder: Seeder = topicGate(lexicalSeeder);

/** The topic and project entities among the matches. */
function namedEntities(db: DatabaseSync, matches: readonly SeedMatch[]): GraphEntity[] {
  if (matches.length === 0) return [];
  const placeholders = matches.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT * FROM entities WHERE type IN ('topic', 'project') AND id IN (${placeholders})`)
    .all(...matches.map((match) => match.entityId)) as unknown as Parameters<typeof toEntity>[0][];
  return rows.map((row) => toEntity(row));
}

const words = (text: string): string[] => text.toLowerCase().split(/[\s_-]+/).filter((word) => word !== "");

/** Whether the question named this topic specifically enough to answer with it. */
function namedOnPurpose(db: DatabaseSync, question: string, topic: GraphEntity, matched: string, projects: ReadonlySet<string>): boolean {
  if (words(matched).length > 1) return true;
  const slash = topic.name.indexOf("/");
  const project = slash < 0 ? "" : topic.name.slice(0, slash);
  const projectNamed = project !== "" && projects.has(project);
  if (projects.size > 0 && !projectNamed) return false;
  const aliases = db.prepare("SELECT alias FROM aliases WHERE entity_id = ?").all(topic.id) as unknown as { alias: string }[];
  const said = new Set(
    aliases
      .map((row) => row.alias)
      .filter((alias) => alias.length >= MIN_SEED_LENGTH && namesIt(question, alias))
      .map((alias) => words(alias).join(" ")),
  );
  if (said.size > 1) return true;
  const ownNames = [topic.name.slice(slash + 1), ...(topic.title === undefined ? [] : [topic.title])].map((name) => words(name).join(" "));
  return projectNamed && ownNames.some((name) => said.has(name));
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

/** A relation with its endpoints resolved, which is what an answer is made of. */
export interface GraphFact {
  readonly subject: GraphEntity;
  readonly predicate: RelationType;
  readonly object: GraphEntity;
  /** Repo-relative path this fact was read from. */
  readonly source: string;
  readonly validFrom: string;
  readonly validTo?: string;
  readonly closedBy?: string;
  /** Hops from the nearest seed. Zero means the fact touches a seed directly. */
  readonly distance: number;
  /** Whether the fact lies on a path connecting two distinct seeds. Set by the ranker. */
  readonly onSeedPath: boolean;
}

/** How far each reachable entity is from the nearest seed. */
export type Reach = Map<string, number>;

/**
 * Every entity within `hops` of a seed, with its distance.
 *
 * A recursive query rather than a loop in JavaScript that fetches a layer, collects ids, and fetches
 * again. The database can do this in one statement; the loop version moves every intermediate row
 * across the boundary to throw most of them away, and gets slower exactly as the graph gets more
 * interesting. Traversal is undirected because the questions are: "what implements FR-003" and "what
 * does this task implement" are the same edge read from either end.
 */
export function walk(
  db: DatabaseSync,
  seeds: readonly string[],
  options: { hops?: number; asOf?: string } = {},
): Reach {
  if (seeds.length === 0) return new Map();

  const hops = Math.max(0, options.hops ?? DEFAULT_HOPS);
  const seedPlaceholders = seeds.map(() => "?").join(", ");
  const seedWindow = validityClause("entities", options.asOf);
  const nextWindow = validityClause("next", options.asOf);
  const edgeWindow = validityClause("rel", options.asOf);

  const statement = db.prepare(
    `WITH RECURSIVE reachable(id, depth) AS (
       SELECT entities.id, 0 FROM entities
        WHERE entities.id IN (${seedPlaceholders}) AND ${seedWindow.sql}
       UNION
       SELECT next.id, reachable.depth + 1
         FROM reachable
         JOIN relations rel
           ON (rel.from_id = reachable.id OR rel.to_id = reachable.id) AND ${edgeWindow.sql}
         JOIN entities next
           ON next.id = CASE WHEN rel.from_id = reachable.id THEN rel.to_id ELSE rel.from_id END
        WHERE reachable.depth < ? AND ${nextWindow.sql}
     )
     SELECT id, MIN(depth) AS depth FROM reachable GROUP BY id`,
  );

  const rows = statement.all(
    ...seeds,
    ...seedWindow.params,
    ...edgeWindow.params,
    hops,
    ...nextWindow.params,
  ) as unknown as { id: string; depth: number }[];

  return new Map(rows.map((row) => [row.id, row.depth]));
}

/** Every edge with both endpoints inside the walked set, as facts. */
export function factsWithin(
  db: DatabaseSync,
  reach: Reach,
  options: { asOf?: string } = {},
): GraphFact[] {
  const ids = [...reach.keys()];
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => "?").join(", ");
  const window = validityClause("relations", options.asOf);
  const rows = db
    .prepare(
      `SELECT relations.*,
              f.id AS f_id, f.type AS f_type, f.name AS f_name, f.description AS f_description,
              f.source AS f_source, f.valid_from AS f_valid_from, f.valid_to AS f_valid_to,
              f.closed_by AS f_closed_by,
              t.id AS t_id, t.type AS t_type, t.name AS t_name, t.description AS t_description,
              t.source AS t_source, t.valid_from AS t_valid_from, t.valid_to AS t_valid_to,
              t.closed_by AS t_closed_by
         FROM relations
         JOIN entities f ON f.id = relations.from_id
         JOIN entities t ON t.id = relations.to_id
        WHERE relations.from_id IN (${placeholders})
          AND relations.to_id IN (${placeholders})
          AND ${window.sql}`,
    )
    .all(...ids, ...ids, ...window.params) as unknown as Record<string, string | null>[];

  return rows.map((row) => {
    const subject = toEntity({
      id: row.f_id as string,
      type: row.f_type as string,
      name: row.f_name as string,
      description: row.f_description as string | null,
      source: row.f_source as string,
      valid_from: row.f_valid_from as string,
      valid_to: row.f_valid_to as string | null,
      closed_by: row.f_closed_by as string | null,
    });
    const object = toEntity({
      id: row.t_id as string,
      type: row.t_type as string,
      name: row.t_name as string,
      description: row.t_description as string | null,
      source: row.t_source as string,
      valid_from: row.t_valid_from as string,
      valid_to: row.t_valid_to as string | null,
      closed_by: row.t_closed_by as string | null,
    });

    return {
      subject,
      predicate: row.predicate as RelationType,
      object,
      source: row.source as string,
      validFrom: row.valid_from as string,
      ...(row.valid_to === null ? {} : { validTo: row.valid_to as string, closedBy: row.closed_by ?? "" }),
      distance: Math.min(reach.get(subject.id) ?? 0, reach.get(object.id) ?? 0),
      onSeedPath: false,
    };
  });
}

// ---------------------------------------------------------------------------
// The query
// ---------------------------------------------------------------------------

/** A seed, described well enough for an answer to name it. */
export interface AnsweredSeed {
  readonly id: string;
  readonly type: EntityType;
  readonly name: string;
  readonly description?: string;
  readonly source: string;
  /** The name or alias in the question that matched. */
  readonly matched: string;
  /** Topics only: the page title the Topic line leads with. */
  readonly title?: string;
  /** Topics only: the page's oldest verified date, or `UNDATED`. */
  readonly validFrom?: string;
}

export interface RankedFacts {
  readonly question: string;
  /** False when the question named nothing. An honest no-match, never a guess. */
  readonly matched: boolean;
  readonly seeder: string;
  readonly asOf?: string;
  readonly hops: number;
  readonly seeds: readonly AnsweredSeed[];
  /**
   * The knowledge topics the question named, best first. Present only when there is one, so an
   * answer that named no topic is exactly the answer it was before topics existed.
   */
  readonly topics?: readonly AnsweredSeed[];
  readonly facts: readonly GraphFact[];
  /** How many facts the walk found before truncation. */
  readonly total: number;
  readonly truncated: boolean;
}

export interface QueryOptions {
  readonly hops?: number;
  readonly topK?: number;
  readonly asOf?: string;
  readonly seeder?: Seeder;
}

/** Look up the seeds' own records, so an answer can name what it started from. */
function describeSeeds(db: DatabaseSync, matches: readonly SeedMatch[]): AnsweredSeed[] {
  if (matches.length === 0) return [];
  const placeholders = matches.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT * FROM entities WHERE id IN (${placeholders})`)
    .all(...matches.map((match) => match.entityId)) as unknown as Parameters<typeof toEntity>[0][];

  const matched = new Map(matches.map((match) => [match.entityId, match.matched]));
  return rows
    .map((row) => toEntity(row))
    .map((entity) => ({
      id: entity.id,
      type: entity.type,
      name: entity.name,
      ...(entity.description ? { description: entity.description } : {}),
      source: entity.source,
      matched: matched.get(entity.id) ?? entity.name,
      ...(entity.type === "topic"
        ? { ...(entity.title ? { title: entity.title } : {}), validFrom: entity.validFrom }
        : {}),
    }))
    .sort((a, b) => compareByBytes(`${a.type}:${a.name}`, `${b.type}:${b.name}`));
}

/**
 * The topics among the seeds, best first: the one named by the longer text is the more specific
 * match ("roles and permissions" over "roles"), and the name breaks a tie. A question that names a
 * topic is asking what the knowledge base says about it, so its page answers ahead of every other
 * seed.
 */
function rankTopics(seeds: readonly AnsweredSeed[]): AnsweredSeed[] {
  return seeds
    .filter((seed) => seed.type === "topic")
    .sort((a, b) => b.matched.length - a.matched.length || compareByBytes(a.name, b.name));
}

/**
 * Answer a question against the index.
 *
 * A question that seeds nowhere returns `matched: false` with no facts. That is the whole of the
 * no-match contract: the retrieval layer says it found nothing rather than returning the nearest
 * thing it has, because a plausible wrong fact injected into a prompt is worse than silence.
 */
export function queryGraph(
  db: DatabaseSync,
  question: string,
  options: QueryOptions = {},
): RankedFacts {
  const seeder = options.seeder ?? gatedLexicalSeeder;
  const hops = options.hops ?? DEFAULT_HOPS;
  const topK = Math.max(0, options.topK ?? DEFAULT_TOP_K);

  const matches = seeder.seed(db, question, { ...(options.asOf ? { asOf: options.asOf } : {}) });

  const base = {
    question,
    seeder: seeder.name,
    ...(options.asOf ? { asOf: options.asOf } : {}),
    hops,
  };

  if (matches.length === 0) {
    return { ...base, matched: false, seeds: [], facts: [], total: 0, truncated: false };
  }

  const seedIds = matches.map((match) => match.entityId);
  const reach = walk(db, seedIds, { hops, ...(options.asOf ? { asOf: options.asOf } : {}) });
  const found = factsWithin(db, reach, { ...(options.asOf ? { asOf: options.asOf } : {}) });
  const ranked = rankFacts(found, matches, question);
  const seeds = describeSeeds(db, matches);
  const topics = rankTopics(seeds);

  return {
    ...base,
    matched: true,
    seeds: topics.length === 0 ? seeds : [...topics, ...seeds.filter((seed) => seed.type !== "topic")],
    ...(topics.length === 0 ? {} : { topics }),
    facts: ranked.slice(0, topK),
    total: ranked.length,
    truncated: ranked.length > topK,
  };
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/**
 * How many seeds take part in the pairwise path check.
 *
 * The check is quadratic in seeds, and a question that names something as generic as an FR id can
 * seed a hundred nodes across the corpus. The cap keeps a broad question fast; it costs nothing a
 * reader would notice, because an answer seeded that widely is about to be truncated to top-k
 * anyway. Seeds arrive in a stated order, so which ones take part is deterministic rather than
 * incidental — and the ranker hands them over in group-fair order, so the cap cannot be filled by
 * one ambiguous word's aliases alone.
 */
export const MAX_PATH_SEEDS = 24;

/** An edge's identity within an answer. */
function factKey(fact: GraphFact): string {
  return `${fact.subject.id}|${fact.predicate}|${fact.object.id}`;
}

/** Every fact as a link both ways, because the walk and the questions read edges from either end. */
function adjacencyOf(facts: readonly GraphFact[]): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  const connect = (from: string, to: string): void => {
    const existing = adjacency.get(from);
    if (existing) existing.push(to);
    else adjacency.set(from, [to]);
  };
  for (const fact of facts) {
    connect(fact.subject.id, fact.object.id);
    connect(fact.object.id, fact.subject.id);
  }
  return adjacency;
}

/**
 * Hop counts from a starting set to every node reachable through the collected facts.
 *
 * Several starts at once is one breadth-first pass, not one per start, and it answers a different
 * question: not "how far from this seed" but "how far from the nearest of these", which is what a
 * group of seeds the question named with one word is asking.
 */
function distancesFrom(
  adjacency: ReadonlyMap<string, readonly string[]>,
  starts: readonly string[],
): Map<string, number> {
  const distances = new Map<string, number>();
  const queue: string[] = [];
  for (const start of starts) {
    if (distances.has(start)) continue;
    distances.set(start, 0);
    queue.push(start);
  }
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    const depth = distances.get(node)!;
    for (const neighbour of adjacency.get(node) ?? []) {
      if (distances.has(neighbour)) continue;
      distances.set(neighbour, depth + 1);
      queue.push(neighbour);
    }
  }
  return distances;
}

/**
 * The facts that lie on a shortest path between two distinct seeds.
 *
 * An edge is on such a path when following it takes you from one seed to the other without detour:
 * the distance from seed A to one end, plus the edge, plus the distance from the other end to seed B,
 * equals the distance between the seeds. That is a set computation over precomputed distances, not a
 * path enumeration, so it stays cheap and gives the same answer every time.
 *
 * This is the crowding defence against a dense node. A project with forty milestones hanging off it
 * sits next to whichever seed names it and would otherwise fill an answer with facts that are near
 * one seed and about nothing the question asked. A fact earns its place by connecting the things the
 * question named, not by being adjacent to one of them.
 *
 * It answers the other crowding — one word naming a hundred entities, every pair of them a "distinct"
 * seed pair — with a yes for all of them, which is why the bridge below ranks above it.
 */
export function markSeedPaths(
  facts: readonly GraphFact[],
  seedIds: readonly string[],
): Set<string> {
  const marked = new Set<string>();
  const seeds = [...new Set(seedIds)].slice(0, MAX_PATH_SEEDS);
  if (seeds.length < 2) return marked;

  const adjacency = adjacencyOf(facts);
  const distances = new Map(seeds.map((seed) => [seed, distancesFrom(adjacency, [seed])] as const));

  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      const fromA = distances.get(seeds[i])!;
      const fromB = distances.get(seeds[j])!;
      const between = fromA.get(seeds[j]);
      // Two seeds with no path between them inside the collected subgraph contribute nothing. That
      // is a real answer: the question named two things this graph does not connect.
      if (between === undefined) continue;

      for (const fact of facts) {
        const subject = fact.subject.id;
        const object = fact.object.id;
        const forward = (fromA.get(subject) ?? Infinity) + 1 + (fromB.get(object) ?? Infinity);
        const backward = (fromA.get(object) ?? Infinity) + 1 + (fromB.get(subject) ?? Infinity);
        if (forward === between || backward === between) marked.add(factKey(fact));
      }
    }
  }

  return marked;
}

// ---------------------------------------------------------------------------
// Seed groups and bridges
// ---------------------------------------------------------------------------

/** The seeds one and the same piece of question text named, taken as the one thing it named. */
export interface SeedGroup {
  /** The text in the question that matched every seed in the group. */
  readonly matched: string;
  readonly entityIds: readonly string[];
}

/** What the ranker accepts: the seeder's matches, or bare ids from a caller that only has those. */
export type RankSeeds = readonly string[] | readonly SeedMatch[];

/**
 * Seeds, grouped by the text that named them.
 *
 * A question that says `FR-004` names one thing. The index answers with a hundred entities, because
 * a hundred specs each declare an FR-004 — and reading those as a hundred separate things the
 * question asked about is what let strangers' facts fill an answer: every one of them sits between
 * two "different" seeds, so every one of them earned path membership and then the alphabet decided.
 * Grouping by the matched text says what the question said: one word, one thing, however many rows
 * answered to it.
 *
 * Bare ids come from callers that never had matched text, and each is then its own group — the only
 * honest reading of an id, and exactly the behaviour those callers had before groups existed.
 *
 * Groups come out ordered by their matched text, so which ones take part below is deterministic
 * rather than incidental.
 */
export function groupSeeds(seeds: RankSeeds): SeedGroup[] {
  const byText = new Map<string, Set<string>>();
  for (const seed of seeds as readonly (string | SeedMatch)[]) {
    const matched = typeof seed === "string" ? seed : seed.matched;
    const entityId = typeof seed === "string" ? seed : seed.entityId;
    const existing = byText.get(matched);
    if (existing) existing.add(entityId);
    else byText.set(matched, new Set([entityId]));
  }

  return [...byText.entries()]
    .map(([matched, entityIds]) => ({ matched, entityIds: [...entityIds] }))
    .sort((a, b) => compareByBytes(a.matched, b.matched));
}

/**
 * How many groups take part in the bridge check.
 *
 * The check is quadratic in groups. A question's groups are its own distinct words, so the seeder's
 * output never comes near this bound — it is here for the caller that hands the ranker bare ids,
 * where a hundred aliases would otherwise mean five thousand pairs. Groups arrive sorted, so which
 * ones take part is deterministic.
 */
export const MAX_BRIDGE_GROUPS = 24;

/** A fact's tightest join between two different things the question named. */
export interface Bridge {
  /** Hops in the shortest group-to-group path that runs through this fact. */
  readonly length: number;
  /** How many distinct pairs of groups it joins at that length. */
  readonly pairs: number;
}

/**
 * A fact that joins no two groups. A sentinel rather than `Infinity`, which would subtract to `NaN`
 * in the comparator and quietly make the sort meaningless.
 */
const NO_BRIDGE: Bridge = { length: Number.MAX_SAFE_INTEGER, pairs: 0 };

/**
 * For each fact, the shortest path between two different seed groups that runs through it.
 *
 * Each group is measured as one node, which is what the question said: one breadth-first pass per
 * group gives every entity its distance to the nearest member. A fact `subject → object` then joins
 * groups A and B over `dist(A, subject) + 1 + dist(object, B)` hops, or as much again read the other
 * way round; the smaller of the two is how tightly that fact joins them, and the smallest across all
 * pairs is its bridge.
 *
 * Tightness rather than membership of a shortest path, and the difference is the whole fix. On a
 * real index nearly every fact lies on some shortest path between two ambiguous seeds: a stranger
 * spec's `declares` edge sits on the shortest path from the milestone-outcomes spec to that
 * stranger's own FR-004, three hops away through the project both hang off. Measured on the repo's
 * own index, that reading leaves the asked-about fact at rank 65 of 3,227. What separates the answer
 * from the flood is not whether a path exists but how far it detours: the task implementing the
 * named FR joins the two groups in two hops, and every stranger needs three or more.
 */
export function bridgeFacts(
  facts: readonly GraphFact[],
  groups: readonly SeedGroup[],
): Map<string, Bridge> {
  const bridges = new Map<string, Bridge>();
  const taking = groups.slice(0, MAX_BRIDGE_GROUPS);
  // One group is a question that named one thing, however many rows answered to it. Nothing to
  // bridge, so nothing is scored and the ordering below falls through to what it always was.
  if (taking.length < 2) return bridges;

  const adjacency = adjacencyOf(facts);
  const spread = taking.map((group) => distancesFrom(adjacency, group.entityIds));

  for (const fact of facts) {
    const subject = fact.subject.id;
    const object = fact.object.id;
    let length = NO_BRIDGE.length;
    let pairs = 0;

    for (let i = 0; i < spread.length; i++) {
      for (let j = i + 1; j < spread.length; j++) {
        const fromA = spread[i];
        const fromB = spread[j];
        const forward = (fromA.get(subject) ?? Infinity) + 1 + (fromB.get(object) ?? Infinity);
        const backward = (fromA.get(object) ?? Infinity) + 1 + (fromB.get(subject) ?? Infinity);
        const shortest = Math.min(forward, backward);
        // Two groups this fact cannot join inside the walked subgraph contribute nothing, which is
        // a real answer: the question named two things this graph does not connect here.
        if (!Number.isFinite(shortest)) continue;
        if (shortest < length) {
          length = shortest;
          pairs = 1;
        } else if (shortest === length) {
          pairs++;
        }
      }
    }

    if (pairs > 0) bridges.set(factKey(fact), { length, pairs });
  }

  return bridges;
}

/**
 * The order the path stage's seed cap fills in: round-robin across the question's groups.
 *
 * The flat cap took the first cap-many of the seed list as it arrived, and on the red row's
 * question the hundred aliases of one ambiguous word filled every place: the path-membership key
 * was computed entirely inside the flood, the entities the question actually named never took
 * part — which is also why the demoted flood kept the `[path]` marker the true answers lacked.
 * Drawing one seed from each group in turn keeps the cap and its cost while guaranteeing every
 * thing the question named a share of it.
 *
 * Bare ids are already one to a group in arrival order, so those callers keep exactly the
 * selection they had; a question whose seeds fit under the cap selects the same set in any order.
 */
function pathSeedOrder(seeds: RankSeeds): readonly string[] {
  const list = seeds as readonly (string | SeedMatch)[];
  if (list.every((seed) => typeof seed === "string")) return list as readonly string[];

  const groups = groupSeeds(seeds);
  const ordered: string[] = [];
  const seen = new Set<string>();
  const deepest = groups.reduce((depth, group) => Math.max(depth, group.entityIds.length), 0);
  for (let round = 0; round < deepest; round++) {
    for (const group of groups) {
      const id = group.entityIds[round];
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

/**
 * The predicates the question itself named, out of those the collected facts carry.
 *
 * The alphabetical predicate tie-break below is deliberately meaningless — but a question that says
 * "which tasks implement FR-004" has stated a meaning, and on the real index the alphabetical
 * accident that `contains` sorts before `implements` was the only thing deciding whether the
 * asked-for fact survived the top-k boundary. Matching is conservative and self-limiting: only
 * predicates the answer's facts already carry are candidates, a predicate is named when it appears
 * in the question as a whole word — bare singular stem tolerated, so "implement" names
 * `implements` — and a question naming none leaves the ordering untouched. No vocabulary lives
 * here; the facts bring their own.
 */
function questionNamedPredicates(facts: readonly GraphFact[], question: string): Set<string> {
  const words = new Set(question.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? []);
  const named = new Set<string>();
  for (const fact of facts) {
    if (named.has(fact.predicate)) continue;
    const predicate = fact.predicate.toLowerCase();
    const stem = predicate.endsWith("s") ? predicate.slice(0, -1) : predicate;
    if (words.has(predicate) || words.has(stem)) named.add(fact.predicate);
  }
  return named;
}

/**
 * Rank, then truncate — never the other way round.
 *
 * The bridge comes first: a fact that tightly joins two different things the question named beats
 * one that joins a thing to itself, however many aliases answered to the same word. Path membership
 * and proximity sit underneath it, unchanged, and a question that named one thing has no bridges at
 * all — every fact scores the same nothing, the first two keys drop out, and such a question ranks
 * exactly as it did before groups existed.
 *
 * Beneath proximity, a predicate the question itself named wins an otherwise-dead tie. The
 * remaining tie-breaks are stated rather than incidental: predicate, then the subject's label, then
 * the object's. They carry no meaning beyond being total and stable — which is the point, since
 * "same question, same graph, same output" is part of the contract and an unstable sort would break
 * the hook's byte-stability for no visible reason.
 *
 * Handed the seeder's matches it can group; handed bare ids it treats each as its own group, so
 * every existing caller keeps the ranking it had. The question is optional the same way: a caller
 * without one — or a question naming no predicate — ranks exactly as before the preference existed.
 */
export function rankFacts(
  facts: readonly GraphFact[],
  seeds: RankSeeds,
  question = "",
): GraphFact[] {
  const onPath = markSeedPaths(facts, pathSeedOrder(seeds));
  const bridges = bridgeFacts(facts, groupSeeds(seeds));
  const bridgeOf = (fact: GraphFact): Bridge => bridges.get(factKey(fact)) ?? NO_BRIDGE;
  const named = question === "" ? new Set<string>() : questionNamedPredicates(facts, question);

  return facts
    .map((fact) => ({ ...fact, onSeedPath: onPath.has(factKey(fact)) }))
    .sort(
      (a, b) =>
        bridgeOf(a).length - bridgeOf(b).length ||
        bridgeOf(b).pairs - bridgeOf(a).pairs ||
        Number(b.onSeedPath) - Number(a.onSeedPath) ||
        a.distance - b.distance ||
        Number(named.has(b.predicate)) - Number(named.has(a.predicate)) ||
        compareByBytes(a.predicate, b.predicate) ||
        compareByBytes(entityLabel(a.subject), entityLabel(b.subject)) ||
        compareByBytes(entityLabel(a.object), entityLabel(b.object)),
    );
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** The validity of a fact, in the fewest words that stay honest. */
function windowOf(fact: GraphFact): string {
  if (fact.validTo !== undefined) {
    const opened = fact.validFrom === UNDATED ? "until" : `${fact.validFrom} to`;
    const cause = fact.closedBy && fact.closedBy.length > 0 ? `, ${fact.closedBy}` : "";
    return `, ${opened} ${fact.validTo}${cause}`;
  }
  return fact.validFrom === UNDATED ? "" : `, from ${fact.validFrom}`;
}

/**
 * How many seeds an answer names before it starts counting instead.
 *
 * Three costs about 210 to 290 bytes at the sizes measured on the real index. A question that named
 * more than three distinct entities named something ambiguous — `FR-003` matches one per spec — and
 * listing all of them tells a reader nothing the count does not.
 *
 * It lives with the renderer rather than with either caller because both pay for the seeds line. The
 * hook bounded it first, from measurement: the stress case rendered at 8,434 bytes of which 6,590
 * were seeds. The command renders the same answer for an operator whose tokens buy the same nothing,
 * and the agent obligation to run `query-graph` over Bash is what made the command the expensive
 * path. Bounding here is what stops the two outputs drifting apart again.
 */
export const SEEDS_SHOWN = 3;

export interface RenderOptions {
  /**
   * How many seeds to name before counting the rest. Defaults to the bound, so a new reader of this
   * renderer gets the bounded form without knowing to ask for it — an unbounded seeds line has to be
   * requested with `Infinity`, which is what the bound is measured against.
   */
  readonly seedsShown?: number;
}

/**
 * The seeds line: a handful named, the remainder counted, the withholding stated.
 *
 * Stating it matters as much as bounding it. A seeds line that silently dropped seeds would read as
 * the complete account of how the answer was found, and be a shorter and less true one. Trimming is
 * display only — the walk and the ranking saw every seed the question named, so the facts below are
 * exactly the ones a full render would have led with.
 */
function seedsLine(seeds: RankedFacts["seeds"], shown: number): string {
  const named = seeds.slice(0, shown);
  const withheld = seeds.length - named.length;
  const line = `Seeds: ${named
    .map((seed) => `${seed.type} ${seed.name} (matched "${seed.matched}")`)
    .join(", ")}`;
  return withheld > 0 ? `${line}, and ${withheld} more matched` : line;
}

/** How many Topic lines an answer leads with. A third matched topic is still a seed, just not a line. */
export const TOPIC_LINES_SHOWN = 2;

/**
 * How many characters of a topic's answer its line carries. A one-line answer is a sentence; one
 * that runs to paragraphs would spend the hook's whole budget on a single line, so the rest is cut
 * and marked rather than allowed to crowd out the facts.
 */
export const TOPIC_ANSWER_SHOWN = 280;

/**
 * A matched topic as one line: the page's title and one-line answer, then where the page is and
 * how fresh it is, so the reader can open it or ask the steward knowing what it rests on.
 */
export function topicLine(topic: AnsweredSeed): string {
  const title = topic.title ?? topic.name;
  const verified = topic.validFrom === undefined || topic.validFrom === UNDATED ? "unverified" : `verified ${topic.validFrom}`;
  const answer = topic.description ? `: ${shortened(topic.description, TOPIC_ANSWER_SHOWN)}` : "";
  return `${title}${answer} (${topic.source}, ${verified})${answer === "" ? "" : movedUnasked(topic)}`;
}

/** The answer of a shared page is given here without looking at its code, so the line says who does. */
function movedUnasked({ name, source }: AnsweredSeed): string {
  if (!source.startsWith("codebases/") || !source.includes("/docs/project/knowledge/")) return "";
  return `; whether its code has moved on is not looked at here; node mcp-server/dist/cli.js knowledge-drift '{"project":"${name.slice(0, name.indexOf("/"))}"}' tells it`;
}

/** The text cut to `limit` characters plus an ellipsis, counted by code point so nothing is split. */
function shortened(text: string, limit: number): string {
  const characters = Array.from(text);
  return characters.length <= limit ? text : `${characters.slice(0, limit).join("").trimEnd()}…`;
}

/**
 * An answer as text.
 *
 * One renderer for both readers. The operator runs the command and reads it; the hook injects it and
 * the model reads it. Two renderers would drift, and the hook's half has a hard requirement the
 * command's half does not care about: identical questions must produce identical bytes, or the
 * prompt-cache prefix churns on formatting noise. Sharing the function is what makes that property
 * hold for free.
 *
 * Facts lead with `[path]` when they connect two things the question named. That is the one piece of
 * ranking a reader benefits from seeing, because it says why the fact is near the top.
 */
export function renderFacts(answer: RankedFacts, options: RenderOptions = {}): string {
  if (!answer.matched) {
    return `Knowledge graph: no facts for "${answer.question}"`;
  }

  // A matched topic's page is the answer the question asked for, so its line comes before anything
  // about how the graph found it.
  const topics = (answer.topics ?? []).slice(0, TOPIC_LINES_SHOWN).map(topicLine);
  const lines: string[] = topics.length === 0 ? [] : [...topics, ""];
  lines.push(`Knowledge graph: ${answer.facts.length} of ${answer.total} facts for "${answer.question}"`);
  if (answer.asOf) lines.push(`As of ${answer.asOf}`);

  lines.push(seedsLine(answer.seeds, options.seedsShown ?? SEEDS_SHOWN));

  if (answer.facts.length === 0) {
    // Facts withheld behind a Topic line are counted by whoever withheld them, not reported as absent.
    if (topics.length === 0 || answer.total === 0) lines.push("", "No facts connect to what the question named.");
    return lines.join("\n");
  }

  lines.push("");
  for (const fact of answer.facts) {
    const marker = fact.onSeedPath ? "[path] " : "";
    lines.push(
      `- ${marker}${fact.subject.type} ${fact.subject.name} ${fact.predicate} ` +
        `${fact.object.type} ${fact.object.name} (${fact.source}${windowOf(fact)})`,
    );
  }

  return lines.join("\n");
}
