import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import { knowledgeDrift, type DriftReport } from "../knowledge/drift.js";
import {
  INDEX_FILE,
  hasKnowledge,
  knowledgeDir,
  listPageTopics,
  pageFile,
  projectExists,
  readKnowledgeBase,
  repoRelative,
  KNOWLEDGE_DIR,
  type KnowledgeBase,
  type KnowledgeRoots,
} from "../knowledge/layout.js";
import { PlaceFault, decisionsOf, pagesOf, readPlaces, sharedRecords, withoutSharedLine, type Places, type SharedPlace } from "../knowledge/place.js";
import { PAGE_SECTIONS, oldestVerified, pageSectionLines, parsePage } from "../knowledge/page.js";
import { searchKnowledge } from "../knowledge/search.js";
import { reachOf, toldConnections } from "../knowledge/connections.js";
import type {
  KnowledgeContext,
  KnowledgeIndexView,
  KnowledgePageView,
  KnowledgeSearchView,
  KnowledgeStatus,
  SharedNote,
  TopicRow,
} from "./knowledge-view.js";
import {
  projectPath,
  projectsDirFor,
  projectWorkspace,
  fileExists,
  readMarkdown,
  readYaml,
} from "../utils/files.js";
import { readInstallText } from "../utils/plain-read.js";
import { loadProjectModel, type ProjectModel } from "../validation/invariants.js";
import { classifyMilestones } from "../tools/list-milestones.js";
import { listProjects } from "../workspaces/resolve.js";
import { type Built, type WaitingPlan, isWaiting } from "../tasks/waiting.js";

/**
 * Dashboard data-shaping layer.
 *
 * Two responsibilities kept apart on purpose: config-based LOADING (enumerate
 * projects, reuse loadProjectModel + classifyMilestones, read the prose files)
 * and pure SHAPING (turn a loaded model into a plain render model with no IO).
 * The template layer and the tier-2 live server both consume the render model,
 * so the views never couple to the filesystem — this is the strict-superset seam
 * the tier contract requires: everything the static render shows, live views show too.
 */

export interface TaskTally {
  total: number;
  done: number;
  inProgress: number;
  pending: number;
  blocked: number;
  /** Tasks closed deliberately without being run. Terminal, so never counted as open. */
  superseded: number;
}

export interface MilestoneView {
  name: string;
  /** active | ready-to-complete */
  status: string;
  plan: string | null;
  tally: TaskTally;
}

export interface DecisionRef {
  file: string;
  title: string;
  /** ISO date parsed from the filename prefix, or empty when absent. */
  date: string;
  /** It lies in the repository of the project's code. */
  shared?: true;
}

export interface LedgerEntry {
  name: string;
  completed: string;
  taskCount: number;
}

export interface ProjectView {
  slug: string;
  title: string;
  /** First prose paragraph of project.md, for a one-glance description. */
  context: string;
  active: MilestoneView[];
  readyToComplete: MilestoneView[];
  completedCount: number;
  plannedNotStarted: string[];
  ledger: LedgerEntry[];
  decisions: DecisionRef[];
  /** Full summary.md narrative, rendered verbatim by the template. */
  summary: string;
  /** Whether the project has knowledge/INDEX.md, which the project page then links. */
  hasKnowledge?: boolean;
  /** For a project with the line for shared pages alone. */
  sharedPages?: SharedNote | { fault: string };
  /** The pages of what changed in the project's code, newest first. Left empty in the static dashboard, which has no route to them. */
  whatChanged?: WhatChangedEntry[];
  /** The workspace that holds the project. Present only in workspace mode; legacy output has no such field. */
  workspace?: string;
  /** The plans built whose looks wait for the person; present only when one does. */
  waitingLooks?: WaitingPlan[];
}

export interface WhatChangedEntry {
  name: string;
  title: string;
  /** YYYY-MM-DD the page was made. */
  date: string;
  files: number;
  madeAt: string;
}

export interface DashboardTotals {
  projects: number;
  activeMilestones: number;
  completedMilestones: number;
  openTasks: number;
}

export interface DashboardModel {
  projects: ProjectView[];
  totals: DashboardTotals;
  /** ISO timestamp the model was built; freshness marker (regeneration = freshness). */
  generatedAt: string;
}

const EMPTY_TALLY: TaskTally = { total: 0, done: 0, inProgress: 0, pending: 0, blocked: 0, superseded: 0 };

/** Count a milestone's plan tasks by their recorded status (unrecorded → pending). Pure. */
export function computeTally(
  planTaskIds: string[],
  recordedStatuses: Record<string, string | undefined>,
): TaskTally {
  const tally: TaskTally = { ...EMPTY_TALLY, total: planTaskIds.length };
  for (const id of planTaskIds) {
    switch (recordedStatuses[id]) {
      case "done":
        tally.done++;
        break;
      case "in_progress":
        tally.inProgress++;
        break;
      case "blocked":
        tally.blocked++;
        break;
      case "superseded":
        // Counted apart from everything else: a milestone closed early is not work
        // waiting to start, which is what the pending default would call it.
        tally.superseded++;
        break;
      default:
        tally.pending++;
    }
  }
  return tally;
}

/** First non-heading, non-blank paragraph of a markdown doc. Pure. */
export function firstProse(markdown: string): string {
  const lines = markdown.split("\n");
  const collected: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(">")) {
      if (collected.length > 0) break;
      continue;
    }
    collected.push(trimmed);
  }
  return collected.join(" ");
}

/** Parse a decision filename ("2026-07-13-title-slug.md") into a date + readable title. Pure. */
export function shapeDecision(file: string): DecisionRef {
  const base = file.replace(/\.md$/, "");
  const dateMatch = base.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
  if (dateMatch) {
    return { file, date: dateMatch[1], title: dateMatch[2].replace(/-/g, " ") };
  }
  return { file, date: "", title: base.replace(/-/g, " ") };
}

/** Per-milestone extras the shaper needs but can't derive from the ProjectModel alone. */
export interface MilestoneExtras {
  /** Recorded task statuses keyed by task id, from the milestone state YAML. */
  statuses: Record<string, string | undefined>;
  built?: Built;
}

export interface ProjectExtras {
  projectMd: string;
  summary: string;
  ledger: LedgerEntry[];
  decisions: DecisionRef[];
  /** Keyed by milestone name → its recorded task statuses. */
  milestoneExtras: Record<string, MilestoneExtras>;
  hasKnowledge?: boolean;
  sharedPages?: ProjectView["sharedPages"];
  whatChanged?: WhatChangedEntry[];
}

/** Assemble a ProjectView from a loaded model + read prose. Pure — no IO. */
export function shapeProject(model: ProjectModel, extras: ProjectExtras): ProjectView {
  const classification = classifyMilestones(model);
  const planByMilestone = (name: string): string[] => {
    const milestone = model.milestones.find((m) => m.name === name);
    const planFile = milestone?.plan?.replace(/^plans\//, "") ?? null;
    const plan = planFile ? model.plans.find((p) => p.file === planFile) : undefined;
    return plan ? plan.tasks.map((task) => task.task) : (milestone?.taskIds ?? []);
  };
  const toView = (name: string, status: string): MilestoneView => {
    const milestone = model.milestones.find((m) => m.name === name);
    return {
      name,
      status,
      plan: milestone?.plan ?? null,
      tally: computeTally(planByMilestone(name), extras.milestoneExtras[name]?.statuses ?? {}),
    };
  };

  const waitingLooks = model.milestones.flatMap((milestone) => {
    const built = extras.milestoneExtras[milestone.name]?.built;
    return isWaiting(built) ? [{ project: model.project, milestone: milestone.name, builtAt: built.at, looks: built.looks }] : [];
  });

  return {
    slug: model.project,
    title: model.project,
    context: firstProse(extras.projectMd),
    active: classification.active.map((name) => toView(name, "active")),
    readyToComplete: classification.readyToComplete.map((name) => toView(name, "ready-to-complete")),
    completedCount: classification.completed.length,
    plannedNotStarted: classification.plannedNotStarted,
    ledger: extras.ledger,
    decisions: extras.decisions,
    summary: extras.summary,
    hasKnowledge: extras.hasKnowledge === true,
    ...(extras.sharedPages === undefined ? {} : { sharedPages: extras.sharedPages }),
    whatChanged: extras.whatChanged ?? [],
    ...(waitingLooks.length === 0 ? {} : { waitingLooks }),
  };
}

/** Roll a set of project views into portfolio totals. Pure. */
export function rollUp(projects: ProjectView[]): DashboardTotals {
  let activeMilestones = 0;
  let completedMilestones = 0;
  let openTasks = 0;
  for (const project of projects) {
    activeMilestones += project.active.length;
    completedMilestones += project.completedCount;
    for (const milestone of [...project.active, ...project.readyToComplete]) {
      openTasks += milestone.tally.pending + milestone.tally.inProgress + milestone.tally.blocked;
    }
  }
  return { projects: projects.length, activeMilestones, completedMilestones, openTasks };
}

async function readIfPresent(path: string): Promise<string> {
  return (await fileExists(path)) ? readMarkdown(path) : "";
}

/** Where the pages of what changed for a project are kept, under the install's root and not the engine's. */
export const whatChangedFolder = (project: string): string => join(config.rootDir, "assistant", "what-changed", project);

/** The pages of a project, newest first, read from their record files; a record that cannot be read is left out. */
export async function listWhatChanged(project: string): Promise<WhatChangedEntry[]> {
  let names: string[];
  try {
    names = (await readdir(whatChangedFolder(project), { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name);
  } catch {
    return [];
  }
  const entries: WhatChangedEntry[] = [];
  for (const name of names) {
    try {
      const record = JSON.parse(await readFile(join(whatChangedFolder(project), name, "record.json"), "utf-8"));
      const madeAt = new Date(record.madeAt);
      if (typeof record.given?.title !== "string" || !Array.isArray(record.files) || Number.isNaN(madeAt.getTime())) continue;
      entries.push({ name, title: record.given.title, date: madeAt.toISOString().slice(0, 10), files: record.files.length, madeAt: madeAt.toISOString() });
    } catch {
      continue;
    }
  }
  return entries.sort((left, right) => (left.madeAt < right.madeAt ? 1 : left.madeAt > right.madeAt ? -1 : left.name < right.name ? -1 : 1));
}

/** Read the per-project prose + per-milestone statuses the shaper needs. Config-based IO. */
async function loadExtras(model: ProjectModel): Promise<ProjectExtras> {
  const project = model.project;
  const projectMd = await readIfPresent(projectPath(project, "project.md"));
  const summary = await readIfPresent(projectPath(project, "summary.md"));

  let ledger: LedgerEntry[] = [];
  const historyPath = projectPath(project, "state", "history.yaml");
  if (await fileExists(historyPath)) {
    try {
      const history = await readYaml<{ milestones?: Array<{ name: string; completed?: string; tasks?: Record<string, unknown> }> }>(historyPath);
      ledger = (history?.milestones ?? []).map((entry) => ({
        name: entry.name,
        completed: entry.completed ?? "",
        taskCount: entry.tasks ? Object.keys(entry.tasks).length : 0,
      }));
    } catch {
      ledger = [];
    }
  }

  const { decisions, sharedPages } = await decisionRefs(project);

  const milestoneExtras: Record<string, MilestoneExtras> = {};
  for (const milestone of model.milestones) {
    try {
      const state = await readYaml<{ tasks?: Record<string, { status?: string }>; built?: Built }>(
        projectPath(project, "state", "milestones", milestone.file),
      );
      const statuses: Record<string, string | undefined> = {};
      for (const [id, task] of Object.entries(state?.tasks ?? {})) statuses[id] = task?.status;
      milestoneExtras[milestone.name] = { statuses, ...(state?.built === undefined ? {} : { built: state.built }) };
    } catch {
      milestoneExtras[milestone.name] = { statuses: {} };
    }
  }

  const hasKnowledge = await fileExists(projectPath(project, "knowledge", INDEX_FILE));

  const told = sharedPages === undefined ? { projectMd, hasKnowledge } : { projectMd: withoutSharedLine(projectMd), hasKnowledge: hasKnowledge || "repository" in sharedPages, sharedPages };
  return { ...told, summary, ledger, decisions, milestoneExtras, whatChanged: await listWhatChanged(project) };
}

/** The decisions that count, each shared one marked; a place that cannot be told is said, and nothing stands in for it. */
async function decisionRefs(project: string): Promise<{ decisions: DecisionRef[]; sharedPages?: ProjectView["sharedPages"] }> {
  const roots = knowledgeRoots(project);
  try {
    const records = await sharedRecords(roots, project);
    if (records !== null) {
      const found = await decisionsOf({ projectDir: join(roots.projectsDir, project), shared: records.shared });
      return {
        decisions: [...found.keys()].reverse().map((file) => (records.decisions.has(file) ? { ...shapeDecision(file), shared: true as const } : shapeDecision(file))),
        sharedPages: { repository: records.shared.repository, ...(records.note === undefined ? {} : { note: records.note }) },
      };
    }
  } catch (error) {
    if (!(error instanceof PlaceFault)) throw error;
    return { decisions: [], sharedPages: { fault: error.message } };
  }
  try {
    const files = await readdir(projectPath(project, "decisions"));
    return { decisions: files.filter((file) => file.endsWith(".md")).sort().reverse().map(shapeDecision) };
  } catch {
    return { decisions: [] };
  }
}

/** List project slugs = directory names under the projects dir. Config-based IO. */
async function listProjectSlugs(): Promise<string[]> {
  // Workspace mode: every mounted workspace's projects (a name two hold is refused when it is read).
  if (config.instance?.mode === "instance") {
    return [...new Set(listProjects(config.instance).map((ref) => ref.project))].sort();
  }
  try {
    const entries = await readdir(config.projectsDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

/**
 * Build the full dashboard model for every project (or one named project).
 * The only config-coupled entry point; everything it calls to shape the data is
 * pure and separately testable.
 */
export async function buildDashboardModel(onlyProject?: string): Promise<DashboardModel> {
  const slugs = onlyProject ? [onlyProject] : await listProjectSlugs();
  const projects: ProjectView[] = [];
  for (const slug of slugs) {
    if (!(await fileExists(projectPath(slug, "project.md")))) continue;
    const model = await loadProjectModel(slug);
    const view = shapeProject(model, await loadExtras(model));
    const holder = projectWorkspace(slug);
    projects.push(config.instance?.mode === "instance" && holder !== null ? { ...view, workspace: holder.workspace } : view);
  }
  return { projects, totals: rollUp(projects), generatedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// Knowledge views: read through milestone 1's parsers, search and drift
// ---------------------------------------------------------------------------

/** The roots of a project's own workspace (the default one when no project is named). */
function knowledgeRoots(slug?: string): KnowledgeRoots {
  return {
    rootDir: config.rootDir,
    projectsDir: slug === undefined ? config.projectsDir : projectsDirFor(slug),
    codebasesDir: config.codebasesDir,
    // Left out, every name on a page would pass as one that may be told.
    ...(config.instance?.mode === "instance" ? { workspaces: config.instance.workspaces } : {}),
  };
}

/**
 * The project's label is the one its project page shows (`shapeProject`'s title, which is the
 * slug), so the back link and the heading name the page they lead to.
 */
function knowledgeContext(roots: KnowledgeRoots, slug: string): KnowledgeContext {
  return { project: slug, projectTitle: slug, knowledgeDir: repoRelative(roots, knowledgeDir(roots.projectsDir, slug)) };
}

/** Drift for the project, run once per request; null when it cannot run, which every pill then says. */
async function driftOrNull(roots: KnowledgeRoots, slug: string): Promise<DriftReport | null> {
  try {
    return await knowledgeDrift(roots, slug);
  } catch {
    return null;
  }
}

function statusOf(drift: DriftReport | null, topic: string): KnowledgeStatus {
  return drift?.pages.find((page) => page.topic === topic)?.status ?? "unknown";
}

/**
 * The reader's part of an INDEX.md, which the Topics parser leaves alone: the first paragraph after
 * the title, and the text after its Stack label. Comments are dropped, so a scaffold's placeholder
 * reads as nothing rather than as guidance on screen. Pure.
 */
export function indexProse(content: string): { intro: string; stack: string | null } {
  const lines = content.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const intro: string[] = [];
  let introDone = false;
  let stack: string | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^##\s/.test(line)) break;
    const label = /^\**Stack\**:\**\s*(.*)$/i.exec(line);
    if (label) {
      if (stack === null && label[1].trim() !== "") stack = label[1].trim();
      if (intro.length > 0) introDone = true;
      continue;
    }
    if (line === "" || line.startsWith("#")) {
      if (intro.length > 0) introDone = true;
      continue;
    }
    if (!introDone) intro.push(line);
  }
  return { intro: intro.join(" "), stack };
}

/** A project's knowledge index view, or null when the project does not exist. */
export async function loadKnowledgeIndexView(slug: string): Promise<KnowledgeIndexView | null> {
  const roots = knowledgeRoots(slug);
  if (!(await projectExists(roots.projectsDir, slug))) return null;
  const context = knowledgeContext(roots, slug);
  const places = await readPlaces(roots, slug);
  const { shared, sharedBase } = places;
  if (shared === null && !(await hasKnowledge(roots.projectsDir, slug))) return { ...context, exists: false, intro: "", stack: null, topics: [] };

  const base = sharedBase ?? places.own;
  const drift = await driftOrNull(roots, slug);
  let prose: { intro: string; stack: string | null } = { intro: "", stack: null };
  if (base.index) {
    try {
      prose = indexProse(readInstallText(base.index.file));
    } catch {
      // An index that vanished since it was parsed shows its topics without its paragraph.
    }
  }

  const rows = topicRows(base, drift);
  if (shared === null) return { ...context, exists: true, ...prose, topics: rows };
  // A topic the repository has is shown from there.
  const taken = new Set([...rows.map((row) => row.topic), ...base.pages.map(({ stem }) => stem)]);
  const own = topicRows(
    {
      index: places.own.index && { ...places.own.index, entries: places.own.index.entries.filter((entry) => !taken.has(entry.topic)) },
      pages: places.own.pages.filter(({ stem }) => !taken.has(stem)),
    },
    drift,
  );
  return { ...context, ...(await sharedContext(roots, places)), exists: true, ...prose, topics: rows, own, ownKnowledgeDir: context.knowledgeDir };
}

function topicRows(base: KnowledgeBase, drift: DriftReport | null): TopicRow[] {
  const byTopic = new Map(base.pages.map((loaded) => [loaded.stem, loaded]));
  const rows: TopicRow[] = (base.index?.entries ?? []).map((entry) => {
    const loaded = byTopic.get(entry.topic);
    return {
      topic: entry.topic,
      title: entry.title,
      answer: entry.answer,
      verified: loaded ? oldestVerified(loaded.page) : null,
      status: statusOf(drift, entry.topic),
      indexed: true,
      hasPage: loaded !== undefined,
    };
  });
  const indexed = new Set(rows.map((row) => row.topic));
  for (const loaded of base.pages) {
    if (indexed.has(loaded.stem)) continue;
    rows.push({
      topic: loaded.stem,
      title: loaded.page.title,
      answer: loaded.page.currentTruth[0] ?? "",
      verified: oldestVerified(loaded.page),
      status: statusOf(drift, loaded.stem),
      indexed: false,
      hasPage: true,
    });
  }
  return rows;
}

/** What the views of a project with shared pages add: the line, the shared folder to resolve links in, and where each decision lies. */
async function sharedContext(roots: KnowledgeRoots, places: Places): Promise<Pick<KnowledgeIndexView, "knowledgeDir" | "shared" | "decisions">> {
  const shared = places.shared as SharedPlace;
  const folders = await decisionsOf(places);
  return {
    knowledgeDir: repoRelative(roots, join(shared.folder, KNOWLEDGE_DIR)),
    shared: { repository: shared.repository, ...(places.note === undefined ? {} : { note: places.note }) },
    decisions: new Map([...folders].map(([name, folder]) => [name, repoRelative(roots, join(folder, name))])),
  };
}

export type KnowledgePageLoad =
  | { found: true; view: KnowledgePageView }
  | { found: false; missing: "project" | "topic" };

/** One knowledge page's view. A topic is found only when it is a page: not the index, not an underscore file. */
export async function loadKnowledgePageView(slug: string, topic: string): Promise<KnowledgePageLoad> {
  const roots = knowledgeRoots(slug);
  if (!(await projectExists(roots.projectsDir, slug))) return { found: false, missing: "project" };
  const places = await readPlaces(roots, slug);
  const loaded = places.shared === null ? undefined : pagesOf(places).find(({ stem }) => stem === topic);
  if (places.shared === null ? !(await listPageTopics(roots.projectsDir, slug)).includes(topic) : loaded === undefined) return { found: false, missing: "topic" };

  let content: string;
  try {
    content = readInstallText(loaded?.file ?? pageFile(roots.projectsDir, slug, topic));
  } catch {
    return { found: false, missing: "topic" };
  }
  const isShared = loaded?.place === "shared";
  const { page } = parsePage(content, topic, isShared);
  const sections = pageSectionLines(content);
  const drift = (await driftOrNull(roots, slug))?.pages.find((entry) => entry.topic === topic);
  const status: KnowledgeStatus = drift?.status ?? "unknown";
  const reach = reachOf(roots.projectsDir, roots.workspaces);
  // A shared page may name no connected project.
  const connects = toldConnections(reach, roots.projectsDir, isShared ? [] : page.connects).map((connection) => ({ ...connection, isHeld: reach.holds(connection.project) }));

  const context = knowledgeContext(roots, slug);
  return {
    found: true,
    view: {
      ...context,
      ...(places.shared === null ? {} : await sharedContext(roots, places)),
      // An own page's links resolve where it lies.
      ...(isShared ? {} : { knowledgeDir: context.knowledgeDir }),
      ...(loaded?.place === undefined ? {} : { place: loaded.place }),
      topic,
      title: page.title,
      aliases: page.aliases,
      stamps: Object.entries(page.verified).map(([repository, stamp]) => ({ repository, ...stamp })),
      status,
      stale: (drift?.repositories ?? [])
        .filter((repository) => repository.status === "stale")
        .map((repository) => ({
          repository: repository.repository,
          commits: repository.commits ?? [],
          commitCount: repository.commitCount ?? repository.commits?.length ?? 0,
          ...(repository.changedSources === undefined ? {} : { sources: [...new Set([...repository.changedSources, ...(repository.missingSources ?? [])])] }),
        })),
      sections: PAGE_SECTIONS.map((heading) => ({ heading, lines: sections.get(heading) ?? [] })),
      ...(connects.length === 0 ? {} : { connects }),
    },
  };
}

/** Search results for a project through knowledge-search, at its default limit and budget; null for an unknown project. */
export async function loadKnowledgeSearchView(slug: string, query: string): Promise<KnowledgeSearchView | null> {
  const roots = knowledgeRoots(slug);
  if (!(await projectExists(roots.projectsDir, slug))) return null;
  const hits = query.trim() === "" ? [] : (await searchKnowledge(roots, { query, project: slug })).hits;
  const places = await readPlaces(roots, slug);
  const context = knowledgeContext(roots, slug);
  return { ...context, ...(places.shared === null ? {} : await sharedContext(roots, places)), query, hits };
}
