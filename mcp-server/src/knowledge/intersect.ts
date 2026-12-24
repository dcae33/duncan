import { posix } from "node:path";
import { readKnowledgeBase, repoRelative, type KnowledgeRoots } from "./layout.js";
import type { LackingTopic } from "./topics.js";

/**
 * The knowledge line: which pages describe files a piece of shipped work touched.
 *
 * complete and a phase close name these pages so the finishing agent, which still holds the
 * context of the change, proposes what changed before it stops. Advisory only: the caller treats any
 * failure here as no line.
 */

export const KNOWLEDGE_LINE_REMINDER =
  "This work touched files these knowledge pages describe. When the work is finished, read each page and propose what " +
  "changed in it with knowledge-propose, all pages at once and not fact by fact: one yes of the person's keeps it.";

export interface KnowledgeLinePage {
  topic: string;
  /** Repo-relative page path. */
  page: string;
  /** The task files that meet the page's sources, as the plan wrote them. */
  files: string[];
}

export interface KnowledgeLine {
  pages: KnowledgeLinePage[];
  /** What the knowledge base says nothing of yet, at the close of a plan. */
  lacks?: LackingTopic[];
  reminder: string;
}

const CODEBASES_PREFIX = "codebases/";

/** Posix-normalised, without a leading ./ or a trailing slash; "" for a path that names no file. */
function clean(path: string): string {
  const normal = posix.normalize(path.trim()).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return normal === "." ? "" : normal;
}

/**
 * One path equals the other or contains it. An empty path meets nothing: the parser refuses a source
 * naming the repository root, so a stray "." or "" in a task list never matches every page.
 */
function overlaps(a: string, b: string): boolean {
  const left = clean(a);
  const right = clean(b);
  if (left === "" || right === "") return false;
  return left === right || right.startsWith(`${left}/`) || left.startsWith(`${right}/`);
}

/**
 * Whether a plan task file meets a page source in a repository. A file under codebases/ is matched
 * only against the repository its path begins with; any other file is read as a path inside each
 * repository the page lists, which is how single-repository projects write their task files.
 */
export function taskFileMeetsSource(taskFile: string, repository: string, sourcePath: string): boolean {
  const file = clean(taskFile);
  if (file.startsWith(CODEBASES_PREFIX)) {
    const remainder = file.slice(CODEBASES_PREFIX.length);
    if (remainder === repository) return true;
    if (!remainder.startsWith(`${repository}/`)) return false;
    return overlaps(remainder.slice(repository.length + 1), sourcePath);
  }
  return overlaps(file, sourcePath);
}

/** The knowledge line for a set of task files, or null when no page's sources meet them. */
export async function knowledgeLine(roots: KnowledgeRoots, project: string, taskFiles: readonly string[]): Promise<KnowledgeLine | null> {
  const files = [...new Set(taskFiles.filter((file) => typeof file === "string" && file.trim() !== ""))];
  if (files.length === 0) return null;
  const { pages } = await readKnowledgeBase(roots.projectsDir, project);

  const matched: KnowledgeLinePage[] = [];
  for (const { file, stem, page } of pages) {
    const meeting = files.filter((taskFile) =>
      Object.entries(page.sources).some(([repository, paths]) =>
        paths.some((sourcePath) => taskFileMeetsSource(taskFile, repository, sourcePath)),
      ),
    );
    if (meeting.length > 0) matched.push({ topic: stem, page: repoRelative(roots, file), files: meeting });
  }
  return matched.length > 0 ? { pages: matched, reminder: KNOWLEDGE_LINE_REMINDER } : null;
}
