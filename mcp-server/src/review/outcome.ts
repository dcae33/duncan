import { isAnyUnmet, mustBeClosed } from "./answer.js";
import { restsOn } from "./evidence.js";
import type { MarksRecord, Outcome } from "./record.js";
import { PROGRAM_CODE } from "./risk.js";

/** What happens after a round: the first row of one table that fits, worked out from the record. */

export const hasProgramCode = (paths: readonly string[]): boolean => paths.some((path) => PROGRAM_CODE.test(path));

export const RETURNS_AT_MOST = 2;
/** A change grew a lot when it is larger by more than half and by at least this many lines. */
export const GROWN_BY_LINES = 100;

const linesOf = (record: MarksRecord): number => record.size.linesAdded + record.size.linesRemoved;

function factsOf(record: MarksRecord, earlier: readonly MarksRecord[]) {
  const { judged } = record;
  const failed = record.checks.failed.map((check) => `${check.check} failed: ${check.command}`);
  const closing = [...new Set([...(judged?.parts.filter((part) => part.mark === "must-close").map((part) => part.part) ?? []), ...record.findings.filter(mustBeClosed).map((finding) => finding.part)])];
  return {
    record,
    judged,
    failed,
    closing: closing.sort(),
    returns: earlier.filter((round) => round.outcome?.next === "back").length,
    first: earlier.length === 0 ? undefined : linesOf(earlier[0]),
    lines: linesOf(record),
  };
}

type Facts = ReturnType<typeof factsOf>;

const when = (holds: boolean, reason: string): string[] => (holds ? [reason] : []);

/** In the order they are asked: every row of the first step that has a reason gives the outcome. */
const TABLE: readonly { next: "stopped" | "back" | "full-look"; reasons: (facts: Facts) => string[] }[] = [
  { next: "stopped", reasons: ({ returns, failed, closing }) => when(returns >= RETURNS_AT_MOST && failed.length + closing.length > 0, "something is still to be closed after two returns") },
  {
    next: "stopped",
    reasons: ({ record }) => {
      if (record.status !== "read") return [];
      const held = record.disputes.filter((dispute) => record.findings.some((finding) => finding.id === dispute.id));
      return when(held.length > 0, `the reviewer holds what the builder disputed: ${held.map((dispute) => record.findings.find((finding) => finding.id === dispute.id)?.wrong).join("; ")}`);
    },
  },
  {
    next: "stopped",
    reasons: ({ first, lines }) =>
      when(first !== undefined && lines - first > first / 2 && lines - first >= GROWN_BY_LINES, `the change grew by more than half and by ${GROWN_BY_LINES} lines or more since the first review, from ${first} to ${lines} lines`),
  },
  { next: "stopped", reasons: ({ record }) => when(record.status === "ended-early", `the review ended early: ${record.reason ?? "no reason given"}`) },
  { next: "stopped", reasons: ({ record }) => when(record.status === "unread", "the review could not be read") },
  { next: "back", reasons: ({ failed }) => failed },
  { next: "back", reasons: ({ closing }) => closing.map((part) => `part ${part} must be closed`) },
  { next: "full-look", reasons: ({ record }) => (record.risk?.level === "high" ? record.risk.reasons.map((reason) => `the risk is high: ${reason}`) : []) },
  { next: "full-look", reasons: ({ judged }) => judged?.parts.filter((part) => part.mark === "not-judged").map((part) => `part ${part.part} was not judged`) ?? [] },
  // Part 3 is good only after a trial, so saying it does not apply must not be the way past one.
  {
    next: "full-look",
    reasons: ({ record, judged }) => when(record.programCode === true && judged?.parts.some((part) => part.part === 3 && part.mark === "does-not-apply") === true, "part 3 was said not to apply to a change with program code"),
  },
  {
    next: "full-look",
    reasons: ({ judged }) => judged?.requirements.filter((entry) => !entry.evidence.some((piece) => piece.struck === undefined)).map((entry) => `${entry.id} rests on no evidence`) ?? [],
  },
  {
    next: "full-look",
    reasons: ({ record, judged }) => when(judged !== undefined && record.programCode === true && restsOn(judged.requirements).run === 0, "nothing asked for rests on something run, and the change has program code"),
  },
  { next: "full-look", reasons: ({ record }) => when(record.findings.some((finding) => finding.weight === "must-close" && finding.certainty === "suspected"), "a suspected finding would have to be closed") },
  { next: "full-look", reasons: ({ record }) => record.checks.notTried.map((check) => `a check could not be tried: ${check.command}`) },
];

/** Whether nothing at all is left to look at. A quick look is earned by this and is never what remains. */
const isQuick = ({ record, judged }: Facts): boolean =>
  record.status === "read" &&
  record.risk?.level === "low" &&
  judged !== undefined &&
  !isAnyUnmet(judged.requirements) &&
  judged.parts.every((part) => part.mark === "good" || part.mark === "small-gaps" || part.mark === "does-not-apply");

/** The outcome of a round, from its record and the rounds of the same work before it. */
export function outcomeOf(record: MarksRecord, earlier: readonly MarksRecord[]): Outcome {
  const facts = factsOf(record, earlier);
  const fitting = TABLE.map((row) => ({ next: row.next, reasons: row.reasons(facts) })).filter((row) => row.reasons.length > 0);
  if (fitting.length > 0) return { next: fitting[0].next, reasons: fitting.filter((row) => row.next === fitting[0].next).flatMap((row) => row.reasons) };
  return isQuick(facts) ? { next: "quick-look", reasons: ["nothing calls for a full look"] } : { next: "full-look", reasons: ["no rule names this case"] };
}
