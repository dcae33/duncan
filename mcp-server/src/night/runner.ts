import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inferHeavyJob } from "../heavy/infer.js";
import { NIGHT_ENDS_VARIABLE } from "../tests-for/run.js";
import { apiKeyVariablesSet } from "../secrets/key-variables.js";
import { installInterruptHandlers, interruption } from "../utils/process-group.js";
import { runProcess } from "../utils/run-program.js";
import { placesOf } from "../workspaces/benchmark-places.js";
import type { BenchmarkRunContext } from "../benchmark/runner.js";
import type { UsageReading } from "../utils/claude-output.js";
import type { ServiceRefusal } from "../models/session.js";
import { atClock, clockMinutes, localDateOf, minutesOfDay } from "./clock.js";
import { estimateFor, type GateDecision } from "./gate.js";
import { MONEY_FILE, gateFor, nightMoney, isOnSubscription, signInOf } from "./gating.js";
import { compactionJobId, dueCompactions, dueFolds, foldJobId, foldSource, type CompactionContext, type DueFold } from "./compaction.js";
import { foldUses } from "../memory/fold.js";
import { describeEntry, runModelJobs } from "./model-jobs.js";
import { CURRENT_GROUP_FILE, NightError, RUNNER_PID_FILE, assertWorkRootIsolated, type NightPaths } from "./paths.js";
import { pendingEntries, readQueue, tonightDate } from "./queue.js";
import { STDERR_MARKER } from "./findings.js";
import {
  OUTPUT_FILE_CHARS,
  OUTPUT_TAIL_CHARS,
  readAllRecords,
  writeJobRecord,
  type JobOutcome,
  type JobRecord,
  type NightPlan,
  type PlannedJob,
} from "./records.js";
import { parseSkip, parseStanding, WEEKDAYS, type StandingJob } from "./schema.js";
import { compareSnapshots, saidOfSnapshots, takeSnapshot, type RepositoryChange, type Snapshot } from "./snapshot.js";
import { writeNightReport } from "./report.js";
import { appendPlain, replacePlain, writePlain } from "../utils/plain-write.js";

/**
 * The night runner: plain code with no model of its own. It plans the night, takes a snapshot, runs the
 * jobs one after another (a model job only after the budget gate says start), takes a second snapshot and
 * writes the morning report. Every job leaves one record that is never edited.
 */

export const WINDOW_OPENS_MINUTES = clockMinutes(0, 50);
export const WINDOW_CLOSES_MINUTES = clockMinutes(7, 30);

/** A free job's timeout is cut so it ends by this time. */
export const FREE_JOB_DEADLINE = { hours: 7, minutes: 55 };

export interface NightContext
  extends Pick<BenchmarkRunContext, "benchmarksDir" | "harnessDir" | "engineVersion" | "codebasesDir" | "runsRoot" | "transcriptRoot" | "install"> {
  /** The config root: standing jobs' directories are relative to it, and it is the first repository snapshotted. */
  rootDir: string;
  /** The engine folder, whose built command wraps a heavy free job; the root when absent. */
  engineDir?: string;
  paths: NightPaths;
  /** Where job working directories are built, outside every repository. */
  workRoot: string;
  now: () => Date;
  /** The environment the night starts from: rule (d) reads it, and every job inherits it. */
  environment: NodeJS.ProcessEnv;
  /** Replaces the claude command for the probe: tests give a stub agent. */
  probeAgentCommand?: string[];
  /** Added to the environment of model jobs only. */
  agentEnvironment?: NodeJS.ProcessEnv;
  /** Replaces every free job's timeout: tests use it to end a job in milliseconds, not minutes. */
  freeJobTimeoutMs?: number;
  /** Told each log line, so a long night is not silent. */
  progress?: (line: string) => void;
  /** Memory compaction for the workspaces that are due; without it the night compacts nothing. */
  compaction?: CompactionContext;
}

export interface NightRunInput {
  dryRun?: unknown;
}

/** What the night in progress holds: shared by the free jobs here and the model jobs. */
export interface NightRun {
  context: NightContext;
  date: string;
  nightDir: string;
  /** The latest reading taken this night. */
  reading?: UsageReading;
  /** Set when model work must not start again tonight, and why. */
  modelWorkStopped?: string;
  /** The first session of tonight that the service refused over money, or by refusing its credential. */
  serviceRefusal?: { kind: ServiceRefusal; at: string };
  records: JobRecord[];
  log: (message: string) => Promise<void>;
  /** Write a job's record and keep it for the night's account. */
  record: (record: JobRecord) => Promise<void>;
  /** Tell night-status what is running. */
  setCurrent: (job: { jobId: string; kind: string; cwd: string; startedAt: string } | null) => Promise<void>;
  /** The file the job's process group id is written to while it runs. */
  currentGroupFile: string;
}

export interface NightResult {
  date: string;
  dryRun: boolean;
  skipped?: { reason?: string };
  plan: NightPlan;
  records: JobRecord[];
  changes: RepositoryChange[];
  reportPath?: string;
}


/** The runner's process group id: field 5 of its /proc stat line, null where /proc is not there. */
async function ownGroup(): Promise<number | null> {
  const text = await readFile("/proc/self/stat", "utf-8").catch(() => "");
  const group = Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[2]);
  return Number.isInteger(group) && group > 0 ? group : null;
}

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function refuseWhenLive(paths: NightPaths, date: string): Promise<void> {
  const text = await readFile(join(paths.nightDir(date), RUNNER_PID_FILE), "utf-8").catch(() => null);
  if (text === null) return;
  let pid: unknown;
  try {
    pid = (JSON.parse(text) as { pid?: unknown }).pid;
  } catch {
    return;
  }
  if (typeof pid === "number" && pid !== process.pid && isProcessAlive(pid)) {
    throw new NightError(`A night is already running for ${date} (pid ${pid}).`);
  }
}

const tail = (text: string): string => text.slice(-OUTPUT_TAIL_CHARS);

function skipRecord(jobId: string, kind: JobRecord["kind"], source: string, at: Date, decision: Extract<GateDecision, { decision: "skip" }>): JobRecord {
  return {
    jobId,
    kind,
    source,
    startedAt: at.toISOString(),
    endedAt: at.toISOString(),
    outcome: "skipped",
    skipRule: decision.rule,
    skipFigures: decision.figures,
  };
}

/** A free job's timeout, cut so that it ends by the deadline. */
export function freeJobTimeoutMs(job: StandingJob, now: Date): number {
  const untilDeadline = atClock(now, FREE_JOB_DEADLINE.hours, FREE_JOB_DEADLINE.minutes).getTime() - now.getTime();
  return Math.max(1000, Math.min(job.timeoutMinutes * 60_000, untilDeadline));
}

/**
 * The command a free job runs: a heavy one (a test suite, a build, a type-check, lint) goes through the
 * harness's own heavy-run, so the night sizes itself around any session left running and its record
 * keeps the job's exit code and heavy-run's summary at the end of the output. Anything else, a job that
 * already calls heavy-run included, runs as written.
 */
export function freeJobCommand(job: StandingJob, rootDir: string, engineDir: string = rootDir): string[] {
  const cwd = join(rootDir, job.cwd);
  if (inferHeavyJob(job.command, cwd) === null) return job.command;
  return ["node", join(engineDir, "mcp-server", "dist", "cli.js"), "heavy-run", JSON.stringify({ command: job.command, cwd })];
}

/** Keep a free job's whole output beside its record, written once like the record; its file name, or undefined when it could not be written. */
async function keepOutput(run: NightRun, jobId: string, output: string): Promise<string | undefined> {
  const name = `${jobId}.out`;
  const directory = run.context.paths.jobsDir(run.date);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), output.slice(-OUTPUT_FILE_CHARS), { flag: "wx" });
    return name;
  } catch {
    return undefined;
  }
}

async function runFreeJob(run: NightRun, job: StandingJob): Promise<void> {
  const { context } = run;
  const jobId = `free-${job.id}`;
  const decision = await gateFor(context, run.reading, "free", undefined);
  if (decision.decision === "skip") {
    await run.record(skipRecord(jobId, "free", job.id, context.now(), decision));
    await run.log(`${jobId} skipped by ${decision.rule}`);
    return;
  }

  const cwd = join(context.rootDir, job.cwd);
  const command = freeJobCommand(job, context.rootDir, context.engineDir);
  const started = context.now();
  await run.log(`${jobId} started: ${command.join(" ")}`);
  await run.setCurrent({ jobId, kind: "free", cwd, startedAt: started.toISOString() });
  const timeout = context.freeJobTimeoutMs ?? freeJobTimeoutMs(job, started);
  const environment = { ...context.environment, [NIGHT_ENDS_VARIABLE]: new Date(started.getTime() + timeout).toISOString() };
  const execution = await runProcess(command, cwd, timeout, environment, run.currentGroupFile);
  await run.setCurrent(null);

  const output = execution.stderr === "" ? execution.stdout : `${execution.stdout}${STDERR_MARKER}${execution.stderr}`;
  const outputFile = output.length > OUTPUT_TAIL_CHARS ? await keepOutput(run, jobId, output) : undefined;
  const outcome: JobOutcome = execution.timedOut
    ? "timed-out"
    : execution.interrupted
      ? "interrupted"
      : execution.spawnError !== undefined || execution.exitCode !== 0
        ? "failed"
        : "completed";
  await run.record({
    jobId,
    kind: "free",
    source: job.id,
    startedAt: started.toISOString(),
    endedAt: context.now().toISOString(),
    outcome,
    ...(execution.spawnError === undefined ? {} : { detail: `could not start ${command[0]}: ${execution.spawnError}` }),
    exitCode: execution.exitCode,
    outputTail: tail(output),
    ...(outputFile === undefined ? {} : { outputFile }),
  });
  await run.log(`${jobId} ${outcome}`);
}

/** Counting waiting uses is plain code, so it runs here and not as a process; a failure is a failed record and nothing more. */
async function runFoldJob(run: NightRun, fold: DueFold): Promise<void> {
  const { context } = run;
  const jobId = foldJobId(fold.workspace.name);
  const decision = await gateFor(context, run.reading, "free", undefined);
  if (decision.decision === "skip") {
    await run.record(skipRecord(jobId, "free", foldSource(fold.workspace.name), context.now(), decision));
    await run.log(`${jobId} skipped by ${decision.rule}`);
    return;
  }

  const started = context.now();
  await run.log(`${jobId} started`);
  let outcome: JobOutcome = "completed";
  let output: string;
  let detail: string | undefined;
  try {
    output = JSON.stringify(await foldUses((context.compaction as CompactionContext).instance, fold.workspace, started));
  } catch (error) {
    outcome = "failed";
    detail = (error as Error).message;
    output = detail;
  }
  await run.record({
    jobId,
    kind: "free",
    source: foldSource(fold.workspace.name),
    startedAt: started.toISOString(),
    endedAt: context.now().toISOString(),
    outcome,
    ...(detail === undefined ? {} : { detail }),
    exitCode: outcome === "completed" ? 0 : 1,
    outputTail: tail(output),
  });
  await run.log(`${jobId} ${outcome}`);
}

async function readStanding(paths: NightPaths): Promise<{ jobs: StandingJob[]; problems: string[] }> {
  const text = await readFile(paths.standingFile, "utf-8").catch(() => null);
  if (text === null) return { jobs: [], problems: [] };
  const parsed = parseStanding(text);
  return parsed.item === undefined ? { jobs: [], problems: parsed.problems } : { jobs: parsed.item.jobs, problems: [] };
}

/** The weekday filter: a job with no days runs every night. */
const runsOn = (job: StandingJob, date: string): boolean =>
  job.days === undefined || job.days.includes(WEEKDAYS[new Date(`${date}T12:00:00`).getDay()]);

const probeJobId = "probe";
const benchmarkJobId = (entryId: string): string => `benchmark-${entryId}`;

async function planJobs(context: NightContext, date: string): Promise<{ plan: NightPlan; standing: StandingJob[]; folds: DueFold[] }> {
  const pending = await pendingEntries(context.paths);
  const queue = await readQueue(context.paths);
  const standing = await readStanding(context.paths);
  const records = (await readAllRecords(context.paths)).map((entry) => entry.record);

  const probeEstimate = estimateFor(records, { kind: "probe" });
  const described = await Promise.all(pending.map(async (entry) => ({ entry, description: await describeEntry(context, entry) })));
  const compactions = await dueCompactions(context.compaction, context.paths, context.now());
  const jobs: PlannedJob[] = [];
  // The probe's one purpose is to read the subscription's usage, so a key and a gateway have none.
  if (isOnSubscription(context) && (described.some(({ description }) => description.refusal === undefined) || compactions.some((due) => due.refusal === undefined))) {
    jobs.push({ jobId: probeJobId, kind: "probe", source: probeJobId, detail: "one line on the cheapest model, for a usage reading", estimate: probeEstimate ?? "unknown" });
  }
  for (const { entry, description } of described) {
    jobs.push({
      jobId: benchmarkJobId(entry.id),
      kind: "benchmark",
      source: entry.id,
      detail: description.refusal === undefined ? description.detail : `${description.detail} (${description.refusal.why})`,
      ...(description.estimate === undefined ? {} : { estimate: description.estimate }),
      ...(description.refusal === undefined ? {} : { skipRule: description.refusal.rule }),
    });
  }
  const compactionEstimate = estimateFor(records, { kind: "compaction" });
  for (const due of compactions) {
    jobs.push({
      jobId: compactionJobId(due.workspace.name),
      kind: "compaction",
      source: due.workspace.name,
      detail: due.refusal === undefined ? `memory of ${due.workspace.name}: ${due.scan.dueReasons.join("; ")}` : `memory of ${due.workspace.name} (${due.refusal.why})`,
      estimate: compactionEstimate ?? "unknown",
      ...(due.refusal === undefined ? {} : { skipRule: due.refusal.rule }),
    });
  }
  const folds = dueFolds(context.compaction, compactions, context.now());
  for (const fold of folds) {
    jobs.push({ jobId: foldJobId(fold.workspace.name), kind: "free", source: foldSource(fold.workspace.name), detail: `count ${fold.uses} waiting rule uses into the memory of ${fold.workspace.name}, with no model` });
  }
  const excluded: NightPlan["excluded"] = [];
  const today = standing.jobs.filter((job) => runsOn(job, date));
  for (const job of standing.jobs.filter((entry) => !today.includes(entry))) excluded.push({ source: job.id, reason: `not on ${WEEKDAYS[new Date(`${date}T12:00:00`).getDay()]}` });
  for (const job of today) {
    jobs.push({ jobId: `free-${job.id}`, kind: "free", source: job.id, detail: freeJobCommand(job, context.rootDir, context.engineDir).join(" ") });
  }

  return {
    plan: { date, dryRun: false, plannedAt: context.now().toISOString(), ...signInOf(context), jobs, excluded, problems: [...queue.problems, ...standing.problems] },
    standing: today,
    folds,
  };
}

export function renderPlanText(plan: NightPlan): string {
  const lines = [`# Night plan for ${plan.date}${plan.dryRun ? " (dry run: nothing was started)" : ""}`, ""];
  if (plan.skipped !== undefined) lines.push(`Skipped: a skip file for ${plan.date} plans no jobs.${plan.skipped.reason === undefined ? "" : ` Reason: ${plan.skipped.reason}`}`, "");
  for (const job of plan.jobs) {
    const verdict = job.decision === undefined ? "" : job.decision === "would-run" ? " would-run" : ` would-skip (${job.skipRule})`;
    const estimate = job.estimate === undefined ? "" : ` estimate ${job.estimate === "unknown" ? "unknown (counts as 20 points)" : `${Math.round(job.estimate * 1000) / 10} points`}`;
    lines.push(`- ${job.jobId} [${job.kind}]${verdict}${estimate}${job.detail === undefined ? "" : ` — ${job.detail}`}`);
  }
  if (plan.jobs.length === 0 && plan.skipped === undefined) lines.push("No jobs planned.");
  if (plan.signInRefusal !== undefined) lines.push(`- The model setting is refused, so no model session starts: ${plan.signInRefusal}.`);
  for (const entry of plan.excluded) lines.push(`- ${entry.source} left out: ${entry.reason}`);
  for (const problem of plan.problems) lines.push(`- problem: ${problem}`);
  return `${lines.join("\n")}\n`;
}

/**
 * A dry run: every planned job with the gate's answer as it would stand at the night's first minute, and
 * nothing started. It writes under nights/<date>/dry-run/, apart from a real night's own files.
 */
async function dryRun(context: NightContext, date: string, skipReason: { reason?: string } | null): Promise<NightResult> {
  const { plan: planned } = skipReason === null ? await planJobs(context, date) : { plan: await emptyPlan(context, date, skipReason) };
  const gateTime = (() => {
    const now = context.now();
    const minutes = minutesOfDay(now);
    return minutes >= WINDOW_OPENS_MINUTES && minutes < WINDOW_CLOSES_MINUTES ? now : atClock(new Date(`${date}T12:00:00`), 1, 0);
  })();

  const jobs: PlannedJob[] = [];
  for (const job of planned.jobs) {
    const skipRule = job.skipRule ?? (job.kind !== "free" && planned.signInRefusal !== undefined ? "model-setting" : undefined);
    if (skipRule !== undefined) {
      jobs.push({ ...job, skipRule, decision: "would-skip" });
      continue;
    }
    const decision = await gateFor(context, undefined, job.kind, typeof job.estimate === "number" ? job.estimate : undefined, gateTime);
    jobs.push({
      ...job,
      decision: decision.decision === "start" ? "would-run" : "would-skip",
      ...(decision.decision === "skip" ? { skipRule: decision.rule, skipFigures: decision.figures } : {}),
    });
  }
  const plan: NightPlan = { ...planned, dryRun: true, jobs };
  const directory = join(context.paths.nightDir(date), "dry-run");
  await mkdir(directory, { recursive: true });
  writePlain(join(directory, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
  const reportPath = join(directory, "report.md");
  writePlain(reportPath, renderPlanText(plan));
  return { date, dryRun: true, plan, records: [], changes: [], reportPath, ...(skipReason === null ? {} : { skipped: skipReason }) };
}

async function emptyPlan(context: NightContext, date: string, skipped: { reason?: string }): Promise<NightPlan> {
  return { date, dryRun: false, plannedAt: context.now().toISOString(), ...signInOf(context), skipped, jobs: [], excluded: [], problems: [] };
}

async function readSkip(paths: NightPaths, date: string): Promise<{ reason?: string } | null> {
  const text = await readFile(paths.skipFile(date), "utf-8").catch(() => null);
  if (text === null) return null;
  const parsed = parseSkip(text, `${date}.yaml`);
  return { ...(parsed.item?.reason === undefined ? {} : { reason: parsed.item.reason }) };
}

/** Where a night writes inside a repository by design: its records, and the benchmark's immutable run records. */
export const writtenDirectories = (context: Pick<NightContext, "paths" | "benchmarksDir">): string[] => [context.paths.nightsDir, placesOf(context.benchmarksDir).runsWrite];

/** Run a night: refuse outside its window, then plan, snapshot, run the jobs, snapshot again and report. */
export async function runNight(input: NightRunInput, context: NightContext): Promise<NightResult> {
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") throw new NightError("Invalid dryRun: expected true or false");
  const isDryRun = input.dryRun === true;
  const start = context.now();
  const minutes = minutesOfDay(start);

  if (!isDryRun && (minutes < WINDOW_OPENS_MINUTES || minutes >= WINDOW_CLOSES_MINUTES)) {
    throw new NightError(`Refusing to start at ${start.toTimeString().slice(0, 5)}: a night runs only between 00:50 and 07:30 local time. Use dryRun to plan without starting anything.`);
  }
  // Only the subscription turns a key in the environment into money: the starter takes it from the others.
  const keys = isOnSubscription(context) ? apiKeyVariablesSet(context.environment) : [];
  if (keys.length > 0) {
    throw new NightError(`Refusing to start: ${keys.join(", ")} is set, and an API key would turn the night's usage into money. Unset it.`);
  }

  const inWindow = minutes >= WINDOW_OPENS_MINUTES && minutes < WINDOW_CLOSES_MINUTES;
  const date = isDryRun && !inWindow ? tonightDate(start) : localDateOf(start);
  const skip = await readSkip(context.paths, date);
  if (isDryRun) return dryRun(context, date, skip);

  const nightDir = context.paths.nightDir(date);
  await refuseWhenLive(context.paths, date);
  if ((await readFile(join(nightDir, "plan.json"), "utf-8").catch(() => null)) !== null) {
    throw new NightError(`A night already ran for ${date}; a night is run once and a missed one is never caught up.`);
  }
  assertWorkRootIsolated(context.workRoot);
  await mkdir(context.paths.jobsDir(date), { recursive: true });

  const records: JobRecord[] = [];
  const run: NightRun = {
    context,
    date,
    nightDir,
    records,
    log: async (message) => {
      const line = `[${context.now().toISOString()}] ${message}`;
      appendPlain(join(nightDir, "runner.log"), `${line}\n`);
      context.progress?.(line);
    },
    record: async (record) => {
      await writeJobRecord(context.paths, date, record);
      records.push(record);
    },
    setCurrent: async (job) => {
      const base = { pid: process.pid, group: await ownGroup(), root: context.rootDir, date, startedAt: start.toISOString() };
      const file = join(nightDir, RUNNER_PID_FILE);
      // Swapped in whole: a reader that met it half written would take it for no night running.
      replacePlain(file, `${JSON.stringify(job === null ? base : { ...base, current: job }, null, 2)}\n`);
    },
    currentGroupFile: join(nightDir, CURRENT_GROUP_FILE),
  };

  const uninstall = installInterruptHandlers();
  let reported = false;
  try {
    await run.setCurrent(null);
    await run.log(`night ${date} started`);

    if (skip !== null) {
      const plan = await emptyPlan(context, date, skip);
      writePlain(join(nightDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
      await run.log(`night ${date} skipped by a skip file${skip.reason === undefined ? "" : `: ${skip.reason}`}`);
      const reportPath = await writeNightReport(context.paths, date);
      reported = true;
      return { date, dryRun: false, skipped: skip, plan, records, changes: [], reportPath };
    }

    const { plan, standing, folds } = await planJobs(context, date);
    writePlain(join(nightDir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);

    const before: Snapshot = await takeSnapshot(context.rootDir, writtenDirectories(context), context.now());
    writePlain(join(nightDir, "snapshot-before.json"), `${JSON.stringify(before, null, 2)}\n`);

    await runModelJobs(run);
    for (const fold of folds) {
      if (interruption.requested) break;
      await runFoldJob(run, fold);
    }
    for (const job of standing) {
      if (interruption.requested) break;
      await runFreeJob(run, job);
    }

    const after = await takeSnapshot(context.rootDir, writtenDirectories(context), context.now());
    writePlain(join(nightDir, "snapshot-after.json"), `${JSON.stringify(after, null, 2)}\n`);
    const changes = compareSnapshots(before, after);
    const unread = saidOfSnapshots("notLooked", before, after).map((entry) => entry.repository);
    if (unread.length > 0) await run.log(`snapshot: not looked at: ${unread.join(", ")}`);
    await run.log(changes.length === 0 ? (unread.length > 0 ? "snapshot: no change in what was looked at" : "snapshot: clean") : `snapshot: ${changes.length} repositor${changes.length === 1 ? "y" : "ies"} changed`);

    await run.log(`night ${date} ended`);
    // What is left to spend, so the morning report can say it; the subscription has none.
    const money = await nightMoney(context, context.now()).catch(() => undefined);
    if (money !== undefined) writePlain(join(nightDir, MONEY_FILE), `${JSON.stringify(money, null, 2)}\n`);
    const reportPath = await writeNightReport(context.paths, date);
    reported = true;
    return { date, dryRun: false, plan, records, changes, reportPath };
  } catch (error) {
    await run.log(`night ${date} failed: ${(error as Error).message}`);
    throw error;
  } finally {
    uninstall();
    // A night cut short by an error still leaves its account, from the records it wrote.
    if (!reported) await writeNightReport(context.paths, date).catch(() => undefined);
    await rm(join(nightDir, RUNNER_PID_FILE), { force: true });
    await rm(run.currentGroupFile, { force: true });
  }
}
