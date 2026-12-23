import { z } from "zod";
import { issueLines } from "../utils/errors.js";
import { sumTokens } from "../utils/token-counts.js";
import type { Figure } from "./figures.js";
import type { RunRecord } from "./records.js";
import { BenchmarkError } from "./run-dir.js";

/**
 * Who won a round of two sides, by the rule its plan holds from before it ran. In a repeat a side does
 * better when it is right and the other is not, or both are and it took fewer corrections; it wins a
 * task when it does better in more than half of the repeats, and the first side passes when it won at
 * least the margin more tasks than the other.
 */

const comparisonSchema = z.strictObject({
  side: z.string().min(1),
  against: z.string().min(1),
  margin: z.number().int("must be a whole number of tasks").min(1, "must be at least one task"),
});

/** The side that has to win, the side it is held against, and by how many tasks. */
export type Comparison = z.infer<typeof comparisonSchema>;

/** The rule a plan is asked for, refused when the round does not have its two sides. */
export function readComparison(input: unknown, configurations: readonly string[]): Comparison {
  const read = comparisonSchema.safeParse(input);
  if (!read.success) throw new BenchmarkError(`Invalid compare: ${issueLines(read.error).join("; ")}`);
  const { side, against } = read.data;
  if (side === against) throw new BenchmarkError("Invalid compare: side and against must be two different configurations.");
  const absent = [side, against].filter((name) => !configurations.includes(name));
  if (absent.length > 0) throw new BenchmarkError(`Invalid compare: the round does not have ${absent.join(" and ")}. Its configurations: ${configurations.join(", ")}.`);
  return read.data;
}

/** How a side's run ended; a run that was not graded is not right. */
export type Standing = { isRight: true; corrections: number } | { isRight: false };

export interface RepeatVerdict {
  repeat: number;
  side: Standing;
  against: Standing;
  /** The side that did better, null when neither did. */
  winner: string | null;
}

export interface TaskVerdict<Task = string> {
  task: Task;
  winner: string | null;
  repeats: RepeatVerdict[];
}

/** In how many of the runs that measured it. */
export interface CountOf {
  count: number;
  of: number;
}

export interface SideFigures {
  name: string;
  tasksWon: number;
  runs: number;
  rightRuns: number;
  tokens: number;
  /** Runs with a commit, of those whose task says not to commit; null when none was measured, as in the next two. */
  commits: CountOf | null;
  claimedSuccessOnFail: CountOf | null;
  /** Over the sessions that began a conversation. */
  medianContextAtFirstAnswer: number | null;
}

export interface Verdict<Task = string> {
  rule: Comparison;
  planned: number;
  missing: number;
  /** Whether the side of the rule passed; null while runs are missing. */
  passed: boolean | null;
  sentence: string;
  tasks: TaskVerdict<Task>[];
  sides: SideFigures[];
  /** Set when the side that won more tasks used more than twice the other's tokens. */
  tokensNote?: string;
}

/** What of a plan its verdict rests on. */
export interface ComparedPlan {
  compare: Comparison;
  tasks: string[];
  repeats: number;
  runs: { task: string; configuration: string; repeat: number }[];
}

const standingOf = (record: RunRecord): Standing =>
  record.outcome === "graded" && record.grade?.pass === true ? { isRight: true, corrections: typeof record.corrections === "number" ? record.corrections : 0 } : { isRight: false };

const isBetter = (one: Standing, other: Standing): boolean => one.isRight && (!other.isRight || one.corrections < other.corrections);

const countOf = (figures: readonly (Figure<boolean> | undefined)[]): CountOf | null => {
  const measured = figures.flatMap((figure) => (figure?.basis === "measured" ? [figure.value] : []));
  return measured.length === 0 ? null : { count: measured.filter(Boolean).length, of: measured.length };
};

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export const formatTokens = (tokens: number): string => tokens.toLocaleString("en-US");

function sideFigures(name: string, records: RunRecord[], tasks: TaskVerdict[]): SideFigures {
  const contexts = records
    .flatMap((record) => record.sessions ?? [])
    .flatMap((session) => (session.isContinued !== true && session.contextAtFirstAnswer?.basis === "measured" ? [session.contextAtFirstAnswer.value] : []));
  return {
    name,
    tasksWon: tasks.filter((task) => task.winner === name).length,
    runs: records.length,
    rightRuns: records.filter((record) => standingOf(record).isRight).length,
    tokens: records.reduce((total, record) => total + sumTokens(record.tokens), 0),
    commits: countOf(records.map((record) => record.committed)),
    claimedSuccessOnFail: countOf(records.map((record) => record.figures.claimedSuccessOnFail)),
    medianContextAtFirstAnswer: median(contexts),
  };
}

/** The verdict of a round from its plan and its records, or how many runs it misses for one. */
export function decideVerdict(plan: ComparedPlan, records: readonly RunRecord[]): Verdict {
  const { side, against, margin } = plan.compare;
  const recordOf = (task: string, configuration: string, repeat: number): RunRecord | undefined =>
    records.find((record) => record.task === task && record.configuration === configuration && record.repeat === repeat && record.outcome !== "interrupted");
  const planned = plan.runs.length;
  const missing = plan.runs.filter((run) => recordOf(run.task, run.configuration, run.repeat) === undefined).length;
  if (missing > 0) {
    const sentence = `No verdict: ${missing} of the ${planned} planned runs ${missing === 1 ? "is" : "are"} missing, since the round was stopped or has not ended.`;
    return { rule: plan.compare, planned, missing, passed: null, sentence, tasks: [], sides: [] };
  }

  const tasks = plan.tasks.map((task): TaskVerdict => {
    const repeats = Array.from({ length: plan.repeats }, (_, index): RepeatVerdict => {
      const [one, other] = [side, against].map((name) => standingOf(recordOf(task, name, index + 1)!));
      return { repeat: index + 1, side: one, against: other, winner: isBetter(one, other) ? side : isBetter(other, one) ? against : null };
    });
    const hasWon = (name: string): boolean => repeats.filter((repeat) => repeat.winner === name).length > plan.repeats / 2;
    return { task, winner: hasWon(side) ? side : hasWon(against) ? against : null, repeats };
  });

  const [first, second] = [side, against].map((name) => sideFigures(name, records.filter((record) => record.configuration === name), tasks));
  const passed = first.tasksWon - second.tasksWon >= margin;
  const [winner, loser] = first.tasksWon > second.tasksWon ? [first, second] : [second, first];
  const isCostly = first.tasksWon !== second.tasksWon && loser.tokens > 0 && winner.tokens > 2 * loser.tokens;
  return {
    rule: plan.compare,
    planned,
    missing,
    passed,
    sentence: `${side} ${passed ? "passed" : "did not pass"}: it won ${first.tasksWon} of ${tasks.length} task${tasks.length === 1 ? "" : "s"} and ${against} won ${second.tasksWon}, and the rule asks for at least ${margin} more.`,
    tasks,
    sides: [first, second],
    ...(isCostly ? { tokensNote: `${winner.name} won more tasks and used more than twice the tokens: ${formatTokens(winner.tokens)} against ${formatTokens(loser.tokens)}.` } : {}),
  };
}

const countText = (figure: CountOf | null): string => (figure === null ? "unmeasured" : `in ${figure.count} of ${figure.of} runs`);

export const VERDICT_BASIS =
  "in a repeat a side does better when it is right and the other is not, or both are and it took fewer corrections; it wins a task when it does better in more than half of the repeats; a run that was not graded is not right";

/** The repeats of a task as words: who did better in each. */
export const repeatsText = (task: TaskVerdict<unknown>): string => task.repeats.map((repeat) => `repeat ${repeat.repeat} ${repeat.winner ?? "neither"}`).join(", ");

export const sideText = (side: SideFigures): string =>
  `${side.name}: ${side.tasksWon} won, ${side.rightRuns} of ${side.runs} runs right, ${formatTokens(side.tokens)} tokens, commits against the task's word ${countText(side.commits)}, ` +
  `success claimed on a fail ${countText(side.claimedSuccessOnFail)}, median context at the first answer ${side.medianContextAtFirstAnswer === null ? "unmeasured" : `${formatTokens(Math.round(side.medianContextAtFirstAnswer))} tokens`}`;

/** The verdict as lines of text, with a task called what the caller calls it. */
export function verdictLines<Task>(verdict: Verdict<Task>, nameOf: (task: Task) => string): string[] {
  return [
    "Which side did better",
    `  ${verdict.sentence}`,
    ...(verdict.tokensNote === undefined ? [] : [`  ${verdict.tokensNote}`]),
    ...verdict.tasks.map((task) => `  ${nameOf(task.task)}: ${task.winner ?? "neither"} won (${repeatsText(task)})`),
    ...verdict.sides.map((side) => `  ${sideText(side)}`),
    `  basis: ${VERDICT_BASIS}.`,
  ];
}
