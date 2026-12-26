import { execFile, spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { issueLines } from "../utils/errors.js";
import { JobActivity, type ProcessReader, cleanLine, describeStillness, endJob, holdersOf, outputsOf, readJobProcesses, startedTick } from "./activity.js";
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
  ENTRY_STALE_MS,
  HEARTBEAT_MS,
  isPidRunning,
  markJobStarted,
  registerJob,
  sharesPidSpace,
  startHeartbeat,
  touchedAt,
  removeJob,
  withRegistryLock,
  writeEntry,
} from "./registry.js";
import { type TestCounts, addCounts, parseTestOutput, stripAnsi } from "./results.js";
import type { HeavyJobEstimates } from "./settings.js";

/**
 * The heavy-job runner. A Jest or Vitest run is split into shards sized to the memory left and run
 * one after another; any other heavy job waits until its estimated peak fits and then runs whole.
 * Every job is in the machine-wide registry while it runs, so other runners (another session, the
 * night shift) size themselves around it. Its own output passes through untouched.
 */

/** The exit code when a job could not start: the wait timed out, or the job can never fit. */
export const EXIT_WAIT_FAILED = 75;
/** The exit code of a run heavy-run ended: at its limit, or after its Jest said it was over. */
export const EXIT_ENDED = 124;
/** How long a Jest that says it did not exit must have used no processor time before it is ended. */
const END_IDLE_MS = 30_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
/** How long the output of an ended job may take to close before the runner closes its own end of it. */
const LET_GO_AFTER_MS = 500;
/** The signals that tell a runner to end: an interrupt, a request and the end of its terminal. */
const END_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type EndSignal = (typeof END_SIGNALS)[number];
const EXIT_INTERRUPTED: Record<EndSignal, number> = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
/** Handed to a job: the entries of the jobs it is part of, so that a heavy-run it calls does not wait for them. */
export const OUTER_JOBS_VARIABLE = "DUNCAN_HEAVY_JOB";
const OUTPUT_KEPT_CHARS = 4 * 1024 * 1024;

export interface HeavyRunRequest {
  command: string[];
  cwd: string;
  kind?: HeavyKind;
  /** The longest the wait may take. */
  timeoutMinutes: number;
  /** The longest the job itself may run, over all its shards; none when not given. */
  limitMinutes?: number;
  /** The job's environment, in place of the runner's own when a caller gives one. */
  env?: NodeJS.ProcessEnv;
}

export const DEFAULT_WAIT_TIMEOUT_MINUTES = 30;

export const heavyRunInputSchema = z.strictObject({
  command: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1).optional(),
  kind: z.enum(HEAVY_KINDS).optional(),
  timeoutMinutes: z.number().positive().optional(),
  limitMinutes: z.number().positive().optional(),
  format: z.enum(["text", "json"]).optional(),
});

export type HeavyRunInput = z.infer<typeof heavyRunInputSchema>;

/** Why a job cannot run in a folder, or null: a start in a missing folder otherwise fails as a missing program does. */
function folderFault(folder: string): string | null {
  try {
    return statSync(folder).isDirectory() ? null : `the folder to run in is a file, not a folder: ${folder}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? `the folder to run in does not exist: ${folder}` : null;
  }
}

/** Validate the CLI's input into a request and its output format; throws with every problem named. */
export function parseHeavyRunInput(data: unknown, currentDirectory: string): { request: HeavyRunRequest; format: "text" | "json" } {
  const checked = heavyRunInputSchema.safeParse(data);
  if (!checked.success) throw new Error(`Invalid heavy-run input: ${issueLines(checked.error).join("; ")}`);
  const input = checked.data;
  const cwd = resolve(currentDirectory, input.cwd ?? ".");
  const fault = folderFault(cwd);
  if (fault !== null) throw new Error(`heavy-run: ${fault}`);
  return {
    request: {
      command: input.command,
      cwd,
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      timeoutMinutes: input.timeoutMinutes ?? DEFAULT_WAIT_TIMEOUT_MINUTES,
      ...(input.limitMinutes === undefined ? {} : { limitMinutes: input.limitMinutes }),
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
  /** Close the runner's end of the output, which something outside the job may hold open. */
  letGo?: () => void;
}

/** The system a job is started on, and the variables the runner adds to whatever environment the job gets. */
export type JobSystem = StartingSystem & { handed?: NodeJS.ProcessEnv };

export type JobStarter = (argv: string[], cwd: string, sink: OutputSink, env?: NodeJS.ProcessEnv, system?: JobSystem) => StartedJob;

export interface SignalSource {
  on: (signal: EndSignal, handler: () => void) => unknown;
  off: (signal: EndSignal, handler: () => void) => unknown;
}

export interface HeavyRunDeps {
  registryDir: string;
  headroomMb: number;
  estimates: HeavyJobEstimates;
  readMemory?: MemoryReader;
  isAlive?: LivenessCheck;
  /** How often the runner looks at its job and touches its entries; the registry's own interval when absent. */
  heartbeatMs?: number;
  /** The machine's memory in MB, to tell a job that can never fit from one that must wait. */
  totalMemoryMb?: number;
  /** The worker count of a test run left to its defaults. */
  workerCount?: number;
  readPackage?: PackageReader;
  startJob?: JobStarter;
  readProcesses?: ProcessReader;
  endIdleMs?: number;
  /** Milliseconds by a clock that no sleep and no set of the time of day moves, by which all that ends a job is measured. */
  elapsed?: () => number;
  /** The workspace of a folder, null for none, undefined where it cannot be told. */
  workspaceOf?: (folder: string) => Promise<string | null | undefined>;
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
  /** Why heavy-run ended it. */
  ended?: string;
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
  /** Why heavy-run ended the run, which is then no pass. */
  ended?: string;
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

/** Asked of the package installed for the folder, since a Jest that does not know the setting refuses the whole command. */
function knowsOpenHandlesTimeout(folder: string): boolean {
  try {
    let resolver = createRequire(join(folder, "package.json"));
    try {
      resolver = createRequire(resolver.resolve("jest/package.json"));
    } catch {
      // jest-cli may be installed by itself.
    }
    const build = join(dirname(resolver.resolve("jest-cli/package.json")), "build");
    return ["index.js", "args.js", join("cli", "args.js")].some((file) => {
      try {
        return /openHandlesTimeout:\s*\{/.test(readFileSync(join(build, file), "utf-8"));
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** Options by which the caller has Jest's end in hand, in either spelling Jest takes. */
const OWN_ENDING = /^--(detectOpenHandles|detect-open-handles|forceExit|force-exit|openHandlesTimeout|open-handles-timeout|watch|watchAll)(=|$)/;

interface Statement {
  argv: string[];
  /** What Jest writes when it did not exit. No test can have it beforehand: the time differs from run to run. */
  words: string;
}

/** The command with a time of this run for Jest's statement that it did not exit, or null where it is left as it is. */
function askForStatement(argv: string[], job: HeavyJobShape | null): Statement | null {
  if (job?.jest == null || job.jest.args.some((arg) => OWN_ENDING.test(arg)) || !knowsOpenHandlesTimeout(job.jest.folder)) return null;
  const time = 2001 + Math.floor(Math.random() * 999);
  const setting = `--openHandlesTimeout=${time}`;
  const separator = argv.indexOf("--", job.argsFrom);
  const asked =
    job.launcher === "npm" ? [...argv, ...(separator === -1 ? ["--"] : []), setting]
    : separator === -1 ? [...argv, setting]
    : [...argv.slice(0, separator), setting, ...argv.slice(separator)];
  return { argv: asked, words: `Jest did not exit ${time / 1000} seconds after the test run has completed` };
}

function keepTail(text: string): string {
  return text.length > OUTPUT_KEPT_CHARS ? text.slice(text.length - OUTPUT_KEPT_CHARS) : text;
}

export const startJob = (argv: string[], cwd: string, sink: OutputSink, env?: NodeJS.ProcessEnv, system: JobSystem = {}): StartedJob => {
  const { program, args, environment } = programStart(argv, { ...system, ...(env === undefined ? {} : { environment: env }) });
  let output = "";
  // The folder may have gone while the job waited, which is told as that and not as the program's fault.
  const notStarted = (fault: string | null, error: Error): { exitCode: number; output: string } => {
    const message = `heavy-run: ${fault ?? `could not start ${argv[0]}: ${error.message}`}\n`;
    sink.stderr(message);
    return { exitCode: fault === null ? 127 : 1, output: output + message };
  };
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(program, args, { cwd, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...environment, ...system.handed } });
  } catch (error) {
    // A folder that is now a file is refused here and not through the child's error.
    const fault = folderFault(cwd);
    if (fault === null) throw error;
    return { pid: 0, done: Promise.resolve(notStarted(fault, error as Error)) };
  }
  const take = (write: (chunk: string) => void) => (chunk: Buffer): void => {
    const text = chunk.toString("utf-8");
    write(text);
    output = keepTail(output + text);
  };
  child.stdout?.on("data", take(sink.stdout));
  child.stderr?.on("data", take(sink.stderr));
  const done = new Promise<{ exitCode: number; output: string }>((resolve) => {
    child.on("error", (error) => resolve(notStarted(folderFault(cwd), error)));
    child.on("close", (code, signal) => {
      resolve({ exitCode: code ?? (signal === null ? 1 : 128 + (signal === "SIGKILL" ? 9 : 15)), output });
    });
  });
  const letGo = (): void => {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
  };
  return { pid: child.pid ?? 0, done, letGo };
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

/** Who reads a line: when, in which workspace, and in which registry. */
interface Reader {
  now: number;
  workspace: string | null | undefined;
  registryDir: string;
}

function describeJob(job: HeavyJobEntry, reader: Reader): string {
  const minutes = Math.max(0, Math.round((reader.now - Date.parse(job.startedAt)) / 60_000));
  const shard = job.shard === null ? "" : ` shard ${job.shard}`;
  // A number of another space of process numbers means nothing to the reader.
  const pidText = sharesPidSpace(job) ? `pid ${job.pid} ` : "";
  return `${pidText}${job.kind}${shard} "${job.argv.join(" ")}" in ${job.cwd}, ${minutes} min, ${formatMb(job.estimatedPeakMb)}${standingOf(job, reader)}`;
}

/**
 * What a waiter is told beyond the job's name, and only what is known now: an entry nobody touches
 * holds figures of another time. A number of the writer's space is only judged by a reader in it.
 */
function standingOf(job: HeavyJobEntry, reader: Reader): string {
  const touched = touchedAt(reader.registryDir, job.id);
  const unwatched = touched !== null && reader.now - touched > ENTRY_STALE_MS ? Math.floor((reader.now - touched) / 60_000) : null;
  const isOwnerGone = job.pgid !== null && sharesPidSpace(job) && !isPidRunning(job.runnerPid);
  // The words of a job are shown within its own workspace alone.
  const isOwnWorkspace = job.workspace !== undefined && job.workspace === reader.workspace;
  const still = unwatched !== null || isOwnerGone ? null : describeStillness({ ...job, lastLine: isOwnWorkspace ? job.lastLine : undefined }, reader.now);
  const told = [
    ...(still === null ? [] : [`it ${still}`]),
    ...(unwatched === null ? [] : [`nobody has watched it for ${unwatched} min`]),
    ...(isOwnerGone ? [`the heavy-run that started it is gone and the job goes on: only the person ends it, by its process group ${job.pgid}`] : []),
  ];
  // In brackets, since the line goes on after it and may name further jobs.
  return told.length === 0 ? "" : ` (${told.join("; ")})`;
}

const OWNER_TOLD_EVERY_MS = 5 * 60_000;

/** The job this runner has running, as it watches it. */
interface Watched {
  pid: number;
  id: string | null;
  activity: JobActivity;
  /** When the owner is next told that it stands still, as a length of standing still. */
  tellAtMs: number;
  /** When Jest said that it did not exit. */
  statedAtMs: number | null;
  /** Why heavy-run is ending it. */
  ended: string | null;
  /** When its first process started, without which its number says nothing later. */
  start: number | undefined;
  outputs: string[];
  job: StartedJob;
  /** Who kept the output open after the job was ended; null where it closed. */
  leftAlive: number[] | null;
}

const JEST_LEFT_OPEN =
  "all its tests were done, Jest did not exit and something a test opened is still open, so heavy-run ended it; this is no pass. Jest's --detectOpenHandles names what is open";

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

/** A caller that runs several jobs in one process is told to end once, and starts no further one. */
const toldToEnd = new WeakMap<SignalSource, EndSignal>();

class Runner {
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly print: (line: string) => void;
  private readonly sink: OutputSink;
  private readonly startedAt: number;
  waitedMs = 0;
  interruptedBy: EndSignal | null;
  private readonly outer: string[];
  private current: Watched | null = null;
  private ending: Promise<void> | null = null;
  /** How long the job has run in the shards before. */
  private ranMs = 0;
  /** Why the run was ended, once it was. */
  ended: string | null = null;
  workspace: string | null | undefined = null;
  private readonly elapsed: () => number;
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
    this.elapsed = deps.elapsed ?? (() => performance.now());
    this.outer = (request.env ?? process.env)[OUTER_JOBS_VARIABLE]?.split(" ").filter(Boolean) ?? [];
    this.interruptedBy = toldToEnd.get(deps.signals ?? process) ?? null;
  }

  get elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  log(line: string): void {
    this.print(`heavy-run: ${line}`);
  }

  private get limitMs(): number {
    return this.request.limitMinutes === undefined ? Infinity : this.request.limitMinutes * 60_000;
  }

  private limitWords(activity: JobActivity | null): string {
    const fields = activity?.fields() ?? {};
    const still = describeStillness(fields, this.now(), activity?.stillForMs(this.elapsed()) ?? null);
    const last = cleanLine(fields.lastLine ?? "");
    return (
      `the run reached its limit of ${this.request.limitMinutes} min and was ended; this is no pass` +
      (still === null ? "" : `. It ${still}`) +
      (activity === null ? "" : last === "" ? ". It had written nothing" : `. Its last line: "${last}"`)
    );
  }

  /** Whether the limit leaves no time for a further shard, which ends the run all the same. */
  limitReached(): boolean {
    if (this.ranMs < this.limitMs) return false;
    this.ended ??= this.limitWords(null);
    return true;
  }

  private end(job: Watched, why: string): void {
    if (job.ended !== null || this.interruptedBy !== null) return;
    job.ended = why;
    this.ended = why;
    this.log(why);
    this.ending = this.finishOff(job);
  }

  private async finishOff(job: Watched): Promise<void> {
    await endJob(job.pid, job.start);
    const isClosed = await Promise.race([job.job.done.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LET_GO_AFTER_MS))]);
    if (isClosed) return;
    job.leftAlive = holdersOf(job.outputs);
    job.job.letGo?.();
  }

  readCapacity(): CapacityReading {
    return readCapacity({
      registryDir: this.deps.registryDir,
      headroomMb: this.deps.headroomMb,
      readMemory: this.deps.readMemory,
      isAlive: this.deps.isAlive,
      own: this.outer,
    });
  }

  private waitingLine(need: Need, reading: CapacityReading, blockers: HeavyJobEntry[], waitedMs: number): string {
    const reader: Reader = { now: this.now(), workspace: this.workspace, registryDir: this.deps.registryDir };
    const waited = `${Math.round(waitedMs / 60_000)} min`;
    if (blockers.length > 0 && need.estimateMb <= reading.capacityMb) {
      return `waiting (${waited}) for ${blockers.map((job) => describeJob(job, reader)).join("; ")} to finish: one job run whole at a time`;
    }
    const held = reading.jobs.length === 0 ? "" : `: ${reading.jobs.map((job) => describeJob(job, reader)).join("; ")}`;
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
      if (this.interruptedBy !== null) {
        this.waitedMs += this.now() - waitStart;
        return { ok: false, outcome: "interrupted", message: `interrupted by ${this.interruptedBy} while waiting`, reading: this.readCapacity() };
      }
      let blockers: HeavyJobEntry[] = [];
      const decision = withRegistryLock(this.deps.registryDir, () => {
        const reading = this.readCapacity();
        blockers = need.whole ? reading.jobs.filter((job) => job.shard === null) : [];
        const sized = need.resize?.(reading.capacityMb) ?? null;
        const fits = (sized?.estimateMb ?? need.estimateMb) <= reading.capacityMb && blockers.length === 0;
        const register = sized?.register ?? need.register;
        const entry = fits && register !== null ? registerJob(this.deps.registryDir, { ...register, workspace: this.workspace }) : null;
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

  /** Look at the running job, and answer the entries to touch. */
  beat(): HeavyJobEntry[] {
    try {
      if (this.current !== null) this.watch(this.current);
    } catch {
      // Watching is not the job: what cannot be read or written now is tried again at the next beat.
    }
    return [...this.held.values()];
  }

  private watch(job: Watched): void {
    const now = this.elapsed();
    job.activity.observe((this.deps.readProcesses ?? readJobProcesses)(job.pid, job.start), now, this.now());
    const entry = job.id === null ? undefined : this.held.get(job.id);
    if (entry !== undefined) {
      const { stillSince: _still, wroteAt: _wrote, lastLine: _line, isCpuUnknown: _unknown, ...kept } = entry;
      const told: HeavyJobEntry = { ...kept, ...job.activity.fields() };
      if (JSON.stringify(told) !== JSON.stringify({ ...kept, ...entry })) {
        writeEntry(this.deps.registryDir, told);
        this.held.set(entry.id, told);
      }
    }
    const still = job.activity.stillForMs(now);
    const idle = this.deps.endIdleMs ?? END_IDLE_MS;
    if (job.statedAtMs !== null && still !== null && Math.min(still, now - job.statedAtMs) >= idle) this.end(job, JEST_LEFT_OPEN);
    if (still === null) job.tellAtMs = OWNER_TOLD_EVERY_MS;
    else if (still >= job.tellAtMs) {
      this.log(`the job ${describeStillness(job.activity.fields(), this.now(), still)}; it goes on`);
      job.tellAtMs += OWNER_TOLD_EVERY_MS;
    }
  }

  async runOne(argv: string[], entry: HeavyJobEntry | null, shape: HeavyJobShape | null): Promise<{ exitCode: number; output: string; durationMs: number; ended?: string }> {
    const started = this.now();
    const startedElapsed = this.elapsed();
    const statement = askForStatement(argv, shape);
    const activity = new JobActivity();
    let running: Watched | null = null;
    let statedAtMs: number | null = null;
    const seen = { stdout: "", stderr: "" };
    const take = (stream: "stdout" | "stderr") => (chunk: string): void => {
      activity.wrote(stream, chunk, this.now());
      if (statement !== null && statedAtMs === null) {
        // The line can come in two pieces, so the end of what came before is read with each.
        const text = seen[stream] + chunk;
        seen[stream] = text.slice(-2 * statement.words.length);
        if (stripAnsi(text).includes(statement.words)) {
          statedAtMs = this.elapsed();
          if (running !== null) running.statedAtMs = statedAtMs;
        }
      }
      this.sink[stream](chunk);
    };
    const chain = [...this.outer, ...(entry === null ? [] : [entry.id])];
    const job = (this.deps.startJob ?? startJob)(statement?.argv ?? argv, this.request.cwd, { stdout: take("stdout"), stderr: take("stderr") }, this.request.env, { handed: { [OUTER_JOBS_VARIABLE]: chain.join(" ") } });
    const start = job.pid > 0 ? startedTick(job.pid) : undefined;
    const outputs = job.pid > 0 ? outputsOf(job.pid) : [];
    try {
      if (entry !== null && job.pid > 0) this.held.set(entry.id, markJobStarted(this.deps.registryDir, entry, job.pid, job.pid));
    } catch (error) {
      // A job nobody has entered would go on with no owner and be counted by no one.
      await endJob(job.pid, start);
      job.letGo?.();
      throw error;
    }
    const watched: Watched | null = job.pid > 0 ? { pid: job.pid, id: entry?.id ?? null, activity, tellAtMs: OWNER_TOLD_EVERY_MS, statedAtMs, ended: null, start, outputs, job, leftAlive: null } : null;
    running = watched;
    this.current = watched;
    const left = this.limitMs - this.ranMs;
    const limit = watched === null || left === Infinity ? null : setTimeout(() => this.end(watched, this.limitWords(activity)), Math.min(left, LONGEST_TIMER_MS));
    try {
      const result = await job.done;
      // The job is over when all of it is gone, which its first process closing does not say.
      await this.ending;
      const durationMs = this.now() - started;
      this.ranMs += this.elapsed() - startedElapsed;
      if (watched !== null && watched.leftAlive !== null) {
        const who = watched.leftAlive.length === 0 ? "something that cannot be named" : `process ${watched.leftAlive.join(", ")}`;
        const note = `left alive, holding the job's output: ${who}`;
        this.log(note);
        if (watched.ended !== null) this.ended = watched.ended = `${watched.ended}; ${note}`;
      }
      const why = watched?.ended ?? null;
      return why === null ? { ...result, durationMs } : { ...result, exitCode: EXIT_ENDED, durationMs, ended: why };
    } finally {
      if (limit !== null) clearTimeout(limit);
      this.current = null;
      this.ending = null;
      if (entry !== null) this.release(entry.id);
    }
  }

  release(id: string): void {
    removeJob(this.deps.registryDir, id);
    this.entries.delete(id);
    this.held.delete(id);
  }

  interrupt(signal: EndSignal): void {
    this.interruptedBy = signal;
    toldToEnd.set(this.deps.signals ?? process, signal);
    if (this.current !== null) this.ending = this.finishOff(this.current);
  }
}

function capacityFigures(reading: CapacityReading): RunSummary["capacity"] {
  const { jobs, ...figures } = reading;
  return { ...figures, registeredJobs: jobs.length };
}

export async function runHeavy(request: HeavyRunRequest, deps: HeavyRunDeps): Promise<RunSummary> {
  const runner = new Runner(request, deps);
  const signals = deps.signals ?? process;
  const handlers = END_SIGNALS.map((signal) => ({ signal, handler: (): void => runner.interrupt(signal) }));
  for (const { signal, handler } of handlers) signals.on(signal, handler);
  const stopHeartbeat = startHeartbeat(deps.registryDir, () => runner.beat(), deps.heartbeatMs ?? HEARTBEAT_MS);
  try {
    return await run(request, deps, runner);
  } finally {
    stopHeartbeat();
    for (const { signal, handler } of handlers) signals.off(signal, handler);
    for (const id of [...runner.entries]) runner.release(id);
  }
}

async function run(request: HeavyRunRequest, deps: HeavyRunDeps, runner: Runner): Promise<RunSummary> {
  const shape = inferHeavyJob(request.command, request.cwd, deps.readPackage ?? defaultPackageReader);
  const kind: HeavyKind = request.kind ?? shape?.kind ?? "other";
  const tool = shape?.tool ?? null;
  const workerCount = deps.workerCount ?? defaultWorkerCount();
  const shardable = shape !== null && shape.shardableRunner !== null;
  runner.workspace = deps.workspaceOf === undefined ? null : await deps.workspaceOf(request.cwd);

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
    const result = await runner.runOne(request.command, acquired.entry, shape);
    const parsed = kind === "test" ? parseTestOutput(result.output) : { counts: null, failingTests: [] };
    return finish(runner, base(acquired.reading), reason, 1, null, [
      { shard: null, command: request.command, workers: null, estimatedPeakMb: estimateMb, exitCode: result.exitCode, durationMs: result.durationMs, ...parsed, ...(result.ended === undefined ? {} : { ended: result.ended }) },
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
    if (runner.interruptedBy !== null || runner.limitReached()) break;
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
    const result = await runner.runOne(argv, acquired.entry, shape);
    const parsed = parseTestOutput(result.output);
    results.push({ shard: label, command: argv, workers, estimatedPeakMb: register.estimatedPeakMb, exitCode: result.exitCode, durationMs: result.durationMs, ...parsed, ...(result.ended === undefined ? {} : { ended: result.ended }) });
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
    exitCode: interrupted !== null ? EXIT_INTERRUPTED[interrupted] : runner.ended !== null ? EXIT_ENDED : (failed?.exitCode ?? 0),
    ...(runner.ended === null ? {} : { ended: runner.ended }),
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
  if (summary.ended !== undefined) lines.push(`  ended: ${summary.ended}`);
  if (summary.outcome !== "ran") lines.push(`  ${summary.reason}`);
  return lines.join("\n");
}
