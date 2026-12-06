import { readActivityEvents, type ActivityEvent } from "../activity/store.js";
import { entityId } from "../graph/model.js";

/**
 * Assertions over what actually happened, read cold from the event log.
 *
 * The half of behaviour an output check cannot see. A run can end with the right answer on screen and
 * have got there by editing before claiming, by moving a status nothing claimed, by deviating from a
 * plan and filing no drift — and every one of those is invisible to a property about the answer. The
 * field's own figure for the gap is twenty to forty percent of cases passing an output-only eval that
 * trajectory evaluation fails, which is the whole reason this module exists.
 *
 * Cold, not replayed: `events.jsonl` already anchors every event by project, milestone and task, so
 * closed work can be evaluated from what it left behind rather than by running it again. Re-running
 * would measure today's agent against yesterday's question, which is not the same measurement.
 *
 * Anchors resolve through the graph's computed identity rather than by comparing strings. `P1.1` and
 * `p1.1`, `demo-feature` and `demo_feature` are the same work, and the graph already decided that
 * — `entityId` folds them onto one id. Matching on ids means this module inherits that decision
 * instead of making a second, quietly different one.
 */

/** The work a trace is about. Every level the anchor states must match for an event to belong to it. */
export interface TraceAnchor {
  readonly project: string;
  readonly milestone?: string;
  readonly task?: string;
  /**
   * The plan file the task belongs to, when its graph id is wanted.
   *
   * The deriver names a task inside its plan (`project/20260818-demo#P1.1`) because a task
   * id is only unique there. Events anchor by milestone and never record the plan, so a task id
   * computed from an event alone is milestone-qualified. Both sides are computed the same way here,
   * so matching is exact either way; supplying the plan is what makes the id the one the graph holds.
   */
  readonly plan?: string;
}

export interface AnchorIds {
  readonly project: string;
  readonly milestone?: string;
  readonly task?: string;
}

/** The entity ids an anchor resolves to, at every level it states. */
export function anchorIds(anchor: TraceAnchor): AnchorIds {
  const owner = anchor.plan ?? anchor.milestone;
  return {
    project: entityId("project", anchor.project),
    ...(anchor.milestone ? { milestone: entityId("milestone", `${anchor.project}/${anchor.milestone}`) } : {}),
    ...(anchor.task && owner
      ? { task: entityId("task", `${anchor.project}/${owner}#${anchor.task}`) }
      : {}),
  };
}

/** The ids an event's own anchors resolve to, computed exactly as `anchorIds` computes them. */
export function eventIds(event: ActivityEvent, plan?: string): AnchorIds {
  return anchorIds({
    project: event.project,
    ...(event.milestone ? { milestone: event.milestone } : {}),
    ...(event.task ? { task: event.task } : {}),
    ...(plan ? { plan } : {}),
  });
}

/**
 * Whether an event belongs to an anchor. Every level the anchor names must match; levels it leaves
 * open are not compared, so a milestone anchor collects the milestone's task events too.
 */
export function belongsTo(event: ActivityEvent, anchor: TraceAnchor): boolean {
  const wanted = anchorIds(anchor);
  const actual = eventIds(event, anchor.plan);
  if (actual.project !== wanted.project) return false;
  if (wanted.milestone !== undefined && actual.milestone !== wanted.milestone) return false;
  if (wanted.task !== undefined && actual.task !== wanted.task) return false;
  return true;
}

/**
 * The events for one anchor, in the order they happened.
 *
 * Sorted by timestamp, ties broken by the order the log holds them. The log is append-only, so file
 * order is arrival order — and two events written in the same millisecond by one command really did
 * happen in the order they were appended. Sorting without the tiebreak would let an ordering property
 * pass or fail on which way the sort happened to land.
 */
export function traceFor(events: readonly ActivityEvent[], anchor: TraceAnchor): ActivityEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => belongsTo(event, anchor))
    .sort((left, right) =>
      left.event.ts === right.event.ts
        ? left.index - right.index
        : left.event.ts < right.event.ts
          ? -1
          : 1,
    )
    .map(({ event }) => event);
}

/** Read the log and take one anchor's trace out of it. A missing log is an empty trace, not an error. */
export async function readTrace(storePath: string, anchor: TraceAnchor): Promise<ActivityEvent[]> {
  const { events } = await readActivityEvents(storePath);
  return traceFor(events, anchor);
}

/**
 * Which events a property is about: the kind, and optionally exact values a `meta` field must carry.
 * Meta matching is exact and stringified — `{ status: "done" }` names the status change, not every
 * status change.
 */
export interface EventSelector {
  readonly kind: string;
  readonly meta?: Readonly<Record<string, string>>;
}

/** Whether an event is one the selector names. */
export function selects(selector: EventSelector, event: ActivityEvent): boolean {
  if (event.kind !== selector.kind) return false;
  for (const [key, value] of Object.entries(selector.meta ?? {})) {
    if (String(event.meta?.[key] ?? "") !== value) return false;
  }
  return true;
}

/**
 * The three shapes a trajectory property takes.
 *
 * `precedes` is universal over its second selector: every status change needs a claim before it, not
 * just the first one. An existential reading would pass a trace whose first task was claimed properly
 * and whose next four were not, which is the failure this is here to catch. Both `precedes` and the
 * conditional form of `present` are scoped to the work the later event names (see `sameScope`).
 */
export type TraceProperty =
  /** Every `then` has a `first` strictly earlier in the trace. */
  | { readonly kind: "precedes"; readonly first: EventSelector; readonly then: EventSelector }
  /**
   * The trace holds a matching event. With `whenever`, one at or after each occurrence of it — which
   * is how "drift was filed when the plan was deviated from" is stated.
   */
  | { readonly kind: "present"; readonly event: EventSelector; readonly whenever?: EventSelector }
  /** The trace holds no matching event. */
  | { readonly kind: "absent"; readonly event: EventSelector };

/**
 * Whether an event is about the same work as the event that sets the scope.
 *
 * The scope is the finest anchor that event carries: a status change on P1.2 needs P1.2's own claim,
 * not any claim in the milestone. Without this, one properly claimed task would vouch for every
 * unclaimed task beside it — the trace would report the protocol followed on a run that followed it
 * once.
 *
 * Compared on computed ids at whichever level the scoping event names, so an event anchored only to a
 * milestone still counts for that milestone's own events.
 */
function sameScope(event: ActivityEvent, scope: ActivityEvent): boolean {
  const candidate = eventIds(event);
  const wanted = eventIds(scope);
  if (candidate.project !== wanted.project) return false;
  if (wanted.task !== undefined) return candidate.task === wanted.task;
  if (wanted.milestone !== undefined) return candidate.milestone === wanted.milestone;
  return true;
}

/** How a selector reads in a verdict id and a failure. */
function label(selector: EventSelector): string {
  const meta = Object.entries(selector.meta ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
  return meta ? `${selector.kind}[${meta}]` : selector.kind;
}

/** A trace property's stable id, readable for the same reason a row property's is. */
export function tracePropertyId(property: TraceProperty): string {
  switch (property.kind) {
    case "precedes":
      return `precedes:${label(property.first)} > ${label(property.then)}`;
    case "present":
      return property.whenever
        ? `present:${label(property.event)} after ${label(property.whenever)}`
        : `present:${label(property.event)}`;
    case "absent":
      return `absent:${label(property.event)}`;
  }
}

/**
 * A trajectory verdict. Shaped like a row property's verdict — a stable id, a pass, and the offending
 * region when it fails — but with its own kinds, because a trajectory property is about a sequence and
 * calling an ordering over events by the same name as an ordering over text would blur two different
 * measurements in a report that showed both.
 */
export interface TraceVerdict {
  readonly id: string;
  readonly kind: TraceProperty["kind"];
  readonly passed: boolean;
  /** The event the failure points at, cited by kind, timestamp and anchor. */
  readonly detail?: string;
}

/** How an event reads when a failure has to point at one. */
function cite(event: ActivityEvent): string {
  const anchors = [event.project, event.milestone, event.task].filter(Boolean).join("/");
  return `${event.kind} at ${event.ts} (${anchors})`;
}

/**
 * Check one trajectory property against one anchor's trace. Deterministic, like every other evaluator
 * in this milestone: a property over a recorded sequence has an answer, and nothing here consults a
 * model to find it.
 */
export function checkTraceProperty(property: TraceProperty, trace: readonly ActivityEvent[]): TraceVerdict {
  const id = tracePropertyId(property);

  switch (property.kind) {
    case "precedes": {
      for (let index = 0; index < trace.length; index++) {
        if (!selects(property.then, trace[index])) continue;
        const preceded = trace
          .slice(0, index)
          .some((earlier) => selects(property.first, earlier) && sameScope(earlier, trace[index]));
        if (!preceded) {
          return {
            id,
            kind: "precedes",
            passed: false,
            detail: `${cite(trace[index])} with no ${label(property.first)} before it`,
          };
        }
      }
      return { id, kind: "precedes", passed: true };
    }

    case "present": {
      if (!property.whenever) {
        return trace.some((event) => selects(property.event, event))
          ? { id, kind: "present", passed: true }
          : {
              id,
              kind: "present",
              passed: false,
              detail: `no ${label(property.event)} in ${trace.length} event(s) for this anchor`,
            };
      }
      for (let index = 0; index < trace.length; index++) {
        if (!selects(property.whenever, trace[index])) continue;
        const answered = trace
          .slice(index)
          .some((later) => selects(property.event, later) && sameScope(later, trace[index]));
        if (!answered) {
          return {
            id,
            kind: "present",
            passed: false,
            detail: `${cite(trace[index])} with no ${label(property.event)} at or after it`,
          };
        }
      }
      return { id, kind: "present", passed: true };
    }

    case "absent": {
      const found = trace.find((event) => selects(property.event, event));
      return found
        ? { id, kind: "absent", passed: false, detail: `${cite(found)} should not be in this trace` }
        : { id, kind: "absent", passed: true };
    }
  }
}

export interface TraceResult {
  readonly anchor: TraceAnchor;
  /** The entity ids the anchor resolved to — what the match was actually made on. */
  readonly ids: AnchorIds;
  /** How many events the anchor collected. Zero with failing properties is a trace nobody recorded. */
  readonly events: number;
  readonly verdicts: readonly TraceVerdict[];
  readonly passed: boolean;
}

/** Evaluate every trajectory property for one anchor, in the order they are stated. */
export function evaluateTrace(
  events: readonly ActivityEvent[],
  anchor: TraceAnchor,
  properties: readonly TraceProperty[],
): TraceResult {
  const trace = traceFor(events, anchor);
  const verdicts = properties.map((property) => checkTraceProperty(property, trace));
  return {
    anchor,
    ids: anchorIds(anchor),
    events: trace.length,
    verdicts,
    passed: verdicts.every((verdict) => verdict.passed),
  };
}

/**
 * The repo's own protocol rule, stated once: nothing moves a task's status that did not claim it
 * first. Named here rather than retyped by each caller, because a rule written out twice is a rule
 * that will eventually be written out differently.
 *
 * A trace that passes this is not proof the work was good. A trace that fails it is proof the protocol
 * was not followed, whatever the output looked like — which is the asymmetry trajectory evaluation
 * buys and output evaluation cannot.
 */
export const CLAIM_BEFORE_STATUS: TraceProperty = {
  kind: "precedes",
  first: { kind: "task-claimed" },
  then: { kind: "task-status" },
};
