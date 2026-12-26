import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { appendPlainLater } from "./plain-write.js";
import { readPlain } from "./plain-read.js";

/**
 * The two postures every append-only JSONL store in this repo holds, in one place.
 *
 * Several stores keep one JSON object per line — the activity event log, the questions store, the
 * metrics series, the agent events — and all need the same pair of guarantees for the same reasons.
 * They are written from inside host commands that must not fail because a store could not be
 * appended to, and read on paths where one bad line must not cost the rest of the file:
 *
 *  - the writer is best-effort and non-fatal — any failure is swallowed and reported as `false`,
 *    so a store problem never reaches a caller as anything but a shrug;
 *  - the reader is tolerant — a missing file reads as empty (nothing has accrued yet), blank lines
 *    are ignored, and a non-blank line that is not a valid record is skipped and counted, never
 *    thrown.
 *
 * What stays with each store is what actually differs between them: the record shape, its schema
 * version, and the validator deciding which lines count. Nothing here knows what a record means.
 */

/**
 * Append one record as a line, creating the directory and file on first write. Never rewrites or
 * reorders existing lines — appending is the only write this substrate has.
 */
export async function appendJsonLine(storePath: string, record: unknown): Promise<boolean> {
  try {
    await mkdir(dirname(storePath), { recursive: true });
    await appendPlainLater(storePath, `${JSON.stringify(record)}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Append many records in one write — for bulk writers (an import, a backfill) that would otherwise
 * open the file once per record. Same posture as the single append: never rewrites, never throws.
 */
export async function appendJsonLines(storePath: string, records: readonly unknown[]): Promise<boolean> {
  if (records.length === 0) return true;
  try {
    await mkdir(dirname(storePath), { recursive: true });
    await appendPlainLater(storePath, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    return true;
  } catch {
    return false;
  }
}

/** A store only grows, and one over its limit would read as empty. */
const LARGEST_STORE_BYTES = 512 * 1024 * 1024;

export interface JsonLinesResult<T> {
  records: T[];
  /** Count of non-blank lines that failed to parse as a valid record. */
  skipped: number;
}

/** Read every record the store holds, tolerantly; `isValid` is the store's own idea of a record. */
export async function readJsonLines<T>(
  storePath: string,
  isValid: (value: unknown) => value is T,
): Promise<JsonLinesResult<T>> {
  let raw: string;
  try {
    raw = readPlain(storePath, { follow: true, limit: LARGEST_STORE_BYTES });
  } catch {
    return { records: [], skipped: 0 };
  }

  const records: T[] = [];
  let skipped = 0;
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isValid(parsed)) records.push(parsed);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { records, skipped };
}
