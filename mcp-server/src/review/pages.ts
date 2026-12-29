import { dirname, join } from "node:path";
import { taskFileMeetsSource } from "../knowledge/intersect.js";
import { KNOWLEDGE_DIR, topicsAt } from "../knowledge/layout.js";
import { parsePage } from "../knowledge/page.js";
import { SHARED_FOLDER, assertPlainFolder, repositoryName, sharedLine, sharedPlaceAt } from "../knowledge/place.js";
import type { ChangedFile } from "../utils/repository-change.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The shared pages that speak of a change, worked out by code from the copy under review, or from the
 * clone that holds the pages where that is another repository of the project.
 */

export type PageMark = "changed" | "left" | "taken-away";

export interface MetPage {
  /** From the top of the repository that holds the pages. */
  page: string;
  mark: PageMark;
  /** Its head gave no list of sources to trust. */
  isUnread: boolean;
  /** The page's own file and codebases folder, where it is not in the copy under review. */
  outside?: { file: string; repository: string };
}

export interface ReviewPages {
  /** What the request names: the pages that speak of a changed file, and those nobody could tell of. */
  named: MetPage[];
  /** Every page the change meets or changes, with all it names as its sources. */
  spoken: { page: string; sources: string[] }[];
}

export interface PagesRequest {
  rootDir: string;
  codebasesDir: string;
  projectDir: string;
  project: string;
  /** The folder under review, and the repository under codebases that it is or is a copy of. */
  folder: string;
  repository: string;
  /** The files the reviewer is given, and every changed file, which says what became of a page. */
  files: readonly ChangedFile[];
  changed: readonly ChangedFile[];
}

const PAGE = new RegExp(`^${SHARED_FOLDER}/${KNOWLEDGE_DIR}/([^/_][^/]*)\\.md$`);

interface Head {
  sources: [repository: string, path: string][];
  isUnread: boolean;
}

function headOf(text: string | undefined, stem: string): Head {
  if (text === undefined) return { sources: [], isUnread: true };
  try {
    const { page, problems } = parsePage(text, stem, true);
    const sources = Object.entries(page.sources).flatMap(([repository, paths]) => paths.map((path): [string, string] => [repositoryName(repository), path]));
    return { sources, isUnread: problems.some(({ identifier }) => identifier === "frontmatter" || /^sources(\.|$)/.test(identifier)) };
  } catch {
    return { sources: [], isUnread: true };
  }
}

const textOf = (file: ChangedFile, without: "added" | "removed"): string | undefined => (file.binary ? undefined : file.lines.filter((line) => line.kind !== without).map((line) => line.text).join("\n"));

function readText(path: string): string | undefined {
  try {
    return readInstallText(path);
  } catch {
    return undefined;
  }
}

export async function pagesOfChange({ rootDir, codebasesDir, projectDir, project, folder, repository, files, changed }: PagesRequest): Promise<ReviewPages | undefined> {
  const holder = sharedLine(projectDir, project);
  if (holder === null) return undefined;
  const roots = { rootDir, codebasesDir, projectsDir: dirname(projectDir) };
  const reviewed = repositoryName(repository.split("\\").join("/"));
  const isHere = holder === reviewed;
  let top = folder;
  if (isHere) await assertPlainFolder(roots, folder);
  else top = (await sharedPlaceAt(roots, holder)).clone;

  const meets = (sources: Head["sources"]): boolean =>
    files.some((file) => [file.path, file.earlierPath].some((path) => path !== null && sources.some(([name, source]) => taskFileMeetsSource(`codebases/${reviewed}/${path}`, name, source))));

  const found: ReviewPages = { named: [], spoken: [] };
  const add = (page: string, mark: PageMark, heads: Head[]): void => {
    const sources = heads.flatMap((head) => head.sources);
    const isUnread = heads.some((head) => head.isUnread);
    const isMet = meets(sources);
    if (isMet || isUnread) {
      const outside = isHere ? undefined : { file: join(top, page), repository: holder };
      found.named.push({ page, mark, isUnread, ...(outside === undefined ? {} : { outside }) });
    }
    if (isMet || mark !== "left") found.spoken.push({ page, sources: [...new Set(sources.map(([, source]) => source))] });
  };

  /** The pages of the folder under review that the change touched, under the name each has now. */
  const touched = new Map<string, ChangedFile>();
  if (isHere) for (const file of changed) if (PAGE.test(file.path)) touched.set(file.path, file);

  const folderOfPages = join(top, SHARED_FOLDER, KNOWLEDGE_DIR);
  for (const stem of await topicsAt(folderOfPages)) {
    const page = `${SHARED_FOLDER}/${KNOWLEDGE_DIR}/${stem}.md`;
    if (touched.has(page)) continue;
    add(page, "left", [headOf(readText(join(folderOfPages, `${stem}.md`)), stem)]);
  }
  for (const [path, file] of touched) {
    const stem = PAGE.exec(path)![1];
    // Both heads, so that a change cannot take a source off a page and so out of sight.
    const before = file.status === "added" ? [] : [headOf(textOf(file, "added"), stem)];
    const after = file.status === "deleted" ? [] : [headOf(textOf(file, "removed"), stem)];
    add(path, file.status === "deleted" ? "taken-away" : "changed", [...before, ...after]);
  }
  if (isHere) {
    for (const file of changed) {
      const earlier = file.earlierPath;
      if (earlier === null || PAGE.test(file.path) || !PAGE.test(earlier)) continue;
      add(earlier, "taken-away", [headOf(textOf(file, "added"), PAGE.exec(earlier)![1])]);
    }
  }
  const byPage = <T extends { page: string }>(one: T, other: T): number => (one.page < other.page ? -1 : 1);
  found.named.sort(byPage);
  found.spoken.sort(byPage);
  return found;
}
