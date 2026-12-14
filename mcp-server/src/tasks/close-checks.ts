import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { CHECK_KIND, type HeavyJobEntry, listJobsOf, registerJob, removeJob, startHeartbeat, withRegistryLock } from "../heavy/registry.js";
import { EXIT_WAIT_FAILED, type HeavyRunDeps } from "../heavy/run.js";
import { parseTestOutput } from "../heavy/results.js";
import { type TestsForContext, type TestsForInput, TestsForRefusal, planTestsFor } from "../tests-for/command.js";
import { type JudgeDeps, type Verdict, isOutsideTask, judgeFailures } from "../tests-for/judge.js";
import type { KnownFailureDoor } from "../tests-for/known-failures.js";
import { failingTestFiles } from "../tests-for/missed.js";
import { type JobRunner, type RunnerResult, heavyJobRunner, runPlan } from "../tests-for/run.js";

/**
 * The checks of a close: a task is done only when its own verify command and the tests of its change
 * pass, and a milestone only when the whole suite does. A failing test that Duncan judges as not
 * caused by the work (flaky, or broken before it) does not hold the close, and the answer names it.
 * Nothing here decides alone: the runners and the judgement are passed in, so a test stands in for
 * them. A runner that cannot start leaves the close open, since a close is never unchecked. A check
 * holds an entry in the registry of heavy jobs for its whole length, so no moment between its runs
 * reads as free, and a second check of the same codebase does not start beside it.
 */

export type CheckKind = "verify" | "tests" | "suite";

export interface CheckedCommand {
  check: CheckKind;
  /** The command line that runs the check again. */
  command: string;
}

export interface FailedCheck extends CheckedCommand {
  exitCode: number;
  /** The failing test files, from their package's folder. */
  failing: string[];
  /** After a whole run: the failing test files no pick had chosen. */
  missed?: string[];
}

export interface OutsideFailure {
  package: string;
  test: string;
  verdict: Verdict;
  evidence: string;
}

/** The checks field of the answer of update-status and complete. */
export interface ChecksField {
  ran: CheckedCommand[];
  passed: CheckedCommand[];
  failed: FailedCheck[];
  outside: OutsideFailure[];
  /** Why nothing could be checked, when the runner could not start or the tests could not be picked. */
  notStarted?: string;
  /** The files that changed while the tests ran, which kept the judgement from giving a verdict. */
  changedWhileRunning?: string[];
  /** The test files a whole run that passed took off the known failures, with their package. */
  cleared?: string[];
}

export interface CloseChecked {
  closes: boolean;
  message: string;
  checks: ChecksField;
}

export interface TaskChecksRequest {
  project: string;
  milestone: string;
  taskId: string;
  /** The task's verify command from the plan; empty when it has none. */
  verify: string;
}

export interface MilestoneChecksRequest {
  project: string;
  milestone: string;
  /** The files the plan's tasks name in the project's codebase, from its folder. */
  files: string[];
}

/** What update-status and complete ask before they close; the commands pass the real one in. */
export interface CloseChecks {
  task: (request: TaskChecksRequest) => Promise<CloseChecked>;
  milestone: (request: MilestoneChecksRequest) => Promise<CloseChecked>;
}

export interface CloseChecksDeps {
  context: TestsForContext;
  /** Runs a verify command line from the root. */
  runVerify: (command: string, cwd: string) => Promise<RunnerResult>;
  runJob: JobRunner;
  /** The registry of heavy jobs the check's own entry is held in; without one, as for a test's stand-in runners, none is held. */
  registryDir?: string;
  /** The folder the judgement takes the starting code out under. */
  scratchDir: string;
  say?: (line: string) => void;
  judge?: Pick<JudgeDeps, "startingCommit" | "extract" | "now">;
}

const CANNOT_START = "the heavy-job runner could not start for lack of memory, so nothing was checked";

const emptyChecks = (): ChecksField => ({ ran: [], passed: [], failed: [], outside: [] });

const testsForCommand = (deps: CloseChecksDeps, input: TestsForInput): string => `node ${deps.context.cliPath} tests-for ${JSON.stringify({ ...input, run: true })}`;

async function hasCodebase(deps: CloseChecksDeps, project: string): Promise<boolean> {
  return stat(join(deps.context.codebasesDir, project)).then((entry) => entry.isDirectory(), () => false);
}

const describeCheck = (entry: HeavyJobEntry): string => `${entry.argv.join(" ")}, started at ${entry.startedAt}`;

/** The check's own entry for its codebase, or the entry of another check already running there. */
function holdCheck(registryDir: string, codebase: string, argv: string[]): { held: HeavyJobEntry } | { running: HeavyJobEntry } {
  return withRegistryLock(registryDir, () => {
    const running = listJobsOf(registryDir, codebase).find((entry) => entry.kind === CHECK_KIND);
    if (running !== undefined) return { running };
    return { held: registerJob(registryDir, { argv, cwd: codebase, kind: CHECK_KIND, estimatedPeakMb: 0, shard: null }) };
  });
}

/** The tests under the check's own entry, which is removed on every way out. */
async function runTests(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField): Promise<void> {
  if (deps.registryDir === undefined) return runAndJudge(check, input, door, task, deps, checks);
  const registryDir = deps.registryDir;
  const hold = holdCheck(registryDir, join(deps.context.codebasesDir, input.project), [`the ${check} of ${task === undefined ? input.project : `task ${task}`}`]);
  if ("running" in hold) {
    checks.notStarted = `the tests were not run because a check is already running in codebases/${input.project}: ${describeCheck(hold.running)}`;
    return;
  }
  const stopHeartbeat = startHeartbeat(registryDir, () => [hold.held]);
  try {
    await runAndJudge(check, input, door, task, deps, checks);
  } finally {
    stopHeartbeat();
    removeJob(registryDir, hold.held.id);
  }
}

/** Runs the package's picks or the whole suite, judges what failed, and adds the result to the checks. */
async function runAndJudge(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField): Promise<void> {
  const entry: CheckedCommand = { check, command: testsForCommand(deps, input) };
  let plan: Awaited<ReturnType<typeof planTestsFor>>;
  try {
    plan = await planTestsFor(input, deps.context);
  } catch (error) {
    if (!(error instanceof TestsForRefusal)) throw error;
    checks.notStarted = error.message;
    return;
  }
  const outcome = await runPlan(plan, { rootDir: deps.context.rootDir, cliPath: deps.context.cliPath, runJob: deps.runJob, say: deps.say });
  const cleared = outcome.packages.flatMap((candidate) => (candidate.cleared ?? []).map((test) => `${candidate.package}: ${test}`));
  if (cleared.length > 0) checks.cleared = cleared;
  // Nothing ran: when the files are unchanged since the tests passed, that pass stands.
  if (outcome.packages.every((candidate) => candidate.ran === "nothing" && candidate.passed)) {
    if (plan.packages.some((candidate) => candidate.nothingChanged?.since != null)) checks.passed.push(entry);
    return;
  }
  checks.ran.push(entry);
  if (outcome.packages.some((candidate) => !candidate.passed && candidate.exitCode === EXIT_WAIT_FAILED)) {
    checks.notStarted = CANNOT_START;
    return;
  }

  const failing: string[] = [];
  const missed: string[] = [];
  let exitCode = 0;
  for (const result of outcome.packages.filter((candidate) => !candidate.passed)) {
    const package_ = plan.packages.find((candidate) => candidate.path === result.package);
    const output = outcome.outputs.get(result.package) ?? "";
    const files = result.build === "failed" ? [] : failingTestFiles(output);
    exitCode = exitCode || result.exitCode;
    if (package_ === undefined || files.length === 0) {
      failing.push(`${result.package}: ${result.build === "failed" ? "the build failed" : "the run failed and named no test file"}`);
      continue;
    }
    const names = parseTestOutput(output).failingTests;
    const judgement = await judgeFailures(
      {
        rootDir: deps.context.rootDir,
        project: plan.project,
        ...(task === undefined ? {} : { task }),
        door,
        package: result.package,
        packageDir: package_.packageDir,
        repositoryDir: package_.repositoryDir,
        failed: files.map((test) => ({ test, ...(files.length === 1 ? { names } : {}) })),
        state: package_.state,
        ...(package_.map?.build === undefined ? {} : { build: package_.map.build }),
        scratchDir: deps.scratchDir,
      },
      { runJob: deps.runJob, ...deps.judge },
    );
    if (!judgement.started) {
      checks.notStarted = judgement.reason;
      if (judgement.changed !== undefined) checks.changedWhileRunning = judgement.changed;
      return;
    }
    for (const test of judgement.tests) {
      if (test.verdict === "own") failing.push(`${result.package}: ${test.test}`);
      else checks.outside.push({ package: result.package, test: test.test, verdict: test.verdict, evidence: test.evidence });
    }
    if (isOutsideTask(judgement)) continue;
    missed.push(...(result.missed?.tests ?? []).map((test) => `${result.package}: ${test}`));
  }
  if (failing.length === 0) checks.passed.push(entry);
  else checks.failed.push({ ...entry, exitCode, failing, ...(missed.length === 0 ? {} : { missed }) });
}

const describeOutside = (checks: ChecksField): string =>
  checks.outside.length === 0 ? "" : ` ${checks.outside.length} failing test file(s) are not the work's: ${checks.outside.map((entry) => `${entry.test} (${entry.verdict})`).join(", ")}.`;

const describeCleared = (checks: ChecksField): string =>
  checks.cleared === undefined ? "" : `\nA whole run passed, so these are no longer known failures: ${checks.cleared.join(", ")}.`;

/** The answer of a check run: it closes when nothing failed and nothing was left unchecked. */
function answer(subject: string, checks: ChecksField): CloseChecked {
  if (checks.notStarted !== undefined) return { closes: false, checks, message: `${subject} stays open: ${checks.notStarted}.` };
  if (checks.failed.length > 0) {
    const lines = checks.failed.map((entry) => `${entry.check} failed (exit ${entry.exitCode}${entry.failing.length > 0 ? `: ${entry.failing.join(", ")}` : ""}${entry.missed === undefined ? "" : `; the picks had missed ${entry.missed.join(", ")}`}); run it again with: ${entry.command}`);
    return { closes: false, checks, message: `${subject} stays open: ${lines.join(" | ")}.${describeOutside(checks)}${describeCleared(checks)}` };
  }
  const what = checks.passed.length === 0 ? "nothing to run" : `${checks.passed.map((entry) => entry.check).join(" and ")} passed`;
  return { closes: true, checks, message: `${subject} closes: ${what}.${describeOutside(checks)}${describeCleared(checks)}` };
}

export async function checkTask(request: TaskChecksRequest, deps: CloseChecksDeps): Promise<CloseChecked> {
  const subject = `Task ${request.taskId}`;
  const checks = emptyChecks();
  if (request.verify.trim() !== "") {
    const entry: CheckedCommand = { check: "verify", command: request.verify };
    checks.ran.push(entry);
    const result = await deps.runVerify(request.verify, deps.context.rootDir);
    if (result.exitCode === EXIT_WAIT_FAILED) return answer(subject, { ...checks, notStarted: CANNOT_START });
    if (result.exitCode !== 0) return answer(subject, { ...checks, failed: [{ ...entry, exitCode: result.exitCode, failing: parseTestOutput(result.output).failingTests }] });
    checks.passed.push(entry);
  }
  if (await hasCodebase(deps, request.project)) await runTests("tests", { project: request.project }, "task", request.taskId, deps, checks);
  return answer(subject, checks);
}

/** The tests of a project's change, as at a close but with no task: what a hook runs before an agent reports. */
export async function checkChange(project: string, deps: CloseChecksDeps): Promise<CloseChecked> {
  const checks = emptyChecks();
  if (await hasCodebase(deps, project)) await runTests("tests", { project }, "hook", undefined, deps, checks);
  return answer(`The change of ${project}`, checks);
}

export async function checkMilestone(request: MilestoneChecksRequest, deps: CloseChecksDeps): Promise<CloseChecked> {
  const subject = `Milestone ${request.milestone}`;
  const checks = emptyChecks();
  if (request.files.length > 0 && (await hasCodebase(deps, request.project))) {
    await runTests("suite", { project: request.project, all: true }, "plan", undefined, deps, checks);
  }
  return answer(subject, checks);
}

/** The runners as the commands use them: verify through the shell from the root, the tests through heavy-run's own function. */
export function closeDepsFor(context: TestsForContext, heavy: HeavyRunDeps, write: (text: string) => void): CloseChecksDeps {
  return {
    context,
    runVerify: (command, cwd) => runShell(command, cwd, write),
    runJob: heavyJobRunner(heavy, write),
    registryDir: heavy.registryDir,
    scratchDir: join(context.rootDir, ".ai", "scratch"),
    say: (line) => write(`${line}\n`),
  };
}

export function closeChecksFor(context: TestsForContext, heavy: HeavyRunDeps, write: (text: string) => void): CloseChecks {
  const deps = closeDepsFor(context, heavy, write);
  return { task: (request) => checkTask(request, deps), milestone: (request) => checkMilestone(request, deps) };
}

function runShell(command: string, cwd: string, write: (text: string) => void): Promise<RunnerResult> {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn("bash", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const take = (chunk: Buffer): void => {
      output += chunk.toString("utf-8");
      write(chunk.toString("utf-8"));
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => resolve({ exitCode: 127, output: `${output}${error.message}\n` }));
    child.on("close", (code) => resolve({ exitCode: code ?? 1, output }));
  });
}
