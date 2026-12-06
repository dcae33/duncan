import { DEFAULT_IDLE_GAP_MINUTES, type WaitingInterval, mergeIntervals } from "../../activity/derive.js";
import type { ReportRow, SectionContext, SectionDraft } from "./index.js";

/**
 * Hours per project from the stored events. A stretch of work is two events of one session no more
 * than the idle gap apart, and it counts for the project of the event that closes it. Agent hours
 * take every session, attended hours the main sessions only, where a reply within the gap keeps the
 * stretch going. The turn markers are not read: on real data a late stray stop made two days of
 * turn out of five events.
 */

const UNATTRIBUTED = "(unattributed)";
const HOUR_MS = 3_600_000;

interface Tally {
  agent: WaitingInterval[];
  attended: WaitingInterval[];
  sessions: Set<string>;
}

const hoursOf = (intervals: readonly WaitingInterval[]): number =>
  Math.round((mergeIntervals(intervals).reduce((all, interval) => all + interval.durationMs, 0) / HOUR_MS) * 1000) / 1000;

const rowOf = (list: string, project: string, tally: Tally): ReportRow => ({
  list,
  project,
  sessions: tally.sessions.size,
  agentHours: hoursOf(tally.agent),
  attendedHours: hoursOf(tally.attended),
});

/** Agent hours and attended hours per project, time that sessions cover together counted once. */
export function hoursSection(context: SectionContext): SectionDraft {
  const gapMs = DEFAULT_IDLE_GAP_MINUTES * 60_000;
  const shown = new Set(context.events);
  const all: Tally = { agent: [], attended: [], sessions: new Set() };
  const byProject = new Map<string, Tally>();
  const lastSeen = new Map<string, number>();

  // Paired over the whole window, so a filter never cuts a stretch at an event it leaves out.
  for (const event of [...context.window].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))) {
    const ms = Date.parse(event.ts);
    const previous = lastSeen.get(event.sessionId);
    lastSeen.set(event.sessionId, ms);
    if (!shown.has(event)) continue;

    const project = event.attribution.project ?? UNATTRIBUTED;
    const tally = byProject.get(project) ?? { agent: [], attended: [], sessions: new Set() };
    byProject.set(project, tally);
    const main = event.parentSessionId === undefined;
    for (const target of [tally, all]) {
      if (main) target.sessions.add(event.sessionId);
      if (previous === undefined || ms - previous > gapMs) continue;
      const stretch = { start: new Date(previous).toISOString(), end: event.ts, durationMs: ms - previous };
      target.agent.push(stretch);
      if (main) target.attended.push(stretch);
    }
  }

  const rows = [...byProject]
    .map(([project, tally]) => rowOf("projects", project, tally))
    .sort((a, b) => (b.agentHours as number) - (a.agentHours as number));
  return {
    rows: [rowOf("total", "all", all), ...rows],
    basis: "measured",
    notes: [
      `a stretch is one session's events no more than ${DEFAULT_IDLE_GAP_MINUTES} minutes apart; agent hours count every session, subagents included, attended hours the main sessions only; time that sessions cover together counts once`,
      "sessions are main sessions; a stretch counts for the project of the event that closes it",
      `work away from the tools, and a pause of more than ${DEFAULT_IDLE_GAP_MINUTES} minutes between two events, are not seen`,
    ],
    groupBy: ["list"],
  };
}
