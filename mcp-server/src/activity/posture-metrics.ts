/**
 * Posture metrics — the driver-mode health section of the loop-metrics digest,
 * derived live from the activity event log (derived-not-stored, like every
 * activity module). The function is pure and config-free: it takes the events
 * already read from the store and returns the figures; the CLI reads the store
 * and passes them in, so tests run over hand-built event lists.
 *
 * Every figure carries its basis counts so nothing reads as false precision, and
 * card-answered events missing the match flags are counted as unknown rather than
 * guessed. The rubber-stamp flag (card C9) is the matched-recommendation rate
 * gated by a minimum basis: a single all-matched card must not raise the alarm.
 */

import type { ActivityEvent } from "./store.js";
import { ACTIVITY_KINDS } from "./store.js";

/** The field-research instant-accept mark: at/above this, rubber-stamping is a live possibility. */
export const RUBBER_STAMP_THRESHOLD = 0.9;

/** Below this many flagged answers the rubber-stamp signal is not evidence of a pattern. */
export const RUBBER_STAMP_MIN_BASIS = 3;

/** Bucket label for card-answered events that carry no decision class. */
export const UNKNOWN_CLASS = "unknown";

/** A rate with its basis: matched over the events that carried the flag, plus the flag-less count. */
export interface FlagRate {
  /** matched / basis, in [0,1]; 0 when basis is 0. */
  rate: number;
  matched: number;
  /** Events carrying a boolean flag — the denominator. */
  basis: number;
  /** Events lacking the flag, counted as unknown rather than guessed. */
  unknown: number;
}

export interface ClassAcceptance {
  class: string;
  matchedRecommendation: FlagRate;
  matchedDefault: FlagRate;
}

export interface CardTiming {
  ref: string;
  ms: number;
}

export interface RubberStampFlag {
  raised: boolean;
  rate: number;
  threshold: number;
  basis: number;
  minBasis: number;
  /** Phrased as a signal, never a judgment. */
  signal: string;
}

export interface BlindSpotRate {
  /** Cards raised by the adversarial audit pass (origin=audit). */
  audit: number;
  /** All cards opened — the denominator. */
  total: number;
  /** audit / total, in [0,1]; 0 when total is 0. */
  rate: number;
  byMilestone: Array<{ milestone: string; audit: number; total: number; rate: number }>;
  /** The two honest readings, never a verdict (see the rubber-stamp precedent). */
  signal: string;
}

export interface PostureMetrics {
  acceptance: {
    matchedRecommendation: FlagRate;
    matchedDefault: FlagRate;
    byClass: ClassAcceptance[];
  };
  timeToAnswer: {
    perCard: CardTiming[];
    averageMs: number;
    /** Cards with a paired open and answer — the basis for the average. */
    basis: number;
  };
  steersPerSlice: {
    steers: number;
    slices: number;
    ratio: number;
  };
  takeOverRate: {
    takeOvers: number;
    /** slice-accepted + steer + take-over — the steering-verb events. */
    steeringEvents: number;
    rate: number;
  };
  rubberStamp: RubberStampFlag;
  /** How many decisions the audit caught that filing missed (unsurfaced-decisions-audit). */
  blindSpot: BlindSpotRate;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function emptyFlagRate(): FlagRate {
  return { rate: 0, matched: 0, basis: 0, unknown: 0 };
}

/** Tally one boolean meta flag across a set of card-answered events. */
function tallyFlag(events: ActivityEvent[], flag: "matchedRecommendation" | "matchedDefault"): FlagRate {
  let matched = 0;
  let basis = 0;
  let unknown = 0;
  for (const event of events) {
    const value = event.meta?.[flag];
    if (typeof value === "boolean") {
      basis++;
      if (value) matched++;
    } else {
      unknown++;
    }
  }
  return { rate: basis === 0 ? 0 : round(matched / basis), matched, basis, unknown };
}

function rubberStampFlag(matchedRecommendation: FlagRate): RubberStampFlag {
  const { rate, basis } = matchedRecommendation;
  const raised = basis >= RUBBER_STAMP_MIN_BASIS && rate >= RUBBER_STAMP_THRESHOLD;
  const percent = Math.round(rate * 100);
  const signal = basis < RUBBER_STAMP_MIN_BASIS
    ? `Too few answered cards (${basis}) to read a rubber-stamp pattern; needs at least ${RUBBER_STAMP_MIN_BASIS}.`
    : raised
      ? `Recommendation accepted on ${matchedRecommendation.matched} of ${basis} answered cards (${percent}%). At or above the ${Math.round(RUBBER_STAMP_THRESHOLD * 100)}% instant-accept mark the field flags possible rubber-stamping — a signal to check the cards are being read, not a verdict.`
      : `Recommendation accepted on ${matchedRecommendation.matched} of ${basis} answered cards (${percent}%), below the ${Math.round(RUBBER_STAMP_THRESHOLD * 100)}% instant-accept mark.`;
  return { raised, rate, threshold: RUBBER_STAMP_THRESHOLD, basis, minBasis: RUBBER_STAMP_MIN_BASIS, signal };
}

/**
 * The blind-spot rate: audit-origin cards over all opened cards, per milestone
 * and overall, read from card-opened meta at derivation time (origin-less events
 * count as filed). Presented with both honest readings — a rising rate flags the
 * taxonomy or filing discipline; a zero rate with real slices is either good
 * coverage or a lazy audit — never a verdict.
 */
function blindSpot(events: ActivityEvent[]): BlindSpotRate {
  const opened = events.filter((event) => event.kind === ACTIVITY_KINDS.cardOpened);
  const perMilestone = new Map<string, { audit: number; total: number }>();
  let audit = 0;
  for (const event of opened) {
    const isAudit = event.meta?.origin === "audit";
    if (isAudit) audit++;
    const key = event.milestone ?? "(unanchored)";
    const bucket = perMilestone.get(key) ?? { audit: 0, total: 0 };
    bucket.total++;
    if (isAudit) bucket.audit++;
    perMilestone.set(key, bucket);
  }
  const total = opened.length;
  const hasSlices = events.some(
    (event) =>
      event.kind === ACTIVITY_KINDS.sliceAccepted ||
      event.kind === ACTIVITY_KINDS.steer ||
      event.kind === ACTIVITY_KINDS.takeOver,
  );
  const signal = audit > 0
    ? `The audit caught ${audit} decision(s) that filing missed, of ${total} opened — a rising rate flags the class taxonomy or filing discipline, not the audit.`
    : total === 0
      ? "No cards opened yet — nothing to read."
      : hasSlices
        ? `Zero audit-origin cards over ${total} opened with real slices present — either good filing coverage or a lazy audit; the figure cannot tell them apart.`
        : `Zero audit-origin cards over ${total} opened.`;
  return {
    audit,
    total,
    rate: total === 0 ? 0 : round(audit / total),
    byMilestone: [...perMilestone.entries()]
      .map(([milestone, counts]) => ({
        milestone,
        audit: counts.audit,
        total: counts.total,
        rate: counts.total === 0 ? 0 : round(counts.audit / counts.total),
      }))
      .sort((a, b) => a.milestone.localeCompare(b.milestone)),
    signal,
  };
}

/** Pair card-opened to card-answered on the same ref: earliest open to earliest answer. */
function timeToAnswer(events: ActivityEvent[]): PostureMetrics["timeToAnswer"] {
  const openedAt = new Map<string, number>();
  const answeredAt = new Map<string, number>();
  for (const event of events) {
    if (!event.ref) continue;
    const at = Date.parse(event.ts);
    if (Number.isNaN(at)) continue;
    const bucket = event.kind === ACTIVITY_KINDS.cardOpened ? openedAt
      : event.kind === ACTIVITY_KINDS.cardAnswered ? answeredAt
      : null;
    if (!bucket) continue;
    const existing = bucket.get(event.ref);
    if (existing === undefined || at < existing) bucket.set(event.ref, at);
  }

  const perCard: CardTiming[] = [];
  for (const [ref, opened] of openedAt) {
    const answered = answeredAt.get(ref);
    if (answered === undefined || answered < opened) continue;
    perCard.push({ ref, ms: answered - opened });
  }
  perCard.sort((a, b) => a.ref.localeCompare(b.ref));

  const totalMs = perCard.reduce((sum, card) => sum + card.ms, 0);
  const averageMs = perCard.length === 0 ? 0 : Math.round(totalMs / perCard.length);
  return { perCard, averageMs, basis: perCard.length };
}

/** Derive the posture section from the event log. An empty log yields a zeroed shape. */
export function derivePostureMetrics(events: ActivityEvent[]): PostureMetrics {
  const answered = events.filter((event) => event.kind === ACTIVITY_KINDS.cardAnswered);

  const matchedRecommendation = tallyFlag(answered, "matchedRecommendation");
  const matchedDefault = tallyFlag(answered, "matchedDefault");

  // Per-class rates: group answered cards by meta.class, flag-less class → unknown bucket.
  const byClassMap = new Map<string, ActivityEvent[]>();
  for (const event of answered) {
    const cls = typeof event.meta?.class === "string" && event.meta.class !== "" ? event.meta.class : UNKNOWN_CLASS;
    const bucket = byClassMap.get(cls);
    if (bucket) bucket.push(event);
    else byClassMap.set(cls, [event]);
  }
  const byClass: ClassAcceptance[] = [...byClassMap.entries()]
    .map(([cls, group]) => ({
      class: cls,
      matchedRecommendation: tallyFlag(group, "matchedRecommendation"),
      matchedDefault: tallyFlag(group, "matchedDefault"),
    }))
    .sort((a, b) => a.class.localeCompare(b.class));

  const steers = events.filter((event) => event.kind === ACTIVITY_KINDS.steer).length;
  const accepts = events.filter((event) => event.kind === ACTIVITY_KINDS.sliceAccepted).length;
  const takeOvers = events.filter((event) => event.kind === ACTIVITY_KINDS.takeOver).length;
  // A slice is any ref that saw a steering verb — the distinct denominator for steers-per-slice.
  const sliceRefs = new Set<string>();
  for (const event of events) {
    if (
      event.ref &&
      (event.kind === ACTIVITY_KINDS.sliceAccepted ||
        event.kind === ACTIVITY_KINDS.steer ||
        event.kind === ACTIVITY_KINDS.takeOver)
    ) {
      sliceRefs.add(event.ref);
    }
  }
  const slices = sliceRefs.size;
  const steeringEvents = accepts + steers + takeOvers;

  return {
    acceptance: { matchedRecommendation, matchedDefault, byClass },
    timeToAnswer: timeToAnswer(events),
    steersPerSlice: { steers, slices, ratio: slices === 0 ? 0 : round(steers / slices) },
    takeOverRate: {
      takeOvers,
      steeringEvents,
      rate: steeringEvents === 0 ? 0 : round(takeOvers / steeringEvents),
    },
    rubberStamp: rubberStampFlag(matchedRecommendation),
    blindSpot: blindSpot(events),
  };
}

/** The zeroed shape used when no store is present. */
export const EMPTY_POSTURE_METRICS: PostureMetrics = derivePostureMetrics([]);
