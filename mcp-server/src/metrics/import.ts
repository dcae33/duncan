import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { type TranscriptFile, listTranscriptFiles } from "../utils/claude-transcripts.js";
import { type AgentEvent, dedupKeyOf } from "./agent-event.js";
import { appendAgentEvents, monthOf, readAgentEvents } from "./agent-event-store.js";
import { readDroppedDataPoints } from "./data-point-reviews.js";
import { readTranscriptFile } from "./hosts/claude-transcripts.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The transcript import: walk the host's transcript root, read what is new, append it to the
 * agent-event store. Run on demand only — by hand, or by a report before it reads — and never from
 * a hook, so a session does no work for metrics.
 *
 * Two mechanisms keep it cheap and exact. A cursor records, per transcript file, the size and
 * modification time last seen and the byte offset read to: an unchanged file is not opened, a
 * grown one is read from where the last import stopped, and one that shrank is read again from the
 * start. The cursor is an optimization only; correctness rests on the dedup keys every event
 * carries. Before appending, events whose keys the store already holds for that month are dropped,
 * so a lost cursor, a rewritten file or a second run never writes an event twice.
 *
 * The host prunes its own history on a retention setting, so the import reports what it can still
 * reach: per transcript directory, the window its files cover, and for files the cursor knew that
 * are now gone, the gap they leave. Nothing here throws on a bad directory or file; each is named
 * in the result and the rest of the import stands.
 *
 * Data points the operator has dropped (data-point-reviews.ts) are left out of what is written from
 * then on: a dropped field is taken off each new event, and a dropped kind is not written at all.
 * What the store already holds is never rewritten.
 */

/** The cursor's file, beside the events it describes (and gitignored with them). */
export const IMPORT_CURSOR_FILE = "import-cursor.json";

export interface CursorEntry {
  size: number;
  mtimeMs: number;
  /** Byte offset the next read starts from. */
  offset: number;
  /** Earliest and latest record timestamps seen in the file, for the coverage window. */
  firstTs?: string;
  lastTs?: string;
}

export interface ImportCursor {
  v: number;
  /** Keyed by absolute transcript path. */
  files: Record<string, CursorEntry>;
}

export interface ImportOptions {
  /** The host's transcript root, e.g. ~/.claude/projects. */
  transcriptRoot: string;
  /** The agent-event store directory; the cursor lives in it. */
  storeDir: string;
  /** One transcript directory, by name under the root or absolute; default every directory. */
  dir?: string;
  /** Read and count everything, write nothing. */
  dryRun?: boolean;
  /**
   * Only events at or after this ISO date or timestamp. A windowed pass reads its files whole and
   * leaves the cursor untouched, so a later full import still finds everything before the window.
   */
  since?: string;
  /** The operator's data-point decisions; nothing is dropped when absent. */
  reviewsPath?: string;
}

export interface CoverageWindow {
  dir: string;
  files: number;
  earliest?: string;
  latest?: string;
}

export interface ImportResult {
  dryRun: boolean;
  filesRead: number;
  filesUnchanged: number;
  /** Events appended (in a dry run, the events that would be). */
  eventsWritten: number;
  /** Events dropped because the store already held their key. */
  duplicatesDropped: number;
  /** Assistant records whose usage had already been counted under the same message id. */
  messagesDeduplicated: number;
  /** Transcript lines that did not parse. */
  linesSkipped: number;
  /** Per transcript directory, the window its present files cover. */
  coverage: CoverageWindow[];
  /** Per transcript directory, files the cursor knew that the host has since deleted. */
  pruned: CoverageWindow[];
  /** Directories and files that could not be read (or, for the cursor, written), with why. */
  unreadable: { path: string; reason: string }[];
  /** Store months that could not be appended to; their files' cursors were not advanced. */
  failedMonths: string[];
}

const CURSOR_VERSION = 1;

export async function readImportCursor(storeDir: string): Promise<ImportCursor> {
  try {
    const parsed = JSON.parse(await readFile(join(storeDir, IMPORT_CURSOR_FILE), "utf-8")) as ImportCursor;
    if (typeof parsed?.files === "object" && parsed.files !== null) return parsed;
  } catch {
    // No cursor, or an unreadable one: read everything, and let dedup keep the store exact.
  }
  return { v: CURSOR_VERSION, files: {} };
}

const reasonOf = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? String(error);

const earlier = (a?: string, b?: string): string | undefined =>
  a === undefined || (b !== undefined && b < a) ? b : a;
const later = (a?: string, b?: string): string | undefined =>
  a === undefined || (b !== undefined && b > a) ? b : a;

/** The transcript directory a file belongs to: the first path segment under the root. */
const dirOf = (root: string, path: string): string => relative(root, path).split(sep)[0];

async function transcriptDirs(options: ImportOptions, result: ImportResult): Promise<string[]> {
  if (options.dir !== undefined) {
    return [isAbsolute(options.dir) ? options.dir : join(options.transcriptRoot, options.dir)];
  }
  try {
    const entries = await readdir(options.transcriptRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(options.transcriptRoot, entry.name))
      .sort();
  } catch (error) {
    result.unreadable.push({ path: options.transcriptRoot, reason: reasonOf(error) });
    return [];
  }
}

/** Import what is new under the transcript root. Never throws on a directory, file or store. */
export async function importTranscripts(options: ImportOptions): Promise<ImportResult> {
  const { transcriptRoot: root, storeDir, since } = options;
  const dryRun = options.dryRun === true;
  const sinceMs = since === undefined ? -Infinity : Date.parse(since);
  const result: ImportResult = {
    dryRun,
    filesRead: 0,
    filesUnchanged: 0,
    eventsWritten: 0,
    duplicatesDropped: 0,
    messagesDeduplicated: 0,
    linesSkipped: 0,
    coverage: [],
    pruned: [],
    unreadable: [],
    failedMonths: [],
  };

  const dropped =
    options.reviewsPath === undefined
      ? new Set<string>()
      : await readDroppedDataPoints(options.reviewsPath, new Date().toISOString().slice(0, 10));
  const cursor = await readImportCursor(storeDir);
  const next: ImportCursor = { v: CURSOR_VERSION, files: { ...cursor.files } };
  const present = new Set<string>();
  const fileMonths = new Map<string, Set<string>>();
  const collected: AgentEvent[] = [];
  const dirs = await transcriptDirs(options, result);

  for (const dir of dirs) {
    let files: TranscriptFile[];
    try {
      files = await listTranscriptFiles(dir);
    } catch (error) {
      result.unreadable.push({ path: dir, reason: reasonOf(error) });
      continue;
    }

    for (const file of files) {
      present.add(file.path);
      try {
        const { size, mtimeMs } = await stat(file.path);
        const known = since === undefined ? cursor.files[file.path] : undefined;
        if (since !== undefined && mtimeMs < sinceMs) continue;
        if (known && known.size === size && known.mtimeMs === mtimeMs) {
          result.filesUnchanged++;
          continue;
        }

        // A file that shrank was rewritten: read it again from the start, under the same dedup.
        const offset = known && size >= known.size ? known.offset : 0;
        const read = await readTranscriptFile(file, { offset });
        result.filesRead++;
        result.linesSkipped += read.skipped;
        result.messagesDeduplicated += read.messagesDeduplicated;

        const events = read.events
          .filter((event) => Date.parse(event.ts) >= sinceMs && !dropped.has(`kind:${event.kind}`))
          .map((event) => withoutDropped(event, dropped));
        collected.push(...events);
        fileMonths.set(file.path, new Set(events.map((event) => monthOf(event.ts))));
        const carried = offset === 0 ? undefined : known;
        next.files[file.path] = {
          size,
          mtimeMs,
          offset: read.resumeOffset,
          firstTs: earlier(carried?.firstTs, read.firstTs),
          lastTs: later(carried?.lastTs, read.lastTs),
        };
      } catch (error) {
        result.unreadable.push({ path: file.path, reason: reasonOf(error) });
      }
    }
  }

  const fresh = await dropStored(storeDir, collected, result);
  result.eventsWritten = fresh.length;

  if (!dryRun && fresh.length > 0) {
    const appended = await appendAgentEvents(storeDir, fresh);
    result.eventsWritten = appended.written;
    result.failedMonths = appended.failedMonths;
    // A file whose events could not all be stored keeps its old cursor, so the next run retries it.
    for (const [path, months] of fileMonths) {
      if (appended.failedMonths.some((month) => months.has(month))) {
        if (cursor.files[path]) next.files[path] = cursor.files[path];
        else delete next.files[path];
      }
    }
  }

  const scanned = new Set(dirs.map((dir) => relative(root, dir)));
  // Every directory read is listed, so one that holds no transcripts says so with a count of zero.
  const coverage = new Map<string, CoverageWindow>(
    [...scanned].map((dir) => [dir, { dir, files: 0 }]),
  );
  const pruned = new Map<string, CoverageWindow>();
  for (const [path, entry] of Object.entries(next.files)) {
    const dir = dirOf(root, path);
    if (!scanned.has(dir)) continue;
    const windows = present.has(path) ? coverage : pruned;
    const window = windows.get(dir) ?? { dir, files: 0 };
    window.files++;
    window.earliest = earlier(window.earliest, entry.firstTs);
    window.latest = later(window.latest, entry.lastTs);
    windows.set(dir, window);
  }
  const byDir = (a: CoverageWindow, b: CoverageWindow): number => a.dir.localeCompare(b.dir);
  result.coverage = [...coverage.values()].sort(byDir);
  result.pruned = [...pruned.values()].sort(byDir);

  if (!dryRun && since === undefined) {
    try {
      await mkdir(storeDir, { recursive: true });
      writePlain(join(storeDir, IMPORT_CURSOR_FILE), `${JSON.stringify(next)}\n`);
    } catch (error) {
      result.unreadable.push({ path: join(storeDir, IMPORT_CURSOR_FILE), reason: reasonOf(error) });
    }
  }
  return result;
}

/** The event without the fields the operator dropped; the decision store refuses the ones it needs. */
function withoutDropped(event: AgentEvent, dropped: ReadonlySet<string>): AgentEvent {
  if (dropped.size === 0) return event;
  return Object.fromEntries(Object.entries(event).filter(([field]) => !dropped.has(field))) as unknown as AgentEvent;
}

/**
 * The events whose keys the store does not hold yet, in time order. Only the months the new events
 * fall in are read: an event's key can only already be stored under its own timestamp's month.
 */
async function dropStored(
  storeDir: string,
  events: AgentEvent[],
  result: ImportResult,
): Promise<AgentEvent[]> {
  if (events.length === 0) return [];
  const months = [...new Set(events.map((event) => monthOf(event.ts)))];
  const stored = await readAgentEvents(storeDir, { months });
  const seen = new Set(stored.events.map(dedupKeyOf));

  const fresh: AgentEvent[] = [];
  for (const event of events) {
    const key = dedupKeyOf(event);
    if (seen.has(key)) {
      result.duplicatesDropped++;
      continue;
    }
    seen.add(key);
    fresh.push(event);
  }
  return fresh.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}
