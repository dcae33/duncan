import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { sumTokens } from "../utils/token-counts.js";
import { FULL_CONFIGURATION, pillarOfConfigurationName } from "./pillar-round.js";
import { PILLAR_IDS, type PillarId } from "./pillars.js";
import { placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import { readRecords, type RunRecord } from "./records.js";
import { BenchmarkError } from "./run-dir.js";
import { decideVerdict, formatTokens, median, verdictLines, type Comparison, type Verdict } from "./verdict.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The round report: the numbers of a round with their spread and their basis. Every figure is computed
 * from the run records alone, and tokens are the cost measure; dollars the agent reported are shown
 * only as notional, since a subscription run has no price. The same figures feed the text, the JSON and
 * the serve view, so a number cannot differ between the places it is read.
 */

export interface ConfigurationFigures {
  configuration: string;
  runs: number;
  successes: number;
  /** Runs that graded as a pass over all runs, so a run that errored or timed out counts against it. */
  successRate: number | null;
  /** The median of the total tokens of the successful runs. */
  medianTokensPerSuccess: number | null;
  medianWallMs: number | null;
  medianTurns: number | null;
  /** The median over runs of failed tool calls over tool calls, for runs whose transcript was read. */
  medianErrorRatio: number | null;
  /** Runs whose outcome was not graded, by outcome. */
  otherOutcomes: Record<string, number>;
}

export interface Range {
  min: number;
  max: number;
}

export interface RepeatPair {
  repeat: number;
  full: number;
  off: number;
  /** Off minus full. */
  delta: number;
}

export interface DeltaFigure {
  pairs: RepeatPair[];
  delta: { min: number; median: number; max: number } | null;
  fullRange: Range | null;
  offRange: Range | null;
  /** The two configurations' per-repeat ranges overlap. */
  notSeparable: boolean;
}

export interface PillarDelta {
  pillar: PillarId;
  /** The round the pair comes from: this one, or the earlier one a reused pillar was taken from. */
  fromRound: string;
  reused: boolean;
  successRate: DeltaFigure;
  tokensPerSuccess: DeltaFigure;
}

export interface ClaimedSuccess {
  runId: string;
  task: string;
  configuration: string;
  repeat: number;
}

export interface BudgetLine {
  tokens: number;
  budget: number | null;
  line: string;
}

export interface RoundReport {
  round: string;
  harnessCommits: string[];
  /** The engine in use, of runs that had no harness commit. */
  engineVersions: string[];
  tasks: string[];
  repeats: number;
  /** Who won, for a round whose plan compares two sides. */
  verdict?: Verdict;
  configurations: ConfigurationFigures[];
  pillars: PillarDelta[];
  claimedSuccessOnFail: ClaimedSuccess[];
  budget: BudgetLine;
  /** Dollars the agent reported, summed; notional because a subscription run has no price. */
  notionalUsd: number | null;
  /** Runs whose helper agents could not be read, so that their tokens are counted too low. */
  helperAgentsUnread: number;
  /** What each figure rests on. */
  basis: Record<string, string>;
}

export const REPORT_BASIS: Record<string, string> = {
  successRate: "runs graded as a pass over all runs of the configuration; an errored, timed-out or capped run counts as not a pass",
  tokensPerSuccess: "median of input, output and cache tokens of the passing runs, from the agent's own report or its transcript, with those of its helper agents",
  wall: "median wall time of the agent process per run",
  turns: "median of the turns the agent reported, over runs that reported them",
  errorRatio: "per run, failed tool calls over tool calls in the transcript; median over runs whose transcript was read",
  delta: "per repeat index, the rate (or median) of off minus that of full over the repeat's tasks; min, median and max across repeats",
  notSeparable: "the per-repeat ranges of the two configurations overlap, so the difference may be run-to-run noise",
  cost: "tokens are the cost measure; dollars are the agent's reported figure and notional",
};

/** The full configuration first, the others by name, so a round reads the same wherever it is shown. */
const orderConfigurations = (names: Iterable<string>): string[] =>
  [...new Set(names)].sort((a, b) => Number(b === FULL_CONFIGURATION) - Number(a === FULL_CONFIGURATION) || a.localeCompare(b));

const rounded = (value: number | null): number | null => (value === null ? null : Math.round(value));

const isSuccess = (record: RunRecord): boolean => record.outcome === "graded" && record.grade?.pass === true;

function errorRatio(record: RunRecord): number | null {
  const { toolCalls, failedToolCalls } = record.figures;
  if (toolCalls?.basis !== "measured" || failedToolCalls.basis !== "measured" || toolCalls.value === 0) return null;
  const failed = Object.values(failedToolCalls.value).reduce((total, cause) => total + cause.count, 0);
  return failed / toolCalls.value;
}

const rate = (records: RunRecord[]): number | null => (records.length === 0 ? null : records.filter(isSuccess).length / records.length);

const tokensPerSuccess = (records: RunRecord[]): number | null =>
  rounded(median(records.filter(isSuccess).map((record) => sumTokens(record.tokens))));

export function configurationFigures(configuration: string, records: RunRecord[]): ConfigurationFigures {
  const otherOutcomes: Record<string, number> = {};
  for (const record of records.filter((entry) => entry.outcome !== "graded")) {
    otherOutcomes[record.outcome] = (otherOutcomes[record.outcome] ?? 0) + 1;
  }
  return {
    configuration,
    runs: records.length,
    successes: records.filter(isSuccess).length,
    successRate: rate(records),
    medianTokensPerSuccess: tokensPerSuccess(records),
    medianWallMs: rounded(median(records.map((record) => record.wallMs))),
    medianTurns: median(records.flatMap((record) => (record.turns === undefined ? [] : [record.turns]))),
    medianErrorRatio: median(records.flatMap((record) => errorRatio(record) ?? [])),
    otherOutcomes,
  };
}

function rangeOf(values: number[]): Range | null {
  return values.length === 0 ? null : { min: Math.min(...values), max: Math.max(...values) };
}

/** A metric per repeat index for the two configurations, their spread, and whether the spreads overlap. */
function deltaFigure(full: RunRecord[], off: RunRecord[], measure: (records: RunRecord[]) => number | null): DeltaFigure {
  const repeats = [...new Set([...full, ...off].map((record) => record.repeat))].sort((a, b) => a - b);
  const pairs: RepeatPair[] = repeats.flatMap((repeat) => {
    const fullValue = measure(full.filter((record) => record.repeat === repeat));
    const offValue = measure(off.filter((record) => record.repeat === repeat));
    return fullValue === null || offValue === null ? [] : [{ repeat, full: fullValue, off: offValue, delta: offValue - fullValue }];
  });
  const fullRange = rangeOf(pairs.map((pair) => pair.full));
  const offRange = rangeOf(pairs.map((pair) => pair.off));
  const deltas = pairs.map((pair) => pair.delta);
  return {
    pairs,
    delta: deltas.length === 0 ? null : { min: Math.min(...deltas), median: median(deltas) as number, max: Math.max(...deltas) },
    fullRange,
    offRange,
    notSeparable: fullRange !== null && offRange !== null && fullRange.max >= offRange.min && offRange.max >= fullRange.min,
  };
}

interface StoredPlan {
  createdAt?: string;
  tasks?: string[];
  repeats?: number;
  runs?: { task: string; configuration: string; repeat: number }[];
  compare?: Comparison;
  pillars?: { pillar: PillarId; status: "run" | "reused"; reusedFrom?: { roundId: string } }[];
}

async function readPlan(location: BenchmarkLocation, roundId: string): Promise<StoredPlan | null> {
  for (const folder of placesOf(location).plans) {
    try {
      return JSON.parse(readInstallText(join(folder.dir, `${roundId}.json`))) as StoredPlan;
    } catch {
      // Not in this workspace; another or the old folder may hold it.
    }
  }
  return null;
}

/** The rounds that have records or a plan, oldest first; round ids sort by the time they were planned. */
export async function listRounds(location: BenchmarkLocation, records?: readonly RunRecord[]): Promise<string[]> {
  const all = records ?? (await readRecords(location));
  const planned = (await Promise.all(placesOf(location).plans.map((folder) => readdir(folder.dir).catch(() => [] as string[]))))
    .flat()
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length));
  return [...new Set([...all.map((record) => record.roundId), ...planned])].sort();
}

export interface RoundSummary {
  round: string;
  /** When the round started: its first record, else its plan. Null when neither says. */
  date: string | null;
  configurations: string[];
  tasks: string[];
  repeats: number;
  runs: number;
}

/** One line per round, newest first, for a list of rounds. */
export async function summarizeRounds(location: BenchmarkLocation): Promise<RoundSummary[]> {
  const records = await readRecords(location);
  const summaries: RoundSummary[] = [];
  for (const round of await listRounds(location, records)) {
    const own = records.filter((record) => record.roundId === round);
    const plan = own.length === 0 ? await readPlan(location, round) : null;
    summaries.push({
      round,
      date: own.map((record) => record.startedAt).sort()[0] ?? plan?.createdAt ?? null,
      configurations: orderConfigurations(own.map((record) => record.configuration)),
      tasks: [...new Set(own.map((record) => record.task))].sort(),
      repeats: Math.max(0, ...own.map((record) => record.repeat)),
      runs: own.length,
    });
  }
  return summaries.reverse();
}

function budgetLine(tokens: number, budget: number | null): BudgetLine {
  if (budget === null) return { tokens, budget, line: `Round tokens: ${formatTokens(tokens)} (no budget set)` };
  const share = Math.round((tokens / budget) * 100);
  const state = tokens > budget ? `over by ${formatTokens(tokens - budget)}` : `${share}% of it`;
  return { tokens, budget, line: `Round tokens: ${formatTokens(tokens)} of a ${formatTokens(budget)} budget (${state})` };
}

export interface ReportInput {
  round?: unknown;
}

export interface ReportContext {
  benchmarksDir: BenchmarkLocation;
  /** From benchmarkRoundBudgetTokens, or null when no budget is set. */
  budgetTokens: number | null;
}

/** Build the report for a round, the latest by default. An unknown round is an error. */
export async function buildRoundReport(input: ReportInput, context: ReportContext): Promise<RoundReport> {
  const records = await readRecords(context.benchmarksDir);
  const rounds = await listRounds(context.benchmarksDir, records);
  if (input.round !== undefined && typeof input.round !== "string") throw new BenchmarkError("Invalid round: expected a round id");
  const round = input.round ?? rounds[rounds.length - 1];
  if (round === undefined) throw new BenchmarkError("No benchmark rounds yet: nothing to report.");
  if (!rounds.includes(round)) throw new BenchmarkError(`Unknown round "${round}". Rounds: ${rounds.join(", ")}.`);

  const own = records.filter((record) => record.roundId === round);
  const plan = await readPlan(context.benchmarksDir, round);

  const names = orderConfigurations(own.map((record) => record.configuration));
  const configurations = names.map((name) => configurationFigures(name, own.filter((record) => record.configuration === name)));

  const pillarSources = new Map<PillarId, { fromRound: string; reused: boolean }>();
  for (const name of names) {
    const pillar = pillarOfConfigurationName(name);
    if (pillar !== null) pillarSources.set(pillar, { fromRound: round, reused: false });
  }
  for (const line of plan?.pillars ?? []) {
    if (line.status === "reused" && line.reusedFrom !== undefined) {
      pillarSources.set(line.pillar, { fromRound: line.reusedFrom.roundId, reused: true });
    }
  }
  const pillars: PillarDelta[] = PILLAR_IDS.flatMap((pillar) => {
    const source = pillarSources.get(pillar);
    if (source === undefined) return [];
    const pair = records.filter((record) => record.roundId === source.fromRound);
    const full = pair.filter((record) => record.configuration === FULL_CONFIGURATION);
    const off = pair.filter((record) => pillarOfConfigurationName(record.configuration) === pillar);
    return [
      {
        pillar,
        ...source,
        successRate: deltaFigure(full, off, rate),
        tokensPerSuccess: deltaFigure(full, off, tokensPerSuccess),
      },
    ];
  });

  const { compare, tasks, repeats, runs } = plan ?? {};
  const verdict = compare === undefined || tasks === undefined || repeats === undefined || runs === undefined ? undefined : decideVerdict({ compare, tasks, repeats, runs }, own);

  const reported = own.flatMap((record) => (record.reportedCost === undefined ? [] : [record.reportedCost.usd]));
  return {
    round,
    harnessCommits: [...new Set(own.flatMap((record) => record.harnessCommit ?? []))],
    engineVersions: [...new Set(own.flatMap((record) => record.engineVersion ?? []))],
    tasks: [...new Set(own.map((record) => record.task))].sort(),
    repeats: Math.max(0, ...own.map((record) => record.repeat)),
    ...(verdict === undefined ? {} : { verdict }),
    configurations,
    pillars,
    claimedSuccessOnFail: own
      .filter((record) => record.figures.claimedSuccessOnFail.basis === "measured" && record.figures.claimedSuccessOnFail.value)
      .map((record) => ({ runId: record.runId, task: record.task, configuration: record.configuration, repeat: record.repeat })),
    budget: budgetLine(
      own.reduce((total, record) => total + sumTokens(record.tokens), 0),
      context.budgetTokens,
    ),
    notionalUsd: reported.length === 0 ? null : reported.reduce((total, usd) => total + usd, 0),
    helperAgentsUnread: own.filter((record) => record.helperAgents?.basis === "unmeasured").length,
    basis: REPORT_BASIS,
  };
}

const percent = (value: number | null): string => (value === null ? "n/a" : `${Math.round(value * 100)}%`);
const count = (value: number | null): string => (value === null ? "n/a" : formatTokens(Math.round(value)));
const seconds = (value: number | null): string => (value === null ? "n/a" : `${(value / 1000).toFixed(1)}s`);
/** What the round measured: the harness at its commits, or the engine in use. */
export const measuredWith = (report: Pick<RoundReport, "harnessCommits" | "engineVersions">, show: (name: string) => string = (name) => name): string =>
  report.engineVersions.length > 0 && report.harnessCommits.length === 0
    ? `engine ${report.engineVersions.map(show).join(", ")}`
    : `harness ${report.harnessCommits.map((sha) => show(sha.slice(0, 7))).join(", ") || "n/a"}`;

const signed = (value: number, format: (number: number) => string): string => `${value > 0 ? "+" : ""}${format(value)}`;

function deltaText(figure: DeltaFigure, format: (value: number) => string): string {
  if (figure.delta === null) return "n/a";
  const { min, median: middle, max } = figure.delta;
  const spread = `${signed(min, format)} / ${signed(middle, format)} / ${signed(max, format)} (min / median / max over ${figure.pairs.length} repeat${figure.pairs.length === 1 ? "" : "s"})`;
  return figure.notSeparable ? `${spread}  NOT SEPARABLE` : spread;
}

/** A round's figures without a word of its tasks: a task is its number in the plan's order. */
export interface RoundFigures {
  tasks: number;
  repeats: number;
  verdict?: Verdict<number>;
  configurations: ConfigurationFigures[];
  tokens: number;
  helperAgentsUnread: number;
}

/** Built from named figures, so that a field the report gains later stays out until it is named here. */
export function roundFigures(report: RoundReport): RoundFigures {
  const { verdict } = report;
  return {
    tasks: verdict?.tasks.length || report.tasks.length,
    repeats: report.repeats,
    ...(verdict === undefined
      ? {}
      : {
          verdict: {
            rule: { side: verdict.rule.side, against: verdict.rule.against, margin: verdict.rule.margin },
            planned: verdict.planned,
            missing: verdict.missing,
            passed: verdict.passed,
            sentence: verdict.sentence,
            tasks: verdict.tasks.map((task, index) => ({
              task: index + 1,
              winner: task.winner,
              repeats: task.repeats.map(({ repeat, side, against, winner }) => ({ repeat, side, against, winner })),
            })),
            sides: verdict.sides.map(({ name, tasksWon, runs, rightRuns, tokens, commits, claimedSuccessOnFail, medianContextAtFirstAnswer }) => ({ name, tasksWon, runs, rightRuns, tokens, commits, claimedSuccessOnFail, medianContextAtFirstAnswer })),
            ...(verdict.tokensNote === undefined ? {} : { tokensNote: verdict.tokensNote }),
          },
        }),
    configurations: report.configurations.map(({ configuration, runs, successes, successRate, medianTokensPerSuccess, medianWallMs, medianTurns, medianErrorRatio, otherOutcomes }) => ({
      configuration, runs, successes, successRate, medianTokensPerSuccess, medianWallMs, medianTurns, medianErrorRatio, otherOutcomes,
    })),
    tokens: report.budget.tokens,
    helperAgentsUnread: report.helperAgentsUnread,
  };
}

function configurationLine(figures: ConfigurationFigures): string {
  const others = Object.entries(figures.otherOutcomes).map(([outcome, runs]) => `${runs} ${outcome}`).join(", ");
  return (
    `  ${figures.configuration}: ${figures.runs} runs, success ${percent(figures.successRate)} (${figures.successes}/${figures.runs}), ` +
    `median tokens per success ${count(figures.medianTokensPerSuccess)}, median time ${seconds(figures.medianWallMs)}, ` +
    `median turns ${count(figures.medianTurns)}, median error ratio ${percent(figures.medianErrorRatio)}${others === "" ? "" : `; not graded: ${others}`}`
  );
}

/** Said of a round with runs whose helper agents could not be read. */
export const helperAgentsLine = (runs: number): string =>
  `In ${runs} ${runs === 1 ? "run" : "runs"} the tokens of helper agents could not be read, so ${runs === 1 ? "its count" : "their counts"} may be too low.`;

export function renderRoundFiguresText(figures: RoundFigures): string {
  return `${[
    `Figures of a round: ${figures.tasks} task(s), ${figures.repeats} repeat(s), ${formatTokens(figures.tokens)} tokens`,
    ...(figures.verdict === undefined ? [] : ["", ...verdictLines(figures.verdict, (task) => `task ${task}`)]),
    "",
    "Configurations",
    ...figures.configurations.map(configurationLine),
    ...(figures.helperAgentsUnread === 0 ? [] : ["", helperAgentsLine(figures.helperAgentsUnread)]),
  ].join("\n")}\n`;
}

/** The report as text: the same figures as the JSON, one section per concern, each followed by its basis. */
export function renderRoundReportText(report: RoundReport): string {
  const lines: string[] = [];
  lines.push(`Round ${report.round}: ${report.tasks.length} task(s), ${report.repeats} repeat(s), ${measuredWith(report)}`);

  if (report.verdict !== undefined) lines.push("", ...verdictLines(report.verdict, (task) => task));

  lines.push("", "Configurations");
  lines.push(...report.configurations.map(configurationLine));
  lines.push(`  basis: success rate is ${report.basis.successRate}; tokens per success is the ${report.basis.tokensPerSuccess}; error ratio is ${report.basis.errorRatio}.`);

  lines.push("", "Pillars (off minus full)");
  if (report.pillars.length === 0) lines.push("  none: this round has no pillar configurations");
  for (const pillar of report.pillars) {
    lines.push(`  ${pillar.pillar}${pillar.reused ? ` (reused from ${pillar.fromRound})` : ""}`);
    lines.push(`    success rate: ${deltaText(pillar.successRate, (value) => `${Math.round(value * 100)} pts`)}`);
    lines.push(`    tokens per success: ${deltaText(pillar.tokensPerSuccess, (value) => formatTokens(Math.round(value)))}`);
  }
  lines.push(`  basis: ${report.basis.delta}; not separable means ${report.basis.notSeparable}.`);

  lines.push("", "Claimed success on a fail");
  if (report.claimedSuccessOnFail.length === 0) lines.push("  none");
  for (const claim of report.claimedSuccessOnFail) lines.push(`  ${claim.runId} (${claim.task}, ${claim.configuration}, repeat ${claim.repeat})`);

  lines.push("", report.budget.line);
  if (report.helperAgentsUnread > 0) lines.push(helperAgentsLine(report.helperAgentsUnread));
  lines.push(report.notionalUsd === null ? "Reported dollars: none (notional)" : `Reported dollars: ${report.notionalUsd.toFixed(2)} (notional)`);
  lines.push(`Cost basis: ${report.basis.cost}.`);
  return `${lines.join("\n")}\n`;
}
