import { appendJsonLine, readJsonLines } from "../utils/jsonl-store.js";
import { DATA_POINTS, type DataPoint, reviewDateOf } from "./data-points.js";

/**
 * The operator's review decisions on data points, and what they make of each one on a given date.
 *
 * A data point comes up for review sixty days after it arrives (data-points.ts). The operator keeps
 * it, which puts the next review sixty days after that decision, or drops it, which takes it out of
 * capture and the reports from then on. Decisions are appended, never edited, one JSON line each at
 * assistant/metrics/data-point-reviews.jsonl — TRACKED, like the snapshot series beside it, because
 * they are operator records that should travel with the repo. The latest decision per name wins, so
 * a drop can be undone by a later keep.
 *
 * Some fields cannot be dropped: the anchors every event carries, and the fields its kind needs to
 * be told apart from itself on a re-import. Without them a new event would not validate, and the
 * reader would skip it as malformed.
 */

/** Store home relative to the repo root; tracked (the snapshot-series precedent). */
export const DATA_POINT_REVIEWS_PATH = "assistant/metrics/data-point-reviews.jsonl";

export const UNDROPPABLE_FIELDS: readonly string[] = ["v", "kind", "host", "sessionId", "ts", "tool", "toolUseId", "messageId"];

export type ReviewDecision = "keep" | "drop";

export interface DataPointReview {
  name: string;
  decision: ReviewDecision;
  /** YYYY-MM-DD. */
  date: string;
  reason?: string;
}

export type DataPointState = "due" | "not-due" | "dropped";

export interface DataPointStatus extends DataPoint {
  state: DataPointState;
  /** YYYY-MM-DD; null once dropped. */
  nextReview: string | null;
  /** The decision that stands, if any has been made. */
  decision?: DataPointReview;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isDate = (value: unknown): value is string =>
  typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(value));

function isReview(value: unknown): value is DataPointReview {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === "string" &&
    candidate.name !== "" &&
    (candidate.decision === "keep" || candidate.decision === "drop") &&
    isDate(candidate.date) &&
    (candidate.reason === undefined || typeof candidate.reason === "string")
  );
}

/** Read every decision, tolerantly; a missing file means none has been made. */
export async function readDataPointReviews(storePath: string): Promise<{ reviews: DataPointReview[]; skipped: number }> {
  const { records, skipped } = await readJsonLines(storePath, isReview);
  return { reviews: records, skipped };
}

/** Append one decision. Best-effort by the shared posture: `false` when it could not be written. */
export async function appendDataPointReview(storePath: string, review: DataPointReview): Promise<boolean> {
  return appendJsonLine(storePath, review);
}

const REVIEW_OPTIONS = ["name", "decision", "reason", "date"];

/**
 * Check a decision as given on the command line, naming the first option that is wrong: a name the
 * registry does not hold, or a drop of a field every event needs, is refused.
 */
export function checkDataPointReview(
  data: Record<string, unknown>,
  today: string,
): { review: DataPointReview } | { field: string; reason: string } {
  const unknown = Object.keys(data).find((key) => !REVIEW_OPTIONS.includes(key));
  if (unknown !== undefined) return { field: unknown, reason: `is not an option (${REVIEW_OPTIONS.join(", ")})` };

  const { name, decision, reason, date = today } = data;
  if (typeof name !== "string" || name === "") return { field: "name", reason: "must be a non-empty string" };
  if (!DATA_POINTS.some((point) => point.name === name)) {
    return { field: "name", reason: `"${name}" is not a registered data point` };
  }
  if (decision !== "keep" && decision !== "drop") return { field: "decision", reason: 'must be "keep" or "drop"' };
  if (decision === "drop" && UNDROPPABLE_FIELDS.includes(name)) {
    return { field: "name", reason: `"${name}" is a field every event needs and cannot be dropped` };
  }
  if (reason !== undefined && (typeof reason !== "string" || reason === "")) {
    return { field: "reason", reason: "must be a non-empty string" };
  }
  if (!isDate(date)) return { field: "date", reason: "must be a date, YYYY-MM-DD" };
  return { review: { name, decision, date, ...(reason === undefined ? {} : { reason }) } };
}

/**
 * Each registered data point as it stands on `date`: dropped, due for review, or not due yet, with
 * its next review date. Only decisions made on or before `date` count; of those the latest wins,
 * and between two of the same date the one appended later. A drop of an undroppable field, which
 * the command refuses but a hand edit could add, is ignored.
 */
export function dataPointStates(
  reviews: readonly DataPointReview[],
  date: string,
  points: readonly DataPoint[] = DATA_POINTS,
): DataPointStatus[] {
  const standing = new Map<string, DataPointReview>();
  for (const review of reviews) {
    if (review.date > date) continue;
    if (review.decision === "drop" && UNDROPPABLE_FIELDS.includes(review.name)) continue;
    const current = standing.get(review.name);
    if (current === undefined || review.date >= current.date) standing.set(review.name, review);
  }

  return points.map((point) => {
    const decision = standing.get(point.name);
    if (decision?.decision === "drop") return { ...point, state: "dropped", nextReview: null, decision };
    const nextReview = decision === undefined ? point.review : reviewDateOf(decision.date);
    return {
      ...point,
      state: nextReview <= date ? "due" : "not-due",
      nextReview,
      ...(decision === undefined ? {} : { decision }),
    };
  });
}

/** The names dropped as of `date`, read from the decision store. */
export async function readDroppedDataPoints(storePath: string, date: string): Promise<ReadonlySet<string>> {
  const { reviews } = await readDataPointReviews(storePath);
  return new Set(dataPointStates(reviews, date).filter((status) => status.state === "dropped").map((status) => status.name));
}
