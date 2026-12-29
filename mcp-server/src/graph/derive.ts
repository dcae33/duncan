/**
 * Projecting the repo's source files into typed triples.
 *
 * Nothing here reads a file. The caller supplies path, kind and content — the same shape
 * `scanTokenAdherence` and the snapshot builder use — so the projection is testable against fixture
 * strings and produces byte-identical output for byte-identical input, which is the whole of FR-001's
 * acceptance.
 *
 * The parsing is borrowed, not rewritten. `parsePlanTasks` is what `claim-task` trusts to find a
 * task, `extractFrIds` is what `create-plan` stamps a spec snapshot with, `parseSpecRef` is what
 * `validate` resolves `implements:` through. A second parser for the same syntax would drift from
 * those, and the first symptom would be a graph that disagrees with the commands about what the
 * files say.
 *
 * Names are qualified because ids are not globally unique in this repo: every spec declares an
 * FR-001 and every plan has a P1.1, and `validate` says so explicitly. So an FR is
 * `project/spec#FR-003` and a task is `project/plan#P1.1`, which is also what makes a plan's
 * `implements: [FR-003]` resolve to the node its spec declares — the plan's `## Spec` pointer
 * supplies the missing half of the name.
 *
 * Anything that cannot be resolved that way is skipped and counted. A plan with no spec reference
 * has real tasks and unresolvable `implements` ids; the tasks are derived and the edges are recorded
 * as skipped with the reason. Guessing which spec was meant would put a fabricated edge in an index
 * whose whole value is that its facts are traceable to a file.
 */

import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { mayBeTold } from "../knowledge/connections.js";
import { KNOWLEDGE_RULES, oldestVerified, parseIndex, parsePage } from "../knowledge/page.js";
import type { Boundary } from "../workspaces/instance.js";
import { parsePlanTasks } from "../tools/get-next-tasks.js";
import { milestoneNameFromPlan, planDateFromFilename } from "../utils/history.js";
import { extractFrIds, parseSpecRef } from "../validation/invariants.js";
import {
  type GraphAlias,
  type GraphEntity,
  type GraphRelation,
  type KnowledgeGraph,
  type EntityType,
  type RelationType,
  UNDATED,
  compareByBytes,
  entityId,
  makeEntity,
  makeRelation,
  normalizeEntityName,
  relationKey,
  sortGraph,
} from "./model.js";

/**
 * What a source file is, as the caller classifies it from its location. The deriver does not sniff
 * content: a file's role in this repo is decided by where it sits, and a classifier that guessed
 * would be a second, weaker copy of the directory conventions.
 */
export type SourceKind =
  | "project"
  | "spec"
  | "plan"
  | "milestone"
  | "ledger"
  | "memory"
  | "decision"
  /** One of the operator's own decisions in a workspace's decisions folder, which belongs to no project. Workspace mode only. */
  | "personal-decision"
  | "conventions"
  | "knowledge-index"
  | "knowledge-page";

export interface GraphSource {
  /** Repo-relative path. Cited on every fact derived from this file. */
  readonly path: string;
  readonly kind: SourceKind;
  readonly content: string;
  /** Owning project, for the project-scoped kinds. Absent on repo-global sources. */
  readonly project?: string;
  /**
   * The workspace that holds the owning project, or the workspace a memory or personal decision
   * belongs to. Workspace mode only.
   */
  readonly workspace?: string;
  /** How far that workspace's data may travel. Workspace mode only. */
  readonly boundary?: Boundary;
}

/** A source, or a fact inside one, that could not be derived — with why. Never silently dropped. */
export interface SkippedSource {
  readonly path: string;
  readonly reason: string;
}

export interface DeriveResult extends KnowledgeGraph {
  readonly skipped: readonly SkippedSource[];
}

/** The filename without its directory or its extension. */
function stem(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(md|ya?ml)$/, "");
}

/** `project/name` — the qualified name of a project-scoped artifact. */
function qualify(project: string, name: string): string {
  return `${project}/${name}`;
}

/** `owner#id` — the qualified name of something only unique inside its owner (an FR, a task). */
function member(owner: string, id: string): string {
  return `${owner}#${id}`;
}

/** The first `# Heading` of a markdown file, which is the artifact's own title. */
function title(content: string): string | undefined {
  const match = content.match(/^#\s+(.+?)\s*$/m);
  return match ? match[1] : undefined;
}

/**
 * The accumulating graph.
 *
 * Entities are upserted rather than inserted because the same node is legitimately named by several
 * files before it is defined by one: a plan references FR-003 and the spec declares it, a ledger
 * entry names a milestone whose state file also exists. First mention wins for the citation, and
 * later mentions only fill in fields the first left blank — so a node's `source` stays stable while
 * its description arrives from whichever file actually carries one.
 */
class GraphBuilder {
  private readonly entities = new Map<string, GraphEntity>();
  private readonly relations = new Map<string, GraphRelation>();
  private readonly aliases = new Map<string, GraphAlias>();
  readonly skipped: SkippedSource[] = [];
  /** Each topic's one-line answer from its project's INDEX.md, keyed by the topic's qualified name. */
  readonly topicAnswers = new Map<string, string>();
  /** Each project's workspace by normalised project name, set once from the sources before any node is built. */
  private readonly projectWorkspaces = new Map<string, string>();

  /** The projects there are sources of, by the name their folder has, each with its workspace's boundary. */
  readonly projects = new Map<string, Boundary | undefined>();

  /** Record which workspace holds a project, so every mention of its node carries the same one. */
  assignWorkspace(project: string, workspace: string): void {
    this.projectWorkspaces.set(normalizeEntityName(project), workspace);
  }

  entity(input: {
    type: EntityType;
    name: string;
    source: string;
    description?: string;
    title?: string;
    workspace?: string;
    validFrom?: string;
    validTo?: string;
    closedBy?: string;
  }): string {
    const workspace = input.workspace ?? (input.type === "project" ? this.projectWorkspaces.get(normalizeEntityName(input.name)) : undefined);
    const built = makeEntity({ ...input, ...(workspace === undefined ? {} : { workspace }) });
    const existing = this.entities.get(built.id);
    if (!existing) {
      this.entities.set(built.id, built);
      return built.id;
    }
    this.entities.set(built.id, {
      ...existing,
      ...(existing.description === undefined && built.description !== undefined
        ? { description: built.description }
        : {}),
      ...(existing.title === undefined && built.title !== undefined ? { title: built.title } : {}),
      ...(existing.workspace === undefined && built.workspace !== undefined ? { workspace: built.workspace } : {}),
      ...(existing.validFrom === UNDATED && built.validFrom !== UNDATED
        ? { validFrom: built.validFrom }
        : {}),
      ...(existing.validTo === undefined && built.validTo !== undefined
        ? { validTo: built.validTo, closedBy: built.closedBy }
        : {}),
    });
    return built.id;
  }

  relation(input: {
    from: string;
    to: string;
    predicate: RelationType;
    source: string;
    validFrom?: string;
    validTo?: string;
    closedBy?: string;
  }): void {
    const built = makeRelation(input);
    const key = relationKey(built);
    const existing = this.relations.get(key);
    if (!existing) {
      this.relations.set(key, built);
      return;
    }
    // A closing recorded by a later source closes an edge an earlier one left open. Nothing is
    // deleted and nothing already closed is reopened.
    if (existing.validTo === undefined && built.validTo !== undefined) {
      this.relations.set(key, { ...existing, validTo: built.validTo, closedBy: built.closedBy });
    }
  }

  alias(alias: string, entityId: string, source: string): void {
    const trimmed = alias.trim();
    if (trimmed.length === 0) return;
    const key = `${trimmed.toLowerCase()}|${entityId}`;
    if (!this.aliases.has(key)) this.aliases.set(key, { alias: trimmed, entityId, source });
  }

  /** Whether a node already exists — how the referential pass tells a real reference from prose. */
  has(id: string): boolean {
    return this.entities.has(id);
  }

  /** The workspace a node was recorded with, or undefined when it has none (or there is no such node). */
  workspaceOf(id: string): string | undefined {
    return this.entities.get(id)?.workspace;
  }

  /** The file a node is cited to, or undefined when there is no such node. */
  sourceOf(id: string): string | undefined {
    return this.entities.get(id)?.source;
  }

  skip(path: string, reason: string): void {
    this.skipped.push({ path, reason });
  }

  /**
   * The finished graph, sorted.
   *
   * Sorting is not cosmetic: the index is fingerprinted and compared against itself, and rows whose
   * order follows whatever order the filesystem enumerated in would report drift on a tree where
   * nothing changed.
   */
  build(): DeriveResult {
    const sorted = sortGraph({
      entities: [...this.entities.values()],
      relations: [...this.relations.values()],
      aliases: [...this.aliases.values()],
    });
    const skipped = [...this.skipped].sort(
      (a, b) => compareByBytes(a.path, b.path) || compareByBytes(a.reason, b.reason),
    );
    return { ...sorted, skipped };
  }
}

/**
 * Project every supplied source into the graph.
 *
 * Sources are processed in the order given and the output is sorted, so a caller that enumerates the
 * tree in a stable order gets a stable index. A source whose kind the deriver does not know, or
 * whose content will not parse, is skipped with a reason and never aborts the pass — one malformed
 * file in a 646-file corpus must not cost the other 645.
 */
export function deriveGraph(sources: readonly GraphSource[]): DeriveResult {
  const graph = new GraphBuilder();
  for (const source of sources) {
    if (source.project && source.workspace) graph.assignWorkspace(source.project.trim(), source.workspace);
    if (source.project) graph.projects.set(source.project.trim(), source.boundary);
  }

  // Definitions before references, and specs before the plans that point at them. A node is cited to
  // the file that defines it rather than to whichever file happened to mention it first, which would
  // otherwise depend on the order the caller enumerated the tree in.
  for (const kind of DEFINE_ORDER) {
    for (const source of sources) {
      if (source.kind !== kind) continue;
      guard(graph, source, () => define(graph, source));
    }
  }

  for (const source of sources) {
    guard(graph, source, () => link(graph, source));
  }

  return graph.build();
}

/**
 * The order sources are defined in. A kind absent from this list is one the deriver does not know,
 * and is skipped by name in the referencing pass rather than silently ignored.
 */
const DEFINE_ORDER: readonly SourceKind[] = [
  "project",
  "spec",
  "plan",
  "milestone",
  "ledger",
  "memory",
  "conventions",
  "decision",
  "personal-decision",
  "knowledge-index",
  "knowledge-page",
];

/** Run one source's derivation, turning a thrown parser into a counted skip. */
function guard(graph: GraphBuilder, source: GraphSource, derive: () => void): void {
  try {
    derive();
  } catch (error) {
    graph.skip(source.path, `derivation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** First pass: the facts a source states about itself. */
function define(graph: GraphBuilder, source: GraphSource): void {
  switch (source.kind) {
    case "project":
      return deriveProject(graph, source);
    case "spec":
      return deriveSpec(graph, source);
    case "plan":
      return derivePlan(graph, source);
    case "milestone":
      return deriveMilestone(graph, source);
    case "ledger":
      return deriveLedger(graph, source);
    case "memory":
      return deriveMemory(graph, source);
    case "conventions":
      return deriveConventions(graph, source);
    case "decision":
      return deriveDecision(graph, source);
    case "personal-decision":
      return derivePersonalDecision(graph, source);
    case "knowledge-index":
      return deriveKnowledgeIndex(graph, source);
    case "knowledge-page":
      return deriveKnowledgePage(graph, source);
  }
}

/**
 * Second pass: the facts a source states about other sources.
 *
 * Split from the first because a reference can only be told from prose once the referent exists. A
 * decision naming a milestone in backticks is an edge; the same word in a sentence about something
 * else is not, and the graph has no way to know which until it knows what milestones there are.
 */
function link(graph: GraphBuilder, source: GraphSource): void {
  switch (source.kind) {
    case "memory":
      return linkMemory(graph, source);
    case "decision":
      return linkDecision(graph, source);
    case "knowledge-page":
      return linkKnowledgePage(graph, source);
    case "project":
    case "spec":
    case "plan":
    case "milestone":
    case "ledger":
    case "personal-decision":
    case "conventions":
    case "knowledge-index":
      return;
    default:
      graph.skip(source.path, `unknown source kind "${source.kind}"`);
  }
}

/** The project a project-scoped source belongs to, or null when the caller did not say. */
function projectOf(graph: GraphBuilder, source: GraphSource): string | null {
  if (source.project && source.project.trim().length > 0) return source.project.trim();
  graph.skip(source.path, `no owning project supplied for a ${source.kind} source`);
  return null;
}

/** The project node, referenced by every project-scoped artifact whether or not project.md was read. */
function projectNode(graph: GraphBuilder, project: string, source: string): string {
  return graph.entity({ type: "project", name: project, source });
}

function deriveProject(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;
  graph.entity({ type: "project", name: project, source: source.path, description: title(source.content) });
}

function deriveSpec(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const specName = qualify(project, stem(source.path));
  const specId = graph.entity({
    type: "spec",
    name: specName,
    source: source.path,
    description: title(source.content),
  });
  // The operator writes "knowledge-graph", not "duncan/knowledge-graph". The qualified name
  // is what keeps two projects' specs apart; the alias is what lets a question find either.
  graph.alias(stem(source.path), specId, source.path);
  graph.relation({
    from: projectNode(graph, project, source.path),
    to: specId,
    predicate: "declares",
    source: source.path,
  });

  for (const frId of extractFrIds(source.content)) {
    const id = graph.entity({
      type: "fr",
      name: member(specName, frId),
      source: source.path,
      description: frTitle(source.content, frId),
    });
    graph.alias(frId, id, source.path);
    graph.relation({ from: specId, to: id, predicate: "declares", source: source.path });
  }
}

/** The headline of an FR declaration, which is the one-line statement of what it requires. */
function frTitle(specContent: string, frId: string): string | undefined {
  const match = specContent.match(new RegExp(`^###\\s+${frId}:\\s*(.+?)\\s*$`, "m"));
  return match ? match[1] : undefined;
}

function derivePlan(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const planName = qualify(project, stem(source.path));
  const planId = graph.entity({
    type: "plan",
    name: planName,
    source: source.path,
    description: title(source.content),
    // Plans are named `YYYYMMDD-milestone.md`, so the plan states its own authoring date. It is a
    // recorded fact rather than an inference, and without it an as-of query has almost nothing to
    // filter on outside the ledger.
    validFrom: planDateFromFilename(`${stem(source.path)}.md`) ?? undefined,
  });
  // Plans are filed by date but spoken about by milestone: the file is `20260818-knowledge-graph.md`
  // and the operator asks about `knowledge-graph`. Both forms alias to the plan.
  graph.alias(stem(source.path), planId, source.path);
  graph.alias(milestoneNameFromPlan(`${stem(source.path)}.md`), planId, source.path);
  graph.relation({
    from: projectNode(graph, project, source.path),
    to: planId,
    predicate: "contains",
    source: source.path,
  });

  // The spec pointer is read once and reused: it names the spec edge and it is also the only thing
  // that can qualify the plan's `implements:` ids into the FR nodes their spec declares.
  const specRef = parseSpecRef(source.content);
  const specName = specRef === null ? null : qualify(project, stem(specRef));
  if (specName !== null) {
    const specId = graph.entity({ type: "spec", name: specName, source: source.path });
    graph.relation({ from: planId, to: specId, predicate: "specRef", source: source.path });
  }

  const tasks = parsePlanTasks(source.content);
  if (tasks.length === 0) {
    graph.skip(source.path, "plan declares no parseable task blocks");
    return;
  }

  const taskIds = new Map<string, string>();
  for (const task of tasks) {
    const id = graph.entity({
      type: "task",
      name: member(planName, task.task),
      source: source.path,
      description: task.name.length > 0 ? task.name : undefined,
    });
    graph.alias(task.task, id, source.path);
    taskIds.set(task.task, id);
  }

  for (const task of tasks) {
    const taskId = taskIds.get(task.task)!;
    graph.relation({ from: planId, to: taskId, predicate: "contains", source: source.path });

    for (const frId of task.implements) {
      if (specName === null) {
        graph.skip(
          source.path,
          `task ${task.task} implements ${frId}, but the plan references no spec to resolve it against`,
        );
        continue;
      }
      const frNode = graph.entity({ type: "fr", name: member(specName, frId), source: source.path });
      graph.relation({ from: taskId, to: frNode, predicate: "implements", source: source.path });
    }

    for (const blocker of task.blockedBy) {
      const blockerId = taskIds.get(blocker);
      if (blockerId === undefined) {
        graph.skip(source.path, `task ${task.task} is blockedBy ${blocker}, which the plan does not declare`);
        continue;
      }
      graph.relation({ from: taskId, to: blockerId, predicate: "blockedBy", source: source.path });
    }
  }
}

/** The shape a milestone state file is read as. Everything is optional: these files are hand-editable. */
interface MilestoneYaml {
  milestone?: string;
  plan?: string;
  started?: string;
  completed?: string;
  tasks?: Record<string, { status?: string; reason?: string }>;
}

function deriveMilestone(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const state = readYamlSource<MilestoneYaml>(graph, source);
  if (state === null) return;

  const milestoneName = qualify(project, state.milestone ?? stem(source.path));
  const milestoneId = graph.entity({
    type: "milestone",
    name: milestoneName,
    source: source.path,
    validFrom: state.started,
  });
  graph.alias(state.milestone ?? stem(source.path), milestoneId, source.path);
  graph.relation({
    from: projectNode(graph, project, source.path),
    to: milestoneId,
    predicate: "contains",
    source: source.path,
    validFrom: state.started,
  });

  const taskEntries = Object.entries(state.tasks ?? {});
  if (taskEntries.length === 0) return;

  if (!state.plan) {
    graph.skip(source.path, `milestone tracks ${taskEntries.length} task(s) but references no plan`);
    return;
  }

  const planName = qualify(project, stem(state.plan));
  const closedOn = state.completed || state.started;
  for (const [taskId, task] of taskEntries) {
    const node = graph.entity({
      type: "task",
      name: member(planName, taskId),
      source: source.path,
      ...closingOf(task.status, task.reason, closedOn),
    });
    graph.relation({ from: milestoneId, to: node, predicate: "contains", source: source.path });
  }
}

/**
 * The closing a recorded task status implies.
 *
 * `superseded` is the only status that closes an interval. `done` does not: a finished task's facts
 * — that it implements an FR, that it belonged to a plan — stay true after it finishes, and closing
 * them would make a completed milestone unanswerable the moment it completed. Supersession is
 * different in kind: the task was deliberately closed without being run, and its reason is the record
 * of why, which the ledger keeps as a first-class field precisely so nothing has to parse a hand
 * marker to find it.
 */
function closingOf(
  status: string | undefined,
  reason: string | undefined,
  closedOn: string | undefined,
): { validTo?: string; closedBy?: string } {
  if (status !== "superseded") return {};
  return {
    validTo: closedOn ?? UNDATED,
    closedBy: reason ? `superseded: ${reason}` : "superseded",
  };
}

/** The ledger, as `history.yaml` stores it. */
interface LedgerYaml {
  project?: string;
  milestones?: {
    name?: string;
    plan?: string;
    outcome?: string;
    started?: string;
    completed?: string;
    revertedOn?: string;
    revertedReason?: string;
    tasks?: Record<string, { status?: string; name?: string; reason?: string }>;
  }[];
}

function deriveLedger(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const ledger = readYamlSource<LedgerYaml>(graph, source);
  if (ledger === null) return;

  const entries = ledger.milestones ?? [];
  const projectId = projectNode(graph, project, source.path);

  for (const [index, entry] of entries.entries()) {
    if (!entry?.name) {
      graph.skip(source.path, `ledger entry ${index} has no milestone name`);
      continue;
    }

    const milestoneName = qualify(project, entry.name);

    // The interval comes straight off the entry: `started` is when the work became true, and a
    // `revertedOn` is when it stopped, carrying its own recorded reason as the cause. A revert
    // annotates; it never deletes, so the row stays and only its window narrows.
    const interval = {
      validFrom: entry.started || entry.completed,
      ...(entry.revertedOn
        ? {
            validTo: entry.revertedOn,
            closedBy: entry.revertedReason ? `reverted: ${entry.revertedReason}` : "reverted",
          }
        : {}),
    };

    // The outcome is the entity's own description because it is a property of how the milestone
    // closed, not a relationship to anything: `completed` and `superseded` are not nodes.
    const milestoneId = graph.entity({
      type: "milestone",
      name: milestoneName,
      source: source.path,
      description: `ledgered ${entry.outcome ?? "completed"}`,
      ...interval,
    });
    graph.alias(entry.name, milestoneId, source.path);
    graph.relation({
      from: projectId,
      to: milestoneId,
      predicate: "contains",
      source: source.path,
      ...interval,
    });

    if (!entry.plan) {
      graph.skip(source.path, `ledger entry "${entry.name}" records no plan`);
      continue;
    }

    const planName = qualify(project, stem(entry.plan));
    const planId = graph.entity({ type: "plan", name: planName, source: source.path });
    graph.relation({
      from: milestoneId,
      to: planId,
      predicate: "ledgered-as",
      source: source.path,
      ...interval,
    });

    // A task the ledger records as superseded closes with the reason the ledger recorded, whether or
    // not the plan still carries it — superseding a task and rewriting the plan around it are the
    // same event, and the ledger is then the only place the task survives at all.
    const closedOn = entry.completed || entry.started;
    for (const [taskId, task] of Object.entries(entry.tasks ?? {})) {
      const closing = closingOf(task?.status, task?.reason, closedOn);
      if (closing.validTo === undefined) continue;
      graph.entity({
        type: "task",
        name: member(planName, taskId),
        source: source.path,
        description: task?.name,
        ...closing,
      });
    }
  }
}

/** Parse a YAML source, counting a malformed or non-object document as skipped rather than throwing. */
function readYamlSource<T>(graph: GraphBuilder, source: GraphSource): T | null {
  let parsed: unknown;
  try {
    parsed = parseYaml(source.content);
  } catch (error) {
    graph.skip(source.path, `unparseable YAML: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    graph.skip(source.path, "YAML document is not a mapping");
    return null;
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// The knowledge stores: memory, decisions, conventions
// ---------------------------------------------------------------------------

/** The YAML block a markdown file opens with, if it opens with one. */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

/** `[[name]]`, the memory store's own link syntax. */
const WIKILINK = /\[\[([^\][]+)\]\]/g;

/**
 * Read a file's frontmatter as a mapping.
 *
 * A file with no frontmatter is not an error — plenty of memory files predate it — and returns an
 * empty mapping. A file whose frontmatter will not parse is counted, because a malformed block is a
 * fact about the store worth surfacing rather than a file to quietly treat as bare.
 */
function frontmatter(graph: GraphBuilder, source: GraphSource): Record<string, unknown> {
  const match = source.content.match(FRONTMATTER);
  if (!match) return {};
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]);
  } catch (error) {
    graph.skip(
      source.path,
      `unparseable frontmatter: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {};
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

/** A frontmatter value, when it is a non-empty string. */
function stringField(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * A memory file. The store is repo-global, so memory names are unqualified — and they are written
 * two ways for the same fact: a kebab `name:` in the frontmatter and a snake filename, which is what
 * `[[wikilinks]]` address. Normalisation already makes those one id; both are recorded as aliases so
 * a question phrased either way still seeds.
 */
function deriveMemory(graph: GraphBuilder, source: GraphSource): void {
  const fields = frontmatter(graph, source);
  const fileName = stem(source.path);
  const name = stringField(fields, "name") ?? fileName;

  // Workspace mode: a memory is named by its name alone, so the same name in two workspaces would be
  // one node holding only the first one's text. The second is counted as skipped instead of merged.
  const earlier = graph.workspaceOf(entityId("memory", name));
  if (source.workspace !== undefined && earlier !== undefined && earlier !== source.workspace) {
    graph.skip(source.path, `memory "${name}" is also in workspace ${earlier}; the graph names a memory by its name alone and keeps the first`);
    return;
  }

  const id = graph.entity({
    type: "memory",
    name,
    source: source.path,
    description: stringField(fields, "description") ?? title(source.content),
    ...(source.workspace === undefined ? {} : { workspace: source.workspace }),
  });
  graph.alias(name, id, source.path);
  graph.alias(fileName, id, source.path);
}

/** The wikilink edges out of a memory file, added once every memory node exists. */
function linkMemory(graph: GraphBuilder, source: GraphSource): void {
  const fields = frontmatter(graph, source);
  const name = stringField(fields, "name") ?? stem(source.path);
  const from = entityId("memory", name);

  for (const match of source.content.matchAll(WIKILINK)) {
    const target = match[1].trim();
    if (target.length === 0) continue;
    // A link to a memory that does not exist yet is still a link. The target node is created rather
    // than the edge dropped: the index says what the store says, and a dangling name is the store's
    // own statement about itself.
    const to = graph.entity({ type: "memory", name: target, source: source.path });
    if (to === from) continue;
    graph.relation({ from, to, predicate: "wikilink", source: source.path });
  }
}

/**
 * A decision record. Its filename carries the date it was made and the slug it is known by, and the
 * date prefix is aliased away because nobody asks about `2026-08-11-a-choice`, only about `a-choice`.
 */
function deriveDecision(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const fileName = stem(source.path);
  const id = graph.entity({
    type: "decision",
    name: qualify(project, fileName),
    source: source.path,
    description: title(source.content),
    validFrom: fileName.match(/^(\d{4}-\d{2}-\d{2})-/)?.[1],
  });
  graph.alias(fileName, id, source.path);
  graph.alias(fileName.replace(/^\d{4}-\d{2}-\d{2}-/, ""), id, source.path);
  graph.relation({
    from: projectNode(graph, project, source.path),
    to: id,
    predicate: "contains",
    source: source.path,
  });
}

/**
 * One of the operator's own decisions: a file in a workspace's decisions folder, which is about no
 * project. It is named `workspace#file-stem` (the owner-qualified form, so it cannot meet a project
 * decision's `project/file-stem`), carries its workspace, and takes its date from the file name the
 * way a project decision does. It links to nothing: the references a project decision resolves
 * (specs, milestones) have no meaning outside a project.
 */
function derivePersonalDecision(graph: GraphBuilder, source: GraphSource): void {
  if (!source.workspace) {
    graph.skip(source.path, "no workspace supplied for a personal-decision source");
    return;
  }
  const fileName = stem(source.path);
  const id = graph.entity({
    type: "decision",
    name: member(source.workspace, fileName),
    source: source.path,
    description: title(source.content),
    workspace: source.workspace,
    validFrom: fileName.match(/^(\d{4}-\d{2}-\d{2})-/)?.[1],
  });
  graph.alias(fileName, id, source.path);
  graph.alias(fileName.replace(/^\d{4}-\d{2}-\d{2}-/, ""), id, source.path);
}

/** `specs/name.md`, backticked or not — the way every decision that names a spec names it. */
const SPEC_REFERENCE = /`?specs\/([A-Za-z0-9._-]+)\.md`?/g;

/** A backticked token, which is how a decision names a milestone it is about. */
const CODE_SPAN = /`([^`\n]+)`/g;

/**
 * The edges out of a decision record.
 *
 * Both reference syntaxes are ones the corpus already uses: `specs/x.md` for a spec, and a backticked
 * milestone name for a milestone. Backticks are required for the milestone form deliberately — a
 * milestone slug like `discard-db` also appears in prose, and an edge derived from prose would be a
 * guess wearing a fact's clothes. A code span that names no milestone is simply not a reference and
 * is not counted as a skip; a `specs/x.md` pointing at a spec the project does not declare is,
 * because that one was unambiguously meant as a reference and failed to resolve.
 *
 * A milestone is recorded as containing the decision rather than the other way round: the decision
 * record is part of that milestone's record, which is how the decisions directory is actually filed.
 */
function linkDecision(graph: GraphBuilder, source: GraphSource): void {
  const project = source.project?.trim();
  if (!project) return;

  const decisionId = entityId("decision", qualify(project, stem(source.path)));

  const seen = new Set<string>();
  for (const match of source.content.matchAll(SPEC_REFERENCE)) {
    const specId = entityId("spec", qualify(project, match[1]));
    if (seen.has(specId)) continue;
    seen.add(specId);
    if (!graph.has(specId)) {
      graph.skip(source.path, `references specs/${match[1]}.md, which the project does not declare`);
      continue;
    }
    graph.relation({ from: decisionId, to: specId, predicate: "specRef", source: source.path });
  }

  for (const match of source.content.matchAll(CODE_SPAN)) {
    const milestoneId = entityId("milestone", qualify(project, match[1].trim()));
    if (seen.has(milestoneId) || !graph.has(milestoneId)) continue;
    seen.add(milestoneId);
    graph.relation({ from: milestoneId, to: decisionId, predicate: "contains", source: source.path });
  }
}

/**
 * The shared conventions file. Each `## Heading` is one convention, which is how the file is written
 * and how it is cited ("agent-rules.md § Text & Copy"). The headings are the entity names because
 * they are what a question would say; the slug is aliased alongside.
 */
function deriveConventions(graph: GraphBuilder, source: GraphSource): void {
  const headings = [...source.content.matchAll(/^##\s+(.+?)\s*$/gm)];
  if (headings.length === 0) {
    graph.skip(source.path, "conventions file declares no `## ` sections");
    return;
  }
  for (const heading of headings) {
    const name = heading[1];
    const id = graph.entity({ type: "convention", name, source: source.path });
    graph.alias(name, id, source.path);
  }
}

// ---------------------------------------------------------------------------
// The knowledge base: topics, the code they describe, the records they cite
// ---------------------------------------------------------------------------

/**
 * A project's INDEX.md. It defines no node: a bullet whose page does not exist is a validate
 * finding, not a topic. What it carries is each topic's one-line answer, which the page then takes
 * as its description, so the index is defined first and only records those answers.
 */
function deriveKnowledgeIndex(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;
  for (const entry of parseIndex(source.content).entries) {
    const name = qualify(project, entry.topic);
    if (entry.answer !== "" && !graph.topicAnswers.has(name)) graph.topicAnswers.set(name, entry.answer);
  }
}

/**
 * A knowledge page, read with the same parser validate and search use. A page whose frontmatter
 * block is missing or will not parse is skipped with the parser's own reason: without it there are
 * no aliases, sources or stamps to derive, and validate already names the problem. Any other
 * problem (a missing section, a bad stamp) costs only the field it broke.
 *
 * The topic is dated by its oldest stamp, which is how fresh the page as a whole is. Each source
 * path becomes a codepath node named `repository:path`, so two pages listing the same file meet at
 * one node, and the describes edge is dated by the stamp of the repository it is in.
 */
function deriveKnowledgePage(graph: GraphBuilder, source: GraphSource): void {
  const project = projectOf(graph, source);
  if (!project) return;

  const { page, problems } = parsePage(source.content, stem(source.path));
  const unreadable = problems.find(
    (problem) => problem.rule === KNOWLEDGE_RULES.frontmatterInvalid && problem.identifier === "frontmatter",
  );
  if (unreadable) {
    graph.skip(source.path, `knowledge page not derived: ${unreadable.message}`);
    return;
  }

  const name = qualify(project, stem(source.path));
  const topicId = graph.entity({
    type: "topic",
    name,
    source: source.path,
    description: graph.topicAnswers.get(name) ?? page.currentTruth[0],
    title: page.title,
    validFrom: oldestVerified(page) ?? undefined,
  });
  for (const alias of [stem(source.path), page.title, ...page.aliases]) graph.alias(alias, topicId, source.path);

  for (const [repository, paths] of Object.entries(page.sources)) {
    for (const path of paths) {
      const codepathId = graph.entity({ type: "codepath", name: `${repository}:${path}`, source: source.path });
      graph.relation({
        from: topicId,
        to: codepathId,
        predicate: "describes",
        source: source.path,
        validFrom: page.verified[repository]?.date,
      });
    }
  }
}

/** A link that leaves the repository: a URL scheme, or a protocol-relative `//host` (`/\host`, to a browser). */
const EXTERNAL_LINK = /^([a-z][a-z0-9+.-]*:|\/[/\\])/i;

/**
 * The edges out of a page once every project, spec and decision exists: connects to each project
 * the page names that is there and may be told, and the cites edges of its Why links. A link is resolved
 * the way a reader's browser would, relative to the page and in the case it is written in, and cites
 * only when it lands on the very file a spec or decision of the same project was read from: a node
 * that exists only because something else named it, or a link whose case differs from the file's,
 * cites nothing. Every other relative link is a counted skip naming what it pointed at, so a Why
 * section that cites nothing the graph can reach says so rather than looking empty. A web link is
 * evidence for the reader, not a reference the graph could resolve, and is neither cited nor skipped.
 */
function linkKnowledgePage(graph: GraphBuilder, source: GraphSource): void {
  const project = source.project?.trim();
  if (!project) return;

  const { page, problems } = parsePage(source.content, stem(source.path));
  if (problems.some((problem) => problem.rule === KNOWLEDGE_RULES.frontmatterInvalid && problem.identifier === "frontmatter")) {
    return;
  }

  const topicId = entityId("topic", qualify(project, stem(source.path)));
  // A source of no workspace is of an install without them, which never leaves.
  const pageKind = source.workspace === undefined ? "never-leaves" : (source.boundary ?? "may-sync");
  for (const connection of page.connects ?? []) {
    const target = entityId("project", connection.project);
    if (!graph.projects.has(connection.project) || !graph.has(target) || !mayBeTold(pageKind, [graph.projects.get(connection.project)])) continue;
    graph.relation({ from: topicId, to: target, predicate: "connects", source: source.path, validFrom: oldestVerified(page) ?? undefined });
  }

  const projectDir = posix.dirname(posix.dirname(source.path));
  for (const link of page.why) {
    if (EXTERNAL_LINK.test(link.target)) continue;
    const target = link.target.split("#")[0];
    const resolved = posix.normalize(posix.join(posix.dirname(source.path), target));
    const inProject = resolved.startsWith(`${projectDir}/`) ? resolved.slice(projectDir.length + 1) : null;
    const record = inProject?.match(/^(specs|decisions)\/([^/]+)\.md$/) ?? null;
    if (record === null) {
      graph.skip(source.path, `Why link "${link.text}" (${link.target}) points at no spec or decision in the project`);
      continue;
    }
    const type = record[1] === "specs" ? "spec" : "decision";
    const citedId = entityId(type, qualify(project, record[2]));
    // A page left in the workspace may name a decision that has since gone into the repository.
    const isCarried = type === "decision" && graph.sourceOf(citedId)?.endsWith(`/docs/project/decisions/${record[2]}.md`);
    if (graph.sourceOf(citedId) !== resolved && !isCarried) {
      graph.skip(source.path, `Why link "${link.text}" (${link.target}) resolves to ${inProject}, which the project does not have`);
      continue;
    }
    graph.relation({ from: topicId, to: citedId, predicate: "cites", source: source.path });
  }
}
