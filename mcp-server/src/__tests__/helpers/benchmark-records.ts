import { writeRecord, RECORD_SCHEMA_VERSION, type RunRecord } from "../../benchmark/records";
import type { Configuration } from "../../benchmark/schema";

/** Run records for the report and view tests: a graded run with fixed figures, adjusted per test. */

export const FULL: Configuration = { name: "full", description: "everything on", off: [], guardUsd: 2 };

export interface Spec {
  roundId: string;
  configuration: Configuration;
  task: string;
  repeat: number;
  pass: boolean;
  tokens?: number;
  extra?: Partial<RunRecord>;
}

export async function writeSpec(benchmarksDir: string, spec: Spec): Promise<void> {
  const record: RunRecord = {
    schemaVersion: RECORD_SCHEMA_VERSION,
    roundId: spec.roundId,
    runId: `${spec.task}--${spec.configuration.name}--r${spec.repeat}`,
    planId: spec.roundId,
    task: spec.task,
    configuration: spec.configuration.name,
    configurationResolved: spec.configuration,
    repeat: spec.repeat,
    harnessCommit: "a".repeat(40),
    startedAt: "2026-10-01T09:00:00.000Z",
    endedAt: "2026-10-01T09:01:00.000Z",
    outcome: "graded",
    grade: { pass: spec.pass, properties: [] },
    answer: "",
    tokens: { input: spec.tokens ?? 100, output: 0, cacheRead: 0, cacheCreation: 0 },
    turns: 4,
    wallMs: 10000,
    runDir: `/runs/${spec.roundId}`,
    figures: {
      toolCalls: { basis: "measured", value: 10 },
      failedToolCalls: { basis: "measured", value: { model: { count: 1, calls: [] }, harness: { count: 0, calls: [] }, environment: { count: 1, calls: [] } } },
      redTestRuns: { basis: "measured", value: 0 },
      claimedSuccessOnFail: { basis: "measured", value: false },
    },
    ...spec.extra,
  };
  await writeRecord(benchmarksDir, record);
}


export async function baseFigures(): Promise<RunRecord["figures"]> {
  return {
    toolCalls: { basis: "measured", value: 10 },
    failedToolCalls: { basis: "measured", value: { model: { count: 1, calls: [] }, harness: { count: 0, calls: [] }, environment: { count: 1, calls: [] } } },
    redTestRuns: { basis: "measured", value: 0 },
    claimedSuccessOnFail: { basis: "measured", value: false },
  };
}
