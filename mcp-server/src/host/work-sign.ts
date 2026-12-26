import { eventsAfter, type PlacedEvent } from "./follow.js";
import { readingOf, retryOf, type OutputLine, type StepItem } from "./reading.js";
import { readSession, type HostSessionRecord } from "./sessions.js";

/**
 * What a session's run is doing at this moment, and when it last gave a sign of life, worked out from
 * the session's record and the events of its going run alone, so it is right after the page is loaded
 * again and after the host started again. Nothing of a page is here, and nothing is written.
 */

/** The command line's line that says it is ready, which carries the model it runs on. */
const READY_SUBTYPE = "init";

export type WorkDoing =
  | { kind: "starting" }
  | { kind: "thinking" }
  | { kind: "step"; tool: string; what: string; open: number }
  | { kind: "retrying"; attempt: number; most: number; status?: number | string }
  | { kind: "waiting-for-person"; since: string }
  | { kind: "waiting-turn"; place?: number; behindName?: true }
  | { kind: "none" };

export interface WorkSign {
  doing: WorkDoing;
  /** The moment of the going run's last sign of life: its last event of any kind, or its start before its first line. */
  lastSignOfLife?: string;
}

function outputLineOf(text: string): OutputLine | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as OutputLine) : undefined;
  } catch {
    return undefined;
  }
}

/** What the going run does, from its events: a retry while it is the last line, then the open steps, then thinking once the command line is ready. */
function doingOfRun(events: PlacedEvent[]): WorkDoing {
  const lines = events.flatMap((placed) => ("line" in placed.event ? [outputLineOf(placed.event.line)] : [])).filter((line): line is OutputLine => line !== undefined);
  const retry = retryOf(lines.at(-1));
  if (retry !== undefined) return { kind: "retrying", attempt: retry.attempt ?? 1, most: retry.most, ...(retry.status === undefined ? {} : { status: retry.status }) };
  const open = readingOf(events).items.filter((item): item is StepItem => item.kind === "step" && item.result === undefined);
  const latest = open.at(-1);
  if (latest !== undefined) return { kind: "step", tool: latest.tool, what: latest.what, open: open.length };
  return lines.some((line) => line.type === "system" && line.subtype === READY_SUBTYPE) ? { kind: "thinking" } : { kind: "starting" };
}

/** Whether an event is one the run gave: a line that can be read, or a sentence of the host. */
const isSignOfLife = (placed: PlacedEvent): boolean => !("line" in placed.event) || outputLineOf(placed.event.line) !== undefined;

/** What the session's run is doing, from its record and its events. */
export function workSignOf(record: HostSessionRecord, events: readonly PlacedEvent[]): WorkSign {
  if (record.state === "waiting-turn") return { doing: { kind: "waiting-turn", ...(record.place === undefined ? {} : { place: record.place }), ...(record.behindName === undefined ? {} : { behindName: record.behindName }) } };
  if (record.state !== "running" && record.state !== "waiting-for-person") return { doing: { kind: "none" } };
  const number = record.running?.number ?? record.runs;
  const ofRun = events.filter((placed) => placed.event.run === number);
  const lastSignOfLife = ofRun.filter(isSignOfLife).at(-1)?.event.at ?? record.running?.startedAt ?? record.changedAt;
  if (record.state === "waiting-for-person") return { doing: { kind: "waiting-for-person", since: record.held?.[0]?.at ?? record.changedAt }, lastSignOfLife };
  return { doing: doingOfRun(ofRun), lastSignOfLife };
}

/** The model the command line reported in its ready line, of the latest run that has one that names it; a later run that has not reported yet leaves it. */
export function reportedModelOf(events: readonly PlacedEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { event } = events[index];
    const line: (OutputLine & { model?: unknown }) | undefined = "line" in event ? outputLineOf(event.line) : undefined;
    if (line?.type === "system" && line.subtype === READY_SUBTYPE && typeof line.model === "string") return line.model;
  }
  return undefined;
}

/** What a session's run is doing, read from its files; undefined when there is no such session. */
export function readWorkSign(rootDir: string, id: string): WorkSign | undefined {
  const record = readSession(rootDir, id);
  return record === undefined ? undefined : workSignOf(record, eventsAfter(rootDir, id, 0));
}
