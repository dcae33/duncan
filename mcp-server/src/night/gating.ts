import type { UsageReading } from "../benchmark/usage.js";
import { decideGate, type GateDecision } from "./gate.js";
import { readAllRecords, latestReading, type JobKind } from "./records.js";
import type { NightContext } from "./runner.js";
import { readOverrideCeiling, weeklyUse } from "./weekly.js";

/** The gate's answer for a job, from the records on file, the weekly override and the reading the night holds. */
export async function gateFor(
  context: NightContext,
  reading: UsageReading | undefined,
  kind: JobKind,
  estimate: number | undefined,
  now = context.now(),
): Promise<GateDecision> {
  const records = (await readAllRecords(context.paths)).map((entry) => entry.record);
  const used = weeklyUse(records, reading ?? latestReading(records), now);
  const weeklyCeiling = used.resetsAt === undefined ? undefined : await readOverrideCeiling(context.paths, used.resetsAt);
  return decideGate({
    now,
    ...(reading === undefined ? {} : { reading }),
    kind,
    ...(estimate === undefined ? {} : { estimate }),
    weeklyUse: used.use,
    ...(weeklyCeiling === undefined ? {} : { weeklyCeiling }),
    environment: context.environment,
  });
}
