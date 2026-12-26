import { COST_KINDS, type EndedRun, type HostSessionRecord, type RunEnd, type SessionTokens } from "./sessions.js";

/** What a run's result says of its end and its cost, for the host that ran it and for the one that finds it left. */

/** How the CLI names, in its result, a run it ended for its cap. */
export const CAPPED_SUBTYPE = "error_max_budget_usd";
/** How the command line words a connection that failed, which the vendor's service answered nothing to. */
const CONNECTION_FAULT = /^(API Error: )?(Unable to connect|Connection (error|refused|dropped|lost|closed)|Couldn't connect|Request timed out|Response stalled|The response (stalled|stopped arriving)|Stream idle timeout|No response from API|Can't reach the API|No internet route|Socket is closed|Your computer went to sleep|Streaming response ended|fetch failed)/i;
export const REASON_CHARS = 300;

/** The tokens and the cost as the CLI reported them in its result; the cost is the conversation's total since it began. */
export function reportedFigures(data: Record<string, unknown> | null): { tokens: SessionTokens; costUsd?: number } {
  const usage = (data?.usage ?? {}) as Record<string, unknown>;
  const count = (name: string): number => (typeof usage[name] === "number" ? (usage[name] as number) : 0);
  return {
    tokens: { input: count("input_tokens"), output: count("output_tokens"), cacheRead: count("cache_read_input_tokens"), cacheCreation: count("cache_creation_input_tokens") },
    ...(typeof data?.total_cost_usd === "number" ? { costUsd: data.total_cost_usd } : {}),
  };
}

/** The words of a run whose connection failed, when the command line ended it for that. */
export function lostConnectionOf(data: Record<string, unknown> | null): string | undefined {
  return data?.is_error === true && typeof data.result === "string" && typeof data.api_error_status !== "number" && CONNECTION_FAULT.test(data.result) ? data.result.slice(0, REASON_CHARS) : undefined;
}

/** A run ended by its cap has no words of its own, and what the CLI printed beside is about something else. */
export const cappedReason = (capUsd: number | undefined): string => `the run reached the most a run may spend${capUsd === undefined ? "" : `, ${String(capUsd)} dollars`}, and was ended before its next step`;

export interface RunCost {
  costUsd?: number;
  costIs: (typeof COST_KINDS)[number];
}

/**
 * The run's own cost. The CLI reports what its conversation cost since it began, so the run's own is what
 * that total grew by; after a run that reported none, the next one's holds that run's too. A total under
 * the one before was counted from nothing again, and is all the run's own.
 */
export const ownCostUsd = (totalUsd: number, beforeUsd = 0): number => (totalUsd < beforeUsd ? totalUsd : totalUsd - beforeUsd);

/** A report the program did not stand by, as when it ended badly after it, is not taken for less than the cap. */
export function costOfRun(run: { isWithoutRun: boolean; isNeverStarted: boolean; isDoubted?: boolean; totalUsd?: number; beforeUsd?: number; capUsd?: number }): RunCost {
  if (run.isWithoutRun) return { costUsd: 0, costIs: "nothing" };
  if (run.totalUsd !== undefined) {
    const costUsd = ownCostUsd(run.totalUsd, run.beforeUsd);
    return run.isDoubted === true && run.capUsd !== undefined && run.capUsd > costUsd ? { costUsd: run.capUsd, costIs: "cap" } : { costUsd, costIs: "reported" };
  }
  if (run.isNeverStarted) return { costUsd: 0, costIs: "nothing" };
  return run.capUsd === undefined ? { costIs: "unknown" } : { costUsd: run.capUsd, costIs: "cap" };
}

/** How a run ended whose result is all there is to go by. */
export function endOfResult(data: Record<string, unknown>, capUsd: number | undefined): { how: RunEnd; reason?: string; atCap?: true } {
  if (data.subtype === CAPPED_SUBTYPE) return { how: "cut", reason: cappedReason(capUsd), atCap: true };
  if (data.is_error !== true) return { how: "answered" };
  return { how: "failed", ...(typeof data.result === "string" ? { reason: data.result.slice(0, REASON_CHARS) } : {}) };
}

export const withEnded = (record: HostSessionRecord, entry: EndedRun): HostSessionRecord => ({ ...record, ended: [...(record.ended ?? []), entry] });
