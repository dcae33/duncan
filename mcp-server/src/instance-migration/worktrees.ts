import { lstat, readFile, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { CODEBASES_FOLDER } from "../config-root.js";

/**
 * The git worktrees under the codebases of an old root. A worktree holds two pointer files with
 * absolute paths: the file named .git at its top, and the file gitdir in the repository's folder
 * for that worktree. Reading them runs no git and writes nothing.
 */

const GIT_ENTRY = ".git";
const POINTER_FILE = "gitdir";
const SKIPPED_FOLDERS = new Set(["node_modules", GIT_ENTRY]);
const MAXIMUM_POINTER_BYTES = 4096;

export type NamedRoot = "livedAt" | "source" | "neither";

export interface WorktreePointer {
  /** From the root of the source, forward slashes. */
  path: string;
  /** The absolute path the file holds. */
  target: string;
  names: NamedRoot;
  /** The root the target begins with, when it names one. */
  root?: string;
  text: string;
}

export interface Worktree {
  /** The folder of the worktree, from the root of the source. */
  path: string;
  pointers: WorktreePointer[];
}

export interface WorktreeScan {
  worktrees: Worktree[];
  pointerFiles: number;
  /** For each root a pointer names, how many pointers name it. */
  namedRoots: Record<string, number>;
  /** The pointers that name neither the lived-at folder nor the source, by path. */
  namingNeither: string[];
  /** Whether the apply rewrites the pointers: only when the new folder keeps its own name. */
  rewritten: boolean;
  sentence: string;
}

const posix = (path: string): string => path.split(sep).join("/");

const namesRoot = (target: string, root: string): boolean => target.startsWith(root.endsWith(sep) ? root : root + sep);

function classify(target: string, livedAt: string, source: string): { names: NamedRoot; root?: string } {
  const candidates = (isAbsolute(target) ? [{ names: "livedAt" as const, root: livedAt }, { names: "source" as const, root: source }] : []).filter((candidate) => namesRoot(target, candidate.root));
  if (candidates.length === 0) return { names: "neither" };
  // When one root lies inside the other the longer one is the one the path really names.
  return candidates.sort((left, right) => right.root.length - left.root.length)[0];
}

async function readPointer(file: string): Promise<string | undefined> {
  try {
    const stats = await lstat(file);
    if (!stats.isFile() || stats.size > MAXIMUM_POINTER_BYTES) return undefined;
    return await readFile(file, "utf-8");
  } catch {
    return undefined;
  }
}

/** The folder of a worktree's entry in the repository's git folder, when a .git file names one. */
function worktreeFolder(text: string): string | undefined {
  const firstLine = text.split("\n")[0].trim();
  if (!firstLine.startsWith("gitdir:")) return undefined;
  const target = firstLine.slice("gitdir:".length).trim();
  return /[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(target) ? target : undefined;
}

export function pointerSentence(keepName: boolean, livedAt: string, source: string, scan: Pick<WorktreeScan, "worktrees" | "namedRoots">): string {
  if (scan.worktrees.length === 0) return "No worktree lies under codebases, so there is no pointer to rewrite.";
  if (keepName) return "The apply rewrites the pointers that name the folder the instance lived at or the source, inside the new folder only, so that they name the new folder.";
  const copy = source !== livedAt && (scan.namedRoots[source] ?? 0) > 0 ? `, except those that name the copy ${source}, which keep naming it` : "";
  return `The apply rewrites no pointer: after the new folder is renamed to ${livedAt} the pointers resolve again${copy}, and until then a git command in a copied worktree acts on the old folder.`;
}

/** Find the worktrees under the codebases of the source and read their pointer files. */
export async function scanWorktrees(source: string, livedAt: string, keepName: boolean): Promise<WorktreeScan> {
  const worktrees: Worktree[] = [];
  const rootOf = (path: string): string => join(source, path);

  const readWorktree = async (folder: string, gitFile: string, text: string): Promise<void> => {
    const target = worktreeFolder(text)!;
    const first = { path: gitFile, target, text, ...classify(target, livedAt, source) } satisfies WorktreePointer;
    const pointers: WorktreePointer[] = [first];
    if (first.root !== undefined) {
      const entryFolder = join(source, relative(first.root, target));
      const entryFile = join(entryFolder, POINTER_FILE);
      const second = relative(source, entryFile);
      const secondText = second.startsWith(`${CODEBASES_FOLDER}${sep}`) ? await readPointer(entryFile) : undefined;
      if (secondText !== undefined) {
        const secondTarget = secondText.split("\n")[0].trim();
        pointers.push({ path: posix(second), target: secondTarget, text: secondText, ...classify(secondTarget, livedAt, source) });
      }
    }
    worktrees.push({ path: folder, pointers });
  };

  const visit = async (folder: string): Promise<void> => {
    for (const entry of await readdir(rootOf(folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) await visit(path);
      } else if (entry.isFile() && entry.name === GIT_ENTRY) {
        const text = await readPointer(rootOf(path));
        if (text !== undefined && worktreeFolder(text) !== undefined) await readWorktree(folder, path, text);
      }
    }
  };
  if ((await lstat(rootOf(CODEBASES_FOLDER)).catch(() => undefined))?.isDirectory() === true) await visit(CODEBASES_FOLDER);
  worktrees.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  const pointers = worktrees.flatMap((worktree) => worktree.pointers);
  const namedRoots: Record<string, number> = {};
  for (const pointer of pointers) if (pointer.root !== undefined) namedRoots[pointer.root] = (namedRoots[pointer.root] ?? 0) + 1;
  const scan = { worktrees, pointerFiles: pointers.length, namedRoots, namingNeither: pointers.filter((pointer) => pointer.names === "neither").map((pointer) => pointer.path), rewritten: keepName };
  return { ...scan, sentence: pointerSentence(keepName, livedAt, source, scan) };
}

export interface PointerRewrite {
  text: string;
  /** What was replaced, for the check's account of the file. */
  replaced: string;
}

/** The pointer files the apply rewrites in the new folder, by path from the root: only with keepName, and only those that name a root. */
export function pointerRewrites(scan: WorktreeScan, newRoot: string): Map<string, PointerRewrite> {
  const rewrites = new Map<string, PointerRewrite>();
  if (!scan.rewritten) return rewrites;
  for (const pointer of scan.worktrees.flatMap((worktree) => worktree.pointers)) {
    if (pointer.root === undefined) continue;
    rewrites.set(pointer.path, { text: pointer.text.replace(pointer.target, newRoot + pointer.target.slice(pointer.root.length)), replaced: `${pointer.root} became ${newRoot}` });
  }
  return rewrites;
}
