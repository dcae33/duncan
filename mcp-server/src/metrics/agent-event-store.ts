import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { appendJsonLines, readJsonLines } from "../utils/jsonl-store.js";
import { type AgentEvent, isAgentEvent } from "./agent-event.js";

/**
 * Append-only agent-event store: one JSONL file per calendar month of the event's own timestamp,
 * under assistant/metrics/agent-events/ — local and gitignored, because events hold paths and
 * command heads, unlike the tracked snapshot series beside them that holds only aggregates.
 *
 * Monthly files because the volume is a few megabytes a month and is kept indefinitely: a report
 * over the last weeks opens the months it covers and nothing older, and an import deduplicating
 * against what is stored reads only the months its new events fall in.
 *
 * The postures are the shared JSONL ones (utils/jsonl-store.ts), with one addition: events arrive
 * in batches of thousands from an import, so appends are grouped into one write per month file.
 */

/** Store home relative to the repo root; personal and gitignored. */
export const AGENT_EVENTS_DIR = "assistant/metrics/agent-events";

const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;

/** The month an event belongs to, YYYY-MM, from its own timestamp. */
export function monthOf(ts: string): string {
  return new Date(ts).toISOString().slice(0, 7);
}

export function monthFilePath(storeDir: string, month: string): string {
  return join(storeDir, `${month}.jsonl`);
}

export interface AppendResult {
  /** Events written. */
  written: number;
  /** Months whose file could not be appended to; their events are not stored. */
  failedMonths: string[];
}

/** Append a batch, one write per month it touches. Best-effort: a failed month is reported, not thrown. */
export async function appendAgentEvents(
  storeDir: string,
  events: readonly AgentEvent[],
): Promise<AppendResult> {
  const byMonth = new Map<string, AgentEvent[]>();
  for (const event of events) {
    const month = monthOf(event.ts);
    const batch = byMonth.get(month);
    if (batch) batch.push(event);
    else byMonth.set(month, [event]);
  }

  const result: AppendResult = { written: 0, failedMonths: [] };
  for (const [month, batch] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
    if (await appendJsonLines(monthFilePath(storeDir, month), batch)) result.written += batch.length;
    else result.failedMonths.push(month);
  }
  return result;
}

export interface AgentEventsReadOptions {
  /** Inclusive lower bound on the event timestamp (ISO date or timestamp). */
  since?: string;
  /** Exclusive upper bound on the event timestamp (ISO date or timestamp). */
  until?: string;
  /** Read exactly these months (YYYY-MM) instead of a window. */
  months?: readonly string[];
}

export interface AgentEventsReadResult {
  events: AgentEvent[];
  /** Count of non-blank lines that failed to parse as a valid event. */
  skipped: number;
  /** The month files actually opened. */
  monthsRead: string[];
}

/** The months the store holds, oldest first; a missing store holds none. */
export async function storedMonths(storeDir: string): Promise<string[]> {
  try {
    const entries = await readdir(storeDir);
    return entries
      .map((entry) => entry.match(MONTH_FILE)?.[1])
      .filter((month): month is string => month !== undefined)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Read events tolerantly, opening only the month files the window can reach. A missing store means
 * nothing has been imported yet.
 */
export async function readAgentEvents(
  storeDir: string,
  options: AgentEventsReadOptions = {},
): Promise<AgentEventsReadResult> {
  const sinceMs = options.since === undefined ? -Infinity : Date.parse(options.since);
  const untilMs = options.until === undefined ? Infinity : Date.parse(options.until);
  const firstMonth = options.since === undefined ? "" : monthOf(options.since);
  // The bound is exclusive, so an until of midnight on the 1st does not open that month.
  const lastMonth = options.until === undefined ? "9999-12" : monthOf(new Date(untilMs - 1).toISOString());
  const wanted = options.months === undefined ? null : new Set(options.months);

  const months = (await storedMonths(storeDir)).filter((month) =>
    wanted === null ? month >= firstMonth && month <= lastMonth : wanted.has(month),
  );

  const result: AgentEventsReadResult = { events: [], skipped: 0, monthsRead: months };
  for (const month of months) {
    const { records, skipped } = await readJsonLines(monthFilePath(storeDir, month), isAgentEvent);
    result.skipped += skipped;
    for (const event of records) {
      const ms = Date.parse(event.ts);
      if (ms >= sinceMs && ms < untilMs) result.events.push(event);
    }
  }
  return result;
}
