/**
 * The knowledge graph's vocabulary: what a node can be, what an edge can mean, and how a node's
 * identity is computed rather than assigned.
 *
 * The repo has stored this graph for months without being able to query it — `implements:`,
 * `blockedBy:`, `specRef`, `[[wikilinks]]`, ledger outcomes are all typed edges that `validate`
 * rebuilds in memory on every run and throws away. This module names those types once so the
 * deriver, the store, the walker and the hook all agree on them; it is imported by everything and
 * imports nothing but a hash function, because a vocabulary that depends on the filesystem cannot be
 * reasoned about in a test.
 *
 * Identity is computed — `uuid5(type + ":" + normalise(name))` — so the same entity named in two
 * files is one node with no matching service anywhere. That is the whole reason FR-003 written in a
 * plan and FR-003 declared in its spec join up: they hash to the same id because they normalise to
 * the same string, not because anything reconciled them afterwards.
 */

import { createHash } from "node:crypto";

/**
 * The closed entity set. Closed on purpose: an open set would let a new source invent a node type
 * the walker and the ranker have never seen, and the first symptom would be facts silently missing
 * from an answer rather than an error anyone could act on.
 */
export const ENTITY_TYPES = [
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
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

/**
 * The closed relation set, each predicate named after the field it is derived from rather than after
 * an abstraction over it — `implements` is the plan's `implements:` list, `specRef` is the plan's
 * `## Spec` pointer, `wikilink` is `[[name]]`. When a reader asks where an edge came from, the
 * predicate already half answers.
 *
 * `contains` is the one generic member: a project contains its plans, milestones and decisions, and a
 * plan contains its tasks. It carries structural containment that the sources express by layout
 * rather than by a field, and collapsing those into one predicate keeps the set closed.
 *
 * `describes` and `cites` come from knowledge pages: a topic describes each source path its
 * frontmatter lists, and cites each spec or decision its Why section links to. A topic connects to
 * each project its page names that is there and may be told.
 */
export const RELATION_TYPES = [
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
] as const;

export type RelationType = (typeof RELATION_TYPES)[number];

/**
 * The placeholder for a date the sources genuinely never recorded. Spelled exactly as the ledger's
 * own `UNKNOWN_DATE` spells it, so a fact derived from an undated ledger entry reads the same in the
 * graph as it does in `history.yaml` and no consumer has to translate between two vocabularies for
 * the same absence. Fabricating today's date instead would read as fact.
 */
export const UNDATED = "unknown";

/**
 * A node. `source` is the repo-relative path the fact was read from, which is what lets an answer
 * cite where it came from; `from`/`to` on a relation name entity ids, so the two never collide.
 *
 * Validity is carried on the record itself rather than in a side table because every fact has one:
 * an open interval is the common case, not a special case. `validTo` and `closedBy` travel together
 * — a fact that stopped being true without a recorded cause is a worse record than an open one.
 */
export interface GraphEntity {
  readonly id: string;
  readonly type: EntityType;
  /** The name as the sources write it, preserved verbatim. Normalisation happens for identity only. */
  readonly name: string;
  readonly description?: string;
  /** A topic's page title, which its Topic line leads with. No other type carries one. */
  readonly title?: string;
  /**
   * The workspace that holds a project, on project entities only and only in workspace mode. Absent
   * in legacy mode, where there is one implicit workspace and nothing to tell apart.
   */
  readonly workspace?: string;
  readonly source: string;
  /** Date the fact became true, or `UNDATED` when the sources never said. */
  readonly validFrom: string;
  /** Date the fact stopped being true. Absent means still live. */
  readonly validTo?: string;
  /** Why it closed — a revert reason, a supersession reason. Present exactly when `validTo` is. */
  readonly closedBy?: string;
}

/** An edge. Same validity fields as an entity, for the same reason: edges go stale too. */
export interface GraphRelation {
  /** Entity id the edge starts at. */
  readonly from: string;
  /** Entity id the edge ends at. */
  readonly to: string;
  readonly predicate: RelationType;
  /** Repo-relative path the edge was read from. */
  readonly source: string;
  readonly validFrom: string;
  readonly validTo?: string;
  readonly closedBy?: string;
}

/**
 * A name variant that should seed the entity it points at. The alias table is where the graph
 * absorbs the fact that the operator writes `FR-003`, `fr-003` and sometimes the FR's title — and,
 * later, the table an embedding seeder sits beside rather than replaces.
 */
export interface GraphAlias {
  /** The variant as written. */
  readonly alias: string;
  /** Entity id it resolves to. */
  readonly entityId: string;
  readonly source: string;
}

/** A whole graph, as derived and as stored. The store round-trips exactly this. */
export interface KnowledgeGraph {
  readonly entities: readonly GraphEntity[];
  readonly relations: readonly GraphRelation[];
  readonly aliases: readonly GraphAlias[];
}

/**
 * Fixed namespace for the graph's uuid5 identities. Arbitrary but permanent: changing it re-ids
 * every node in the graph. That is survivable only because the index is a regenerable projection —
 * it would be a rebuild, never a migration — but there is no reason to ever change it.
 */
const GRAPH_NAMESPACE = "9f2a1c5e-6d3b-4f8a-b1c7-2e0d5a7f4b93";

/**
 * Canonical form of an entity name, for identity only.
 *
 * The variants are the ones the repo actually contains, not hypothetical ones: FR ids appear as
 * `FR-003` and `fr-003`; memory files are addressed by kebab frontmatter names (`feedback-copy-no-llm-tells`)
 * and by snake filenames (`feedback_copy_no_llm_tells`) for the same fact; spec references appear
 * bare, with a `.md` suffix, and with a `specs/` prefix the callers strip before they get here.
 * Folding underscore and whitespace onto the hyphen and dropping the extension is what makes those
 * one node instead of two or three.
 *
 * Dots survive because task ids are `P1.1` and losing the dot would collide `P1.1` with `P11`. So do
 * `/` and `#`, which are the deriver's qualification separators: FR ids and task ids are only unique
 * inside their spec and their plan, so they are named `project/spec#FR-003` and `project/plan#P1.1`.
 * Folding those separators into hyphens would make `a/b-c` and `a-b/c` one node.
 */
export function normalizeEntityName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.md$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9.#/-]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** RFC 4122 v5: SHA-1 over the namespace bytes and the name, with version and variant stamped in. */
function uuid5(namespace: string, name: string): string {
  const namespaceBytes = Buffer.from(namespace.replace(/-/g, ""), "hex");
  const digest = createHash("sha1").update(namespaceBytes).update(Buffer.from(name, "utf8")).digest();

  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;

  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The id of an entity of this type with this name. Type participates in the hash, so a spec and a
 * plan that share a milestone's name stay two nodes — which they are, and conflating them would make
 * a plan's tasks look like they hang off the spec.
 */
export function entityId(type: EntityType, name: string): string {
  return uuid5(GRAPH_NAMESPACE, `${type}:${identityName(type, name)}`);
}

/**
 * The name an identity is hashed from. A code path is the exception to normalisation: its
 * `repository:path` is already canonical (the page parser normalised it), and file systems and
 * repositories are case-sensitive, so `src/Auth.ts` and `src/auth.ts`, or `a/b:c` and `a:b/c`, are
 * different files. Only a trailing slash is dropped, so a directory listed with and without one is
 * one node.
 */
function identityName(type: EntityType, name: string): string {
  return type === "codepath" ? name.replace(/\/+$/, "") : normalizeEntityName(name);
}

/** Fields an entity carries beyond its computed identity. */
export type EntityInput = Omit<GraphEntity, "id" | "validFrom"> & { validFrom?: string };

/** Build an entity, computing its id and defaulting an unstated start to `UNDATED`. */
export function makeEntity(input: EntityInput): GraphEntity {
  return {
    id: entityId(input.type, input.name),
    type: input.type,
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.workspace ? { workspace: input.workspace } : {}),
    source: input.source,
    validFrom: input.validFrom ?? UNDATED,
    ...(input.validTo ? { validTo: input.validTo, closedBy: input.closedBy ?? "" } : {}),
  };
}

/** Fields a relation carries beyond its endpoints. */
export type RelationInput = Omit<GraphRelation, "validFrom"> & { validFrom?: string };

/** Build a relation, defaulting an unstated start to `UNDATED`. */
export function makeRelation(input: RelationInput): GraphRelation {
  return {
    from: input.from,
    to: input.to,
    predicate: input.predicate,
    source: input.source,
    validFrom: input.validFrom ?? UNDATED,
    ...(input.validTo ? { validTo: input.validTo, closedBy: input.closedBy ?? "" } : {}),
  };
}

/**
 * Stable key for an edge, used to deduplicate: two source files can state the same relation, and the
 * graph should hold it once. The source path is deliberately not part of the key — an edge stated
 * twice is one edge, and keeping the first mention keeps the answer's citation deterministic.
 */
export function relationKey(relation: GraphRelation): string {
  return `${relation.from}|${relation.predicate}|${relation.to}`;
}

/** Whether a string names one of the entity types. Used where raw input reaches the model. */
export function isEntityType(value: string): value is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(value);
}

/** Whether a string names one of the relation predicates. */
export function isRelationType(value: string): value is RelationType {
  return (RELATION_TYPES as readonly string[]).includes(value);
}

/** Byte-order comparison, so sorting never depends on the machine's locale. */
export function compareByBytes(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** How an entity is named when something is sorted by what its endpoints are called. */
export function entityLabel(entity: GraphEntity): string {
  return `${entity.type}:${entity.name}`;
}

/**
 * The graph's canonical order.
 *
 * One definition, shared by the deriver and the store, because they are compared against each other:
 * a round-trip is only lossless if the order survives it, and two sort implementations — one in
 * JavaScript, one in SQL with its own collation — would eventually disagree on a name neither author
 * thought about. Edges and aliases sort by what their endpoints are called rather than by opaque ids,
 * so the index reads in the order a person would list it.
 */
export function sortGraph(graph: KnowledgeGraph): KnowledgeGraph {
  const entities = [...graph.entities].sort((a, b) =>
    a.type === b.type ? compareByBytes(a.name, b.name) : compareByBytes(a.type, b.type),
  );

  const label = new Map(entities.map((entity) => [entity.id, entityLabel(entity)]));
  const key = (id: string): string => label.get(id) ?? id;

  const relations = [...graph.relations].sort(
    (a, b) =>
      compareByBytes(a.predicate, b.predicate) ||
      compareByBytes(key(a.from), key(b.from)) ||
      compareByBytes(key(a.to), key(b.to)),
  );

  const aliases = [...graph.aliases].sort(
    (a, b) =>
      compareByBytes(a.alias.toLowerCase(), b.alias.toLowerCase()) ||
      compareByBytes(key(a.entityId), key(b.entityId)),
  );

  return { entities, relations, aliases };
}
