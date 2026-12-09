import { existsSync, readFileSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { INSTANCE_FILE, InstanceError, parseInstanceFile } from "../../workspaces/instance.js";
import { SKELETON_FILES, initWorkspace } from "../../workspaces/init.js";
import type { FileOperation, Migration, MigrationContext, MigrationOutcome } from "../registry.js";

/**
 * Migration 001, introduced in engine 1.0.0: a legacy install becomes one workspace.
 *
 * A legacy install keeps its projects under domains/{domain}/projects and its personal files
 * (profile, memory, decisions, growth, tasks, inbox, journal, reports) under assistant/. This
 * migration creates workspace `main` (boundary never-leaves, the default) with workspace-init's
 * skeleton, moves every project and every personal file into it, and rewrites root-relative mentions
 * of the old paths inside the moved markdown and YAML files. Operational data (the activity log,
 * metrics, graph index, night shift, annotations, dashboard) stays under assistant/.
 *
 * It does nothing in an instance that already has workspaces. It is safe to run again after a
 * failure: when instance.yaml lists exactly the workspace this migration creates, the run continues
 * with what is still in the legacy places. Nothing existing is overwritten except a skeleton file
 * that still holds its skeleton text; any other clash is reported as a conflict and refused before
 * the first write. It never runs git: the outcome tells the operator what to commit.
 */

export const MIGRATION_ID = "001-legacy-to-main";
export const WORKSPACE_NAME = "main";
export const WORKSPACE_PATH = "workspaces/main";

/** The personal items of a legacy install, as names under assistant/. */
export const LEGACY_PERSONAL_ITEMS = ["profile.md", "memory", "decisions", "growth", "tasks.md", "inbox", "journal", "reports"] as const;

/** Per-project notes of a legacy install, and where they go inside the project's folder. */
const NOTES_FOLDER = "projects";
const NOTES_HOME = ".personal";

/** What workspace-init creates, so a plan can tell what will already be there when the moves start. */
const SKELETON_DIRECTORIES = ["projects", "areas", "memory", "decisions", "growth", "inbox", "journal", "reports"];
const SKELETON_KEEP = ["projects", "decisions", "journal", "reports"];

const REWRITABLE = /\.(md|ya?ml)$/i;
const REWRITE_SIZE_LIMIT = 4 * 1024 * 1024;

/** What is at a place in the workspace folder, real or about to be created. */
type Entry = { type: "none" } | { type: "dir"; children: string[] } | { type: "file"; content: Buffer };

interface Target {
  inspect(relative: string): Promise<Entry>;
}

/** The folder as it will be once workspace-init has run, for a plan made before it has. */
function skeletonTarget(): Target {
  const files = new Map<string, string>(Object.entries(SKELETON_FILES));
  for (const folder of SKELETON_KEEP) files.set(`${folder}/.gitkeep`, "");
  return {
    async inspect(relative) {
      if (relative === "") return { type: "dir", children: SKELETON_DIRECTORIES };
      const file = files.get(relative);
      if (file !== undefined) return { type: "file", content: Buffer.from(file, "utf-8") };
      const prefix = `${relative}/`;
      const children = new Set<string>();
      for (const path of [...files.keys(), ...SKELETON_DIRECTORIES]) {
        if (path.startsWith(prefix)) children.add(path.slice(prefix.length).split("/")[0]);
      }
      if (SKELETON_DIRECTORIES.includes(relative) || children.size > 0) return { type: "dir", children: [...children] };
      return { type: "none" };
    },
  };
}

/** The workspace folder on disk. */
function diskTarget(rootDir: string): Target {
  return {
    async inspect(relative) {
      const path = join(rootDir, WORKSPACE_PATH, relative);
      try {
        const stats = await lstat(path);
        if (stats.isDirectory()) return { type: "dir", children: await readdir(path) };
        return { type: "file", content: await readFile(path) };
      } catch {
        return { type: "none" };
      }
    },
  };
}

interface MoveStep {
  op: "move";
  /** Absolute source. */
  from: string;
  /** Path inside the workspace folder. */
  to: string;
  /** The target is a skeleton file still holding its skeleton text; replace it. */
  overwrite: boolean;
  isDirectory: boolean;
}
interface DropStep {
  op: "drop";
  from: string;
  /** Why the source goes without being moved. */
  detail: string;
}
interface ConflictStep {
  op: "conflict";
  from: string;
  detail: string;
}
type Step = MoveStep | DropStep | ConflictStep;

interface Analysis {
  /** Projects with a folder of notes under assistant/projects, which moves into the project's .personal folder. */
  notesOf: string[];
  /** Entries of assistant/projects that are no project, which stay where they are. */
  strays: string[];
  /** create: no instance.yaml yet. resume: instance.yaml lists exactly this workspace. skip: nothing to do. */
  mode: "create" | "resume" | "skip";
  /** For skip: why. */
  reason?: string;
  steps: Step[];
  /** Source folders to remove once empty, deepest first. */
  emptied: string[];
}

function relativeToRoot(rootDir: string, absolute: string): string {
  return absolute.slice(rootDir.length + 1).split(/[\\/]/).join("/");
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** Plan one source entry into `to`. A folder meets an existing folder by merging; a file meets an existing file only when it may replace it. */
async function planEntry(from: string, to: string, target: Target, analysis: Analysis, options: { merge: boolean }): Promise<void> {
  const stats = await lstat(from);
  const present = await target.inspect(to);
  if (present.type === "none") {
    analysis.steps.push({ op: "move", from, to, overwrite: false, isDirectory: stats.isDirectory() });
    return;
  }
  if (stats.isDirectory()) {
    if (present.type !== "dir" || !options.merge) {
      analysis.steps.push({ op: "conflict", from, detail: `${WORKSPACE_PATH}/${to} already exists` });
      return;
    }
    for (const child of (await readdir(from)).sort()) {
      await planEntry(join(from, child), `${to}/${child}`, target, analysis, { merge: true });
    }
    analysis.emptied.push(from);
    return;
  }
  if (present.type !== "file") {
    analysis.steps.push({ op: "conflict", from, detail: `${WORKSPACE_PATH}/${to} is a folder, the source is a file` });
    return;
  }
  const content = await readFile(from);
  if (content.equals(present.content)) {
    analysis.steps.push({ op: "drop", from, detail: `identical to ${WORKSPACE_PATH}/${to}` });
    return;
  }
  const skeleton = to.endsWith("/.gitkeep") ? "" : SKELETON_FILES[to];
  if (skeleton !== undefined && present.content.toString("utf-8") === skeleton) {
    analysis.steps.push({ op: "move", from, to, overwrite: true, isDirectory: false });
    return;
  }
  analysis.steps.push({ op: "conflict", from, detail: `${WORKSPACE_PATH}/${to} already exists with different content` });
}

async function projectNames(rootDir: string, domain: string): Promise<string[]> {
  try {
    return (await readdir(join(rootDir, "domains", domain, "projects"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** The target with the projects that still lie under the legacy folder seen as already in place, so a notes folder can be planned into a project's own folders. */
function withLegacyProjects(base: Target, rootDir: string, domain: string, names: string[]): Target {
  return {
    async inspect(relative) {
      const present = await base.inspect(relative);
      const match = /^projects\/([^/]+)(?:\/(.*))?$/.exec(relative);
      if (present.type !== "none" || match === null || !names.includes(match[1])) return present;
      const path = join(rootDir, "domains", domain, "projects", match[1], match[2] ?? "");
      try {
        const stats = await lstat(path);
        return stats.isDirectory() ? { type: "dir", children: await readdir(path) } : { type: "file", content: await readFile(path) };
      } catch {
        return present;
      }
    },
  };
}

/** Which mode applies, and what would move. Reads only. */
async function analyze(context: MigrationContext): Promise<Analysis> {
  const { rootDir, domain } = context;
  const analysis: Analysis = { mode: "create", steps: [], emptied: [], notesOf: [], strays: [] };

  const instancePath = join(rootDir, INSTANCE_FILE);
  if (existsSync(instancePath)) {
    let listed: Array<{ name: string; path: string }>;
    try {
      listed = parseInstanceFile(readFileSync(instancePath, "utf-8")).workspaces;
    } catch (error) {
      if (error instanceof InstanceError) throw new Error(`${INSTANCE_FILE} is invalid, so the migration cannot tell what to do: ${error.issues.join("; ")}`);
      throw error;
    }
    const onlyMain = listed.length === 1 && listed[0].name === WORKSPACE_NAME && listed[0].path.replace(/\\/g, "/").replace(/\/+$/, "") === WORKSPACE_PATH;
    if (!onlyMain) return { ...analysis, mode: "skip", reason: `${INSTANCE_FILE} already lists workspaces` };
    analysis.mode = "resume";
  }

  let target: Target;
  if (analysis.mode === "create") {
    target = skeletonTarget();
    const folder = join(rootDir, WORKSPACE_PATH);
    if (await exists(folder)) {
      const children = await readdir(folder).catch(() => ["(not a folder)"]);
      if (children.length > 0) analysis.steps.push({ op: "conflict", from: folder, detail: `${WORKSPACE_PATH} exists and is not empty, so workspace main cannot be created there` });
    }
  } else {
    target = diskTarget(rootDir);
  }

  const projects = await projectNames(rootDir, domain);
  for (const name of projects) {
    await planEntry(join(rootDir, "domains", domain, "projects", name), `projects/${name}`, target, analysis, { merge: false });
  }
  for (const item of LEGACY_PERSONAL_ITEMS) {
    const from = join(rootDir, "assistant", item);
    if (await exists(from)) await planEntry(from, item, target, analysis, { merge: true });
  }

  const notesFolder = join(rootDir, "assistant", NOTES_FOLDER);
  const projectTarget = withLegacyProjects(target, rootDir, domain, projects);
  const notes = await readdir(notesFolder, { withFileTypes: true }).catch(() => []);
  for (const entry of notes.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    if (entry.isDirectory() && (await projectTarget.inspect(`projects/${entry.name}`)).type === "dir") {
      await planEntry(join(notesFolder, entry.name), `projects/${entry.name}/${NOTES_HOME}`, projectTarget, analysis, { merge: true });
      analysis.notesOf.push(entry.name);
    } else analysis.strays.push(`assistant/${NOTES_FOLDER}/${entry.name}`);
  }
  if (notes.length > 0) analysis.emptied.push(notesFolder);

  if (analysis.mode === "resume" && analysis.steps.length === 0) {
    return { ...analysis, mode: "skip", reason: `${WORKSPACE_PATH} is in place and nothing is left in the legacy locations` };
  }
  return analysis;
}

// ---------------------------------------------------------------------------
// Path rewriting
// ---------------------------------------------------------------------------

/**
 * The mentions to rewrite: a root-relative path to the legacy projects folder or to one of the
 * personal items, not part of a longer path (so an absolute path, or a path that continues, is left).
 * A leading ./ is kept.
 */
function mentionPattern(domain: string, notesOf: readonly string[]): RegExp {
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const items = LEGACY_PERSONAL_ITEMS.map(escape).join("|");
  const notes = [...notesOf].sort((left, right) => right.length - left.length).map(escape).join("|");
  const notesBranch = notes === "" ? "" : `|assistant/${NOTES_FOLDER}/(?<notes>${notes})`;
  return new RegExp(`(?<![\\w./~-])(\\./)?(?:domains/${escape(domain)}/projects|assistant/(?<item>${items})${notesBranch})(?![\\w-]|\\.\\w)`, "g");
}

/** The text with every legacy mention pointing at the workspace instead, and how many were rewritten. The notes of the named projects go to the projects' .personal folders. */
export function rewriteMentions(text: string, domain: string, notesOf: readonly string[] = []): { text: string; count: number } {
  let count = 0;
  const rewritten = text.replace(mentionPattern(domain, notesOf), (...found) => {
    const { item, notes } = found[found.length - 1] as { item?: string; notes?: string };
    const dotSlash = found[1] as string | undefined;
    count += 1;
    if (notes !== undefined) return `${dotSlash ?? ""}${WORKSPACE_PATH}/projects/${notes}/${NOTES_HOME}`;
    return `${dotSlash ?? ""}${WORKSPACE_PATH}/${item === undefined ? "projects" : item}`;
  });
  return { text: rewritten, count };
}

async function filesBeneath(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await filesBeneath(path)));
    else found.push(path);
  }
  return found.sort();
}

async function readRewritable(path: string): Promise<string | null> {
  if (!REWRITABLE.test(path)) return null;
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size > REWRITE_SIZE_LIMIT) return null;
  return readFile(path, "utf-8");
}

/** The files a move step puts in the workspace, as (source, workspace-relative target). */
async function filesOfMove(step: MoveStep): Promise<Array<{ from: string; to: string }>> {
  if (!step.isDirectory) return [{ from: step.from, to: step.to }];
  const files = await filesBeneath(step.from);
  return files.map((file) => ({ from: file, to: `${step.to}/${file.slice(step.from.length + 1).split(/[\\/]/).join("/")}` }));
}

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

async function plan(context: MigrationContext): Promise<FileOperation[]> {
  const analysis = await analyze(context);
  if (analysis.mode === "skip") return [];
  const { rootDir, domain } = context;
  const operations: FileOperation[] = [];
  if (analysis.mode === "create") {
    operations.push({ kind: "create", path: WORKSPACE_PATH, detail: "workspace main (sphere main, boundary never-leaves) with workspace-init's skeleton" });
    operations.push({ kind: "create", path: INSTANCE_FILE, detail: "lists workspace main as the default" });
  }
  const rewrites: FileOperation[] = [];
  for (const step of analysis.steps) {
    const from = relativeToRoot(rootDir, step.from);
    if (step.op === "conflict") {
      operations.push({ kind: "conflict", path: from, detail: step.detail });
    } else if (step.op === "drop") {
      operations.push({ kind: "remove", path: from, detail: step.detail });
    } else {
      operations.push({
        kind: "move",
        path: from,
        to: `${WORKSPACE_PATH}/${step.to}`,
        ...(step.overwrite ? { detail: "replaces the untouched skeleton file" } : {}),
      });
      for (const file of await filesOfMove(step)) {
        const text = await readRewritable(file.from);
        if (text === null) continue;
        const { count } = rewriteMentions(text, domain, analysis.notesOf);
        if (count > 0) rewrites.push({ kind: "rewrite", path: `${WORKSPACE_PATH}/${file.to}`, detail: `${count} mention${count === 1 ? "" : "s"} of the old paths` });
      }
    }
  }
  return [...operations, ...rewrites];
}

/** Rename, falling back to copy-and-remove when the two places are on different devices. */
async function moveEntry(from: string, to: string): Promise<void> {
  await mkdir(join(to, ".."), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true });
  }
}

async function apply(context: MigrationContext): Promise<MigrationOutcome> {
  const { rootDir, domain } = context;
  const first = await analyze(context);
  if (first.mode === "skip") return { changed: [], needsOperator: [] };

  const conflicts = first.steps.filter((step): step is ConflictStep => step.op === "conflict");
  if (conflicts.length > 0) {
    const lines = conflicts.map((step) => `${relativeToRoot(rootDir, step.from)}: ${step.detail}`);
    throw new Error(`Refusing to start, nothing was changed. ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}:\n${lines.join("\n")}`);
  }

  const changed: string[] = [];
  if (first.mode === "create") {
    const created = await initWorkspace(
      rootDir,
      { name: WORKSPACE_NAME, sphere: WORKSPACE_NAME, boundary: "never-leaves", description: "Created from the legacy layout by upgrade migration 001" },
      { domain },
    );
    changed.push(INSTANCE_FILE, created.path);
  }

  // The skeleton now exists on disk, so the moves are planned again against the real folder.
  const second = await analyze(context);
  if (second.steps.some((step) => step.op === "conflict")) {
    throw new Error("The workspace skeleton changed under the migration; run upgrade again");
  }
  let rewritten = 0;
  const rewrittenFiles: string[] = [];
  for (const step of second.steps) {
    if (step.op === "conflict") continue;
    if (step.op === "drop") {
      await rm(step.from);
      changed.push(relativeToRoot(rootDir, step.from));
      continue;
    }
    const destination = join(rootDir, WORKSPACE_PATH, step.to);
    if (step.overwrite) await rm(destination);
    await moveEntry(step.from, destination);
    changed.push(`${relativeToRoot(rootDir, step.from)} -> ${WORKSPACE_PATH}/${step.to}`);
    const files = step.isDirectory ? await filesBeneath(destination) : [destination];
    for (const file of files) {
      const text = await readRewritable(file);
      if (text === null) continue;
      const result = rewriteMentions(text, domain, second.notesOf);
      if (result.count === 0) continue;
      await writeFile(file, result.text, "utf-8");
      rewritten += result.count;
      rewrittenFiles.push(relativeToRoot(rootDir, file));
    }
  }
  for (const folder of second.emptied) await rmdir(folder).catch(() => undefined);
  changed.push(...rewrittenFiles.map((file) => `rewrote ${file}`));

  const needsOperator = [
    `${WORKSPACE_PATH} is its own repository. Start it and commit what the migration moved in: git -C ${WORKSPACE_PATH} init && git -C ${WORKSPACE_PATH} add -A && git -C ${WORKSPACE_PATH} commit -m "Move projects and personal files here (upgrade 001)"`,
    `Make sure /workspaces/ is in this repository's .gitignore, then commit the removal of the old locations and the new ${INSTANCE_FILE} here: git add -A && git commit -m "Move projects and personal files into workspace main (upgrade 001)". The history of this repository keeps the old copies.`,
    rewritten > 0
      ? `Review the ${rewritten} rewritten mention${rewritten === 1 ? "" : "s"} of old paths in ${rewrittenFiles.length} moved file${rewrittenFiles.length === 1 ? "" : "s"} (listed in changed) before you commit.`
      : "No mention of the old paths was found in the moved files.",
    ...(second.notesOf.length === 0
      ? []
      : [`The notes of ${second.notesOf.length === 1 ? "one project" : `${second.notesOf.length} projects`} now lie in the .personal folder of each project inside ${WORKSPACE_PATH}, which is a repository: it tracks them unless its ignore file holds a rule for .personal. Whether they are tracked is your choice.`]),
    ...second.strays.map((stray) => `${stray} is no project of the workspace, so it stays where it is; move it by hand or leave it.`),
    `Files that were not moved can still name the old paths (scripts, hooks, notes under assistant/). Find them with: grep -rn "domains/${domain}/projects" .`,
  ];
  return { changed, needsOperator };
}

export const legacyToMain: Migration = {
  id: MIGRATION_ID,
  version: "1.0.0",
  description:
    "Turn a legacy install into one workspace named main: move the projects and the personal files into workspaces/main, create instance.yaml and rewrite the old paths in the moved markdown and YAML files",
  plan,
  apply,
};

