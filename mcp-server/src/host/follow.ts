import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { readSession, sessionFolder, type HostSessionRecord, type SessionEvent } from "./sessions.js";

/**
 * A session's events as a page reads them, from the events file, which is the truth: each line has its
 * place, its number in the file counted from 1, so a reader that names the last place it saw is given
 * everything after it and nothing before, however often it went away and whichever host wrote the file.
 * A line still being written is not read until it is whole.
 */

const EVENTS_FILE = "events.jsonl";
const LOOK_EVERY_MS = 200;

/** An event with its place in the session's events. */
export interface PlacedEvent {
  place: number;
  event: SessionEvent;
}

/** A place a reader names: a whole number, 0 for before the first. Undefined for anything else. */
export function placeOf(text: string | null | undefined): number | undefined {
  if (text === null || text === undefined || !/^\d{1,15}$/.test(text.trim())) return undefined;
  return Number(text.trim());
}

/** Where a reading of the file stands: the bytes read, and the place of the last whole line read. */
interface Reading {
  offset: number;
  place: number;
}

/** The whole lines written since the reading, each with its place; a line that is not an event keeps its place and is not given. */
function readOn(file: string, reading: Reading): PlacedEvent[] {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return [];
  }
  if (size <= reading.offset) return [];
  const buffer = Buffer.alloc(size - reading.offset);
  const handle = openSync(file, "r");
  try {
    readSync(handle, buffer, 0, buffer.length, reading.offset);
  } finally {
    closeSync(handle);
  }
  const whole = buffer.subarray(0, buffer.lastIndexOf(0x0a) + 1);
  reading.offset += whole.length;
  const placed: PlacedEvent[] = [];
  for (const line of whole.toString("utf-8").split("\n").slice(0, -1)) {
    reading.place += 1;
    try {
      placed.push({ place: reading.place, event: JSON.parse(line) as SessionEvent });
    } catch {
      // A line that cannot be read still takes its place, so every later place stays the same.
    }
  }
  return placed;
}

const eventsFile = (rootDir: string, id: string): string => join(sessionFolder(rootDir, id), EVENTS_FILE);

/** The session's events after the place named. */
export function eventsAfter(rootDir: string, id: string, after: number): PlacedEvent[] {
  return readOn(eventsFile(rootDir, id), { offset: 0, place: 0 }).filter((placed) => placed.place > after);
}

export interface Follower {
  /** Each event after the place named, once, in order. */
  event: (placed: PlacedEvent) => void;
  /** The session's state, at the start and whenever it changes. */
  state: (record: HostSessionRecord) => void;
}

/** Follow a session's events from the file, and its state from its record, until the returned function is called. */
export function followSession(rootDir: string, id: string, after: number, follower: Follower): () => void {
  const file = eventsFile(rootDir, id);
  const reading: Reading = { offset: 0, place: 0 };
  let lastState: string | undefined;
  const look = (): void => {
    for (const placed of readOn(file, reading)) if (placed.place > after) follower.event(placed);
    const record = readSession(rootDir, id);
    if (record !== undefined && record.state !== lastState) {
      lastState = record.state;
      follower.state(record);
    }
  };
  look();
  const timer = setInterval(look, LOOK_EVERY_MS);
  return () => clearInterval(timer);
}
