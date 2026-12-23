import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { CHECKS_DIR } from "../workspaces/benchmark-places.js";
import { MANIFEST_FILE, compileManifest, loadManifest, type Classification, type PathClassifier } from "../product/manifest.js";
import { isLeftOut } from "../release/stage.js";
import { readRecord, type ReleaseFileEntry } from "../release/record.js";
import { HOST_SETTINGS_FILE } from "../self-improving/host-settings.js";
import { SUPPORTED_TOOLS } from "../self-improving/init-files.js";
import { CURSOR_COMMANDS_HOME, GEMINI_COMMANDS_HOME, SKILLS_WRAPPER_HOME } from "../self-improving/skill-wrappers.js";
import { INSTANCE_FILE, loadInstance, type Boundary, type LoadedInstance } from "../workspaces/instance.js";
import { launchRegistryPath } from "../workspaces/launch-registry.js";

/**
 * What every file of an old instance is. The old root is read file by file, tracked or not, without
 * following links and without running git, and each file gets one answer. Whole trees (a workspace,
 * the codebases, the machine data) are one entry each with their count and size. Nothing here writes.
 */

export class InventoryError extends Error {
  constructor(
    message: string,
    readonly unclassified: string[] = [],
  ) {
    super(message);
    this.name = "InventoryError";
  }
}

export const DOMAIN = "it";

/** The night's standing jobs sit inside the machine data and are carried, not copied. */
/** The host's own settings file, which the migration carries entries into. */
export const LOCAL_SETTINGS_FILE = ".claude/settings.local.json";

/** An environment file at the root: .env, and that name followed by a dot and more. */
const ENVIRONMENT_FILE = /^\.env(?:\..+)?$/;

export const COMPILED_CACHE_REASON = "a compiled cache the interpreter writes again";

/** The folder named __pycache__ a path lies in, else the path itself when it is a .pyc file. */
export function compiledCacheOf(path: string): string | undefined {
  const segments = path.split("/");
  const folder = segments.indexOf("__pycache__");
  if (folder !== -1) return segments.slice(0, folder + 1).join("/");
  return path.endsWith(".pyc") ? path : undefined;
}

const HOST_LOCK_FILE = ".claude/scheduled_tasks.lock";

export const STANDING_JOBS_FILE = "assistant/night-shift/standing.yaml";

export type FileClass =
  | "engine"
  | "changed-engine"
  | "left-by-release-rule"
  | "generated"
  | "instance"
  | "carried"
  | "left"
  | "unmatched";

/** A file whose content is split or merged, and the kind of carry that handles it. */
export type CarriedKind = "conventions" | "settings" | "host-settings" | "local-settings" | "standing-jobs";

export interface InventoryFile {
  path: string;
  class: FileClass;
  reason?: string;
  carried?: CarriedKind;
}

export type TreeKind = "workspace" | "codebases" | "machine-data" | "scratch" | "host-memory" | "left";

export interface TreeEntry {
  path: string;
  kind: TreeKind;
  fileCount: number;
  bytes: number;
  workspace?: string;
  boundary?: Boundary;
  /** A workspace's compiled caches left out of the copy: the folders named __pycache__ and loose .pyc files, from the root. */
  compiledCache?: string[];
  /** How many files of the tree those caches hold. */
  compiledCacheFiles?: number;
  /** A workspace that is a link: the link is copied as it is and the folder it names stays where it is. */
  staysWhereItIs?: string;
  reason?: string;
}

export interface ChangedEngine {
  folders: { folder: string; count: number }[];
  files: string[];
}

export interface Inventory {
  oldRoot: string;
  instance: LoadedInstance;
  files: InventoryFile[];
  trees: TreeEntry[];
  changedEngine: ChangedEngine;
}

export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const posix = (path: string): string => path.split(sep).join("/");

/** A socket or a pipe has no content to copy or compare, and reading one can wait forever. */
function refuseSpecial(entry: { isFile(): boolean; isSymbolicLink(): boolean }, absolute: string): void {
  if (!entry.isFile() && !entry.isSymbolicLink()) {
    throw new InventoryError(`${absolute} is neither a file, a link nor a folder, so it cannot be copied. Stop the program that holds it or remove it, then run again.`);
  }
}

/** Every file and link under a folder, relative to it, forward slashes, without following links. */
export async function listTree(folder: string, skip: (path: string) => boolean = () => false): Promise<{ path: string; size: number }[]> {
  const found: { path: string; size: number }[] = [];
  const visit = async (prefix: string): Promise<void> => {
    for (const entry of await readdir(join(folder, prefix), { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (skip(path)) continue;
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      refuseSpecial(entry, join(folder, path));
      found.push({ path, size: (await lstat(join(folder, path))).size });
    }
  };
  await visit("");
  return found;
}

function hostOwnReason(path: string): string | undefined {
  if (path === LOCAL_SETTINGS_FILE || path.startsWith(`${LOCAL_SETTINGS_FILE}.`)) return "the host's local settings and their backups";
  if (path.startsWith(".claude/agents/")) return "an agent of the operator's own";
  if (path === `domains/${DOMAIN}/benchmarks/${CHECKS_DIR}` || path.startsWith(`domains/${DOMAIN}/benchmarks/${CHECKS_DIR}/`)) return "a task check record, machine data";
  if (path === posix(launchRegistryPath("", DOMAIN))) return "the launch registry, machine data";
  return undefined;
}

/** The paths the generators write again in the new install. */
function generatedReason(path: string): string | undefined {
  if (path === INSTANCE_FILE) return "written new with the same workspaces and default";
  if (SUPPORTED_TOOLS.some((tool) => tool.outputFile === path)) return "a generated init file, written again in the new install";
  for (const home of [SKILLS_WRAPPER_HOME, GEMINI_COMMANDS_HOME, CURSOR_COMMANDS_HOME]) {
    if (path.startsWith(`${home}/`)) return "a generated command wrapper, written again in the new install";
  }
  return undefined;
}

/** What a neutralized path of the manifest is: written again, or a mixed file whose own content is carried. */
function neutralizedAnswer(classification: Classification): Pick<InventoryFile, "class" | "reason" | "carried"> | undefined {
  const { path, neutralized } = classification;
  if (neutralized?.regenerate !== undefined) return { class: "generated", reason: "a derived index, written again in the new install" };
  if (neutralized?.removeSection !== undefined) return { class: "carried", carried: "conventions", reason: "the engine's base stays shipped, the learned sections are carried" };
  if (path === HOST_SETTINGS_FILE) return { class: "carried", carried: "host-settings", reason: "the generated file is written new, the own entries are carried" };
  if (path === "mcp-server/config.json") return { class: "carried", carried: "settings", reason: "the keys that differ from the template are carried" };
  if (path === ".gitignore") return { class: "generated", reason: "the .gitignore of an install is written new" };
  return undefined;
}

interface Released {
  path: string;
  entry: ReleaseFileEntry;
}

async function equalsReleased(oldRoot: string, path: string, released: Released | undefined): Promise<boolean> {
  if (released === undefined) return false;
  const stats = await lstat(join(oldRoot, path));
  if ("link" in released.entry) return stats.isSymbolicLink() && (await readlink(join(oldRoot, path))) === released.entry.link;
  return !stats.isSymbolicLink() && (await hashFile(join(oldRoot, path))) === released.entry.sha256;
}

const LEFT_TREES: { path: string; reason: string }[] = [
  { path: ".git", reason: "the old root's own git folder stays with the old root" },
  { path: "mcp-server/dist", reason: "the built command comes from the archive" },
  { path: "mcp-server/node_modules", reason: "the packages come from the archive" },
];

const WHOLE_TREES: { path: string; kind: TreeKind }[] = [
  { path: "codebases", kind: "codebases" },
  { path: "assistant", kind: "machine-data" },
  { path: ".ai/scratch", kind: "scratch" },
  { path: ".claude/projects", kind: "host-memory" },
];

function changedEngineOf(files: string[]): ChangedEngine {
  const counts = new Map<string, number>();
  for (const path of files) {
    const segments = path.split("/").slice(0, -1).slice(0, 3);
    const folder = segments.length === 0 ? "(root)" : segments.join("/");
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return { folders: [...counts].sort(([left], [right]) => (left < right ? -1 : 1)).map(([folder, count]) => ({ folder, count })), files };
}

/** Whether the folder is an instance with the engine at its root, as the old layout was. */
export function readOldInstance(oldRoot: string): LoadedInstance {
  if (!existsSync(join(oldRoot, INSTANCE_FILE)) || !existsSync(join(oldRoot, MANIFEST_FILE))) {
    throw new InventoryError(`${oldRoot} is not an instance with the engine at its root: it needs ${INSTANCE_FILE} and ${MANIFEST_FILE}. A root from before workspaces has neither: the section "Moving an instance from before workspaces" of docs/guides/upgrading.md gives the route.`);
  }
  return loadInstance(oldRoot, DOMAIN);
}

/**
 * Give every file of the old root one answer. A file that matches no rule is returned as unmatched,
 * for the placements to settle or the plan to refuse. The release record of the engine folder says what the archive ships.
 */
export async function takeInventory(oldRoot: string, engineDir: string): Promise<Inventory> {
  const instance = readOldInstance(oldRoot);
  const record = readRecord(engineDir);
  if (record === null) throw new InventoryError(`The engine folder ${engineDir} has no release record, so the old engine files cannot be compared with a release.`);
  const released = new Map(record.files.map((entry) => [entry.path, { path: entry.path, entry }]));
  const classify: PathClassifier = compileManifest(await loadManifest(oldRoot));

  const trees: TreeEntry[] = [];
  const files: InventoryFile[] = [];
  const changed: string[] = [];

  const wholeTrees = new Map<string, { kind: TreeKind; reason?: string; workspace?: string; boundary?: Boundary }>([
    ...LEFT_TREES.map(({ path, reason }): [string, { kind: TreeKind; reason: string }] => [path, { kind: "left", reason }]),
    ...WHOLE_TREES.map(({ path, kind }): [string, { kind: TreeKind }] => [path, { kind }]),
    ...instance.workspaces.map((workspace): [string, { kind: TreeKind; workspace: string; boundary: Boundary }] => [posix(relative(oldRoot, workspace.dir)), { kind: "workspace", workspace: workspace.name, boundary: workspace.boundary }]),
  ]);

  const takeTree = async (path: string, description: { kind: TreeKind; reason?: string; workspace?: string; boundary?: Boundary }): Promise<void> => {
    const absolute = join(oldRoot, path);
    const base = { path, ...description };
    if ((await lstat(absolute)).isSymbolicLink()) {
      trees.push({ ...base, fileCount: 1, bytes: 0, staysWhereItIs: await realpath(absolute).catch(() => readlink(absolute)) });
      return;
    }
    const listed = await listTree(absolute, (inside) => `${path}/${inside}` === STANDING_JOBS_FILE);
    const caches = description.kind === "workspace" ? listed.filter((file) => compiledCacheOf(file.path) !== undefined) : [];
    const cacheFolders = [...new Set(caches.map((file) => `${path}/${compiledCacheOf(file.path)}`))].sort();
    trees.push({ ...base, fileCount: listed.length, bytes: listed.reduce((sum, file) => sum + file.size, 0), ...(caches.length === 0 ? {} : { compiledCache: cacheFolders, compiledCacheFiles: caches.length }) });
  };

  const classifyFile = async (path: string): Promise<void> => {
    const generated = generatedReason(path);
    if (generated !== undefined) return void files.push({ path, class: "generated", reason: generated });
    const classification = classify(path);
    if (classification.class === "engine") {
      if (isLeftOut(path)) return void files.push({ path, class: "left-by-release-rule", reason: "the archive leaves out the source with its tests and the build settings" });
      if (await equalsReleased(oldRoot, path, released.get(path))) return void files.push({ path, class: "engine" });
      changed.push(path);
      return void files.push({ path, class: "changed-engine", reason: released.has(path) ? "differs from the released file" : "not in the release" });
    }
    if (classification.class === "neutralized") {
      const answer = neutralizedAnswer(classification);
      if (answer === undefined) return void files.push({ path, class: "unmatched", reason: "matches no rule: a placement settles it" });
      return void files.push({ path, ...answer });
    }
    if (classification.class === "instance") return void files.push(compiledCacheOf(path) === undefined ? { path, class: "instance" } : { path, class: "left", reason: COMPILED_CACHE_REASON });
    if (path === HOST_LOCK_FILE) return void files.push({ path, class: "left", reason: "the host's lock for scheduled tasks, made again by the host" });
    if (ENVIRONMENT_FILE.test(path)) return void files.push({ path, class: "instance", reason: "an environment file, which an install ignores" });
    const own = hostOwnReason(path);
    if (own === undefined) return void files.push({ path, class: "unmatched", reason: "matches no rule: a placement settles it" });
    if (path === LOCAL_SETTINGS_FILE) return void files.push({ path, class: "carried", carried: "local-settings", reason: own });
    return void files.push({ path, class: "instance", reason: own });
  };

  const visit = async (prefix: string): Promise<void> => {
    for (const entry of await readdir(join(oldRoot, prefix), { withFileTypes: true })) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const tree = wholeTrees.get(path);
      if (tree !== undefined) await takeTree(path, tree);
      else if (entry.isDirectory()) await visit(path);
      else {
        refuseSpecial(entry, join(oldRoot, path));
        await classifyFile(path);
      }
    }
  };
  await visit("");

  if (existsSync(join(oldRoot, STANDING_JOBS_FILE))) files.push({ path: STANDING_JOBS_FILE, class: "carried", carried: "standing-jobs", reason: "the commands that start the engine are rewritten to the launcher" });

  const byPath = (left: { path: string }, right: { path: string }): number => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return { oldRoot, instance, files: files.sort(byPath), trees: trees.sort(byPath), changedEngine: changedEngineOf(changed.sort()) };
}
