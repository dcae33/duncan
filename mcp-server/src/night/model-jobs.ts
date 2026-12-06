import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runAgent, type AgentRun } from "../benchmark/agent.js";
import { interruption } from "../benchmark/process-group.js";
import { readRecords, type RunRecord } from "../benchmark/records.js";
import { loadPlan, runRound, type RoundResult } from "../benchmark/runner.js";
import type { Configuration } from "../benchmark/schema.js";
import type { UsageReading } from "../benchmark/usage.js";
import { applyPlan, compactPlanSchema } from "../memory/compact.js";
import { sumTokens } from "../metrics/hosts/claude-transcripts.js";
import {
  COMPACTION_CONFIGURATION,
  COMPACTION_PLAN_FILE,
  COMPACTION_SCAN_FILE,
  COMPACTION_TIMEOUT_MS,
  compactionInstruction,
  compactionJobId,
  dueCompactions,
  type DueCompaction,
} from "./compaction.js";
import { decideGate, estimateFor, type GateDecision } from "./gate.js";
import { gateFor } from "./gating.js";
import { pendingEntries } from "./queue.js";
import { readAllRecords, type JobOutcome, type JobRecord, type RunFigures } from "./records.js";
import type { QueueEntry } from "./schema.js";
import { buildCompactionSettings, writeNightSettings } from "./settings.js";
import type { NightContext, NightRun } from "./runner.js";

/**
 * The night's model work: a one-line probe that gives the gate its first usage reading, then each queued
 * benchmark plan, then memory compaction for each workspace that is due. A queued plan goes first because
 * the operator confirmed it and it goes stale in a day, while compaction simply waits for the next night.
 * Every run of a plan passes the gate first, and the usage is re-read after every run, so
 * model work stops before it can cost the morning or any money. A limit, once near or hit, ends model
 * work for the night; the free jobs still run.
 */

const PROBE_INSTRUCTION = "Reply with the single word ok.";
const PROBE_TIMEOUT_MS = 3 * 60 * 1000;

export const PROBE_CONFIGURATION: Configuration = {
  name: "night-probe",
  description: "The night's usage probe: one line on the cheapest model",
  off: [],
  model: "haiku",
  guardUsd: 0.05,
};

/** The reasons beyond the gate's own rules that end model work for the night. */
export const CUT_RULE = "cut";
export const NO_READING_RULE = "no-reading";

const LIMIT_ERROR_PATTERN = /usage limit|rate.?limit|limit reached/i;

/** Whether a run was ended by the subscription's limit: its reading says rejected, or the agent printed a limit error. */
export function isCutByLimit(usage: UsageReading | undefined, outcome: string, answer: string): boolean {
  return usage?.status === "rejected" || (outcome === "agent-failed" && LIMIT_ERROR_PATTERN.test(answer));
}

/** The gate's stop rule for a reading alone: the limit's state, or the five-hour window near its limit. */
function stopRuleOf(context: NightContext, reading: UsageReading): "limit-status" | "near-limit" | undefined {
  const decision = decideGate({ now: context.now(), reading, kind: "benchmark", estimate: 0, weeklyUse: 0, environment: {} });
  return decision.decision === "skip" && (decision.rule === "limit-status" || decision.rule === "near-limit") ? decision.rule : undefined;
}

async function pastRecords(context: NightContext): Promise<JobRecord[]> {
  return (await readAllRecords(context.paths)).map((entry) => entry.record);
}

async function stopModelWork(run: NightRun, rule: string, why: string): Promise<void> {
  if (run.modelWorkStopped !== undefined) return;
  run.modelWorkStopped = rule;
  await run.log(`model work stopped for tonight by ${rule}: ${why}`);
}

function sameWindowChange(before: UsageReading | undefined, after: UsageReading | undefined, window: "fiveHour" | "sevenDay"): number | undefined {
  if (before === undefined || after === undefined || before[window].resetsAt !== after[window].resetsAt) return undefined;
  return after[window].utilization - before[window].utilization;
}

function skipped(run: NightRun, jobId: string, kind: JobRecord["kind"], source: string, rule: string, figures: Record<string, unknown>, detail?: string): JobRecord {
  const at = run.context.now().toISOString();
  return { jobId, kind, source, startedAt: at, endedAt: at, outcome: "skipped", skipRule: rule, skipFigures: figures, ...(detail === undefined ? {} : { detail }) };
}

async function recordSkippedByStop(run: NightRun, jobId: string, kind: JobRecord["kind"], source: string): Promise<void> {
  const rule = run.modelWorkStopped ?? "";
  await run.record(skipped(run, jobId, kind, source, rule, {}, `model work was stopped earlier tonight by ${rule}`));
  await run.log(`${jobId} skipped: model work stopped by ${rule}`);
}

async function runProbe(run: NightRun): Promise<void> {
  const { context } = run;
  if (interruption.requested) return;
  const decision = await gateFor(context, undefined, "probe", estimateFor(await pastRecords(context), { kind: "probe" }));
  if (decision.decision === "skip") {
    await run.record(skipped(run, "probe", "probe", "probe", decision.rule, decision.figures));
    await stopModelWork(run, decision.rule, "the probe was refused by the gate");
    return;
  }

  const workDir = join(context.workRoot, run.date, "probe");
  const settingsPath = join(context.workRoot, run.date, "probe.settings.json");
  await mkdir(workDir, { recursive: true });
  // Outside the working directory, so the job cannot edit the settings that fence it.
  await writeNightSettings(settingsPath, { workDir, nightDir: run.nightDir });

  const started = context.now();
  await run.log("probe started");
  await run.setCurrent({ jobId: "probe", kind: "probe", cwd: workDir, startedAt: started.toISOString() });
  const agent = await runAgent({
    instruction: PROBE_INSTRUCTION,
    runDir: workDir,
    settingsPath,
    configuration: context.probeAgentCommand === undefined ? PROBE_CONFIGURATION : { ...PROBE_CONFIGURATION, agentCommand: context.probeAgentCommand },
    transcriptRoot: context.transcriptRoot,
    timeoutMs: PROBE_TIMEOUT_MS,
    ...(context.agentEnvironment === undefined ? {} : { environment: context.agentEnvironment }),
    pidFile: run.currentGroupFile,
    now: context.now,
  });
  await run.setCurrent(null);

  const cut = isCutByLimit(agent.usage, agent.outcome, agent.answer);
  const outcome: JobOutcome = cut ? "cut" : probeOutcome(agent);
  await run.record({
    jobId: "probe",
    kind: "probe",
    source: "probe",
    startedAt: started.toISOString(),
    endedAt: context.now().toISOString(),
    outcome,
    ...(agent.failure === undefined ? {} : { detail: agent.failure }),
    ...(agent.usage === undefined ? {} : { usageAfter: agent.usage }),
    tokens: sumTokens(agent.tokens),
    ...(agent.reportedCost === undefined ? {} : { notionalCostUsd: agent.reportedCost }),
  });
  await run.log(`probe ${outcome}`);

  if (agent.usage !== undefined) run.reading = agent.usage;
  await afterModelJob(run, cut, agent.usage, "the probe");
}

function probeOutcome(agent: AgentRun): JobOutcome {
  if (agent.outcome === "completed") return "completed";
  return agent.outcome === "timed-out" ? "timed-out" : agent.outcome === "interrupted" ? "interrupted" : "failed";
}

/** After a model job: a cut, a reading that is not allowed or near the limit, or no reading at all ends model work. */
async function afterModelJob(run: NightRun, cut: boolean, reading: UsageReading | undefined, what: string): Promise<void> {
  if (cut) return stopModelWork(run, CUT_RULE, `${what} was cut by the limit`);
  if (reading === undefined) {
    if (run.reading === undefined) await stopModelWork(run, NO_READING_RULE, `${what} gave no usage reading, so the budget cannot be checked`);
    return;
  }
  const rule = stopRuleOf(run.context, reading);
  if (rule !== undefined) await stopModelWork(run, rule, `after ${what} the status is ${reading.status}, utilization ${reading.fiveHour.utilization}${reading.isUsingOverage ? ", using overage" : ""}`);
}

export interface EntryDescription {
  detail: string;
  /** The first run's estimate. */
  estimate?: number | "unknown";
  /** Set when the plan cannot run tonight: the rule that would skip or end it, and why. */
  refusal?: { rule: "stale-plan" | "plan-unusable"; why: string };
}

/** What a queued plan would do tonight, for the plan and the dry run. */
export async function describeEntry(context: NightContext, entry: QueueEntry): Promise<EntryDescription> {
  try {
    const plan = await loadPlan(entry.planId, { benchmarksDir: context.benchmarksDir, harnessDir: context.harnessDir, now: context.now });
    const history = await pastRecords(context);
    const first = plan.runs[0];
    const estimate = first === undefined ? undefined : estimateFor(history, { kind: "benchmark", task: first.task, configuration: first.configuration });
    return { detail: `benchmark plan ${entry.planId}, ${plan.runs.length} runs`, estimate: estimate ?? "unknown" };
  } catch (error) {
    const why = (error as Error).message;
    return { detail: `benchmark plan ${entry.planId}`, refusal: { rule: /stale/.test(why) ? "stale-plan" : "plan-unusable", why } };
  }
}

async function runBenchmarkJob(run: NightRun, entry: QueueEntry): Promise<void> {
  const { context } = run;
  const jobId = `benchmark-${entry.id}`;
  if (run.modelWorkStopped !== undefined) return recordSkippedByStop(run, jobId, "benchmark", entry.id);

  let plan: Awaited<ReturnType<typeof loadPlan>>;
  try {
    plan = await loadPlan(entry.planId, { benchmarksDir: context.benchmarksDir, harnessDir: context.harnessDir, now: context.now });
  } catch (error) {
    const why = (error as Error).message;
    const at = context.now().toISOString();
    const outcome: JobOutcome = /stale/.test(why) ? "stale" : "failed";
    await run.record({ jobId, kind: "benchmark", source: entry.id, startedAt: at, endedAt: at, outcome, detail: why });
    await run.log(`${jobId} ${outcome}: ${why}`);
    return;
  }

  // Checked before the harness is built for the round, so a job the gate would refuse costs nothing.
  const first = plan.runs[0];
  if (first !== undefined) {
    const decision = await gateFor(
      context,
      run.reading,
      "benchmark",
      estimateFor(await pastRecords(context), { kind: "benchmark", task: first.task, configuration: first.configuration }),
    );
    if (decision.decision === "skip") return endBySkip(run, jobId, entry, decision, [], 0, plan.runs.length);
  }

  const usageBefore = run.reading;
  const figures: RunFigures[] = [];
  const absorbed = new Set<string>();
  let readingBeforeRun = run.reading;
  let lastChange: number | undefined;
  let cutRun: string | undefined;
  let gateStop: Extract<GateDecision, { decision: "skip" }> | undefined;

  const absorb = (record: RunRecord): void => {
    if (absorbed.has(record.runId)) return;
    absorbed.add(record.runId);
    const fiveHourChange = sameWindowChange(readingBeforeRun, record.usage, "fiveHour");
    const sevenDayChange = sameWindowChange(readingBeforeRun, record.usage, "sevenDay");
    figures.push({
      runId: record.runId,
      task: record.task,
      configuration: record.configuration,
      outcome: record.outcome,
      tokens: sumTokens(record.tokens),
      ...(record.reportedCost === undefined ? {} : { notionalCostUsd: record.reportedCost.usd }),
      ...(fiveHourChange === undefined ? {} : { fiveHourChange }),
      ...(sevenDayChange === undefined ? {} : { sevenDayChange }),
    });
    if (fiveHourChange !== undefined && fiveHourChange >= 0) lastChange = fiveHourChange;
    if (record.usage !== undefined) {
      readingBeforeRun = record.usage;
      run.reading = record.usage;
    }
    if (isCutByLimit(record.usage, record.outcome, record.answer)) cutRun = record.runId;
  };

  const started = context.now();
  await run.log(`${jobId} started: ${plan.runs.length} runs`);
  await run.setCurrent({ jobId, kind: "benchmark", cwd: context.runsRoot, startedAt: started.toISOString() });
  let result: RoundResult | undefined;
  let failure: string | undefined;
  try {
    result = await runRound(
      entry.planId,
      {
        benchmarksDir: context.benchmarksDir,
        harnessDir: context.harnessDir,
        codebasesDir: context.codebasesDir,
        runsRoot: context.runsRoot,
        transcriptRoot: context.transcriptRoot,
        ...(context.agentEnvironment === undefined ? {} : { agentEnvironment: context.agentEnvironment }),
        now: context.now,
        ...(context.progress === undefined ? {} : { progress: (line: string) => context.progress?.(`${jobId}: ${line}`) }),
      },
      {
        beforeEachRun: async ({ run: planned, previous }) => {
          if (previous !== undefined) absorb(previous);
          if (cutRun !== undefined) return { action: "stop", reason: CUT_RULE };
          const estimate =
            estimateFor(await pastRecords(context), { kind: "benchmark", task: planned.task, configuration: planned.configuration }) ?? lastChange;
          const decision = await gateFor(context, run.reading, "benchmark", estimate);
          if (decision.decision === "skip") {
            gateStop = decision;
            return { action: "stop", reason: decision.rule };
          }
          return undefined;
        },
      },
    );
  } catch (error) {
    failure = (error as Error).message;
  }
  await run.setCurrent(null);

  const written = (await readRecords(context.benchmarksDir))
    .filter((record) => record.planId === plan.planId)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const record of written) absorb(record);

  const interrupted = interruption.requested || written.some((record) => record.outcome === "interrupted");
  const cut = cutRun !== undefined;
  const outcome: JobOutcome = interrupted ? "interrupted" : cut ? "cut" : failure !== undefined ? "failed" : gateStop !== undefined || result?.stopped !== undefined ? "skipped" : "completed";

  const base: JobRecord = {
    jobId,
    kind: "benchmark",
    source: entry.id,
    startedAt: started.toISOString(),
    endedAt: context.now().toISOString(),
    outcome,
    ...(usageBefore === undefined ? {} : { usageBefore }),
    ...(run.reading === undefined ? {} : { usageAfter: run.reading }),
    tokens: figures.reduce((total, entry) => total + entry.tokens, 0),
    notionalCostUsd: figures.reduce((total, entry) => total + (entry.notionalCostUsd ?? 0), 0),
    roundId: plan.planId,
    runIds: figures.map((entry) => entry.runId),
    runs: figures,
  };
  const stop = gateStop;
  await run.record({
    ...base,
    ...(outcome === "skipped" && stop !== undefined ? { skipRule: stop.rule, skipFigures: stop.figures } : {}),
    ...(failure !== undefined ? { detail: failure } : cut ? { detail: `run ${cutRun} was cut by the limit` } : stop !== undefined ? { detail: `stopped before ${result?.stopped?.notStarted[0] ?? "the next run"}: ${figures.length} of ${plan.runs.length} runs done` } : {}),
  });
  await run.log(`${jobId} ${outcome}: ${figures.length} of ${plan.runs.length} runs`);

  if (stop !== undefined && (stop.rule === "limit-status" || stop.rule === "near-limit")) await stopModelWork(run, stop.rule, "the gate refused a run");
  await afterModelJob(run, cut, run.reading, jobId);
}

async function endBySkip(
  run: NightRun,
  jobId: string,
  entry: QueueEntry,
  decision: Extract<GateDecision, { decision: "skip" }>,
  runIds: string[],
  done: number,
  total: number,
): Promise<void> {
  await run.record({ ...skipped(run, jobId, "benchmark", entry.id, decision.rule, decision.figures, `${done} of ${total} runs done`), runIds });
  await run.log(`${jobId} skipped by ${decision.rule}`);
  if (decision.rule === "limit-status" || decision.rule === "near-limit") await stopModelWork(run, decision.rule, "the gate refused the job");
}

/**
 * One workspace's compaction: the model drafts a plan inside its fence and the code applies it. Whatever
 * the model did, only a finished run with a plan that passes every check changes anything.
 */
async function runCompactionJob(run: NightRun, due: DueCompaction): Promise<void> {
  const { context } = run;
  const compaction = context.compaction;
  if (compaction === undefined) return;
  const name = due.workspace.name;
  const jobId = compactionJobId(name);
  if (due.refusal !== undefined) {
    await run.record(skipped(run, jobId, "compaction", name, due.refusal.rule, {}, due.refusal.why));
    await run.log(`${jobId} skipped by ${due.refusal.rule}`);
    return;
  }
  if (run.modelWorkStopped !== undefined) return recordSkippedByStop(run, jobId, "compaction", name);

  const decision = await gateFor(context, run.reading, "compaction", estimateFor(await pastRecords(context), { kind: "compaction" }));
  if (decision.decision === "skip") {
    await run.record(skipped(run, jobId, "compaction", name, decision.rule, decision.figures));
    await run.log(`${jobId} skipped by ${decision.rule}`);
    if (decision.rule === "limit-status" || decision.rule === "near-limit") await stopModelWork(run, decision.rule, "the gate refused the job");
    return;
  }

  const workDir = join(context.workRoot, run.date, jobId);
  const settingsPath = join(context.workRoot, run.date, `${jobId}.settings.json`);
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, COMPACTION_SCAN_FILE), `${JSON.stringify(due.scan, null, 2)}\n`);
  // Outside the working directory, so the job cannot edit the settings that fence it.
  const settings = buildCompactionSettings({ workDir, memoryDir: join(due.workspace.personalDir, "memory"), cliPath: compaction.cliPath });
  await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);

  let instruction: string;
  try {
    instruction = compactionInstruction(compaction, due, workDir);
  } catch (error) {
    const at = context.now().toISOString();
    await run.record({ jobId, kind: "compaction", source: name, startedAt: at, endedAt: at, outcome: "failed", detail: `could not build the job's prompt: ${(error as Error).message}` });
    await run.log(`${jobId} failed before starting`);
    return;
  }

  const started = context.now();
  const usageBefore = run.reading;
  await run.log(`${jobId} started: ${due.scan.dueReasons.join("; ")}`);
  await run.setCurrent({ jobId, kind: "compaction", cwd: workDir, startedAt: started.toISOString() });
  const agent = await runAgent({
    instruction,
    runDir: workDir,
    settingsPath,
    configuration: compaction.agentCommand === undefined ? COMPACTION_CONFIGURATION : { ...COMPACTION_CONFIGURATION, agentCommand: compaction.agentCommand },
    transcriptRoot: context.transcriptRoot,
    timeoutMs: COMPACTION_TIMEOUT_MS,
    ...(context.agentEnvironment === undefined ? {} : { environment: context.agentEnvironment }),
    pidFile: run.currentGroupFile,
    now: context.now,
  });
  await run.setCurrent(null);
  if (agent.usage !== undefined) run.reading = agent.usage;

  const cut = isCutByLimit(agent.usage, agent.outcome, agent.answer);
  let outcome: JobOutcome = cut ? "cut" : probeOutcome(agent);
  let detail = agent.failure;
  let figures: JobRecord["compaction"];
  if (outcome === "completed") {
    try {
      const text = await readFile(join(workDir, COMPACTION_PLAN_FILE), "utf-8");
      const plan = compactPlanSchema.parse(JSON.parse(text));
      const result = await applyPlan(plan, compaction.instance, due.workspace, { now: context.now() });
      figures = {
        workspace: name,
        applied: result.applied,
        absorbed: result.absorbed,
        written: result.written,
        coreChanged: result.coreChanged,
        flags: result.flags,
        majors: result.majors.length,
        ...(result.report === undefined ? {} : { report: result.report }),
      };
    } catch (error) {
      outcome = "failed";
      detail = `the plan was not applied, and memory is unchanged: ${(error as Error).message}`;
    }
  }

  await run.record({
    jobId,
    kind: "compaction",
    source: name,
    startedAt: started.toISOString(),
    endedAt: context.now().toISOString(),
    outcome,
    ...(detail === undefined ? {} : { detail }),
    ...(usageBefore === undefined ? {} : { usageBefore }),
    ...(run.reading === undefined ? {} : { usageAfter: run.reading }),
    tokens: sumTokens(agent.tokens),
    ...(agent.reportedCost === undefined ? {} : { notionalCostUsd: agent.reportedCost }),
    ...(figures === undefined ? {} : { compaction: figures }),
  });
  await run.log(`${jobId} ${outcome}`);
  await afterModelJob(run, cut, agent.usage, jobId);
}

/** The probe, then each queued plan, then each due compaction, until the gate or the limit ends the night's model work. */
export async function runModelJobs(run: NightRun): Promise<void> {
  const pending = await pendingEntries(run.context.paths);
  const compactions = await dueCompactions(run.context.compaction, run.context.paths, run.context.now());
  if (pending.length === 0 && compactions.length === 0) return;

  // A plan that cannot run tonight (stale, gone) needs no usage reading; each is recorded below.
  const descriptions = await Promise.all(pending.map((entry) => describeEntry(run.context, entry)));
  if (descriptions.some((description) => description.refusal === undefined) || compactions.some((due) => due.refusal === undefined)) await runProbe(run);
  for (const entry of pending) {
    if (interruption.requested) return;
    await runBenchmarkJob(run, entry);
  }
  for (const due of compactions) {
    if (interruption.requested) return;
    await runCompactionJob(run, due);
  }
}
