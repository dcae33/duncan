import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { LARGEST_FILE, TEXT_FILE, findMovedMentions, recordFolder, type RecordKinds, type StaleMention, type StaleRecords } from "../instance-migration/stale-paths.js";
import { RECEIPT_FILE } from "../instance-migration/plan.js";
import { SUPPORTED_TOOLS } from "../self-improving/init-files.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { WRAPPER_TARGETS, reconcileWrappers } from "../self-improving/skill-wrappers.js";
import {
  INSTANCE_FILE,
  InstanceError,
  WORKSPACE_FILE,
  loadInstance,
  parseInstanceFile,
  parseWorkspaceFile,
  serializeInstanceFile,
  type Boundary,
  type InstanceFile,
  type LoadedInstance,
  type LoadedWorkspace,
} from "./instance.js";
import { resolveNamedItems } from "./layers.js";
import { listProjects } from "./resolve.js";
import { SETTINGS_FILE } from "./settings.js";

/**
 * Retiring a workspace and bringing it back: workspace-unmount removes an entry from instance.yaml and
 * workspace-mount adds one for a folder already there. Neither creates, moves or deletes anything in a
 * workspace folder, runs git, or writes any file but instance.yaml and the generated wrappers. Config-free:
 * the root and the engine folder arrive as arguments, so the tests run on a temp tree.
 */

/** A refusal named by its reason, which the answer's error starts with. Also used by the project move. */
export class WorkspaceRefusal extends Error {
  constructor(
    readonly refusal: string,
    detail: string,
  ) {
    super(`${refusal}: ${detail}`);
    this.name = "WorkspaceRefusal";
  }
}

/** A live file that names a moved path, with what each mention resolves to now. */
export interface LiveMentions {
  file: string;
  mentions: StaleMention[];
}

export interface MovedPathScan {
  files: LiveMentions[];
  records: StaleRecords[];
}

/** Paths from the root, forward slashes. */
const fromRoot = (rootDir: string, path: string): string => relative(rootDir, path).split(sep).join("/");

/** The regular files under a folder, links not followed, without git's folder and installed packages. */
export function filesUnder(folder: string): string[] {
  const found: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (entry.isDirectory()) visit(join(current, entry.name));
      else if (entry.isFile()) found.push(join(current, entry.name));
    }
  };
  if (existsSync(folder) && statSync(folder).isDirectory()) visit(folder);
  return found;
}

const filesIn = (folder: string): string[] =>
  existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(folder, entry.name)) : [];

/** A workspace's memory folder and top files, which the project move and the mounting read. */
export function memoryAndTopFiles(workspace: Pick<LoadedWorkspace, "dir">): string[] {
  return [...filesUnder(join(workspace.dir, "memory")), ...filesIn(workspace.dir)];
}

/** The agents folder of each host the product writes for, at the root. */
const AGENT_FOLDERS = [".claude/agents", ".gemini/agents"];

/** The files the product ships into an agents folder: its readme and the examples. */
const SHIPPED_AGENT_FILE = /^(README|.+\.example)\.md$/;

/** The agent files of the operator's own: those directly under the hosts' agents folders, without the ones the product ships. */
export function operatorAgentFiles(rootDir: string): string[] {
  return AGENT_FOLDERS.flatMap((folder) => filesIn(join(rootDir, folder))).filter((file) => !SHIPPED_AGENT_FILE.test(basename(file)));
}

/** Every file of each workspace and the operator's own agent files: the live files the upgrade and engine-paths read, records among them for the scan to count. */
export function liveFiles(rootDir: string, workspaces: ReadonlyArray<Pick<LoadedWorkspace, "dir">>): string[] {
  return [...workspaces.flatMap((workspace) => filesUnder(workspace.dir)), ...operatorAgentFiles(rootDir)];
}

const hostSettingsFiles = (rootDir: string): string[] => filesIn(join(rootDir, ".claude")).filter((file) => /settings[^/]*\.json$/.test(file));

/** The root's own files: those at its top and the host's settings files. */
export function rootOwnFiles(rootDir: string): string[] {
  return [...filesIn(rootDir), ...hostSettingsFiles(rootDir)];
}

/** The names at an install's top that the engine reads or writes: the instance file, the settings, the migration receipt, the launcher and the init files at the top. */
const ENGINE_TOP_FILES: ReadonlySet<string> = new Set([
  INSTANCE_FILE,
  SETTINGS_FILE,
  RECEIPT_FILE,
  LAUNCHER_FILE,
  ...SUPPORTED_TOOLS.map((tool) => tool.outputFile).filter((file) => !file.includes("/")),
]);

/** The root's files the engine reads or writes, which the upgrade lists, so a file a person left at the top is not taken for the instance's; the host's settings files stay. */
export function rootEngineFiles(rootDir: string): string[] {
  return [...filesIn(rootDir).filter((file) => ENGINE_TOP_FILES.has(basename(file))), ...hostSettingsFiles(rootDir)];
}

/**
 * Read the files for mentions of the moved paths in a table. A file in a record folder is counted under
 * its folder and not listed, as the migration does; any other is listed with its lines. Reads only.
 */
export async function scanForMovedPaths(rootDir: string, table: ReadonlyMap<string, string>, files: readonly string[], kinds: RecordKinds = {}): Promise<MovedPathScan> {
  const result: MovedPathScan = { files: [], records: [] };
  const counted = new Map<string, StaleRecords>();
  for (const path of [...new Set(files)].sort()) {
    const shown = fromRoot(rootDir, path);
    if (!TEXT_FILE.test(path) || lstatSync(path).size > LARGEST_FILE) continue;
    const mentions = findMovedMentions(await readFile(path, "utf-8"), table, { rootPrefix: rootDir });
    if (mentions.length === 0) continue;
    const folder = recordFolder(shown, kinds);
    if (folder === undefined) {
      result.files.push({ file: shown, mentions });
      continue;
    }
    const record = counted.get(folder) ?? { folder, files: 0, mentions: 0 };
    record.files += 1;
    record.mentions += mentions.length;
    counted.set(folder, record);
  }
  result.records = [...counted.values()].sort((left, right) => (left.folder < right.folder ? -1 : 1));
  return result;
}

/** The record files of a workspace, at any depth, which are counted and never listed. */
export const recordFiles = (workspace: Pick<LoadedWorkspace, "dir">, rootDir: string): string[] =>
  filesUnder(workspace.dir).filter((file) => recordFolder(fromRoot(rootDir, file)) !== undefined);

function readInstanceFile(rootDir: string): InstanceFile {
  const path = join(rootDir, INSTANCE_FILE);
  if (!existsSync(path)) throw new WorkspaceRefusal("no instance file", `${INSTANCE_FILE} does not exist at the root; workspace-init creates the first workspace`);
  try {
    return parseInstanceFile(readFileSync(path, "utf-8"));
  } catch (error) {
    if (error instanceof InstanceError) throw new WorkspaceRefusal("instance file invalid", error.issues.join("; "));
    throw error;
  }
}

const writeInstanceFile = (rootDir: string, instance: InstanceFile): Promise<void> => writeFile(join(rootDir, INSTANCE_FILE), serializeInstanceFile(instance), "utf-8");

export interface UnmountInput {
  name: string;
  /** The default workspace afterwards. Required when the unmounted one is the default. */
  default?: string;
}

export interface UnmountResult {
  name: string;
  /** The folder as written in instance.yaml, left on disk as it was. */
  path: string;
  default: string;
  /** Projects of the folder that no command reads any more. */
  projects: number;
  removedWrappers: string[];
  /** Live files of the remaining workspaces and of the root that name a path under the folder. */
  stale: { file: string; mentions: { line: number; mention: string }[] }[];
  /** Mentions in record folders, counted and never listed. */
  records: StaleRecords[];
}

export interface MountOptions {
  domain: string;
  engineDir: string;
}

export async function unmountWorkspace(rootDir: string, input: UnmountInput, options: MountOptions): Promise<UnmountResult> {
  const file = readInstanceFile(rootDir);
  const entry = file.workspaces.find((candidate) => candidate.name === input.name);
  if (entry === undefined) throw new WorkspaceRefusal("unknown workspace", `"${input.name}" is not mounted (mounted: ${file.workspaces.map((candidate) => candidate.name).join(", ")})`);
  const remaining = file.workspaces.filter((candidate) => candidate.name !== input.name);
  if (remaining.length === 0) throw new WorkspaceRefusal("last mounted workspace", `"${input.name}" is the only workspace; an instance keeps at least one`);
  if (input.default !== undefined && !remaining.some((candidate) => candidate.name === input.default)) {
    throw new WorkspaceRefusal("new default not mounted", `"${input.default}" is not one of the workspaces that stay (${remaining.map((candidate) => candidate.name).join(", ")})`);
  }
  if (file.default === input.name && input.default === undefined) {
    throw new WorkspaceRefusal("default workspace without a new default", `"${input.name}" is the default; name another mounted workspace as default`);
  }

  const before = loadInstance(rootDir, options.domain);
  const projects = listProjects(before).filter((ref) => ref.workspace === input.name).length;
  const folder = resolve(rootDir, entry.path);

  await writeInstanceFile(rootDir, { ...file, default: input.default ?? file.default, workspaces: remaining });
  const after = loadInstance(rootDir, options.domain);
  const { removed } = await reconcileWrappers(rootDir, options.engineDir, resolveNamedItems(after, options.engineDir, "skills"));

  const path = fromRoot(rootDir, folder);
  const table = new Map([[path, path]]);
  const scan = await scanForMovedPaths(rootDir, table, [
    ...after.workspaces.flatMap((workspace) => [...memoryAndTopFiles(workspace), ...recordFiles(workspace, rootDir)]),
    ...rootOwnFiles(rootDir),
  ]);
  return {
    name: input.name,
    path: entry.path,
    default: after.default,
    projects,
    removedWrappers: removed.map((wrapper) => fromRoot(rootDir, wrapper)),
    stale: scan.files.map((live) => ({ file: live.file, mentions: live.mentions.map(({ line, mention }) => ({ line, mention })) })),
    records: scan.records,
  };
}

export interface MountInput {
  /** An existing workspace folder inside the root, relative to it or absolute. */
  path: string;
  default?: boolean;
}

export interface MountResult {
  name: string;
  path: string;
  boundary: Boundary;
  default: string;
  projects: number;
  /** The wrappers of the mounted workspace's skills. */
  writtenWrappers: string[];
}

export async function mountWorkspace(rootDir: string, input: MountInput, options: MountOptions): Promise<MountResult> {
  const file = readInstanceFile(rootDir);
  const folder = resolve(rootDir, input.path);
  const path = fromRoot(rootDir, folder);
  if (path === "" || path === ".." || path.startsWith("../")) throw new WorkspaceRefusal("folder outside the root", `"${input.path}" must be a folder inside the root`);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new WorkspaceRefusal("folder missing", `"${input.path}" is not a folder`);
  const metaPath = join(folder, WORKSPACE_FILE);
  if (!existsSync(metaPath)) throw new WorkspaceRefusal("workspace.yaml missing", `"${path}" has no ${WORKSPACE_FILE}`);
  let meta;
  try {
    meta = parseWorkspaceFile(readFileSync(metaPath, "utf-8"), `${path}/${WORKSPACE_FILE}`);
  } catch (error) {
    if (error instanceof InstanceError) throw new WorkspaceRefusal("workspace.yaml invalid", error.issues.join("; "));
    throw error;
  }
  const mountedAt = file.workspaces.find((entry) => fromRoot(rootDir, resolve(rootDir, entry.path)) === path);
  if (mountedAt !== undefined) throw new WorkspaceRefusal("path already mounted", `"${path}" is the folder of workspace "${mountedAt.name}"`);
  if (file.workspaces.some((entry) => entry.name === meta.name)) throw new WorkspaceRefusal("name already mounted", `a workspace named "${meta.name}" is already mounted`);

  const candidate: LoadedWorkspace = {
    name: meta.name,
    sphere: meta.sphere,
    boundary: meta.boundary,
    path,
    dir: folder,
    projectsDir: join(folder, "projects"),
    personalDir: folder,
  };
  const held = listProjects({ mode: "instance", rootDir, default: meta.name, workspaces: [candidate] } satisfies LoadedInstance);
  const mounted = listProjects(loadInstance(rootDir, options.domain));
  const clash = held.find((ref) => mounted.some((other) => other.project === ref.project));
  if (clash !== undefined) {
    const holder = mounted.find((other) => other.project === clash.project);
    throw new WorkspaceRefusal("project name already held", `project "${clash.project}" is held by mounted workspace "${holder?.workspace}"; a name held by two workspaces has no clear home`);
  }

  await writeInstanceFile(rootDir, { ...file, default: input.default === true ? meta.name : file.default, workspaces: [...file.workspaces, { name: meta.name, path }] });
  const after = loadInstance(rootDir, options.domain);
  const skills = resolveNamedItems(after, options.engineDir, "skills");
  const { written } = await reconcileWrappers(rootDir, options.engineDir, skills);
  const own = new Set(skills.items.filter((item) => item.workspace === meta.name).flatMap((item) => WRAPPER_TARGETS.map((target) => target.outputPath(item.name))));
  return {
    name: meta.name,
    path,
    boundary: meta.boundary,
    default: after.default,
    projects: held.length,
    writtenWrappers: written.map((wrapper) => fromRoot(rootDir, wrapper)).filter((wrapper) => own.has(wrapper)),
  };
}
