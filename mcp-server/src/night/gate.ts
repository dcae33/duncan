import type { UsageReading } from "../benchmark/usage.js";
import { MIN_CAP_USD } from "../models/spending.js";
import type { SignIn } from "../models/setting.js";
import { atClock, clockMinutes, minutesOfDay } from "./clock.js";
import type { JobKind, JobRecord } from "./records.js";

/**
 * The budget gate: the operator's rules as one pure function. Given the clock, the latest reading, the
 * job and its estimate, the nights' weekly use and the override, it says start or skip, with the rule
 * and the figures that decided it. Free jobs start no model, so only the cutoff and, on the subscription,
 * the API key bind them. On a key or a gateway the money decides in place of the usage figures: what
 * the limit and the gateway have left is given to the gate, which asks and sets aside nothing.
 */

export type GateRule = "api-key" | "cutoff" | "limit-status" | "near-limit" | "morning-free" | "weekly" | "spending-limit" | "gateway-budget" | "no-budget";

export const API_KEY_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] as const;

/** No job starts at or after 07:30. */
export const CUTOFF_MINUTES = clockMinutes(7, 30);

export const NEAR_LIMIT = 0.85;

/** The share of the five-hour window a job may leave used when its window resets after 08:00, and when it resets before. */
export const MORNING_CEILING_OPEN_WINDOW = 0.7;
export const MORNING_CEILING_RESET_WINDOW = 0.85;

export const WEEKLY_CEILING = 0.5;

/** What a model job is counted as costing when no past record of it gives an estimate. */
export const UNKNOWN_ESTIMATE = 0.2;

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

/** What the spending limit has left, as the count reads it; given to the gate and never asked for by it. */
export type SpendingFigures =
  | { state: "none" }
  | { state: "wrong"; reason: string }
  | { state: "set"; amountUsd: number; spentUsd: number; leftUsd: number; boundBy: "session" | "day" | "month" };

/** What a gateway says its key has left; not known comes with the reason. */
export type BudgetFigures = { known: true; maxUsd: number; spentUsd: number; leftUsd: number } | { known: false; reason: string };

export type GateFigures = Record<string, string | number | boolean | null>;

export interface GateRequest {
  now: Date;
  /** The latest reading of this night; absent before the first one. */
  reading?: UsageReading;
  kind: JobKind;
  /** The job's expected five-hour change, 0 to 1; absent when no past record gives one. */
  estimate?: number;
  /** The nights' share of the weekly limit this window, from weeklyUse. */
  weeklyUse: number;
  /** The ceiling an override sets for the current window. */
  weeklyCeiling?: number;
  environment: NodeJS.ProcessEnv;
  /** Where the install's models come from; a request that names none is the subscription. */
  signIn?: SignIn;
  /** For a key and a gateway: the limit's figures; absent reads as no amounts. */
  spending?: SpendingFigures;
  /** For a gateway: the budget of its key; absent reads as not known. */
  budget?: BudgetFigures;
}

export type GateDecision =
  | { decision: "start"; figures: GateFigures }
  | { decision: "skip"; rule: GateRule; figures: GateFigures };

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** The environment variables that would turn the night's usage into money, set to something. */
export function apiKeyVariablesSet(environment: NodeJS.ProcessEnv): string[] {
  return API_KEY_VARIABLES.filter((name) => (environment[name] ?? "") !== "");
}

/** The window a model job would run in: the reading's while it is open, else a fresh one at nothing that resets in five hours. */
export function windowFor(now: Date, reading: UsageReading | undefined): { utilization: number; resetsAt: Date; isFresh: boolean } {
  if (reading !== undefined && reading.fiveHour.resetsAt * 1000 > now.getTime()) {
    return { utilization: reading.fiveHour.utilization, resetsAt: new Date(reading.fiveHour.resetsAt * 1000), isFresh: false };
  }
  return { utilization: 0, resetsAt: new Date(now.getTime() + FIVE_HOURS_MS), isFresh: true };
}

/** A model job on a key or a gateway: it starts when what the limit and the gateway have left is enough for a session. */
function decideByMoney(request: GateRequest, base: GateFigures): GateDecision {
  const signIn = request.signIn ?? "subscription";
  const skip = (rule: GateRule, figures: GateFigures): GateDecision => ({ decision: "skip", rule, figures: { ...base, ...figures } });
  const spending = request.spending ?? { state: "none" as const };
  const budget = request.budget ?? { known: false as const, reason: "the gateway was not asked" };
  const isShort = (leftUsd: number): boolean => leftUsd < MIN_CAP_USD - 1e-9;

  if (signIn === "gateway" && budget.known) {
    const figures = { leftUsd: round(budget.leftUsd), boundBy: "gateway-budget", budgetUsd: round(budget.maxUsd), spentUsd: round(budget.spentUsd) };
    if (isShort(budget.leftUsd)) return skip("gateway-budget", figures);
  }
  if (spending.state === "wrong") return skip("spending-limit", { amounts: "wrong", reason: spending.reason });
  if (spending.state === "set" && isShort(spending.leftUsd)) {
    return skip("spending-limit", { leftUsd: round(spending.leftUsd), boundBy: spending.boundBy, amountUsd: round(spending.amountUsd), spentUsd: round(spending.spentUsd) });
  }
  if (spending.state === "none") {
    if (signIn === "key") return skip("spending-limit", { amounts: "none" });
    if (!budget.known) return skip("no-budget", { amounts: "none", budget: budget.reason });
  }

  const lefts = [
    ...(spending.state === "set" ? [{ leftUsd: spending.leftUsd, boundBy: spending.boundBy as string }] : []),
    ...(signIn === "gateway" && budget.known ? [{ leftUsd: budget.leftUsd, boundBy: "gateway-budget" }] : []),
  ];
  const [least] = [...lefts].sort((first, second) => first.leftUsd - second.leftUsd);
  return { decision: "start", figures: { ...base, ...(least === undefined ? {} : { leftUsd: round(least.leftUsd), boundBy: least.boundBy }) } };
}

export function decideGate(request: GateRequest): GateDecision {
  const { now, reading, kind } = request;
  const isModelJob = kind !== "free";
  const estimate = request.estimate ?? UNKNOWN_ESTIMATE;
  const base: GateFigures = { kind, now: now.toISOString() };
  const skip = (rule: GateRule, figures: GateFigures): GateDecision => ({ decision: "skip", rule, figures: { ...base, ...figures } });

  const signIn = request.signIn ?? "subscription";
  const isSubscription = signIn === "subscription";
  // Only the subscription turns a key in the environment into money: the starter takes it away from the others.
  const keys = isSubscription ? apiKeyVariablesSet(request.environment) : [];
  if (keys.length > 0) return skip("api-key", { variables: keys.join(", ") });

  const minutes = minutesOfDay(now);
  if (minutes >= CUTOFF_MINUTES) return skip("cutoff", { minutesOfDay: round(minutes), cutoffMinutes: CUTOFF_MINUTES });

  if (!isModelJob) return { decision: "start", figures: base };
  if (!isSubscription) return decideByMoney(request, { ...base, signIn });

  if (reading !== undefined && (reading.status !== "allowed" || reading.isUsingOverage)) {
    return skip("limit-status", { status: reading.status, isUsingOverage: reading.isUsingOverage });
  }

  const window = windowFor(now, reading);
  if (window.utilization > NEAR_LIMIT) {
    return skip("near-limit", { fiveHourUtilization: round(window.utilization), limit: NEAR_LIMIT });
  }

  const resetsAfterEight = window.resetsAt.getTime() > atClock(now, 8, 0).getTime();
  const ceiling = resetsAfterEight ? MORNING_CEILING_OPEN_WINDOW : MORNING_CEILING_RESET_WINDOW;
  const figures: GateFigures = {
    fiveHourUtilization: round(window.utilization),
    estimate: round(estimate),
    estimateKnown: request.estimate !== undefined,
    windowResetsAt: window.resetsAt.toISOString(),
    windowIsFresh: window.isFresh,
    ceiling,
  };
  if (window.utilization + estimate > ceiling + 1e-9) {
    return skip("morning-free", { ...figures, freeAtEightAfterJob: round(1 - window.utilization - estimate) });
  }

  const weeklyCeiling = request.weeklyCeiling ?? WEEKLY_CEILING;
  if (request.weeklyUse > weeklyCeiling + 1e-9) {
    return skip("weekly", { weeklyUse: round(request.weeklyUse), ceiling: weeklyCeiling, overridden: request.weeklyCeiling !== undefined });
  }

  return { decision: "start", figures: { ...base, ...figures, weeklyUse: round(request.weeklyUse) } };
}

const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export type EstimateKey = { kind: "probe" } | { kind: "compaction" } | { kind: "benchmark"; task: string; configuration: string };

/** The five-hour change of a model job's own record, when both readings sat in one window. */
export function fiveHourChangeOf(record: JobRecord): number | undefined {
  const { usageBefore, usageAfter } = record;
  if (usageBefore === undefined || usageAfter === undefined) return undefined;
  if (usageBefore.fiveHour.resetsAt !== usageAfter.fiveHour.resetsAt) return undefined;
  return usageAfter.fiveHour.utilization - usageBefore.fiveHour.utilization;
}

/** The median five-hour change of past records of the same key, or undefined when there are none. */
export function estimateFor(records: readonly JobRecord[], key: EstimateKey): number | undefined {
  const changes =
    key.kind === "probe" || key.kind === "compaction"
      ? records.filter((record) => record.kind === key.kind).map(fiveHourChangeOf)
      : records
          .filter((record) => record.kind === "benchmark")
          .flatMap((record) => record.runs ?? [])
          .filter((run) => run.task === key.task && run.configuration === key.configuration)
          .map((run) => run.fiveHourChange);
  return median(changes.filter((change): change is number => change !== undefined && change >= 0));
}
