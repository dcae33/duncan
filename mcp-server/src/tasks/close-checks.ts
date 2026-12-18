import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { readCommand, type ProgramRun } from "../rules/command.js";
import { heavyRunOf } from "../validation/verify-quality.js";
import { CHECK_KIND, type HeavyJobEntry, listJobsOf, registerJob, removeJob, startHeartbeat, withRegistryLock } from "../heavy/registry.js";
import { EXIT_WAIT_FAILED, type HeavyRunDeps } from "../heavy/run.js";
import { parseTestOutput } from "../heavy/results.js";
import { type TestsForContext, type TestsForInput, TestsForRefusal, planTestsFor } from "../tests-for/command.js";
import { type JudgeDeps, type Verdict, isOutsideTask, judgeFailures } from "../tests-for/judge.js";
import type { KnownFailureDoor } from "../tests-for/known-failures.js";
import { failingTestFiles } from "../tests-for/missed.js";
import { type JobRunner, type RunnerResult, heavyJobRunner, runPlan } from "../tests-for/run.js";
import type { TaskBehaviour } from "../design/resolve.js";
import type { ClaimedState } from "./claimed-state.js";
import type { DoneWhenEntry } from "../templates/plan.js";
import { type ProofOutcome, type ProofRecord, describeProof, proveWithout } from "./proof-without.js";
import { type WeakerTest, describeWeaker, weakerSinceClaim } from "./weaker-tests.js";

/**
 * The checks of a close: a task is done only when its own verify command and the tests of its change
 * pass, and a milestone only when the whole suite does. A failing test that Duncan judges as not
 * caused by the work (flaky, or broken before it) does not hold the close, and the answer names it.
 * Nothing here decides alone: the runners and the judgement are passed in, so a test stands in for
 * them. A runner that cannot start leaves the close open, since a close is never unchecked. A check
 * holds an entry in the registry of heavy jobs for its whole length, so no moment between its runs
 * reads as free, and a second check of the same codebase does not start beside it.
 */

export type CheckKind = "verify" | "tests" | "suite" | "done-when" | "invariant";

export interface CheckedCommand {
  check: CheckKind;
  /** The command line that runs the check again. */
  command: string;
  /** Why it passed without being run: what ran the same on the same work. */
  provenBy?: string;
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
  /** How a task's proof was shown to notice its work, when the task closes. */
  proof?: ProofRecord;
  /** The tests made weaker since the claim, named and never refused. */
  weakened?: WeakerTest[];
}

export interface TaskChecksRequest {
  project: string;
  milestone: string;
  taskId: string;
  /** The task's verify command from the plan; empty when it has none. */
  verify: string;
  /** The state kept at the claim, and what the task does to behaviour; without them the proof is not run again. */
  claimed?: ClaimedState;
  behaviour?: TaskBehaviour;
  /** The reason given at the close for a kind the plan did not say. */
  saidAtClose?: string;
  /** The project's folder, where its test map lies. */
  projectDir?: string;
}

export interface MilestoneChecksRequest {
  project: string;
  milestone: string;
  /** The files the plan's tasks name in the project's codebase, from its folder. */
  files: string[];
  /** The commands of the plan's Done When and its invariants, run once each after the suite. */
  commands?: PlanCommand[];
}

export interface PlanCommand {
  check: "done-when" | "invariant";
  command: string;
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

/** Runs a part of a check under the check's own entry for the codebase, which is removed on every way out; the entry of another check, when one runs there. */
async function holding<T>(deps: CloseChecksDeps, project: string, label: string, run: () => Promise<T>): Promise<{ done: T } | { running: HeavyJobEntry }> {
  if (deps.registryDir === undefined) return { done: await run() };
  const registryDir = deps.registryDir;
  const hold = holdCheck(registryDir, join(deps.context.codebasesDir, project), [label]);
  if ("running" in hold) return hold;
  const stopHeartbeat = startHeartbeat(registryDir, () => [hold.held]);
  try {
    return { done: await run() };
  } finally {
    stopHeartbeat();
    removeJob(registryDir, hold.held.id);
  }
}

/** Runs the tests under the check's entry; the folders of the packages whose whole suite passed, or stood on files unchanged since it passed. */
async function runTests(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField): Promise<string[]> {
  const held = await holding(deps, input.project, `the ${check} of ${task === undefined ? input.project : `task ${task}`}`, () => runAndJudge(check, input, door, task, deps, checks));
  if (!("running" in held)) return held.done;
  checks.notStarted = `the tests were not run because a check is already running in codebases/${input.project}: ${describeCheck(held.running)}`;
  return [];
}

/** Runs the package's picks or the whole suite, judges what failed, and adds the result to the checks. */
async function runAndJudge(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField): Promise<string[]> {
  const entry: CheckedCommand = { check, command: testsForCommand(deps, input) };
  let plan: Awaited<ReturnType<typeof planTestsFor>>;
  try {
    plan = await planTestsFor(input, deps.context);
  } catch (error) {
    if (!(error instanceof TestsForRefusal)) throw error;
    checks.notStarted = error.message;
    return [];
  }
  const outcome = await runPlan(plan, { rootDir: deps.context.rootDir, cliPath: deps.context.cliPath, runJob: deps.runJob, say: deps.say });
  const cleared = outcome.packages.flatMap((candidate) => (candidate.cleared ?? []).map((test) => `${candidate.package}: ${test}`));
  if (cleared.length > 0) checks.cleared = cleared;
  const wholePassed =
    input.all !== true ? [] : plan.packages.filter((candidate, at) => outcome.packages[at]?.passed === true && (candidate.toRun === "all" || candidate.nothingChanged?.since != null)).map((candidate) => candidate.packageDir);
  // Nothing ran: when the files are unchanged since the tests passed, that pass stands.
  if (outcome.packages.every((candidate) => candidate.ran === "nothing" && candidate.passed)) {
    if (plan.packages.some((candidate) => candidate.nothingChanged?.since != null)) checks.passed.push(entry);
    return wholePassed;
  }
  checks.ran.push(entry);
  if (outcome.packages.some((candidate) => !candidate.passed && candidate.exitCode === EXIT_WAIT_FAILED)) {
    checks.notStarted = CANNOT_START;
    return [];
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
      return [];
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
  return failing.length === 0 ? wholePassed : [];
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
  const what = checks.passed.length === 0 ? "nothing to run" : `${[...new Set(checks.passed.map((entry) => entry.check))].join(" and ")} passed`;
  return { closes: true, checks, message: `${subject} closes: ${what}.${describeOutside(checks)}${describeProvenBy(checks)}${describeCleared(checks)}` };
}

const describeProvenBy = (checks: ChecksField): string =>
  checks.passed
    .filter((entry) => entry.provenBy !== undefined)
    .map((entry) => ` The ${entry.check} command ${entry.command} was not run again: ${entry.provenBy}.`)
    .join("");

/** The words jest is given in a package's test script that change neither which tests run nor how they end. */
const PLAIN_JEST_OPTIONS = /^(--runInBand|-i|--silent|--maxWorkers=\S+)$/;
const JEST_CONFIG_NAMES = new Set(["jest.config.js", "jest.config.ts", "jest.config.mjs", "jest.config.cjs", "jest.config.json"]);

/** Whether the package's own test script runs what the suite's `npx jest` runs there, and nothing more. */
function testScriptIsTheSuite(packageDir: string): boolean {
  let scripts: Record<string, unknown>;
  try {
    scripts = (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return false;
  }
  if (scripts.pretest !== undefined || scripts.posttest !== undefined || typeof scripts.test !== "string") return false;
  const [program, ...options] = scripts.test.trim().split(/\s+/);
  if (program !== "jest") return false;
  for (let index = 0; index < options.length; index++) {
    if (PLAIN_JEST_OPTIONS.test(options[index])) continue;
    const config = options[index] === "--config" || options[index] === "-c" ? options[++index] : /^--config=(.+)$/.exec(options[index])?.[1];
    // The file jest finds alone in the folder, so that naming it changes nothing.
    if (config === undefined || !JEST_CONFIG_NAMES.has(basename(config)) || dirname(resolve(packageDir, config)) !== packageDir || !existsSync(resolve(packageDir, config))) return false;
  }
  return true;
}

/** The words a run gives a package's tests, and the folder it gives them in, a heavy-run looked through. */
function testRunOf(run: ProgramRun, rootDir: string): { words: string[]; folder: string } | null {
  if (run.through.length > 0 || run.inputs !== undefined) return null;
  const folder = run.folder ?? rootDir;
  const heavy = heavyRunOf(run);
  if (heavy !== null) return { words: [basename(heavy.command[0]), ...heavy.command.slice(1)], folder: resolve(folder, heavy.cwd ?? ".") };
  return { words: [run.program, ...run.arguments], folder };
}

/**
 * The package whose whole suite a command runs again, when the suite of the close already ran that package
 * whole and passed on the same work: `npx jest` or the package's own `npm test` in its folder, reached by one
 * `cd` or by `--prefix`, alone or through heavy-run. Undefined whenever the command could run anything more.
 */
export function suiteRunOf(command: string, rootDir: string, wholePassed: readonly string[]): string | undefined {
  const reading = readCommand(command.trim(), rootDir);
  if (reading.unreadable.length > 0 || reading.redirections.length > 0 || Object.keys(reading.values).length > 0) return undefined;
  const list = reading.list;
  const last = list[list.length - 1];
  const leading = list.slice(0, -1);
  if (last?.run === undefined || last.negated || last.operator !== null || last.keywords !== undefined) return undefined;
  if (leading.length > 1 || leading.some((part) => part.run?.program !== "cd" || part.operator !== "&&" || part.negated || part.keywords !== undefined)) return undefined;
  const run = testRunOf(last.run, rootDir);
  if (run === null) return undefined;
  const [program, ...words] = run.words;
  const isSuiteItself = program === "npx" && words.join(" ") === "jest";
  const prefix = program !== "npm" || words.length !== 3 ? undefined : words[0] === "test" && words[1] === "--prefix" ? words[2] : words[0] === "--prefix" && words[2] === "test" ? words[1] : undefined;
  const isTestScript = program === "npm" && (words.join(" ") === "test" || prefix !== undefined);
  if (!isSuiteItself && !isTestScript) return undefined;
  const folder = prefix === undefined ? run.folder : resolve(run.folder, prefix);
  const ran = wholePassed.find((packageDir) => resolve(packageDir) === folder);
  if (ran === undefined) return undefined;
  return isSuiteItself || testScriptIsTheSuite(ran) ? ran : undefined;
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
  const checked = answer(subject, checks);
  if (!checked.closes || request.behaviour === undefined) return checked;

  const proving = (): Promise<ProofOutcome> =>
    proveWithout(
      {
        rootDir: deps.context.rootDir,
        codebasesDir: deps.context.codebasesDir,
        projectDir: request.projectDir ?? deps.context.rootDir,
        verify: request.verify,
        claimed: request.claimed,
        behaviour: request.behaviour as TaskBehaviour,
        scratchDir: deps.scratchDir,
        ...(request.saidAtClose === undefined ? {} : { saidAtClose: request.saidAtClose }),
      },
      { runJob: deps.runJob, runCommand: (command, cwd) => deps.runVerify(command, cwd) },
    );
  const held = await holding(deps, request.project, `the proof without the work of task ${request.taskId}`, proving);
  if ("running" in held) return answer(subject, { ...checks, notStarted: `the proof was not run without the work because a check is already running in codebases/${request.project}: ${describeCheck(held.running)}` });
  const proof = held.done;
  if (!proof.closes) return { closes: false, checks, message: `${subject} stays open: ${proof.reason}.` };
  const weakened = await weakerSinceClaim(request.claimed, deps.context.codebasesDir);
  const named = weakened.length === 0 ? {} : { weakened };
  return { ...checked, message: `${checked.message} How it was proven: ${describeProof(proof.record)}${weakened.length === 0 ? "" : ` ${describeWeaker(weakened)}`}`, proof: proof.record, ...named };
}

/** What the end of a plan shows the person and the second reader: each part of done with what proved it, and what each task's close left to read. */
export interface PlanProofs {
  entries: { outcome: string; provenBy: string }[];
  onceOnly: { task: string; why: string }[];
  saidAtClose: { task: string; kind: string; reason: string }[];
  weakened: (WeakerTest & { task: string })[];
  /** Tasks whose aim waits for the second reader's look. */
  aimsToRead: { task: string; aim: string }[];
}

interface ClosedTask {
  proof?: ProofRecord;
  weakened?: WeakerTest[];
}

/** The list the close of a plan answers with, from its Done When and what its tasks' closes kept; `lookedOn` is the day of the person's yes to the looks. */
export function planProofs(doneWhen: readonly DoneWhenEntry[], tasks: Record<string, ClosedTask>, aims: Record<string, string | undefined>, lookedOn?: string): PlanProofs {
  const entries = doneWhen.map((entry) => ({
    outcome: entry.outcome,
    provenBy:
      entry.command !== undefined
        ? `the command passed on the finished work: ${entry.command}`
        : entry.look !== undefined
          ? `${lookedOn === undefined ? "waits for the person" : `seen by the person on ${lookedOn}`}: open ${entry.look.open}; see ${entry.look.see}`
          : "names no command and no look (a plan from before): judged by the person",
  }));
  const closed = Object.entries(tasks).filter(([, entry]) => entry.proof !== undefined || entry.weakened !== undefined);
  return {
    entries,
    onceOnly: closed.flatMap(([task, entry]) => (entry.proof?.parts ?? []).filter((part) => part.shown === "once-only").map((part) => ({ task, why: part.evidence }))),
    saidAtClose: closed.flatMap(([task, entry]) => (entry.proof?.saidAtClose === undefined ? [] : [{ task, kind: entry.proof.kind, reason: entry.proof.saidAtClose }])),
    weakened: closed.flatMap(([task, entry]) => (entry.weakened ?? []).map((weaker) => ({ task, ...weaker }))),
    aimsToRead: closed.flatMap(([task, entry]) => (entry.proof?.aim === "second reader" ? [{ task, aim: aims[task] ?? "(the aim is not in the plan)" }] : [])),
  };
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
  const wholePassed = request.files.length > 0 && (await hasCodebase(deps, request.project)) ? await runTests("suite", { project: request.project, all: true }, "plan", undefined, deps, checks) : [];
  if (checks.notStarted !== undefined || checks.failed.length > 0) return answer(subject, checks);
  // A command that an entry and an invariant share runs once, on the same finished work.
  const once = (request.commands ?? []).filter((entry, index, all) => all.findIndex((other) => other.command.trim() === entry.command.trim()) === index);
  for (const entry of once) {
    const suite = suiteRunOf(entry.command, deps.context.rootDir, wholePassed);
    if (suite !== undefined) {
      checks.passed.push({ ...entry, provenBy: `the whole suite of ${relative(deps.context.codebasesDir, suite) || "the codebase"} passed just before on the same work, and this command runs the same tests` });
      continue;
    }
    checks.ran.push(entry);
    const result = await deps.runVerify(entry.command, deps.context.rootDir);
    if (result.exitCode === EXIT_WAIT_FAILED) return answer(subject, { ...checks, notStarted: CANNOT_START });
    if (result.exitCode === 0) checks.passed.push(entry);
    else checks.failed.push({ ...entry, exitCode: result.exitCode, failing: parseTestOutput(result.output).failingTests });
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
