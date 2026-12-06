import type { UsageReading } from "../benchmark/usage.js";
import { atClock, clockMinutes, minutesOfDay } from "./clock.js";
import type { JobKind, JobRecord } from "./records.js";

/**
 * The budget gate: the operator's rules as one pure function. Given the clock, the latest reading, the
 * job and its estimate, the nights' weekly use and the override, it says start or skip, with the rule
 * and the figures that decided it. Free jobs start no model, so only the cutoff and the API key bind them.
 */

export type GateRule = "api-key" | "cutoff" | "limit-status" | "near-limit" | "morning-free" | "weekly";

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

export function decideGate(request: GateRequest): GateDecision {
  const { now, reading, kind } = request;
  const isModelJob = kind !== "free";
  const estimate = request.estimate ?? UNKNOWN_ESTIMATE;
  const base: GateFigures = { kind, now: now.toISOString() };
  const skip = (rule: GateRule, figures: GateFigures): GateDecision => ({ decision: "skip", rule, figures: { ...base, ...figures } });

  const keys = apiKeyVariablesSet(request.environment);
  if (keys.length > 0) return skip("api-key", { variables: keys.join(", ") });

  const minutes = minutesOfDay(now);
  if (minutes >= CUTOFF_MINUTES) return skip("cutoff", { minutesOfDay: round(minutes), cutoffMinutes: CUTOFF_MINUTES });

  if (!isModelJob) return { decision: "start", figures: base };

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
