import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { writePlain } from "../utils/plain-write.js";

/**
 * The slips of a conversation, kept from the end of a turn until the agent is told of them before its
 * next message: the rule and what broke it, never the message.
 */

export const SLIPS_FOLDER = "assistant/rules/slips";
/** A note older than this belongs to a conversation that did not go on. */
const NOTE_LONGEST_MS = 24 * 60 * 60 * 1000;

/** One rule the messages broke: each sign or word, and how often it stood in them. */
export interface Slip {
  rule: string;
  place: string;
  line: string;
  instead?: string;
  found: { shown: string; times: number }[];
  /** Set when they are signs that count only together: to weigh, and no breach. */
  weak?: true;
}

export interface SlipNote {
  /** The time of the last message looked at, which a turn that ends a second time is judged after. */
  upTo: string;
  slips: Slip[];
}

const noteFile = (rootDir: string, listener: string): string => join(rootDir, SLIPS_FOLDER, `${listener}.json`);

/** The note kept for a listener, or null. */
export function readSlips(rootDir: string, listener: string): SlipNote | null {
  try {
    const note = JSON.parse(readFileSync(noteFile(rootDir, listener), "utf-8")) as Partial<SlipNote> | null;
    return typeof note?.upTo === "string" && Array.isArray(note.slips) ? (note as SlipNote) : null;
  } catch {
    return null;
  }
}

/** Keep the slips for a listener, added to those that wait to be said. */
export function keepSlips(rootDir: string, listener: string, upTo: string, slips: Slip[]): void {
  const waiting = readSlips(rootDir, listener)?.slips ?? [];
  for (const slip of slips) {
    const same = waiting.find(({ rule, place, weak }) => rule === slip.rule && place === slip.place && weak === slip.weak);
    if (same === undefined) {
      waiting.push(slip);
      continue;
    }
    for (const { shown, times } of slip.found) {
      const counted = same.found.find((found) => found.shown === shown);
      if (counted === undefined) same.found.push({ shown, times });
      else counted.times += times;
    }
  }
  mkdirSync(join(rootDir, SLIPS_FOLDER), { recursive: true });
  writePlain(noteFile(rootDir, listener), JSON.stringify({ upTo, slips: waiting } satisfies SlipNote));
}

/** Take a listener's note away once it is said. */
export const dropSlips = (rootDir: string, listener: string): void => rmSync(noteFile(rootDir, listener), { force: true });

/** Take away the notes that were never said. */
export function clearOldSlips(rootDir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(join(rootDir, SLIPS_FOLDER));
  } catch {
    return;
  }
  for (const name of names) {
    const file = join(rootDir, SLIPS_FOLDER, name);
    if (now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now) > NOTE_LONGEST_MS) rmSync(file, { force: true });
  }
}
