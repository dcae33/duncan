import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { listTranscriptFiles, type TranscriptFile } from "../metrics/hosts/claude-transcripts.js";
import { claudeAdapter } from "../models/claude-adapter.js";
import type { PlacedEvent } from "./follow.js";
import { readingOf, type Reading } from "./reading.js";

/**
 * The sessions of this install opened elsewhere, in a terminal, an editor or the vendor's own app, read
 * from the transcripts the vendor's command line keeps for the install's folder, and only read: nothing
 * here writes, and nothing about a desk session can be changed. The host's own sessions are not among
 * them, since their transcripts lie in the host's records. A transcript is read as far as it is whole,
 * and through the same reading as a session of the host.
 */

export const DESK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const WORDS_SHOWN = 200;

/** The vendor's own name for a session, which names its file and nothing outside the folder. */
const DESK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const isDeskId = (id: string): boolean => DESK_ID.test(id);

export interface DeskSession {
  id: string;
  startedAt: string;
  changedAt: string;
  firstWords: string;
  lastLine?: string;
}

export interface DeskOptions {
  /** The command line's own folder; its variable when set, else the one in the home. */
  vendorFolder?: string;
  now?: Date;
}

/** The folder of the transcripts the command line keeps for the install's folder. */
export function deskFolder(rootDir: string, vendorFolder: string = process.env[claudeAdapter.files.folderVariable] ?? join(homedir(), claudeAdapter.files.folderInHome)): string {
  return join(vendorFolder, claudeAdapter.files.transcriptsOf(rootDir));
}

/** The lines of a transcript as events, as far as it is whole; each line's place is its number in the file. */
function eventsOf(path: string): PlacedEvent[] {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  const whole = text.slice(0, text.lastIndexOf("\n") + 1).split("\n").slice(0, -1);
  return whole.flatMap((line, index) => {
    try {
      const record = JSON.parse(line) as { timestamp?: unknown; isSidechain?: unknown };
      // A subagent's records written into the main file are its own conversation, not this one.
      if (record.isSidechain === true) return [];
      return [{ place: index + 1, event: { run: 1, at: typeof record.timestamp === "string" ? record.timestamp : "", line } }];
    } catch {
      return [];
    }
  });
}

function summaryOf(id: string, events: PlacedEvent[], changedAt: string): DeskSession | undefined {
  const { items } = readingOf(events);
  const first = items.find((item) => item.kind === "sent");
  if (first === undefined || first.kind !== "sent") return undefined;
  const said = items.filter((item) => item.kind === "said").at(-1);
  const lastLine = said?.kind === "said" ? said.text.split("\n").map((line) => line.trim()).filter((line) => line !== "").at(-1) : undefined;
  return {
    id,
    startedAt: events.find((placed) => placed.event.at !== "")?.event.at ?? changedAt,
    changedAt,
    firstWords: first.text.slice(0, WORDS_SHOWN),
    ...(lastLine === undefined ? {} : { lastLine: lastLine.slice(0, WORDS_SHOWN) }),
  };
}

/** The desk session's file, when it is one of the install's that changed in the last seven days. */
async function recentFiles(rootDir: string, options: DeskOptions): Promise<{ id: string; path: string; changedAt: string }[]> {
  const folder = deskFolder(rootDir, options.vendorFolder);
  const since = (options.now ?? new Date()).getTime() - DESK_DAYS * DAY_MS;
  let files: TranscriptFile[];
  try {
    files = await listTranscriptFiles(folder);
  } catch {
    return [];
  }
  return files.flatMap((file) => {
    if (file.parentSessionId !== undefined || !isDeskId(file.sessionId)) return [];
    const changed = statSync(file.path, { throwIfNoEntry: false })?.mtime;
    return changed === undefined || changed.getTime() < since ? [] : [{ id: file.sessionId, path: file.path, changedAt: changed.toISOString() }];
  });
}

/** The desk sessions of the last seven days, newest first. A transcript with no message of the person's is not a session to read. */
export async function listDeskSessions(rootDir: string, options: DeskOptions = {}): Promise<DeskSession[]> {
  const sessions = (await recentFiles(rootDir, options)).flatMap((file) => summaryOf(file.id, eventsOf(file.path), file.changedAt) ?? []);
  return sessions.sort((first, second) => second.changedAt.localeCompare(first.changedAt));
}

/** One desk session to read, from a place on; undefined for a name that is not one of the list. */
export async function readDeskSession(rootDir: string, id: string, options: DeskOptions & { after?: number } = {}): Promise<{ session: DeskSession; reading: Reading } | undefined> {
  if (!isDeskId(id)) return undefined;
  const file = (await recentFiles(rootDir, options)).find((candidate) => candidate.id === id);
  if (file === undefined) return undefined;
  const events = eventsOf(file.path);
  const session = summaryOf(id, events, file.changedAt);
  return session === undefined ? undefined : { session, reading: readingOf(events, [], options.after ?? 0) };
}
