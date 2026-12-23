import { readFile } from "node:fs/promises";
import type { UsageReading } from "../utils/claude-output.js";
import type { NightPaths } from "./paths.js";
import type { JobRecord } from "./records.js";
import { parseOverride } from "./schema.js";

/**
 * The nights' share of the weekly limit. Only the nights' own model jobs count: the sum, over this
 * seven-day window's job records, of the weekly utilization after the job minus before it. The window
 * is the one the latest reading names, and it began seven days before that reading's reset.
 */

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface WeeklyUse {
  use: number;
  /** The window's reset in epoch seconds; absent when there is no reading, or its window has ended. */
  resetsAt?: number;
}

export function weeklyUse(records: readonly JobRecord[], latest: UsageReading | undefined, now: Date): WeeklyUse {
  // A window that has ended says nothing about the one now open: that one has had no night use yet.
  if (latest === undefined || latest.sevenDay.resetsAt * 1000 <= now.getTime()) return { use: 0 };
  const end = latest.sevenDay.resetsAt * 1000;
  const start = end - WEEK_MS;
  const inWindow = (reading: UsageReading): boolean => {
    const taken = Date.parse(reading.takenAt);
    return taken >= start && taken <= end;
  };
  let use = 0;
  for (const { usageBefore, usageAfter } of records) {
    if (usageBefore === undefined || usageAfter === undefined || !inWindow(usageBefore) || !inWindow(usageAfter)) continue;
    use += usageAfter.sevenDay.utilization - usageBefore.sevenDay.utilization;
  }
  return { use: Math.max(0, use), resetsAt: latest.sevenDay.resetsAt };
}

/** The ceiling an override on file sets for the window that resets at the given time. */
export async function readOverrideCeiling(paths: NightPaths, resetsAt: number): Promise<number | undefined> {
  const text = await readFile(paths.overrideFile(resetsAt), "utf-8").catch(() => null);
  return text === null ? undefined : parseOverride(text, `weekly-${resetsAt}.yaml`).item?.ceiling;
}
