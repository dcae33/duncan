import type { AttributedEvent } from "../attribution.js";
import type { Basis, ReportRow, SectionContext, SectionDraft } from "./index.js";

/**
 * The context governor's baseline figures, computed from agent events: how large context is per
 * turn of a main session, how much of it is spent on turns past the 400k line, how large a session
 * is when it starts, and the three things that grow cost around it — images, subagents, and work
 * no project claims.
 *
 * A turn is one API message of a main session: an event carrying tokens in a session with no
 * parent. Each message's tokens sit on one event only, so counting those events counts each
 * message once. Subagent turns never enter the three governor figures; they only weigh in the
 * multiplier. The figures are written to the snapshot series too, so this is the one definition
 * both the report and the series use.
 */

/** Context size past which a turn counts as large. A turn exactly at it is not above it. */
export const LARGE_CONTEXT = 400_000;

export interface UsageWindow {
  /** Inclusive lower bound; absent means from the start of the store. */
  since?: string;
  /** Exclusive upper bound; absent means up to the latest event. */
  until?: string;
}

export interface UsageFigure {
  /** Null when unmeasured. */
  value: number | null;
  basis: Basis;
}

export interface UsageFigures {
  window: UsageWindow;
  /** Main-session turns counted. */
  turns: number;
  meanContextPerTurn: UsageFigure;
  /** Context summed over turns above LARGE_CONTEXT, per context summed over every turn. */
  above400kShare: UsageFigure;
  /** Context size of each main session's first turn by timestamp. */
  firstTurn: { min: number | null; median: number | null; max: number | null; sessions: number; basis: Basis };
  imageTokens: UsageFigure;
  /** Tokens in subagent sessions per token in main sessions. */
  subagentMultiplier: UsageFigure;
  /** Share of tokens with no project. */
  unattributedShare: UsageFigure;
}

/** Sums that difference cleanly between two readings, unlike the ratios built from them. */
export interface UsageTotals {
  turns: number;
  contextSum: number;
  above400kContextSum: number;
  imageTokens: number;
  mainTokens: number;
  subagentTokens: number;
  unattributedTokens: number;
}

const NOTHING_DROPPED: ReadonlySet<string> = new Set();

/** The record fields the governor figures rest on: without them a turn cannot be told or sized. */
const GOVERNOR_FIELDS = ["tokens", "contextSize", "parentSessionId"];

const tokensOf = (event: AttributedEvent): number =>
  event.tokens === undefined
    ? 0
    : event.tokens.input + event.tokens.cacheRead + event.tokens.cacheCreation + event.tokens.output;

const contextOf = (event: AttributedEvent): number =>
  event.contextSize ??
  (event.tokens === undefined ? 0 : event.tokens.input + event.tokens.cacheRead + event.tokens.cacheCreation);

function tally(events: readonly AttributedEvent[]): { totals: UsageTotals; firstTurns: number[]; events: number } {
  const totals: UsageTotals = {
    turns: 0,
    contextSum: 0,
    above400kContextSum: 0,
    imageTokens: 0,
    mainTokens: 0,
    subagentTokens: 0,
    unattributedTokens: 0,
  };
  const first = new Map<string, { ms: number; context: number }>();
  for (const event of events) {
    totals.imageTokens += event.images?.estimatedTokens ?? 0;
    if (event.tokens === undefined) continue;
    const tokens = tokensOf(event);
    if (event.attribution.project === undefined) totals.unattributedTokens += tokens;
    if (event.parentSessionId !== undefined) {
      totals.subagentTokens += tokens;
      continue;
    }
    totals.mainTokens += tokens;
    const context = contextOf(event);
    totals.turns++;
    totals.contextSum += context;
    if (context > LARGE_CONTEXT) totals.above400kContextSum += context;
    const ms = Date.parse(event.ts);
    const earliest = first.get(event.sessionId);
    if (earliest === undefined || ms < earliest.ms) first.set(event.sessionId, { ms, context });
  }
  return { totals, firstTurns: [...first.values()].map((turn) => turn.context), events: events.length };
}

/** The cumulative sums over the given events. */
export function usageTotalsOf(events: readonly AttributedEvent[]): UsageTotals {
  return tally(events).totals;
}

/**
 * The figures over the given events, which the caller has already limited to `window`. A figure
 * with nothing to rest on, or resting on a dropped field, is unmeasured, never zero.
 */
export function usageFiguresOf(
  events: readonly AttributedEvent[],
  window: UsageWindow,
  dropped: ReadonlySet<string> = NOTHING_DROPPED,
): UsageFigures {
  const { totals, firstTurns, events: count } = tally(events);
  const needs = (...fields: string[]): boolean => fields.every((field) => !dropped.has(field));
  const figure = (value: number | null, basis: Basis, ...fields: string[]): UsageFigure =>
    value === null || !needs(...fields) ? { value: null, basis: "unmeasured" } : { value, basis };
  const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

  const governed = totals.turns > 0 && needs(...GOVERNOR_FIELDS);
  const sorted = [...firstTurns].sort((a, b) => a - b);
  const allTokens = totals.mainTokens + totals.subagentTokens;
  return {
    window,
    turns: totals.turns,
    meanContextPerTurn: figure(ratio(totals.contextSum, totals.turns), "measured", ...GOVERNOR_FIELDS),
    above400kShare: figure(ratio(totals.above400kContextSum, totals.contextSum), "measured", ...GOVERNOR_FIELDS),
    firstTurn: governed
      ? {
          min: sorted[0],
          median: sorted[Math.floor(sorted.length / 2)],
          max: sorted[sorted.length - 1],
          sessions: sorted.length,
          basis: "measured",
        }
      : { min: null, median: null, max: null, sessions: sorted.length, basis: "unmeasured" },
    imageTokens: figure(count === 0 ? null : totals.imageTokens, "estimated", "images"),
    subagentMultiplier: figure(ratio(totals.subagentTokens, totals.mainTokens), "measured", "tokens", "parentSessionId"),
    unattributedShare: figure(ratio(totals.unattributedTokens, allTokens), "measured", "tokens"),
  };
}

/**
 * The figures over the filtered events, one row each. The unattributed share is taken over the
 * window before the project, milestone and task filters, which would otherwise make it zero.
 */
export function contextSection(context: SectionContext): SectionDraft {
  const dropped = context.dropped ?? NOTHING_DROPPED;
  const window = { since: context.filters.since, until: context.filters.until };
  const figures = usageFiguresOf(context.events, window, dropped);
  const unattributed = usageFiguresOf(context.window, window, dropped).unattributedShare;

  const row = (figure: string, { value, basis }: UsageFigure): ReportRow => ({ figure, value, basis });
  const first = figures.firstTurn;
  const rows: ReportRow[] = [
    { figure: "turns", value: figures.turns, basis: "measured" },
    row("meanContextPerTurn", figures.meanContextPerTurn),
    row("above400kShare", figures.above400kShare),
    row("firstTurnMedian", { value: first.median, basis: first.basis }),
    row("firstTurnMin", { value: first.min, basis: first.basis }),
    row("firstTurnMax", { value: first.max, basis: first.basis }),
    { figure: "firstTurnSessions", value: first.sessions, basis: "measured" },
    row("imageTokens", figures.imageTokens),
    row("subagentMultiplier", figures.subagentMultiplier),
    row("unattributedShare", unattributed),
  ];

  const notes = [
    `window: ${window.since ?? "start of store"} to ${window.until ?? "latest event"}`,
    "a turn is one API message of a main session; context is its input plus cache read plus cache creation",
    `above400kShare counts turns strictly above ${LARGE_CONTEXT}; the first-turn median is the element at floor(n/2) of the sorted list`,
    "subagentMultiplier is subagent tokens per token of every main session; unattributedShare is over the window before filters",
  ];
  if (figures.turns === 0) notes.push("no main-session turns in the window: the governor figures are unmeasured");
  const droppedFields = [...GOVERNOR_FIELDS, "images"].filter((field) => dropped.has(field));
  if (droppedFields.length > 0) {
    notes.push(`needs dropped ${droppedFields.join(", ")}: the figures resting on them are unmeasured`);
  }
  return { rows, basis: figures.turns > 0 && droppedFields.length === 0 ? "measured" : "unmeasured", notes };
}
