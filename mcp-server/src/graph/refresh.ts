/**
 * Walking the tree, deriving, and rebuilding the index by command.
 *
 * This follows `refresh-tokens` deliberately, down to the shape of its answer: a fingerprint taken
 * when the index was built, compared against the sources now, a no-op when nothing moved and a report
 * naming what moved when something did. The pattern exists because a generated artifact that claims
 * to reflect files it no longer reflects is worse than no artifact at all — it is wrong quietly.
 *
 * The fingerprint is per file rather than one hash over everything. One hash would answer "something
 * changed" and stop there; the per-file map can say which file, and whether it was edited, added or
 * deleted. That costs a few kilobytes in a table that already exists.
 *
 * Classification is by location, not by content. A file's role in this repo is decided by where it
 * sits — `specs/`, `plans/`, `state/milestones/` — and this is the one place that mapping is written
 * down, so the deriver never has to guess what it is being handed.
 */

import { readdir, readFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { contentHash } from "../utils/hash.js";
import { fileExists } from "../utils/files.js";
import { INDEX_FILE, KNOWLEDGE_DIR } from "../knowledge/layout.js";
import { PlaceFault, sharedRecords } from "../knowledge/place.js";
import { WORKSPACE_FILE, legacyInstance } from "../workspaces/instance.js";
import { layersOf, type Layer } from "../workspaces/layers.js";
import { ProjectConflictError, type WorkspaceFolder } from "../workspaces/resolve.js";
import { deriveGraph, type GraphSource, type SkippedSource } from "./derive.js";
import { GRAPH_DB_PATH, openGraphDb, persistGraph, graphCounts, readMeta, writeMeta } from "./store.js";

/** Key the source fingerprint is stamped under in the index's own meta table. */
export const FINGERPRINT_KEY = "sourceFingerprint";

/** Repo-relative path to the fingerprint of its content, at the moment the index was built. */
export type SourceFingerprint = Record<string, string>;

export interface GraphDrift {
  readonly drifted: boolean;
  /** Sources present now and absent when the index was built. A rename shows up here and in `removed`. */
  readonly added: readonly string[];
  /** Sources the index was built from that no longer exist. */
  readonly removed: readonly string[];
  /** Sources whose content moved. */
  readonly changed: readonly string[];
  /** Plain-language summary, or undefined when nothing drifted. */
  readonly reason?: string;
}

/** A frontmatter line naming connected projects. */
const CONNECTS_FIELD = /^["']?connects["']?[ \t]*:/m;

/** Fingerprint every source by content, using the same hash a plan stamps its spec with. */
export function fingerprintSources(sources: readonly GraphSource[]): SourceFingerprint {
  const fingerprint: SourceFingerprint = {};
  for (const source of [...sources].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    // Marked, so that an index built before the field was read is seen to lack it.
    const isConnected = source.kind === "knowledge-page" && CONNECTS_FIELD.test(source.content);
    fingerprint[source.path] = contentHash(isConnected ? `${source.content}\nconnects` : source.content);
  }
  return fingerprint;
}

/** Each workspace's kind, under the file that states it: a changed kind changes what may be told. */
function fingerprintKinds(rootDir: string, workspaces: readonly WorkspaceFolder[] = []): SourceFingerprint {
  const fingerprint: SourceFingerprint = {};
  for (const { projectsDir, boundary } of workspaces) {
    if (boundary === undefined) continue;
    fingerprint[relative(rootDir, join(dirname(projectsDir), WORKSPACE_FILE)).split(sep).join("/")] = contentHash(boundary);
  }
  return fingerprint;
}

/**
 * What moved between the stamped sources and the sources now.
 *
 * An index that has never been built has no stamp, and every source reads as added — which is true,
 * and reports far better than a special "no index" state the caller would have to handle separately.
 */
export function detectSourceDrift(
  previous: SourceFingerprint | null,
  current: SourceFingerprint,
): GraphDrift {
  const before = previous ?? {};
  const added = Object.keys(current).filter((path) => !(path in before)).sort();
  const removed = Object.keys(before).filter((path) => !(path in current)).sort();
  const changed = Object.keys(current)
    .filter((path) => path in before && before[path] !== current[path])
    .sort();

  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return { drifted: false, added, removed, changed };
  }

  const parts: string[] = [];
  if (changed.length > 0) parts.push(`${changed.length} edited`);
  if (added.length > 0) parts.push(`${added.length} added`);
  if (removed.length > 0) parts.push(`${removed.length} removed`);
  return { drifted: true, added, removed, changed, reason: parts.join(", ") };
}

/** The stamp stored on the index, or null when it was never stamped or will not parse. */
export function parseFingerprint(raw: string | null): SourceFingerprint | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as SourceFingerprint;
  } catch {
    // A stamp that will not parse is a stamp we cannot trust; treating it as absent rebuilds, which
    // is always safe for a projection.
    return null;
  }
}

/** Markdown files in a directory, sorted. A directory that does not exist yields nothing. */
async function listFiles(dir: string, extensions: readonly string[]): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext)))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Subdirectories of a directory, sorted. */
async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

/**
 * A project's decisions and knowledge files where they lie: with shared pages the repository's, then the
 * workspace's own under other names. With a line at fault neither, so that nothing stands in for them.
 * Underscore files (the scaffold's _template.md) are not pages, as everywhere else knowledge is read.
 */
async function recordFiles(rootDir: string, base: string, project: string): Promise<{ folder: string; kind: "decision" | "knowledge"; file: string }[]> {
  const roots = { rootDir, projectsDir: join(rootDir, posix.dirname(base)), codebasesDir: join(rootDir, "codebases") };
  let records;
  try {
    records = await sharedRecords(roots, project);
  } catch (error) {
    if (error instanceof PlaceFault) return [];
    throw error;
  }
  const places = [
    ...(records?.shared.cloned ? [relative(rootDir, records.shared.folder).split(sep).join("/")] : []),
    base,
  ];
  const found: { folder: string; kind: "decision" | "knowledge"; file: string }[] = [];
  for (const [kind, name] of [["decision", "decisions"], ["knowledge", KNOWLEDGE_DIR]] as const) {
    const taken = new Set<string>();
    for (const place of places) {
      const folder = posix.join(place, name);
      for (const file of await listFiles(join(rootDir, folder), [".md"])) {
        if (kind === "knowledge" && file.startsWith("_")) continue;
        // Both indexes are read: each holds the answers of its own pages.
        if (file !== INDEX_FILE && taken.has(file)) continue;
        taken.add(file);
        found.push({ folder, kind, file });
      }
    }
  }
  return found;
}

/**
 * The memory index is a table of contents over the memory files, not a fact of its own. Deriving it
 * would add a node named after the index and edges to every memory it lists, which says nothing the
 * files do not already say.
 */
const MEMORY_INDEX = "MEMORY.md";

/**
 * Read every source the graph is derived from, classified by where it sits.
 *
 * Enumeration is sorted at every level so two runs over an unchanged tree hand the deriver the same
 * list in the same order. Paths are repo-relative and POSIX-separated, because they end up in the
 * index as citations and an index that reads differently on Windows is an index that drifts by
 * platform.
 *
 * Workspace mode passes the mounted workspaces: every workspace's projects folder is read into the
 * one graph, each project's sources carrying the workspace that holds it, and paths stay relative to
 * the root so a citation still opens. A project name found in two workspaces is a conflict and stops
 * the pass, because the graph names a project by its name alone and would merge the two. Legacy mode
 * passes nothing and reads domains/{domain}/projects as it always did.
 *
 * The personal layer follows the same split. Workspace mode reads each workspace's memory folder and
 * its decisions folder (the operator's own decisions, which belong to no project), every source
 * carrying its workspace. Legacy mode reads assistant/memory and no personal decisions, as before.
 *
 * The learned conventions are read from each layer's file, a workspace's carrying its name.
 */
export async function collectSources(
  rootDir: string,
  domain: string,
  workspaces?: readonly WorkspaceFolder[],
  conventions?: readonly Layer[],
): Promise<GraphSource[]> {
  const sources: GraphSource[] = [];

  const boundaryOf = new Map((workspaces ?? []).map((workspace) => [workspace.name, workspace.boundary]));
  const readSource = async (relative: string, kind: GraphSource["kind"], project?: string, workspace?: string): Promise<void> => {
    const boundary = workspace === undefined ? undefined : boundaryOf.get(workspace);
    const content = await readFile(join(rootDir, relative), "utf-8");
    sources.push({
      path: relative,
      kind,
      content,
      ...(project ? { project } : {}),
      ...(workspace ? { workspace } : {}),
      ...(boundary ? { boundary } : {}),
    });
  };

  const folders: { workspace?: string; projectsRel: string }[] =
    workspaces === undefined
      ? [{ projectsRel: posix.join("domains", domain, "projects") }]
      : workspaces.map((workspace) => ({
          workspace: workspace.name,
          projectsRel: relative(rootDir, workspace.projectsDir).split(sep).join("/"),
        }));

  const holders = new Map<string, string[]>();
  const projectList: { project: string; projectsRel: string; workspace?: string }[] = [];
  for (const folder of folders) {
    for (const project of await listDirs(join(rootDir, folder.projectsRel))) {
      holders.set(project, [...(holders.get(project) ?? []), folder.workspace ?? "main"]);
      projectList.push({ project, ...folder });
    }
  }
  for (const [project, names] of holders) {
    if (names.length > 1) throw new ProjectConflictError(project, names);
  }

  for (const { project, projectsRel, workspace } of projectList) {
    const base = posix.join(projectsRel, project);
    const read = (relative: string, kind: GraphSource["kind"], owner?: string): Promise<void> => readSource(relative, kind, owner, workspace);

    if (await fileExists(join(rootDir, base, "project.md"))) {
      await read(posix.join(base, "project.md"), "project", project);
    }
    for (const file of await listFiles(join(rootDir, base, "specs"), [".md"])) {
      await read(posix.join(base, "specs", file), "spec", project);
    }
    for (const file of await listFiles(join(rootDir, base, "plans"), [".md"])) {
      await read(posix.join(base, "plans", file), "plan", project);
    }
    const records = await recordFiles(rootDir, base, project);
    for (const { folder, kind, file } of records) {
      if (kind === "decision") await read(posix.join(folder, file), "decision", project);
    }
    for (const file of await listFiles(join(rootDir, base, "state", "milestones"), [".yaml", ".yml"])) {
      await read(posix.join(base, "state", "milestones", file), "milestone", project);
    }
    if (await fileExists(join(rootDir, base, "state", "history.yaml"))) {
      await read(posix.join(base, "state", "history.yaml"), "ledger", project);
    }
    for (const { folder, kind, file } of records) {
      if (kind === "knowledge") await read(posix.join(folder, file), file === INDEX_FILE ? "knowledge-index" : "knowledge-page", project);
    }
  }

  if (workspaces === undefined) {
    for (const file of await listFiles(join(rootDir, "assistant", "memory"), [".md"])) {
      if (file === MEMORY_INDEX) continue;
      await readSource(posix.join("assistant", "memory", file), "memory");
    }
  } else {
    for (const workspace of workspaces) {
      const personalRel = relative(rootDir, workspace.personalDir ?? dirname(workspace.projectsDir)).split(sep).join("/");
      for (const file of await listFiles(join(rootDir, personalRel, "memory"), [".md"])) {
        if (file === MEMORY_INDEX) continue;
        await readSource(posix.join(personalRel, "memory", file), "memory", undefined, workspace.name);
      }
      for (const file of await listFiles(join(rootDir, personalRel, "decisions"), [".md"])) {
        await readSource(posix.join(personalRel, "decisions", file), "personal-decision", undefined, workspace.name);
      }
    }
  }

  for (const layer of conventions ?? layersOf(legacyInstance(rootDir, domain), rootDir, "conventions")) {
    const conventionsRel = relative(rootDir, layer.path).split(sep).join("/");
    if (await fileExists(layer.path)) await readSource(conventionsRel, "conventions", undefined, layer.workspace);
  }

  return sources;
}

export interface RefreshOptions {
  readonly rootDir: string;
  readonly domain: string;
  /** Absolute path to the index. Defaults to the canonical location under the assistant tree. */
  readonly dbPath?: string;
  /** Report what would happen without writing. */
  readonly dryRun?: boolean;
  /** Rebuild even when nothing drifted. */
  readonly force?: boolean;
  /** Workspace mode: the mounted workspaces, whose projects all go into the one graph. Absent means legacy mode. */
  readonly workspaces?: readonly WorkspaceFolder[];
  /** The layers of the learned conventions (workspaces/layers.ts). Absent means the root's own file, as in legacy mode. */
  readonly conventions?: readonly Layer[];
}

export interface RefreshReport {
  readonly index: string;
  readonly refreshed: boolean;
  readonly reason?: string;
  readonly sources: number;
  readonly drift: GraphDrift;
  readonly counts?: { entities: number; relations: number; aliases: number };
  readonly skipped?: readonly SkippedSource[];
}

/**
 * Rebuild the index from the tree, unless nothing moved.
 *
 * The skipped list travels back with the report rather than being logged and forgotten: a source the
 * deriver could not read is the one thing a refresh knows that nobody else does, and FR-001 requires
 * it counted rather than dropped.
 */
export async function refreshGraph(options: RefreshOptions): Promise<RefreshReport> {
  const dbPath = options.dbPath ?? join(options.rootDir, GRAPH_DB_PATH);
  const sources = await collectSources(options.rootDir, options.domain, options.workspaces, options.conventions);
  const fingerprint = { ...fingerprintSources(sources), ...fingerprintKinds(options.rootDir, options.workspaces) };

  const db = openGraphDb(dbPath);
  try {
    const drift = detectSourceDrift(parseFingerprint(readMeta(db, FINGERPRINT_KEY)), fingerprint);

    if (!drift.drifted && !options.force) {
      return { index: dbPath, refreshed: false, reason: "already current", sources: sources.length, drift };
    }

    const graph = deriveGraph(sources);

    if (options.dryRun) {
      return {
        index: dbPath,
        refreshed: false,
        reason: "dry run",
        sources: sources.length,
        drift,
        skipped: graph.skipped,
      };
    }

    persistGraph(db, graph);
    writeMeta(db, FINGERPRINT_KEY, JSON.stringify(fingerprint));

    return {
      index: dbPath,
      refreshed: true,
      sources: sources.length,
      drift,
      counts: graphCounts(db),
      skipped: graph.skipped,
    };
  } finally {
    db.close();
  }
}
