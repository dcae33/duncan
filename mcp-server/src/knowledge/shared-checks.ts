import { readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Violation } from "../validation/invariants.js";
import { keptFiles } from "./git.js";
import { INDEX_FILE, KNOWLEDGE_DIR, repoRelative, type KnowledgeBase, type KnowledgeRoots } from "./layout.js";
import { KNOWLEDGE_RULES, foldedStatement, statementLines, withoutComments } from "./page.js";
import { DECISIONS_DIR, type SharedPlace } from "./place.js";
import { linkTargets } from "./shared-rules.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * What sharing breaks, named on the shared files: a half-merged file, one fact on two pages, a link
 * to what the others will not have, and a name that both places hold. Never throws on a bad file,
 * and no message quotes more than the path of a link.
 */

interface SharedFile {
  artifact: string;
  path: string;
  text: string;
}

const CONFLICT = /^(<{7}|\|{7}|>{7})( |$)/;
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;

/** The lines that are no part of a code block. A fence that nothing closes hides nothing, since a half-merged file can hold one. */
function outsideBlocks(text: string): [number, string][] {
  const lines = text.split(/\r\n?|\n/);
  const found: [number, string][] = [];
  for (let at = 0; at < lines.length; at++) {
    const fence = FENCE.exec(lines[at])?.[1];
    const closing = fence === undefined ? -1 : lines.findIndex((line, index) => index > at && line.trim().startsWith(fence) && [...line.trim()].every((sign) => sign === fence[0]));
    if (closing === -1) found.push([at + 1, lines[at]]);
    else at = closing;
  }
  return found;
}

const namesIn = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith(".md")).sort();

function readFiles(roots: KnowledgeRoots, paths: string[]): SharedFile[] {
  return paths.flatMap((path) => {
    try {
      return [{ artifact: repoRelative(roots, path), path, text: readInstallText(path) }];
    } catch {
      return [];
    }
  });
}

function conflictMarkers(files: SharedFile[]): Violation[] {
  return files.flatMap(({ artifact, text }) =>
    outsideBlocks(text)
      .filter(([, line]) => CONFLICT.test(line))
      .map(([at]) => ({ rule: KNOWLEDGE_RULES.conflictMarker, artifact, identifier: `line ${at}`, message: `Line ${at} is a conflict marker of git: the file is half-merged.` })),
  );
}

/** One finding for each pair of pages that hold a statement, at the later page by name. */
function statementsTwice(pages: SharedFile[], stems: string[]): Violation[] {
  const held = new Map<string, string[]>();
  const violations: Violation[] = [];
  pages.forEach(({ artifact, text }, index) => {
    const own = new Set<string>();
    for (const { text: statement, line } of statementLines(text)) {
      const folded = foldedStatement(statement);
      if (folded === "" || own.has(folded)) continue;
      own.add(folded);
      for (const earlier of held.get(folded) ?? []) {
        violations.push({
          rule: KNOWLEDGE_RULES.statementTwice,
          artifact,
          identifier: `line ${line}`,
          message: `Line ${line} holds a statement that also stands on the page "${earlier}"; one fact has one page.`,
        });
      }
      held.set(folded, [...(held.get(folded) ?? []), stems[index]]);
    }
  });
  return violations;
}

/** The path a link names when it is a relative one, null where it cannot be read, undefined for every other link. */
function relativePath(target: string): string | null | undefined {
  if (target === "" || /^([a-z][a-z0-9+.-]*:|[#\\/~])/i.test(target)) return undefined;
  try {
    return decodeURIComponent(target.split("#")[0].split("?")[0]) || undefined;
  } catch {
    return null;
  }
}

async function recordsMissing(roots: KnowledgeRoots, shared: SharedPlace, files: SharedFile[]): Promise<Violation[]> {
  let kept: Promise<Set<string> | null> | undefined;
  // Each file git keeps and each folder above one.
  const keptPlaces = (): Promise<Set<string> | null> =>
    (kept ??= keptFiles(shared.root).then((names) => names && new Set(["", ...names.flatMap((name) => name.split("/").map((_, at, steps) => steps.slice(0, at + 1).join("/")))])));
  const violations: Violation[] = [];
  for (const { artifact, path, text } of files) {
    for (const [at, line] of outsideBlocks(withoutComments(text))) {
      for (const target of linkTargets(line)) {
        const named = relativePath(target);
        if (named === undefined) continue;
        const found = (message: string): void =>
          void violations.push({ rule: KNOWLEDGE_RULES.recordMissing, artifact, identifier: `line ${at}: ${named ?? target}`, message: `Line ${at}: the link to ${named ?? target} ${message}.` });
        if (named === null) {
          found("cannot be read");
          continue;
        }
        const inside = relative(shared.root, resolve(dirname(path), named));
        if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
          found("leaves the repository");
          continue;
        }
        const places = await keptPlaces();
        if (places !== null && !places.has(inside.split(sep).join("/"))) found("points to what git does not keep in the repository; a new file counts once it is staged");
      }
    }
  }
  if (kept !== undefined && (await kept) === null) {
    violations.push({ rule: KNOWLEDGE_RULES.recordMissing, artifact: repoRelative(roots, shared.folder), identifier: "links", message: "git cannot say which files it keeps, so the links of the shared pages were not checked." });
  }
  return violations;
}

/** A page or decision of the workspace whose name the repository holds too: the shared one counts and this one is passed over. */
async function namedTwice(roots: KnowledgeRoots, projectDir: string, shared: SharedPlace, own: KnowledgeBase, sharedBase: KnowledgeBase): Promise<Violation[]> {
  const stems = new Set(sharedBase.pages.map(({ stem }) => stem));
  const decisions = new Set(await namesIn(join(shared.folder, DECISIONS_DIR)));
  const passedOver = [
    ...own.pages.filter(({ stem }) => stems.has(stem)).map(({ file, stem }) => [file, `${stem}.md`]),
    ...(await namesIn(join(projectDir, DECISIONS_DIR))).filter((name) => decisions.has(name)).map((name) => [join(projectDir, DECISIONS_DIR, name), name]),
  ];
  return passedOver.map(([file, name]) => ({
    rule: KNOWLEDGE_RULES.twoPlaces,
    artifact: repoRelative(roots, file),
    identifier: name,
    message: `${name} stands in the workspace and in ${repoRelative(roots, shared.folder)}; the shared one counts and this one is passed over.`,
  }));
}

/** A file in a folder below knowledge/, which every reader passes over. */
async function pagesInFolders(roots: KnowledgeRoots, folder: string): Promise<Violation[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && resolve(entry.parentPath) !== resolve(folder))
    .map((entry) => repoRelative(roots, join(entry.parentPath, entry.name)))
    .sort()
    .map((artifact) => ({
      rule: KNOWLEDGE_RULES.pageInFolder,
      artifact,
      identifier: basename(artifact),
      message: "Shared pages lie in knowledge/ itself. This file is in a folder below, so it is no page: no question, search or console gives it. Move it up, or out of knowledge/.",
    }));
}

export async function sharedFindings(roots: KnowledgeRoots, projectDir: string, shared: SharedPlace, own: KnowledgeBase, sharedBase: KnowledgeBase): Promise<Violation[]> {
  const folder = join(shared.folder, KNOWLEDGE_DIR);
  const pages = readFiles(roots, sharedBase.pages.map(({ file }) => file));
  const index = readFiles(roots, [join(folder, INDEX_FILE)]);
  const decisions = (await namesIn(join(shared.folder, DECISIONS_DIR))).map((name) => join(shared.folder, DECISIONS_DIR, name));
  const others = readFiles(roots, [join(shared.folder, "README.md"), ...decisions]);
  return [
    ...(await pagesInFolders(roots, folder)),
    ...conflictMarkers([...pages, ...index, ...others]),
    ...statementsTwice(pages, pages.map(({ path }) => sharedBase.pages.find(({ file }) => file === path)!.stem)),
    ...(await recordsMissing(roots, shared, [...pages, ...index])),
    ...(await namedTwice(roots, projectDir, shared, own, sharedBase)),
  ];
}
