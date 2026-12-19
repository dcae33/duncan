import { toKebabCase } from "../utils/naming.js";
import type { AgentEvent } from "./agent-event.js";
import { attributeEvents, type AttributionSources } from "./attribution.js";
import { readRunningCalls, type RunningCalls } from "./hosts/claude-transcripts.js";

/**
 * Who calls the close of a plan, and who built it, both read from the host's records through the
 * neutral agent events. The session id in the environment is not used: inside a subagent it names
 * the session that started it, while the records tell the two apart.
 */

/** The session whose running call is this close: one, none, more than one, or why it could not be read. */
export type CallingSession =
  | { found: "one"; sessionId: string }
  | { found: "none" }
  | { found: "many"; sessionIds: string[] }
  | { found: "no-record" }
  | { found: "unreadable"; reason: string };

/** A session that claimed tasks of the plan, or took one over by a handover. */
export interface PlanBuilder {
  sessionId: string;
  /** Subagents only: the session that started it. */
  parentSessionId?: string;
  tasks: string[];
}

const isCloseOf = (event: AgentEvent, project: string, milestone: string): boolean =>
  (event.workflow ?? []).some(
    (call) => call.command === "complete" && call.project === project && call.milestone !== undefined && toKebabCase(call.milestone) === milestone,
  );

/** The session that holds a running call completing this plan, from the records under the root. */
export async function sessionOfRunningClose(transcriptRoot: string | undefined, project: string, milestone: string): Promise<CallingSession> {
  if (transcriptRoot === undefined) return { found: "no-record" };
  let running: RunningCalls;
  try {
    running = await readRunningCalls(transcriptRoot);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "ENOENT" ? { found: "no-record" } : { found: "unreadable", reason: `${transcriptRoot}: ${code ?? String(error)}` };
  }
  const sessionIds = [...new Set(running.calls.filter((event) => isCloseOf(event, project, milestone)).map((event) => event.sessionId))].sort();
  if (sessionIds.length === 1) return { found: "one", sessionId: sessionIds[0] };
  if (sessionIds.length > 1) return { found: "many", sessionIds };
  if (running.unreadable.length > 0) {
    return { found: "unreadable", reason: running.unreadable.map((entry) => `${entry.path}: ${entry.reason}`).join("; ") };
  }
  return { found: "none" };
}

/**
 * The sessions that claimed the plan's tasks, as attribution believes the claims, and those that took
 * a task over by a handover, each with its tasks in plan order. The most tasks come first.
 */
export function buildersOfPlan(events: readonly AgentEvent[], sources: AttributionSources, project: string, milestone: string): PlanBuilder[] {
  const { events: attributed, sessionLinks } = attributeEvents(events, sources);
  const builders = new Map<string, PlanBuilder>();
  const parents = new Map<string, string>();
  const add = (sessionId: string, task: string): void => {
    const builder = builders.get(sessionId) ?? { sessionId, tasks: [] };
    if (!builder.tasks.includes(task)) builder.tasks.push(task);
    builders.set(sessionId, builder);
  };
  for (const event of attributed) {
    if (event.parentSessionId !== undefined) parents.set(event.sessionId, event.parentSessionId);
    const { attribution } = event;
    if (attribution.basis !== "claim" || attribution.project !== project || attribution.milestone !== milestone || attribution.task === undefined) continue;
    if ((event.workflow ?? []).some((call) => call.command === "claim-task" && call.task === attribution.task)) add(event.sessionId, attribution.task);
  }
  for (const link of sessionLinks) {
    if (link.project === project && link.milestone === milestone && link.task !== undefined) add(link.toSessionId, link.task);
  }
  const order = sources.plans?.[project]?.[milestone] ?? [];
  const position = (task: string): number => (order.includes(task) ? order.indexOf(task) : order.length);
  return [...builders.values()]
    .map((builder) => {
      const parentSessionId = parents.get(builder.sessionId);
      const tasks = [...builder.tasks].sort((first, second) => position(first) - position(second));
      return { sessionId: builder.sessionId, ...(parentSessionId === undefined ? {} : { parentSessionId }), tasks };
    })
    .sort((first, second) => second.tasks.length - first.tasks.length || first.sessionId.localeCompare(second.sessionId));
}
