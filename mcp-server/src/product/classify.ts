import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { compileManifest, normalizePath, type Classification, type Manifest, type PathClass } from "./manifest.js";

/**
 * The classifier command's core: list the files of a root, classify each through the manifest and
 * report counts per class and every path that matched nothing.
 *
 * Read-only. The file list is what git would put in a commit: the tracked files plus the untracked
 * files that are not ignored (`git ls-files`, nothing else). A root that is not a git repository is
 * walked instead, so the same report works on an exported tree before it is initialised. Files the
 * manifest names exactly but that git ignores (AGENTS.md is generated and ignored in the parent) are
 * added, so the product still gets them.
 */

const run = promisify(execFile);

/** Folders never part of a tree's content, whether or not git is present. */
const WALK_SKIPPED = new Set([".git", "node_modules", "dist"]);

async function gitList(root: string, args: string[]): Promise<string[] | null> {
  try {
    const { stdout } = await run("git", ["ls-files", "-z", ...args], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    return stdout.split("\0").filter((entry) => entry.length > 0);
  } catch {
    return null;
  }
}

/** True when `root` is the top folder of a git work tree: `git rev-parse --show-prefix` prints nothing there. */
async function isRepositoryTop(root: string): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--show-prefix"], { cwd: root });
    return stdout.trim() === "";
  } catch {
    return false;
  }
}

async function isRegularOrLink(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    return !stats.isDirectory();
  } catch {
    return false;
  }
}

async function walk(root: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    if (WALK_SKIPPED.has(entry.name)) continue;
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await walk(root, path)));
    else found.push(path);
  }
  return found;
}

export interface RepoFiles {
  /** Repository-relative paths, forward slashes, sorted. */
  files: string[];
  /** How the list was made. */
  source: "git" | "walk";
  /** Files named exactly by the manifest that git ignores, added to the list. */
  ignoredButNamed: string[];
}

/**
 * The files of a root. A tracked file deleted from the working tree is left out, since there is
 * nothing to classify or copy. `named` are exact paths (no wildcard) to add when they exist on disk.
 */
export async function listRepoFiles(root: string, named: string[] = []): Promise<RepoFiles> {
  // Git speaks for a root only when the root is a repository's own top folder. A folder inside a
  // repository (an exported tree under an ignored codebases/, say) would be listed as nothing.
  const tracked = (await isRepositoryTop(root)) ? await gitList(root, []) : null;
  let source: RepoFiles["source"] = "git";
  let listed: string[];
  if (tracked === null) {
    source = "walk";
    listed = await walk(root);
  } else {
    const untracked = (await gitList(root, ["--others", "--exclude-standard"])) ?? [];
    listed = [...tracked, ...untracked];
  }
  const files = new Set<string>();
  for (const path of listed.map(normalizePath)) {
    if (await isRegularOrLink(join(root, path))) files.add(path);
  }
  const ignoredButNamed: string[] = [];
  for (const path of named.map(normalizePath)) {
    if (!files.has(path) && (await isRegularOrLink(join(root, path)))) {
      files.add(path);
      ignoredButNamed.push(path);
    }
  }
  return { files: [...files].sort(), source, ignoredButNamed: ignoredButNamed.sort() };
}

/** The exact engine and neutralized paths a manifest names, so listRepoFiles can add the ones git ignores. */
export function namedPaths(manifest: Manifest): string[] {
  const hasWildcard = (pattern: string) => /[*?]/.test(pattern) || pattern.endsWith("/");
  return manifest.engine.filter((pattern) => !hasWildcard(pattern)).concat(manifest.neutralized.map((entry) => entry.path));
}

export interface ClassifyReport {
  root: string;
  source: RepoFiles["source"];
  total: number;
  counts: Record<PathClass, number>;
  unclassified: string[];
  /** Paths where patterns of different classes tied; the class that ships less won. */
  ties: Array<{ path: string; classes: PathClass[] }>;
  ignoredButNamed: string[];
  /** True when nothing is unclassified. */
  ok: boolean;
}

export interface ClassifiedTree {
  report: ClassifyReport;
  files: Classification[];
}

/** Classify every file of a root. The export builds its plan from `files`; the command prints `report`. */
export async function classifyTree(root: string, manifest: Manifest): Promise<ClassifiedTree> {
  const listing = await listRepoFiles(root, namedPaths(manifest));
  const classify = compileManifest(manifest);
  const files = listing.files.map((path) => classify(path));
  const counts: Record<PathClass, number> = { engine: 0, instance: 0, neutralized: 0, unclassified: 0 };
  for (const file of files) counts[file.class] += 1;
  const unclassified = files.filter((file) => file.class === "unclassified").map((file) => file.path);
  const ties = files.filter((file) => file.tie !== undefined).map((file) => ({ path: file.path, classes: file.tie as PathClass[] }));
  return {
    report: {
      root,
      source: listing.source,
      total: files.length,
      counts,
      unclassified,
      ties,
      ignoredButNamed: listing.ignoredButNamed,
      ok: unclassified.length === 0,
    },
    files,
  };
}

/** The paths of one class, for a person who wants to read the list (product-classify with show). */
export function pathsOfClass(files: Classification[], wanted: PathClass): string[] {
  return files.filter((file) => file.class === wanted).map((file) => file.path);
}
