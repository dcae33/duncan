import { execFile, spawn } from "node:child_process";
import { totalmem } from "node:os";
import { resolve } from "node:path";
import { z } from "zod";
import { issueLines } from "../utils/errors.js";
import { killGroup } from "../utils/process-group.js";
import { isAbsoluteLine, programStart, type StartingSystem } from "../utils/windows.js";
import { type CapacityReading, type MemoryReader, readCapacity } from "./capacity.js";
import {
  type HeavyJobShape,
  type HeavyTool,
  type PackageReader,
  defaultPackageReader,
  defaultWorkerCount,
  estimatePeakMb,
  inferHeavyJob,
} from "./infer.js";
import {
  HEAVY_KINDS,
  type HeavyJobEntry,
  type HeavyKind,
  type LivenessCheck,
  type NewHeavyJob,
  markJobStarted,
  registerJob,
  sharesPidSpace,
  startHeartbeat,
  removeJob,
  withRegistryLock,
} from "./registry.js";
import { type TestCounts, addCounts, parseTestOutput } from "./results.js";
import type { HeavyJobEstimates } from "./settings.js";

/**
 * The heavy-job runner. A Jest or Vitest run is split into shards sized to the memory left and run
 * one after another; any other heavy job waits until its estimated peak fits and then runs whole.
 * Every job is in the machine-wide registry while it runs, so other runners (another session, the
 * night shift) size themselves around it. Its own output passes through untouched.
 */

/** The exit code when a job could not start: the wait timed out, or the job can never fit. */
export const EXIT_WAIT_FAILED = 75;
const EXIT_INTERRUPTED: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };
const OUTPUT_KEPT_CHARS = 4 * 1024 * 1024;

export interface HeavyRunRequest {
  command: string[];
  cwd: string;
  kind?: HeavyKind;
  timeoutMinutes: number;
  /** The job's environment, in place of the runner's own when a caller gives one. */
  env?: NodeJS.ProcessEnv;
}

export const DEFAULT_WAIT_TIMEOUT_MINUTES = 30;

export const heavyRunInputSchema = z.strictObject({
  command: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1).optional(),
  kind: z.enum(HEAVY_KINDS).optional(),
  timeoutMinutes: z.number().positive().optional(),
  format: z.enum(["text", "json"]).optional(),
});

export type HeavyRunInput = z.infer<typeof heavyRunInputSchema>;

/** Validate the CLI's input into a request and its output format; throws with every problem named. */
export function parseHeavyRunInput(data: unknown, currentDirectory: string): { request: HeavyRunRequest; format: "text" | "json" } {
  const checked = heavyRunInputSchema.safeParse(data);
  if (!checked.success) throw new Error(`Invalid heavy-run input: ${issueLines(checked.error).join("; ")}`);
  const input = checked.data;
  return {
    request: {
      command: input.command,
      cwd: resolve(currentDirectory, input.cwd ?? "."),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      timeoutMinutes: input.timeoutMinutes ?? DEFAULT_WAIT_TIMEOUT_MINUTES,
    },
    format: input.format ?? "text",
  };
}

export interface OutputSink {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface StartedJob {
  /** The job's pid, which is also its process group. */
  pid: number;
  done: Promise<{ exitCode: number; output: string }>;
}

export type JobStarter = (argv: string[], cwd: string, sink: OutputSink, env?: NodeJS.ProcessEnv) => StartedJob;

export interface SignalSource {
  on: (signal: "SIGINT" | "SIGTERM", handler: () => void) => unknown;
  off: (signal: "SIGINT" | "SIGTERM", handler: () => void) => unknown;
}

export interface HeavyRunDeps {
  registryDir: string;
  headroomMb: number;
  estimates: HeavyJobEstimates;
  readMemory?: MemoryReader;
  isAlive?: LivenessCheck;
  /** How often the runner touches its entries; the registry's own interval when absent. */
  heartbeatMs?: number;
  /** The machine's memory in MB, to tell a job that can never fit from one that must wait. */
  totalMemoryMb?: number;
  /** The worker count of a test run left to its defaults. */
  workerCount?: number;
  readPackage?: PackageReader;
  startJob?: JobStarter;
  /** The number of test files a run would cover, or null when it cannot be listed. */
  listTests?: (argv: string[], cwd: string) => Promise<number | null>;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  pollMs?: number;
  waitLineMs?: number;
  signals?: SignalSource;
  /** heavy-run's own lines. */
  print?: (line: string) => void;
  /** Where the job's output goes. */
  sink?: OutputSink;
}

export interface ShardResult {
  /** "i/n" for a shard, null for a job run whole. */
  shard: string | null;
  command: string[];
  workers: number | null;
  estimatedPeakMb: number;
  exitCode: number;
  durationMs: number;
  counts: TestCounts | null;
  failingTests: string[];
}

/** What the heavy-run command did with a run of a package's whole suite. */
export interface RememberedPass {
  /** The package's folder below the codebases folder. */
  package: string;
  written: boolean;
  /** Why the pass was not written. */
  reason?: string;
}

export interface RunSummary {
  command: string[];
  cwd: string;
  kind: HeavyKind;
  tool: HeavyTool | null;
  outcome: "ran" | "timed-out" | "never-fits" | "interrupted";
  shardsPlanned: number;
  shardsRun: number;
  workersPerShard: number | null;
  /** Why this split, or why the job did not run. */
  reason: string;
  capacity: Omit<CapacityReading, "jobs"> & { registeredJobs: number };
  shards: ShardResult[];
  counts: TestCounts | null;
  failingTests: string[];
  waitedMs: number;
  wallMs: number;
  exitCode: number;
  /** Added by the heavy-run command, and only for the whole suite of a package it knows. */
  remembered?: RememberedPass;
}

export interface ShardPlan {
  shards: number;
  workers: number;
  reason: string;
}

export const formatMb = (megabytes: number): string => `${(megabytes / 1024).toFixed(1)} GB`;

function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * Size a test run to the capacity left. Each worker is estimated at the per-worker peak of a default
 * run, so the split keeps every worker's share of the files at most what it is in a default run:
 * when fewer workers fit than the default uses, the files are divided into that many more shards.
 * Null when not even one process in band fits.
 */
export function planShards(input: {
  capacityMb: number;
  estimates: HeavyJobEstimates;
  workerCount: number;
  fileCount: number | null;
  explicitTests: boolean;
}): ShardPlan | null {
  const { capacityMb, estimates, workerCount, fileCount, explicitTests } = input;
  if (capacityMb < estimates.testInBandMb) return null;
  const fitting = Math.max(1, Math.floor(capacityMb / estimates.testWorkerMb));
  const target = Math.max(1, fileCount === null ? workerCount : Math.min(workerCount, fileCount));
  const workers = Math.min(fitting, target);
  const files = fileCount === null ? "an unknown number of test files" : `${fileCount} test file${fileCount === 1 ? "" : "s"}`;
  const room = `${formatMb(capacityMb)} free for heavy jobs fits ${fitting} worker${fitting === 1 ? "" : "s"} at ${formatMb(estimates.testWorkerMb)}`;
  if (explicitTests) {
    return { shards: 1, workers, reason: `${room}; the named tests (${files}) run whole with ${workers}` };
  }
  let shards = Math.ceil(target / workers);
  if (fileCount !== null) shards = Math.min(shards, fileCount);
  return {
    shards,
    workers,
    reason: `${room}; a default run spreads ${files} over ${target} workers, so ${shards} shard${shards === 1 ? "" : "s"} of ${workers}`,
  };
}

const WORKER_FLAGS = new Set(["--runInBand", "-i", "--no-file-parallelism"]);

/** The command's own worker settings, which the runner replaces with its own. */
function withoutWorkerFlags(args: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (WORKER_FLAGS.has(arg) || arg.startsWith("--maxWorkers=") || arg.startsWith("--shard=")) continue;
    if (arg === "--maxWorkers" || arg === "-w" || arg === "--shard") {
      index++;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}

/** Add arguments for the test runner to a command, after the "--" a package script needs. */
export function withRunnerArgs(command: string[], job: HeavyJobShape, added: string[]): string[] {
  const head = command.slice(0, job.argsFrom);
  const tail = command.slice(job.argsFrom);
  if (job.launcher === "npm") {
    const separator = tail.indexOf("--");
    if (separator === -1) return [...head, ...tail, "--", ...added];
    return [...head, ...tail.slice(0, separator + 1), ...withoutWorkerFlags(tail.slice(separator + 1)), ...added];
  }
  return [...head, ...withoutWorkerFlags(tail), ...added];
}

export function shardCommand(command: string[], job: HeavyJobShape, workers: number, shard: { index: number; of: number } | null): string[] {
  const runner = job.shardableRunner;
  const workerArgs =
    workers <= 1 ? [runner === "vitest" ? "--no-file-parallelism" : "--runInBand"] : [`--maxWorkers=${workers}`];
  const shardArgs = shard === null ? [] : [`--shard=${shard.index}/${shard.of}`, "--passWithNoTests"];
  return withRunnerArgs(command, job, [...workerArgs, ...shardArgs]);
}

function keepTail(text: string): string {
  return text.length > OUTPUT_KEPT_CHARS ? text.slice(text.length - OUTPUT_KEPT_CHARS) : text;
}

export const startJob = (argv: string[], cwd: string, sink: OutputSink, env?: NodeJS.ProcessEnv, system: StartingSystem = {}): StartedJob => {
  const { program, args, environment } = programStart(argv, { ...system, ...(env === undefined ? {} : { environment: env }) });
  const child = spawn(program, args, { cwd, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: environment });
  let output = "";
  const take = (write: (chunk: string) => void) => (chunk: Buffer): void => {
    const text = chunk.toString("utf-8");
    write(text);
    output = keepTail(output + text);
  };
  child.stdout?.on("data", take(sink.stdout));
  child.stderr?.on("data", take(sink.stderr));
  const done = new Promise<{ exitCode: number; output: string }>((resolve) => {
    child.on("error", (error) => {
      const message = `heavy-run: could not start ${argv[0]}: ${error.message}\n`;
      sink.stderr(message);
      resolve({ exitCode: 127, output: output + message });
    });
    child.on("close", (code, signal) => {
      resolve({ exitCode: code ?? (signal === null ? 1 : 128 + (signal === "SIGKILL" ? 9 : 15)), output });
    });
  });
  return { pid: child.pid ?? 0, done };
};

/** Count the files Jest would run by asking it to list them; null for Vitest or when listing fails. */
export function listJestTests(job: HeavyJobShape, env?: NodeJS.ProcessEnv, system: StartingSystem = {}): (argv: string[], cwd: string) => Promise<number | null> {
  return (argv, cwd) => {
    if (job.shardableRunner !== "jest") return Promise.resolve(null);
    const { program, args, environment } = programStart(withRunnerArgs(argv, job, ["--listTests"]), { ...system, ...(env === undefined ? {} : { environment: env }) });
    return new Promise((resolve) => {
      execFile(program, args, { cwd, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: environment }, (error, stdout) => {
        if (error !== null) return resolve(null);
        const files = new Set(stdout.split(/\r?\n/).filter(isAbsoluteLine));
        resolve(files.size > 0 ? files.size : null);
      });
    });
  };
}

function describeJob(job: HeavyJobEntry, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(job.startedAt)) / 60_000));
  const shard = job.shard === null ? "" : ` shard ${job.shard}`;
  // A number of another space of process numbers means nothing to the reader.
  const pidText = sharesPidSpace(job) ? `pid ${job.pid} ` : "";
  return `${pidText}${job.kind}${shard} "${job.argv.join(" ")}" in ${job.cwd}, ${minutes} min, ${formatMb(job.estimatedPeakMb)}`;
}

interface Sized {
  estimateMb: number;
  register: NewHeavyJob;
  workers: number;
}

interface Need {
  /** The least the job can start with. */
  estimateMb: number;
  /** A job run whole waits for every other job run whole: one at a time. */
  whole: boolean;
  /** Registered when it fits; a planning wait registers nothing. */
  register: NewHeavyJob | null;
  /** Size the job to the capacity at the moment it is checked, for a shard whose workers can shrink. */
  resize?: (capacityMb: number) => Sized;
}

type Acquired =
  | { ok: true; entry: HeavyJobEntry | null; reading: CapacityReading; workers: number | null }
  | { ok: false; outcome: "timed-out" | "never-fits" | "interrupted"; message: string; reading: CapacityReading };

class Runner {
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly print: (line: string) => void;
  private readonly sink: OutputSink;
  private readonly startedAt: number;
  waitedMs = 0;
  interruptedBy: "SIGINT" | "SIGTERM" | null = null;
  currentPid: number | null = null;
  readonly entries = new Set<string>();
  /** The entries this runner holds as they stand now, which it touches while it holds them. */
  readonly held = new Map<string, HeavyJobEntry>();

  constructor(
    private readonly request: HeavyRunRequest,
    private readonly deps: HeavyRunDeps,
  ) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.print = deps.print ?? ((line) => process.stdout.write(`${line}\n`));
    this.sink = deps.sink ?? {
      stdout: (chunk) => process.stdout.write(chunk),
      stderr: (chunk) => process.stderr.write(chunk),
    };
    this.startedAt = this.now();
  }

  get elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  log(line: string): void {
    this.print(`heavy-run: ${line}`);
  }

  readCapacity(): CapacityReading {
    return readCapacity({
      registryDir: this.deps.registryDir,
      headroomMb: this.deps.headroomMb,
      readMemory: this.deps.readMemory,
      isAlive: this.deps.isAlive,
    });
  }

  private waitingLine(need: Need, reading: CapacityReading, blockers: HeavyJobEntry[], waitedMs: number): string {
    const now = this.now();
    const waited = `${Math.round(waitedMs / 60_000)} min`;
    if (blockers.length > 0 && need.estimateMb <= reading.capacityMb) {
      return `waiting (${waited}) for ${blockers.map((job) => describeJob(job, now)).join("; ")} to finish: one job run whole at a time`;
    }
    const held = reading.jobs.length === 0 ? "" : `: ${reading.jobs.map((job) => describeJob(job, now)).join("; ")}`;
    return (
      `waiting (${waited}) for ${formatMb(need.estimateMb)}; ${formatMb(reading.capacityMb)} free for heavy jobs ` +
      `(${formatMb(reading.availableMb)} available - ${formatMb(reading.headroomMb)} headroom - ` +
      `${formatMb(reading.reservedMb)} held by ${reading.jobs.length} job${reading.jobs.length === 1 ? "" : "s"})${held}`
    );
  }

  async acquire(need: Need): Promise<Acquired> {
    const totalMb = this.deps.totalMemoryMb ?? Math.floor(totalmem() / (1024 * 1024));
    const ceilingMb = totalMb - this.deps.headroomMb;
    const waitStart = this.now();
    const deadline = waitStart + this.request.timeoutMinutes * 60_000;
    let lastLine: number | null = null;
    for (;;) {
      let blockers: HeavyJobEntry[] = [];
      const decision = withRegistryLock(this.deps.registryDir, () => {
        const reading = this.readCapacity();
        blockers = need.whole ? reading.jobs.filter((job) => job.shard === null) : [];
        const sized = need.resize?.(reading.capacityMb) ?? null;
        const fits = (sized?.estimateMb ?? need.estimateMb) <= reading.capacityMb && blockers.length === 0;
        const register = sized?.register ?? need.register;
        const entry = fits && register !== null ? registerJob(this.deps.registryDir, register) : null;
        if (entry !== null) {
          this.entries.add(entry.id);
          this.held.set(entry.id, entry);
        }
        return { fits, entry, reading, workers: sized?.workers ?? null };
      });
      const { reading } = decision;
      const waitedMs = this.now() - waitStart;
      if (decision.fits) {
        this.waitedMs += waitedMs;
        return { ok: true, entry: decision.entry, reading, workers: decision.workers };
      }
      const fail = (outcome: "timed-out" | "never-fits" | "interrupted", message: string): Acquired => {
        this.waitedMs += waitedMs;
        return { ok: false, outcome, message, reading };
      };
      if (this.interruptedBy !== null) return fail("interrupted", `interrupted by ${this.interruptedBy} while waiting`);
      if (need.estimateMb > ceilingMb) {
        return fail(
          "never-fits",
          `needs ${formatMb(need.estimateMb)} and this machine can give a heavy job at most ${formatMb(Math.max(0, ceilingMb))} ` +
            `(${formatMb(totalMb)} memory - ${formatMb(this.deps.headroomMb)} headroom); run its parts separately through heavy-run`,
        );
      }
      if (this.now() >= deadline) {
        return fail(
          "timed-out",
          `gave up after ${this.request.timeoutMinutes} min: ${this.waitingLine(need, reading, blockers, waitedMs).replace(/^waiting \([^)]*\) /, "still waiting ")}`,
        );
      }
      if (lastLine === null || this.now() - lastLine >= (this.deps.waitLineMs ?? 60_000)) {
        this.log(this.waitingLine(need, reading, blockers, waitedMs));
        lastLine = this.now();
      }
      await this.sleep(this.deps.pollMs ?? 5_000);
    }
  }

  async runOne(argv: string[], entry: HeavyJobEntry | null): Promise<{ exitCode: number; output: string; durationMs: number }> {
    const started = this.now();
    const job = (this.deps.startJob ?? startJob)(argv, this.request.cwd, this.sink, this.request.env);
    this.currentPid = job.pid;
    if (entry !== null && job.pid > 0) this.held.set(entry.id, markJobStarted(this.deps.registryDir, entry, job.pid, job.pid));
    try {
      const result = await job.done;
      return { ...result, durationMs: this.now() - started };
    } finally {
      this.currentPid = null;
      if (entry !== null) this.release(entry.id);
    }
  }

  release(id: string): void {
    removeJob(this.deps.registryDir, id);
    this.entries.delete(id);
    this.held.delete(id);
  }

  interrupt(signal: "SIGINT" | "SIGTERM"): void {
    this.interruptedBy = signal;
    if (this.currentPid !== null) void killGroup(this.currentPid);
  }
}

function capacityFigures(reading: CapacityReading): RunSummary["capacity"] {
  const { jobs, ...figures } = reading;
  return { ...figures, registeredJobs: jobs.length };
}

export async function runHeavy(request: HeavyRunRequest, deps: HeavyRunDeps): Promise<RunSummary> {
  const runner = new Runner(request, deps);
  const signals = deps.signals ?? process;
  const onInt = (): void => runner.interrupt("SIGINT");
  const onTerm = (): void => runner.interrupt("SIGTERM");
  signals.on("SIGINT", onInt);
  signals.on("SIGTERM", onTerm);
  const stopHeartbeat = startHeartbeat(deps.registryDir, () => [...runner.held.values()], deps.heartbeatMs);
  try {
    return await run(request, deps, runner);
  } finally {
    stopHeartbeat();
    signals.off("SIGINT", onInt);
    signals.off("SIGTERM", onTerm);
    for (const id of [...runner.entries]) runner.release(id);
  }
}

async function run(request: HeavyRunRequest, deps: HeavyRunDeps, runner: Runner): Promise<RunSummary> {
  const shape = inferHeavyJob(request.command, request.cwd, deps.readPackage ?? defaultPackageReader);
  const kind: HeavyKind = request.kind ?? shape?.kind ?? "other";
  const tool = shape?.tool ?? null;
  const workerCount = deps.workerCount ?? defaultWorkerCount();
  const shardable = shape !== null && shape.shardableRunner !== null;

  const base = (reading: CapacityReading) => ({
    command: request.command,
    cwd: request.cwd,
    kind,
    tool,
    capacity: capacityFigures(reading),
    waitedMs: runner.waitedMs,
    wallMs: runner.elapsedMs,
  });
  const notRun = (acquired: Extract<Acquired, { ok: false }>, planned: number): RunSummary => {
    runner.log(acquired.message);
    return {
      ...base(acquired.reading),
      outcome: acquired.outcome,
      shardsPlanned: planned,
      shardsRun: 0,
      workersPerShard: null,
      reason: acquired.message,
      shards: [],
      counts: null,
      failingTests: [],
      waitedMs: runner.waitedMs,
      exitCode: acquired.outcome === "interrupted" ? EXIT_INTERRUPTED[runner.interruptedBy ?? "SIGINT"] : EXIT_WAIT_FAILED,
    };
  };

  if (!shardable || shape === null) {
    const estimateMb = estimatePeakMb(shape ?? { kind, tool: "script" }, deps.estimates, shape?.requestedWorkers ?? workerCount);
    const acquired = await runner.acquire({
      estimateMb,
      whole: true,
      register: { argv: request.command, cwd: request.cwd, kind, estimatedPeakMb: estimateMb, shard: null },
    });
    if (!acquired.ok) return notRun(acquired, 1);
    const reason = `${kind} job run whole: needs ${formatMb(estimateMb)}, ${formatMb(acquired.reading.capacityMb)} was free for heavy jobs`;
    runner.log(reason);
    const result = await runner.runOne(request.command, acquired.entry);
    const parsed = kind === "test" ? parseTestOutput(result.output) : { counts: null, failingTests: [] };
    return finish(runner, base(acquired.reading), reason, 1, null, [
      { shard: null, command: request.command, workers: null, estimatedPeakMb: estimateMb, exitCode: result.exitCode, durationMs: result.durationMs, ...parsed },
    ]);
  }

  const planning = await runner.acquire({ estimateMb: deps.estimates.testInBandMb, whole: false, register: null });
  if (!planning.ok) return notRun(planning, 0);
  const fileCount = await (deps.listTests ?? listJestTests(shape, request.env))(request.command, request.cwd);
  const plan = planShards({
    capacityMb: planning.reading.capacityMb,
    estimates: deps.estimates,
    workerCount,
    fileCount,
    explicitTests: shape.hasExplicitTests,
  });
  if (plan === null) return notRun({ ok: false, outcome: "timed-out", message: "capacity fell before planning", reading: planning.reading }, 0);
  runner.log(`${kind} (${shape.shardableRunner}), ${plan.shards} shard${plan.shards === 1 ? "" : "s"} of ${plan.workers} worker${plan.workers === 1 ? "" : "s"}: ${plan.reason}`);

  const sizeShard = (label: string | null, index: number, workers: number): Sized => {
    const argv = shardCommand(request.command, shape, workers, label === null ? null : { index, of: plan.shards });
    const estimateMb = estimatePeakMb(shape, deps.estimates, workers);
    return { estimateMb, workers, register: { argv, cwd: request.cwd, kind, estimatedPeakMb: estimateMb, shard: label } };
  };
  const results: ShardResult[] = [];
  let lastReading = planning.reading;
  for (let index = 1; index <= plan.shards; index++) {
    if (runner.interruptedBy !== null) break;
    const label = plan.shards === 1 ? null : `${index}/${plan.shards}`;
    const least = sizeShard(label, index, 1);
    const acquired = await runner.acquire({
      estimateMb: least.estimateMb,
      whole: label === null,
      register: least.register,
      // A dip in memory since planning shrinks this shard's workers rather than holding it back.
      resize: (capacityMb) =>
        sizeShard(label, index, Math.max(1, Math.min(plan.workers, Math.floor(capacityMb / deps.estimates.testWorkerMb)))),
    });
    if (!acquired.ok) {
      if (results.length === 0) return notRun(acquired, plan.shards);
      runner.log(acquired.message);
      results.push({ shard: label, command: least.register.argv, workers: null, estimatedPeakMb: least.estimateMb, exitCode: EXIT_WAIT_FAILED, durationMs: 0, counts: null, failingTests: [] });
      break;
    }
    lastReading = acquired.reading;
    const workers = acquired.workers ?? plan.workers;
    const { register } = sizeShard(label, index, workers);
    const argv = register.argv;
    runner.log(`${label === null ? "run" : `shard ${label}`} (${workers} worker${workers === 1 ? "" : "s"}, est. ${formatMb(register.estimatedPeakMb)}): ${argv.join(" ")}`);
    const result = await runner.runOne(argv, acquired.entry);
    const parsed = parseTestOutput(result.output);
    results.push({ shard: label, command: argv, workers, estimatedPeakMb: register.estimatedPeakMb, exitCode: result.exitCode, durationMs: result.durationMs, ...parsed });
    const counts = parsed.counts === null ? "" : ` (${parsed.counts.passed} passed, ${parsed.counts.failed} failed)`;
    runner.log(`${label === null ? "run" : `shard ${label}`} exit ${result.exitCode} in ${formatDuration(result.durationMs)}${counts}`);
  }
  return finish(runner, base(lastReading), plan.reason, plan.shards, plan.workers, results);
}

function finish(
  runner: Runner,
  base: Omit<RunSummary, "outcome" | "shardsPlanned" | "shardsRun" | "workersPerShard" | "reason" | "shards" | "counts" | "failingTests" | "exitCode">,
  reason: string,
  planned: number,
  workers: number | null,
  shards: ShardResult[],
): RunSummary {
  const interrupted = runner.interruptedBy;
  const failed = shards.find((shard) => shard.exitCode !== 0);
  return {
    ...base,
    outcome: interrupted === null ? "ran" : "interrupted",
    shardsPlanned: planned,
    shardsRun: shards.length,
    workersPerShard: workers,
    reason,
    shards,
    counts: addCounts(shards.map((shard) => shard.counts)),
    failingTests: [...new Set(shards.flatMap((shard) => shard.failingTests))],
    waitedMs: runner.waitedMs,
    wallMs: runner.elapsedMs,
    exitCode: interrupted !== null ? EXIT_INTERRUPTED[interrupted] : (failed?.exitCode ?? 0),
  };
}

/** The closing lines heavy-run prints in text format. */
export function formatSummary(summary: RunSummary): string {
  const lines: string[] = [];
  const split =
    summary.shardsPlanned > 1 ? `, ${summary.shardsRun} of ${summary.shardsPlanned} shards of ${summary.workersPerShard} workers`
    : summary.workersPerShard !== null ? `, run whole with ${summary.workersPerShard} worker${summary.workersPerShard === 1 ? "" : "s"}`
    : "";
  const waited = summary.waitedMs >= 1000 ? `, waited ${formatDuration(summary.waitedMs)}` : "";
  lines.push(`heavy-run summary: ${summary.kind} ${summary.outcome}, exit ${summary.exitCode} in ${formatDuration(summary.wallMs)}${waited}${split}`);
  for (const shard of summary.shards) {
    const counts = shard.counts === null ? "" : `, ${shard.counts.passed} passed, ${shard.counts.failed} failed`;
    lines.push(`  ${shard.shard === null ? "run" : `shard ${shard.shard}`}: exit ${shard.exitCode}, ${formatDuration(shard.durationMs)}${counts}`);
  }
  if (summary.counts !== null) {
    lines.push(`  tests: ${summary.counts.passed} passed, ${summary.counts.failed} failed, ${summary.counts.total} total`);
  }
  for (const name of summary.failingTests) lines.push(`  failing: ${name}`);
  if (summary.outcome !== "ran") lines.push(`  ${summary.reason}`);
  return lines.join("\n");
}
