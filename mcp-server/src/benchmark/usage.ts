/**
 * What an agent run prints, read as data. Claude Code's stream-json output holds one JSON object per
 * line: a `result` line with the run's figures and `rate_limit_event` lines with the subscription's
 * usage windows. A single JSON object (the earlier format, and what a custom agent template may print)
 * still parses, with no usage reading. A reading that is absent is unknown, never zero.
 */

export type LimitStatus = "allowed" | "allowed_warning" | "rejected";

export interface UsageWindow {
  /** 0 to 1. */
  utilization: number;
  /** Epoch seconds. */
  resetsAt: number;
}

export interface UsageReading {
  status: LimitStatus;
  fiveHour: UsageWindow;
  sevenDay: UsageWindow;
  isUsingOverage: boolean;
  overageStatus?: string;
  /** ISO time the reading was taken. */
  takenAt: string;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

const LIMIT_STATUSES: readonly string[] = ["allowed", "allowed_warning", "rejected"];

function windowOf(value: unknown): UsageWindow | null {
  const window = asObject(value);
  if (window === null) return null;
  const resetsAt = window.resetsAt ?? window.resets_at;
  if (typeof window.utilization !== "number" || typeof resetsAt !== "number") return null;
  return { utilization: window.utilization, resetsAt };
}

/** The reading a `rate_limit_event` line carries, or null when it lacks a status or either window. */
export function readingOfEvent(event: Json, takenAt: string): UsageReading | null {
  const info = asObject(event.rate_limit_info);
  const windows = asObject(info?.unifiedWindows);
  if (info === null || windows === null) return null;
  const fiveHour = windowOf(windows.five_hour ?? windows.fiveHour);
  const sevenDay = windowOf(windows.seven_day ?? windows.sevenDay);
  if (typeof info.status !== "string" || !LIMIT_STATUSES.includes(info.status) || fiveHour === null || sevenDay === null) return null;
  return {
    status: info.status as LimitStatus,
    fiveHour,
    sevenDay,
    isUsingOverage: info.isUsingOverage === true,
    ...(typeof info.overageStatus === "string" ? { overageStatus: info.overageStatus } : {}),
    takenAt,
  };
}

export interface ParsedOutput {
  /** The result object: the whole output when it is one object, else the stream's last `result` line. */
  result: Json | null;
  /** The last usable rate_limit_event; absent when the output had none. */
  usage?: UsageReading;
}

function events(stdout: string): { events: Json[]; single: Json | null } {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (Array.isArray(parsed)) return { events: parsed.map(asObject).filter((entry): entry is Json => entry !== null), single: null };
    const object = asObject(parsed);
    return { events: object === null ? [] : [object], single: object };
  } catch {
    const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const objects = lines.flatMap((line) => {
      try {
        const object = asObject(JSON.parse(line));
        return object === null ? [] : [object];
      } catch {
        return [];
      }
    });
    return { events: objects, single: null };
  }
}

export function parseAgentOutput(stdout: string, takenAt: string): ParsedOutput {
  const { events: all, single } = events(stdout);
  const result = single ?? [...all].reverse().find((entry) => entry.type === "result") ?? null;
  const usage = [...all]
    .reverse()
    .filter((entry) => entry.type === "rate_limit_event")
    .map((entry) => readingOfEvent(entry, takenAt))
    .find((reading): reading is UsageReading => reading !== null);
  return { result, ...(usage === undefined ? {} : { usage }) };
}
