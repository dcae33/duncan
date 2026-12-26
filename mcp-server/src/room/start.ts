import { join, resolve, sep } from "node:path";
import { charactersOf, limitedFile, overLines, PAGE_FILE, projectsWithPage, shownFrom, textAt } from "./limits.js";

export interface StartInput {
  /** The folder the session was started in. */
  cwd?: string;
  /** The room a start has for the page; without it only the page's own limit cuts. */
  limit?: number;
}

const isIn = (folder: string, within: string): boolean => folder === within || folder.startsWith(`${within}${sep}`);

/** The page, cut at a line when it does not fit, with the file to read for the rest. */
function cutPage(page: string, room: number, file: string): string {
  if (charactersOf(page) <= room) return page.trimEnd();
  const kept = page.slice(0, room);
  return `${kept.slice(0, kept.lastIndexOf("\n") + 1).trimEnd()}\n(the page is cut here: read ${file})`;
}

/**
 * What the start of a session prints of the projects with the page: the page of the project its folder
 * belongs to, else which projects have one, and every file over its limit. Nothing where none has it.
 */
export function startLines(rootDir: string, { cwd, limit = Number.POSITIVE_INFINITY }: StartInput = {}): string {
  const projects = projectsWithPage(rootDir);
  if (projects.length === 0) return "";
  const folder = cwd === undefined || cwd === "" ? undefined : resolve(cwd);
  const ofFolder = folder === undefined ? [] : projects.filter(({ project, projectDir }) => isIn(folder, projectDir) || isIn(folder, join(resolve(rootDir), "codebases", project)));
  const fileOf = (projectDir: string): string => shownFrom(rootDir, join(projectDir, PAGE_FILE));
  // A page within its project's limit is cut only where the start has no room for it.
  const roomOf = (projectDir: string): number => Math.min(limitedFile(join(projectDir, PAGE_FILE), rootDir)?.characters ?? limit, Math.max(limit, 500));
  const page = ofFolder.map(({ project, projectDir }) => `## The page of now: ${project} (${fileOf(projectDir)})\n\n${cutPage(textAt(join(projectDir, PAGE_FILE)), roomOf(projectDir), fileOf(projectDir))}`);
  const named = `Projects with a page of now: ${projects.map(({ project, projectDir }) => `${project} (${fileOf(projectDir)})`).join(", ")}. Read the page before work on one.`;
  return [...(page.length === 0 ? [named] : page), ...overLines(rootDir)].join("\n\n");
}
