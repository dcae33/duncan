/**
 * Where marks land.
 *
 * The proxy is a local process with filesystem access, which is the whole reason nothing else needs a
 * receiving endpoint. The obvious alternative was to widen the companion server's validated-write
 * surface to accept a mark, and it was declined deliberately: that surface is narrow on purpose —
 * every write goes through a command core with its own validation — and widening it to carry
 * free-form payloads would trade a real safety property for a convenience the proxy already provides
 * by being where it is.
 *
 * LIFECYCLE, stated rather than left implicit.
 *
 *   Marks are working data with a short life, not durable project state. They are not committed, they
 *   are not part of a project's record, and losing the directory costs nothing that cannot be
 *   recreated by pointing at the thing again.
 *
 *   Nothing deletes a mark automatically. Not reading it, not acting on it, not restarting the proxy.
 *   The asymmetry is deliberate and it runs one way: a mark that vanishes before the agent reads it
 *   is a silent failure — the operator pointed at something, nothing happened, and there is no error
 *   to notice — while a mark that lingers after it has been dealt with is a stale file in a
 *   gitignored directory. So the store errs toward keeping marks.
 *
 *   The only removal is an explicit one: `clearMarks`, reached through the `marks` command with
 *   `clear`. That is what bounds the directory's growth — an operator action, not a timer, because a
 *   timer would be exactly the mechanism that makes the silent failure possible.
 *
 * Paths arrive as arguments. Nothing here reads the repo config: the config module is unloadable
 * under the test transform, and a store whose location can only be discovered by running the thing is
 * a store whose location is untested.
 */

import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { parseMark, type Mark, type MarkPayload } from "./mark.js";
import { appendPlain, writePlain } from "../utils/plain-write.js";

/**
 * Where marks live, relative to the repo root.
 *
 * Under `assistant/` with the other regenerable local artifacts — the activity log, the derived graph
 * index, the rendered dashboard — because that is already the place this repo keeps personal,
 * rebuildable data out of version control, and inventing a second such place would mean two rules to
 * remember.
 */
export const MARKS_DIR = "assistant/annotations";

/** The marks directory for a repo root. */
export function marksDir(rootDir: string): string {
  return join(rootDir, MARKS_DIR);
}

/** A project's todos file, which is where a pending mark has to appear to be seen again. */
export function todosPath(projectsDir: string, project: string): string {
  return join(projectsDir, project, "todos.md");
}

export interface WrittenMark {
  readonly mark: Mark;
  readonly path: string;
  /**
   * The todos file a pointer was appended to, or null when none was — no project stamped, no todos
   * path given, or a write that did not go through. Reported so a caller can say what happened
   * without having to go and look.
   */
  readonly routedTo: string | null;
}

/**
 * Write one posted mark.
 *
 * Identity and time are stamped here rather than trusted from the payload: both arrive from a page,
 * and a browser clock that is wrong or an id that collides would corrupt the ordering of a store the
 * agent reads in order. The filename leads with a sortable timestamp so a directory listing is
 * already the reading order.
 */
export async function writeMark(
  dir: string,
  payload: MarkPayload,
  options: { now?: () => Date; id?: string; todosPath?: string } = {},
): Promise<WrittenMark> {
  const at = (options.now ?? (() => new Date()))();
  const id = options.id ?? randomBytes(4).toString("hex");
  const mark: Mark = { id, createdAt: at.toISOString(), ...payload };

  await mkdir(dir, { recursive: true });
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const path = join(dir, `${stamp}-${id}.json`);
  // Pretty-printed: a mark is read by a person as often as by a program, and the file is small.
  writePlain(path, `${JSON.stringify(mark, null, 2)}\n`);

  // Strictly after the mark is on disk, so the routing can only ever add something.
  const routedTo = mark.project && options.todosPath ? await pointFromTodos(options.todosPath, mark) : null;

  return { mark, path, routedTo };
}

/** The heading a routed mark lands under. Matched exactly, so it is written once and reused. */
const TODOS_HEADING = "## Marks from the browser";

/** Written with the heading, because a reader of the todos has no other way to know marks exist. */
const TODOS_INTRO = "Pointed at in a proxied session; read one in full with `marks '{\"id\":\"...\"}'`.";

/**
 * Say in the project's todos that a mark is waiting.
 *
 * A mark on disk is a mark nobody has been told about. The todos file is the one place per project
 * that is already read — by the operator, and by the sessions that summarise where a project stands
 * — so a one-line pointer there is what makes a pending mark visible without inventing a second
 * surface for it to be missed in.
 *
 * Two properties, both deliberate:
 *
 *   Append-only. It never rewrites, reorders or reformats a file the operator writes by hand, and it
 *   never edits a line it wrote earlier. The heading is emitted only when the file does not already
 *   end in this section, so consecutive marks group and an operator's own note between two of them
 *   simply starts a new group rather than being written around.
 *
 *   Best-effort. Every failure here returns null and nothing else. The mark is already on disk when
 *   this runs, and a project whose todos file cannot be written — read-only, a stale path, a
 *   directory in the way — must not turn a saved mark into a lost one.
 */
async function pointFromTodos(path: string, mark: Mark): Promise<string | null> {
  try {
    let existing = "";
    try {
      existing = await readFile(path, "utf-8");
    } catch {
      // No todos file yet. Appending creates one, which is the same file the operator would have made.
    }

    const parts: string[] = [];
    if (existing !== "" && !existing.endsWith("\n")) parts.push("\n");
    if (lastHeading(existing) !== TODOS_HEADING) {
      if (existing !== "") parts.push("\n");
      parts.push(`${TODOS_HEADING}\n\n${TODOS_INTRO}\n\n`);
    }
    parts.push(`${todosLine(mark)}\n`);

    appendPlain(path, parts.join(""));
    return path;
  } catch {
    return null;
  }
}

function todosLine(mark: Mark): string {
  const note = mark.note.replace(/\s+/g, " ").trim();
  const said = note === "" ? "(none given — the operator pointed without typing)" : clip(note, 200);
  return `- [ ] mark \`${mark.id}\` on ${pagePath(mark.url)} — ${said}`;
}

function lastHeading(text: string): string | null {
  const headings = text.match(/^#{1,6} .*$/gm);
  return headings === null ? null : headings[headings.length - 1].trimEnd();
}

/** The page as a reader recognises it. The origin is the proxy's own ephemeral port, which is noise. */
function pagePath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url === "" ? "(no page recorded)" : url;
  }
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export interface MarkListing {
  readonly marks: Mark[];
  /**
   * Files in the store that could not be read as marks. Reported rather than deleted or ignored: a
   * half-written file is evidence of something going wrong, and quietly removing it removes the
   * evidence too.
   */
  readonly unreadable: string[];
}

/**
 * Every mark in the store, oldest first.
 *
 * Reading does not consume. An agent that read marks destructively would lose them whenever two
 * sessions looked at once, or whenever a session read them and then crashed — and the operator would
 * have no way to tell that from "the agent ignored me".
 */
export async function readMarks(dir: string): Promise<MarkListing> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    // No directory means no marks, which is the ordinary state and never an error.
    return { marks: [], unreadable: [] };
  }

  const marks: Mark[] = [];
  const unreadable: string[] = [];

  for (const entry of entries.filter((name) => name.endsWith(".json")).sort()) {
    const path = join(dir, entry);
    try {
      const raw = JSON.parse(await readFile(path, "utf-8")) as Record<string, unknown>;
      const payload = parseMark(raw);
      marks.push({ id: String(raw.id ?? entry), createdAt: String(raw.createdAt ?? ""), ...payload });
    } catch {
      unreadable.push(path);
    }
  }

  marks.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  return { marks, unreadable };
}

/**
 * Remove marks, and only when asked.
 *
 * The one deletion path in the store, and it exists so the directory has a bound that is an operator
 * action rather than a timer. Naming an id clears one mark; naming none clears the store.
 */
export async function clearMarks(dir: string, options: { id?: string } = {}): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const entry of entries.filter((name) => name.endsWith(".json"))) {
    if (options.id !== undefined && !entry.includes(options.id)) continue;
    const path = join(dir, entry);
    await rm(path, { force: true });
    removed.push(path);
  }
  return removed;
}
