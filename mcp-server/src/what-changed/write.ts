import { mkdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ChangeRefusal, readChanges, type Change } from "../utils/repository-change.js";
import { editorLinks } from "./editor-link.js";
import { checkGiven, parseGiven, pieceView, type Given } from "./input.js";
import { notDrawnReason, renderChangePage, totalsOf } from "./page.js";
import { colourLines } from "./syntax.js";
import { markWords } from "./words.js";
import { writePlain } from "../utils/plain-write.js";

export const RECORD_FORMAT = 1;
export const PAGES_FOLDER = "assistant/what-changed";

export class WhatChangedRefusal extends Error {
  constructor(readonly problems: string[]) {
    super(problems.length === 1 ? problems[0] : `${problems.length} problems; nothing was written`);
    this.name = "WhatChangedRefusal";
  }
}

export interface WriteContext {
  rootDir: string;
  codebasesDir: string;
  projectExists: (project: string) => boolean;
  milestoneNames: (project: string) => Promise<string[]>;
  /** The install's whatChangedEditor setting, as read. */
  editorSetting: unknown;
  environment?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export interface WhatChangedAnswer {
  page: string;
  record: string;
  files: number;
  added: number;
  removed: number;
  stops: number;
  warnings?: string[];
}

function recordOf(given: Given, changes: Change[], madeAt: Date): unknown {
  const stops = given.stops.map((stop) => ({
    title: stop.title,
    before: stop.before,
    now: stop.now,
    code: stop.code.map((piece) => {
      const repositoryAt = piece.repository === undefined ? 0 : given.repositories.findIndex((repository) => repository.folder === piece.repository);
      const file = changes[repositoryAt].files.find((candidate) => candidate.path === piece.file)!;
      const reason = notDrawnReason(file);
      const { notes, leftOut } = piece;
      const base = { repository: changes[repositoryAt].folder, file: piece.file, from: piece.from, to: piece.to, notes: notes ?? [], leftOut: leftOut ?? null };
      if (reason !== null) return { ...base, notDrawn: reason, notShown: file.added + file.removed, lines: [] };
      const view = pieceView(file, piece.from, piece.to);
      const parts = colourLines(file.path, view.lines);
      const words = markWords(view.lines);
      return {
        ...base,
        notDrawn: null,
        notShown: file.added + file.removed - view.changedShown,
        lines: view.lines.map((line, at) => ({ kind: line.kind, before: line.before, after: line.after, text: line.text, parts: parts[at], words: words[at] })),
      };
    }),
  }));
  return {
    format: RECORD_FORMAT,
    madeAt: madeAt.toISOString(),
    given,
    commits: changes.map((change) => ({ folder: change.folder, from: change.from, to: change.to })),
    files: changes.flatMap((change) =>
      change.files.map((file) => ({ repository: change.folder, path: file.path, earlierPath: file.earlierPath, status: file.status, added: file.added, removed: file.removed, binary: file.binary })),
    ),
    stops,
  };
}

// Both files go into a folder of their own first and swap in by rename, so a failure leaves an earlier page as it was.
async function replaceFolder(folder: string, files: Record<string, string>): Promise<void> {
  const parent = resolve(folder, "..");
  const leaf = folder.slice(parent.length + 1);
  const fresh = join(parent, `.${leaf}.new-${process.pid}`);
  const old = join(parent, `.${leaf}.old-${process.pid}`);
  await mkdir(parent, { recursive: true });
  await rm(fresh, { recursive: true, force: true });
  await mkdir(fresh);
  try {
    for (const [name, content] of Object.entries(files)) writePlain(join(fresh, name), content);
  } catch (error) {
    await rm(fresh, { recursive: true, force: true });
    throw error;
  }
  let moved = false;
  try {
    await rename(folder, old);
    moved = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      await rm(fresh, { recursive: true, force: true });
      throw error;
    }
  }
  try {
    await rename(fresh, folder);
  } catch (error) {
    if (moved) await rename(old, folder);
    await rm(fresh, { recursive: true, force: true });
    throw error;
  }
  if (moved) await rm(old, { recursive: true, force: true });
}

/** Makes the page and the record of one change, or refuses with every problem and writes nothing. */
export async function writeWhatChanged(raw: unknown, context: WriteContext): Promise<WhatChangedAnswer> {
  const parsed = parseGiven(raw);
  if ("problems" in parsed) throw new WhatChangedRefusal(parsed.problems);
  const { project, name } = parsed.given;
  if (!context.projectExists(project)) throw new WhatChangedRefusal([`project ${project} does not exist`]);
  const absolute = (folder: string): string => resolve(context.rootDir, folder);
  const given: Given = {
    ...parsed.given,
    repositories: parsed.given.repositories.map((repository) => ({ ...repository, folder: absolute(repository.folder) })),
    stops: parsed.given.stops.map((stop) => ({
      ...stop,
      code: stop.code.map((piece) => (piece.repository === undefined ? piece : { ...piece, repository: absolute(piece.repository) })),
    })),
  };

  let changes: Change[];
  try {
    changes = await readChanges(given.repositories.map(({ folder, from, to }) => ({ folder, from, to })), context.codebasesDir);
  } catch (error) {
    if (error instanceof ChangeRefusal) throw new WhatChangedRefusal(error.problems);
    throw error;
  }
  const problems = checkGiven(given, changes, await context.milestoneNames(project));
  if (problems.length > 0) throw new WhatChangedRefusal(problems);

  const links = editorLinks(context.editorSetting, context.environment);
  const html = renderChangePage(given, changes, { editorLink: links.link });
  const record = JSON.stringify(recordOf(given, changes, (context.now ?? (() => new Date()))()), null, 2) + "\n";
  const relative = `${PAGES_FOLDER}/${project}/${name}`;
  await replaceFolder(join(context.rootDir, relative), { "index.html": html, "record.json": record });
  const totals = totalsOf(changes);
  return {
    page: `${relative}/index.html`,
    record: `${relative}/record.json`,
    files: totals.files,
    added: totals.added,
    removed: totals.removed,
    stops: given.stops.length,
    ...(links.problem === null ? {} : { warnings: [links.problem] }),
  };
}
