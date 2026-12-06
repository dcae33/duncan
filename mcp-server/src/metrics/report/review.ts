import type { AttributedEvent } from "../attribution.js";
import type { DataPointStatus } from "../data-point-reviews.js";
import type { ReportRow, SectionContext, SectionDraft } from "./index.js";

/**
 * The data points due for review, each with what it was used for in the window, least used first —
 * the list the reflect playbook offers the operator for keep or drop.
 *
 * Use is measured from the agent events, so it means different things per kind of data point: for
 * a record field, the share of the window's events carrying it; for an event kind, the share of
 * events of that kind; for a report section or the snapshot's usage block, the usage-report or
 * snapshot-metrics calls the events show. Calls run by hand outside an agent session leave no
 * event, so a section's count is a floor.
 */

function callsTo(events: readonly AttributedEvent[], command: string): number {
  let calls = 0;
  for (const event of events) for (const call of event.workflow ?? []) if (call.command === command) calls++;
  return calls;
}

function useOf(point: DataPointStatus, events: readonly AttributedEvent[]): { use: number | null; measure: string } {
  if (point.name.startsWith("section:")) return { use: callsTo(events, "usage-report"), measure: "usage-report calls" };
  if (point.name === "snapshot:usage") return { use: callsTo(events, "snapshot-metrics"), measure: "snapshot-metrics calls" };
  if (events.length === 0) return { use: null, measure: "share of events" };
  const kind = point.name.startsWith("kind:") ? point.name.slice("kind:".length) : undefined;
  const carrying = events.filter((event) =>
    kind === undefined ? (event as unknown as Record<string, unknown>)[point.name] !== undefined : event.kind === kind,
  ).length;
  return { use: carrying / events.length, measure: "share of events" };
}

export function reviewSection(context: SectionContext): SectionDraft {
  const due = (context.dataPoints ?? []).filter((point) => point.state === "due");
  const rows: ReportRow[] = due
    .map((point) => ({
      name: point.name,
      owner: point.owner,
      introduced: point.introduced,
      review: point.nextReview,
      ...useOf(point, context.window),
    }))
    .sort((a, b) => (a.use ?? -1) - (b.use ?? -1) || a.name.localeCompare(b.name));

  const notes = [
    "use is the share of the window's events carrying a field or of a kind; for a section or the usage block, the calls agent events show",
  ];
  if (rows.length === 0) notes.push(`nothing is due for review on ${context.today ?? "today"}`);
  return { rows, basis: "measured", notes };
}
