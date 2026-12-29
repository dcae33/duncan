import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import type { Boundary } from "../workspaces/instance.js";
import { parseIndex, parsePage, type KnowledgeIndex, type ParsedPage } from "./page.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Where a project's knowledge base lives, and where the repositories its pages describe live.
 *
 * Config-free like the card staleness module: the projects and codebases directories arrive as
 * arguments, so every knowledge command and check can run on a temp tree. Nothing here writes.
 *
 * A project without a knowledge/ directory is valid and simply has no pages. Files whose name
 * starts with an underscore (the scaffold's _template.md) are not pages, so nothing that lists
 * pages ever reports or searches them.
 */

export const KNOWLEDGE_DIR = "knowledge";
export const INDEX_FILE = "INDEX.md";
export const TEMPLATE_FILE = "_template.md";

/** The trees a knowledge command reads: the CLI hands it the repo config, a test a temp root. */
export interface KnowledgeRoots {
  rootDir: string;
  projectsDir: string;
  codebasesDir: string;
  /**
   * Workspace mode: the mounted workspaces. A search with no project then covers every one of them
   * and tags each hit with its workspace; a command about one project reads `projectsDir`, which
   * the caller points at the project's own workspace. Absent means legacy mode. Each carries its
   * boundary, which decides the connections of its pages that may be told, so every caller in
   * workspace mode has to pass them.
   */
  workspaces?: readonly { readonly name: string; readonly projectsDir: string; readonly boundary?: Boundary }[];
}

/**
 * The roots around a projects directory, with the codebases at {root}/codebases. For callers handed
 * only the projects directory, so a supplied tree is never paired with the live repository's
 * codebases.
 *
 * The root is passed explicitly when the caller knows it, which it must for a projects directory in a
 * workspace ({root}/workspaces/{name}/projects). Without it the root is derived for the legacy
 * layout, where the projects directory sits at {root}/domains/{domain}/projects (three levels up).
 */
export function rootsFromProjectsDir(projectsDir: string, rootDir?: string): KnowledgeRoots {
  const root = typeof rootDir === "string" && rootDir !== "" ? rootDir : resolve(projectsDir, "..", "..", "..");
  return { rootDir: root, projectsDir, codebasesDir: join(root, "codebases") };
}

/** A path relative to the repository root, the form every knowledge command prints and validate artifacts take. */
export function repoRelative(roots: KnowledgeRoots, path: string): string {
  return relative(roots.rootDir, path).split(sep).join("/");
}

/** Whether the project exists at all, as distinct from having no knowledge/ directory. */
export async function projectExists(projectsDir: string, project: string): Promise<boolean> {
  return project !== "" && !project.includes("/") && !project.startsWith(".") && isDirectory(join(projectsDir, project));
}

export function knowledgeDir(projectsDir: string, project: string): string {
  return join(projectsDir, project, KNOWLEDGE_DIR);
}

/** The page file for a topic, absolute. */
export function pageFile(projectsDir: string, project: string, topic: string): string {
  return join(knowledgeDir(projectsDir, project), `${topic}.md`);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function hasKnowledge(projectsDir: string, project: string): Promise<boolean> {
  return isDirectory(knowledgeDir(projectsDir, project));
}

/** The page topics of a project, sorted: every flat .md file except the index and underscore files. */
export async function listPageTopics(projectsDir: string, project: string): Promise<string[]> {
  return topicsAt(knowledgeDir(projectsDir, project));
}

/** The page topics in a knowledge folder, sorted. */
export async function topicsAt(folder: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .filter((name) => name !== INDEX_FILE && !name.startsWith("_"))
    .map((name) => name.slice(0, -".md".length))
    .sort();
}

/** Every project under the projects directory that has a knowledge/ directory, sorted. */
export async function listKnowledgeProjects(projectsDir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const projects: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && (await hasKnowledge(projectsDir, entry.name))) projects.push(entry.name);
  }
  return projects.sort();
}

/**
 * The directory a repository key names (acme/acme-api is codebases/acme/acme-api), or null for a key
 * that would leave the codebases directory, which can only be a typo or worse.
 */
export function repositoryDir(codebasesDir: string, key: string): string | null {
  if (key === "" || isAbsolute(key)) return null;
  const inside = normalize(key);
  if (inside === ".." || inside.startsWith(`..${sep}`)) return null;
  return join(codebasesDir, inside);
}

/** Whether a path lies below a folder, by its words alone. */
export function isWithinFolder(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/**
 * Whether a directory is the top level of its own git work tree. Read from the filesystem rather
 * than asked of git, so validate stays free of a process spawn: a work tree's top level holds a
 * .git entry (a directory, or a file for a linked worktree), and a plain directory inside another
 * repository's tree holds none, so it is not a repository of its own.
 */
export async function isGitTopLevel(dir: string): Promise<boolean> {
  try {
    await stat(join(dir, ".git"));
    return isDirectory(dir);
  } catch {
    return false;
  }
}

export interface LoadedPage extends ParsedPage {
  /** Absolute path of the page file. */
  file: string;
  /** The file stem, which the frontmatter topic must equal. */
  stem: string;
}

export interface KnowledgeBase {
  pages: LoadedPage[];
  /** The parsed index with its path, or null when INDEX.md is absent. */
  index: (KnowledgeIndex & { file: string }) | null;
}

/** Read and parse the knowledge base in one folder; an unreadable file is skipped, never thrown. */
export async function readBaseAt(folder: string, isShared = false): Promise<KnowledgeBase> {
  const pages: LoadedPage[] = [];
  for (const stem of await topicsAt(folder)) {
    const file = join(folder, `${stem}.md`);
    try {
      pages.push({ file, stem, ...parsePage(readInstallText(file), stem, isShared) });
    } catch {
      // A page that vanished or cannot be read between listing and reading contributes nothing.
    }
  }
  const indexPath = join(folder, INDEX_FILE);
  let index: KnowledgeBase["index"] = null;
  try {
    index = { file: indexPath, ...parseIndex(readInstallText(indexPath)) };
  } catch {
    index = null;
  }
  return { pages, index };
}

/** The workspace's knowledge base of a project alone. A reader that follows the line for shared pages asks place.ts. */
export async function readKnowledgeBase(projectsDir: string, project: string): Promise<KnowledgeBase> {
  return readBaseAt(knowledgeDir(projectsDir, project));
}
