import { stat } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { realOf, repositoryTop, sharedGitDir } from "./git.js";
import { isWithinFolder, repoRelative, repositoryDir, type KnowledgeRoots } from "./layout.js";
import { pagesOf, readPlaces, sharedLine, repositoryName } from "./place.js";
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
  /** Said where the shared part of the project is not here. */
  note?: string;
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

export interface WorkPlace {
  /** The working copy of the shared repository that the files name most, or undefined for the clone. */
  copy?: string;
  /** The files, each one in a working copy written as the same file under codebases/. */
  files: string[];
  /** Undefined for a project without shared pages, whose files stay as they are. */
  repository?: string;
}

async function folderThatExists(path: string): Promise<string> {
  let folder = path;
  while (!(await stat(folder).then((found) => found.isDirectory(), () => false)) && dirname(folder) !== folder) folder = dirname(folder);
  return folder;
}

/** Where the work of a set of task files was done: the clone, or a working copy of the repository that holds the shared pages. */
export async function workIn(roots: KnowledgeRoots, project: string, files: readonly string[]): Promise<WorkPlace> {
  const repository = sharedLine(join(roots.projectsDir, project), project);
  const clone = repository === null ? null : repositoryDir(roots.codebasesDir, repository);
  const common = clone === null ? null : await sharedGitDir(clone).catch(() => null);
  if (repository === null || clone === null || common === null) return { files: [...files], ...(repository === null ? {} : { repository }) };
  const [root, main] = [await realOf(roots.rootDir), await realOf(clone)];
  const tops = new Map<string, string | null>();
  const counts = new Map<string, number>();
  const mapped: string[] = [];
  for (const file of files) {
    const path = resolve(roots.rootDir, file);
    const folder = await folderThatExists(dirname(path));
    if (!tops.has(folder)) {
      const top = await repositoryTop(folder);
      const real = top === null ? null : await realOf(top);
      tops.set(folder, real !== null && real !== main && isWithinFolder(root, real) && (await sharedGitDir(real)) === common ? real : null);
    }
    const copy = tops.get(folder);
    if (!copy) {
      mapped.push(file);
      continue;
    }
    counts.set(copy, (counts.get(copy) ?? 0) + 1);
    const inside = relative(copy, join(await realOf(folder), relative(folder, path))).split(sep).join("/");
    mapped.push(`${CODEBASES_PREFIX}${repository}/${inside}`);
  }
  const most = [...counts].sort((one, other) => other[1] - one[1])[0]?.[0];
  return { files: mapped, repository, ...(most === undefined ? {} : { copy: join(roots.rootDir, relative(root, most)) }) };
}

/** What a reminder says beside the rest for a project with shared pages. */
export function sharedReminder(roots: KnowledgeRoots, { repository, copy }: WorkPlace): string {
  if (repository === undefined) return "";
  const where = copy === undefined ? "" : ` They were read in the working copy of this work: give copy "${repoRelative(roots, copy)}" to knowledge-propose.`;
  return ` The pages are shared, in codebases/${repository}/docs/project/.${where} Propose a page last, once the code of the change stands.`;
}

/** The knowledge line for a set of task files, or null when no page's sources meet them. */
export async function knowledgeLine(roots: KnowledgeRoots, project: string, taskFiles: readonly string[]): Promise<KnowledgeLine | null> {
  const named = [...new Set(taskFiles.filter((file) => typeof file === "string" && file.trim() !== ""))];
  if (named.length === 0) return null;
  const work = await workIn(roots, project, named);
  const files = [...new Set(work.files)];
  const places = await readPlaces(roots, project, work.copy);
  const pages = pagesOf(places);

  const matched: KnowledgeLinePage[] = [];
  for (const { file, stem, page, place } of pages) {
    const meeting = files.filter((taskFile) =>
      Object.entries(page.sources).some(([repository, paths]) =>
        paths.some((sourcePath) => taskFileMeetsSource(taskFile, place === "shared" ? repositoryName(repository) : repository, sourcePath)),
      ),
    );
    if (meeting.length > 0) matched.push({ topic: stem, page: repoRelative(roots, file), files: meeting });
  }
  const note = places.note === undefined ? {} : { note: places.note };
  return matched.length > 0 ? { pages: matched, reminder: `${KNOWLEDGE_LINE_REMINDER}${sharedReminder(roots, work)}`, ...note } : null;
}
