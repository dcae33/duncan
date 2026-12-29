import { lstat, readdir } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { isRepositoryTopLevel, realOf, sharedGitDir } from "./git.js";
import {
  KNOWLEDGE_DIR,
  hasKnowledge,
  isGitTopLevel,
  readBaseAt,
  repoRelative,
  repositoryDir,
  topicsAt,
  type KnowledgeBase,
  type KnowledgeRoots,
  type LoadedPage,
} from "./layout.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Where a project's pages and decisions lie. One line in the project's project.md puts them into
 * docs/project/ of the repository of its code; the workspace's own are then read after them. Without
 * the line everything is where it was, and nothing here starts a process.
 */

export const SHARED_FOLDER = "docs/project";
export const DECISIONS_DIR = "decisions";

/** Why the place cannot be told. Never answered by falling back to the workspace. */
export class PlaceFault extends Error {}

export interface SharedPlace {
  /** The repository as a page's sources name it. */
  repository: string;
  /** The clone under codebases. */
  clone: string;
  /** The working copy that was given, or undefined. */
  copy?: string;
  /** The copy when one was given, else the clone. */
  root: string;
  /** docs/project in the root. */
  folder: string;
  cloned: boolean;
}

export interface Place {
  /** The project's folder in its workspace. */
  projectDir: string;
  shared: SharedPlace | null;
}

const LINE = /^[ \t]*(?:[-*+][ \t]+)?\*\*Shared pages\*\*[ \t]*:(.*)$/;

/** The word in the name of a file Duncan writes beside another before it puts it in its place. */
export const BESIDE_MARK = "duncan";
const LEFT = new RegExp(String.raw`\.md\.\d+\.[0-9a-f]{8}\.${BESIDE_MARK}\.tmp$`);

/** What a carrying cut off inside a write left in a project's folder and in docs/project of the repositories named. */
export async function leftOvers(projectDir: string, sharedFolders: readonly string[]): Promise<string[]> {
  const entries = (folder: string) => readdir(folder, { withFileTypes: true }).catch(() => []);
  const folders = [projectDir, ...sharedFolders.flatMap((folder) => [folder, join(folder, KNOWLEDGE_DIR), join(folder, DECISIONS_DIR)])];
  for (const own of [join(projectDir, KNOWLEDGE_DIR), join(projectDir, DECISIONS_DIR)]) {
    const aside = join(own, "_carried");
    folders.push(own, ...(await entries(aside)).filter((entry) => entry.isDirectory()).map((entry) => join(aside, entry.name)));
  }
  const found = await Promise.all(folders.map(async (folder) => (await entries(folder)).filter((entry) => entry.isFile() && LEFT.test(entry.name)).map((entry) => join(folder, entry.name))));
  return found.flat().sort();
}

/** A project.md without its line for shared pages, for where its first paragraph describes the project. */
export function withoutSharedLine(text: string): string {
  const lines = text.split("\n");
  const isLine = (line: string): boolean => LINE.test(line.replace(/\r$/, ""));
  const isBlank = (line: string | undefined): boolean => line?.trim() === "";
  // The one that speaks: without it none does. An example in a comment or a code block stays.
  const at = lines.findIndex((line, index) => isLine(line) && !linesThatSpeak(lines.filter((_, other) => other !== index).join("\n")).some(isLine));
  if (at === -1) return text;
  lines.splice(at, isBlank(lines[at - 1]) && isBlank(lines[at + 1]) ? 2 : 1);
  return lines.join("\n");
}

/** A project.md with the line set under its heading. */
export function withSharedLine(text: string, repository: string): string {
  const eol = text.includes("\r\n") ? "\r" : "";
  const lines = text.split("\n");
  const line = `**Shared pages**: ${repository}${eol}`;
  if (!lines[0].startsWith("# ")) lines.splice(0, 0, line, eol);
  else if (lines[1]?.trim() === "") lines.splice(2, 0, line, eol);
  else lines.splice(1, 0, eol, line);
  return lines.join("\n");
}

/** A line in a code block or a comment is an example and switches nothing on. */
function linesThatSpeak(text: string): string[] {
  let fenced = false;
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r\n?|\n/)
    .filter((line) => {
      const isFence = /^\s*(```|~~~)/.test(line);
      if (isFence) fenced = !fenced;
      return !isFence && !fenced;
    });
}

/** A repository's name in the one form in which it is compared, read, stamped and written. */
export const repositoryName = (name: string): string => posix.normalize(name).replace(/\/+$/, "");

/** Whether a name leads to the repository of the shared pages without being its name: a link to it, or one of its working copies. */
export async function isOtherNameOf(codebasesDir: string, name: string, shared: SharedPlace): Promise<boolean> {
  const folder = name === shared.repository ? null : repositoryDir(codebasesDir, name);
  if (folder === null || !(await isGitTopLevel(folder))) return false;
  const common = await sharedGitDir(folder);
  return common !== null && common === (await sharedGitDir(shared.clone));
}

/** The repository the project.md of a project names for its shared pages, or null. */
export function sharedLine(projectDir: string, project: string): string | null {
  let text: string;
  try {
    text = readInstallText(join(projectDir, "project.md"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw new PlaceFault(`The project.md of ${project} cannot be read, so it is not known whether its pages are shared: ${(error as Error).message}`);
  }
  const named = linesThatSpeak(text).flatMap((line) => LINE.exec(line)?.[1].trim() ?? []);
  if (named.length === 0) return null;
  const wrong = (said: string): PlaceFault => new PlaceFault(`The project.md of ${project} ${said}. Write one line "**Shared pages**: {repository}", the repository being its folder under codebases/, or none.`);
  if (named.length > 1) throw wrong(`has ${named.length} lines for shared pages`);
  const [name] = named;
  if (name === "") throw wrong("has an empty line for shared pages");
  const repository = repositoryName(name);
  if (repository === "." || /[\s:\\]/.test(repository) || repositoryDir("codebases", repository) === null) throw wrong(`names "${name}" for shared pages, which is no folder under codebases/`);
  return repository;
}

async function kindAt(path: string): Promise<"missing" | "file" | "directory" | "other"> {
  try {
    const found = await lstat(path);
    return found.isFile() ? "file" : found.isDirectory() ? "directory" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return "missing";
    throw error;
  }
}

/** docs, docs/project, its two folders and each file in them are plain; a link among them would lead anywhere. */
export async function assertPlainFolder(roots: KnowledgeRoots, root: string): Promise<void> {
  const refuse = (path: string, what: string): PlaceFault => new PlaceFault(`${repoRelative(roots, path)} is ${what}, so the shared pages are not looked at.`);
  const plainFolder = async (path: string): Promise<boolean> => {
    const kind = await kindAt(path);
    if (kind === "missing") return false;
    if (kind !== "directory") throw refuse(path, kind === "other" ? "a link or no plain folder" : "a file where a folder belongs");
    return true;
  };
  const folder = join(root, SHARED_FOLDER);
  if (!(await plainFolder(join(root, "docs"))) || !(await plainFolder(folder))) return;
  const within = [folder];
  for (const name of [KNOWLEDGE_DIR, DECISIONS_DIR]) if (await plainFolder(join(folder, name))) within.push(join(folder, name));
  // The two folders are read with the folders below them, so those are looked through too.
  for (let at = 0; at < within.length; at++) {
    for (const name of await readdir(within[at])) {
      const path = join(within[at], name);
      const kind = await kindAt(path);
      if (kind === "other") throw refuse(path, "a link or no plain file");
      if (kind === "directory" && at > 0) within.push(path);
    }
  }
}

/** The working copy named, checked: a folder inside the install that is the top of a working copy of this repository. */
async function checkedCopy(roots: KnowledgeRoots, given: string, clone: string, repository: string): Promise<string> {
  const copy = resolve(roots.rootDir, given);
  const refuse = (said: string): PlaceFault => new PlaceFault(`The copy "${given}" ${said}.`);
  const [real, root] = [await realOf(copy), await realOf(roots.rootDir)];
  if (!real.startsWith(`${root}/`)) throw refuse("lies outside this install");
  if ((await kindAt(real)) !== "directory" || !(await isRepositoryTopLevel(real))) throw refuse("is not the top folder of a working copy");
  const common = await sharedGitDir(real);
  if (common === null || common !== (await sharedGitDir(clone))) throw refuse(`is no working copy of codebases/${repository}`);
  return copy;
}

/** Where a project's pages and decisions lie, in the clone or in the working copy named. */
export async function placeOf(roots: KnowledgeRoots, project: string, copy?: unknown): Promise<Place> {
  const projectDir = join(roots.projectsDir, project);
  const repository = sharedLine(projectDir, project);
  if (copy !== undefined && (typeof copy !== "string" || copy.trim() === "")) throw new PlaceFault("copy is the path of a working copy");
  if (repository === null) {
    if (copy !== undefined) throw new PlaceFault(`${project} has no shared pages, so it takes no copy.`);
    return { projectDir, shared: null };
  }
  return { projectDir, shared: await sharedPlaceAt(roots, repository, copy) };
}

/** The place in one repository, in the clone or in the working copy named; for a caller that has no line yet, too. */
export async function sharedPlaceAt(roots: KnowledgeRoots, repository: string, copy?: unknown): Promise<SharedPlace> {
  const clone = repositoryDir(roots.codebasesDir, repository) as string;
  const cloned = await isGitTopLevel(clone);
  if (copy !== undefined && !cloned) throw new PlaceFault(`codebases/${repository} is not cloned, so no copy of it can be told.`);
  const given = copy === undefined ? undefined : await checkedCopy(roots, copy as string, clone, repository);
  const root = given ?? clone;
  if (cloned) await assertPlainFolder(roots, root);
  return { repository, clone, ...(given === undefined ? {} : { copy: given }), root, folder: join(root, SHARED_FOLDER), cloned };
}

export interface Places extends Place {
  own: KnowledgeBase;
  /** Null without the line; empty while the repository or its folder is not here. */
  sharedBase: KnowledgeBase | null;
  /** One sentence where the shared part is not here. */
  note?: string;
}

const NOTHING: KnowledgeBase = { pages: [], index: null };

async function absenceOf(project: string, shared: SharedPlace): Promise<string | undefined> {
  if (!shared.cloned) return `The shared pages of ${project} are not here: codebases/${shared.repository} is not cloned.`;
  if ((await kindAt(shared.folder)) === "missing") return `The shared pages of ${project} are not here: codebases/${shared.repository} has no ${SHARED_FOLDER}/ yet, which holds them once they are merged and pulled.`;
  return undefined;
}

/** A project's knowledge base in each of its places. */
export async function readPlaces(roots: KnowledgeRoots, project: string, copy?: unknown): Promise<Places> {
  const place = await placeOf(roots, project, copy);
  const own = await readBaseAt(join(place.projectDir, KNOWLEDGE_DIR));
  if (place.shared === null) return { ...place, own, sharedBase: null };
  const note = await absenceOf(project, place.shared);
  const sharedBase = place.shared.cloned ? await readBaseAt(join(place.shared.folder, KNOWLEDGE_DIR), true) : NOTHING;
  return { ...place, own, sharedBase, ...(note === undefined ? {} : { note }) };
}

export interface PlacedPage extends LoadedPage {
  /** For a project with the line alone: which place the page stands in. */
  place?: "shared" | "own";
}

/** The pages that count: the shared ones, then the workspace's own whose topic no shared page has. */
export function pagesOf({ own, sharedBase }: Places): PlacedPage[] {
  if (sharedBase === null) return own.pages;
  const taken = new Set(sharedBase.pages.map(({ stem }) => stem));
  return [
    ...sharedBase.pages.map((page) => ({ ...page, place: "shared" as const })),
    ...own.pages.filter(({ stem }) => !taken.has(stem)).map((page) => ({ ...page, place: "own" as const })),
  ];
}

/** The decisions that count, by name with the folder each stands in; the shared one where both places have the name. */
export async function decisionsOf({ projectDir, shared }: Place): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const folders = [...(shared?.cloned ? [join(shared.folder, DECISIONS_DIR)] : []), join(projectDir, DECISIONS_DIR)];
  for (const folder of folders) {
    const names = await readdir(folder).catch(() => [] as string[]);
    for (const name of names.filter((entry) => entry.endsWith(".md")).sort()) if (!found.has(name)) found.set(name, folder);
  }
  return new Map([...found].sort(([one], [other]) => (one < other ? -1 : 1)));
}

export interface SharedRecords {
  shared: SharedPlace;
  note?: string;
  /** The names a shared page or decision holds, under which the workspace's own is passed over. */
  topics: Set<string>;
  decisions: Set<string>;
}

/** For a reader of the files themselves: what a project's repository holds, or null without the line. */
export async function sharedRecords(roots: KnowledgeRoots, project: string): Promise<SharedRecords | null> {
  const { shared } = await placeOf(roots, project);
  if (shared === null) return null;
  const note = await absenceOf(project, shared);
  const namesIn = async (folder: string): Promise<string[]> => (shared.cloned ? (await readdir(join(shared.folder, folder)).catch(() => [] as string[])).filter((name) => name.endsWith(".md")) : []);
  const topics = shared.cloned ? await topicsAt(join(shared.folder, KNOWLEDGE_DIR)) : [];
  return { shared, ...(note === undefined ? {} : { note }), topics: new Set(topics), decisions: new Set(await namesIn(DECISIONS_DIR)) };
}

/** Whether a project has anything to search: a knowledge folder of its own, or the line. A line at fault counts, so that it is said. */
export async function hasPages(projectsDir: string, project: string): Promise<boolean> {
  try {
    if (sharedLine(join(projectsDir, project), project) !== null) return true;
  } catch {
    return true;
  }
  return hasKnowledge(projectsDir, project);
}
