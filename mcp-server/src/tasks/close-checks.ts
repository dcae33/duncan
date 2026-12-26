import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { CHECK_KIND, type HeavyJobEntry, listJobsOf, registerJob, removeJob, startHeartbeat, withRegistryLock } from "../heavy/registry.js";
import { EXIT_ENDED, EXIT_WAIT_FAILED, type HeavyRunDeps } from "../heavy/run.js";
import { parseTestOutput } from "../heavy/results.js";
import { type PackagePlan, type TestsForContext, type TestsForInput, TestsForRefusal, answerFor, findPackage, planTestsFor } from "../tests-for/command.js";
import { type Copies, openPlaces } from "../tests-for/copies.js";
import { type JudgeDeps, type Verdict, isOutsideTask, judgeFailures } from "../tests-for/judge.js";
import type { KnownFailureDoor } from "../tests-for/known-failures.js";
import { failingTestFiles } from "../tests-for/missed.js";
import { type JobRunner, type RunnerResult, heavyJobRunner, runPlan } from "../tests-for/run.js";
import { type CommandTests, buildIsDue, modifiedTime, suiteRunOf, testsRunBy } from "../tests-for/whole-pass.js";
import { readState, diffStates } from "../tests-for/change.js";
import { GitWithheld } from "../utils/own-git.js";
import { emptyMemory, memoryFor, readPassed, updatePassed, withOwn, type FileState } from "../tests-for/passed.js";
import { bashStart } from "../utils/windows.js";
import { type ClaimedState, type KeptRepository, keptFolder, unchangedSinceClaim } from "./claimed-state.js";
import { readTestMap } from "../tests-for/map.js";
import type { DoneWhenEntry } from "../templates/plan.js";
import type { TaskBehaviour } from "./plan-fields.js";
import { type ProofOutcome, type ProofRecord, describeProof, proveWithout } from "./proof-without.js";
import { type WeakerTest, describeWeaker, weakerSinceClaim } from "./weaker-tests.js";

/**
 * The checks of a close: a task is done only when its own verify command and the tests of its change
 * pass, and a milestone only when the whole suite does. A failing test that Duncan judges as not
 * caused by the work (flaky, or broken before it) does not hold the close, and the answer names it.
 * Nothing here decides alone: the runners and the judgement are passed in, so a test stands in for
 * them. A runner that cannot start leaves the close open, since a close is never unchecked. A check
 * holds an entry in the registry of heavy jobs for its whole length, so no moment between its runs
 * reads as free, and a second check of the same folder does not start beside it. The folder is the
 * working copy the plan's tasks name, else codebases.
 */

export type CheckKind = "verify" | "tests" | "suite" | "done-when" | "invariant";

export interface CheckedCommand {
  check: CheckKind;
  /** The command line that runs the check again. */
  command: string;
  /** Why it passed without being run: what ran the same on the same work. */
  provenBy?: string;
  /** The test files left out of this run, which the task's command ran and passed on the same files. */
  leftOut?: string[];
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
  /** Where the map runs the whole suite at night and at a release: what was not run here, and when it last passed. */
  wholeSuite?: string;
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
  /** The working copies the plan's tasks name for this task; without them codebases is read. */
  copies?: Copies[];
  /** The task's posture when it stands above standard, and the files the plan names for it. */
  posture?: "review" | "driver";
  files?: string[];
}

export interface MilestoneChecksRequest {
  project: string;
  milestone: string;
  /** The files the plan's tasks name in the project's codebase, from its folder. */
  files: string[];
  /** The working copies the plan's tasks name; without them codebases is read. */
  copies?: Copies[];
  /** The commands of the plan's Done When and its invariants, run once each after the suite. */
  commands?: PlanCommand[];
  /** The project's folder, where its test map lies. */
  projectDir?: string;
  /** The files of each repository as they were at the plan's first claim of them. */
  since?: KeptRepository[];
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

/** How the reason begins when another check holds the folder. */
export const CHECK_RUNNING = "the tests were not run because a check is already running in";

/** Another check running in a folder that a check of this project would hold, in words, or null. */
export function checkRunning(deps: CloseChecksDeps, project: string): string | null {
  if (deps.registryDir === undefined) return null;
  const registryDir = deps.registryDir;
  for (const folder of foldersOf(deps, project)) {
    const running = listJobsOf(registryDir, folder).find((entry) => entry.kind === CHECK_KIND && entry.cwd === folder);
    if (running !== undefined) return `${CHECK_RUNNING} ${relative(deps.context.rootDir, folder)}: ${describeCheck(running)}`;
  }
  return null;
}

const UNCHANGED_SINCE_CLAIM = "nothing in the repositories changed since the task was claimed";
const isUnchanged = (entry: CheckedCommand): boolean => entry.provenBy === UNCHANGED_SINCE_CLAIM;

const emptyChecks = (): ChecksField => ({ ran: [], passed: [], failed: [], outside: [] });

const inPlace = (deps: CloseChecksDeps, copies: Copies): CloseChecksDeps => ({ ...deps, context: { ...deps.context, copies } });

/** The folders a check of a project works in, and holds while it does. */
const foldersOf = (deps: CloseChecksDeps, project: string): string[] =>
  deps.context.copies === undefined || deps.context.copies.size === 0 ? [join(deps.context.codebasesDir, project)] : [...deps.context.copies.values()];

const testsForCommand = (deps: CloseChecksDeps, input: TestsForInput): string => {
  const copy = [...(deps.context.copies?.values() ?? [])][0];
  const folder = copy === undefined ? {} : { folder: relative(deps.context.rootDir, copy) || "." };
  return `node ${deps.context.cliPath} tests-for ${JSON.stringify({ ...input, ...folder, run: true })}`;
};

async function hasCodebase(deps: CloseChecksDeps, project: string): Promise<boolean> {
  return stat(join(deps.context.codebasesDir, project)).then((entry) => entry.isDirectory(), () => false);
}

const describeCheck = (entry: HeavyJobEntry): string => `${entry.argv.join(" ")}, started at ${entry.startedAt}`;

/** The check's own entry for each folder it works in, or the entry of another check already running in one. */
function holdCheck(registryDir: string, folders: string[], argv: string[]): { held: HeavyJobEntry[] } | { running: HeavyJobEntry; folder: string } {
  return withRegistryLock(registryDir, () => {
    for (const folder of folders) {
      const running = listJobsOf(registryDir, folder).find((entry) => entry.kind === CHECK_KIND && entry.cwd === folder);
      if (running !== undefined) return { running, folder };
    }
    return { held: folders.map((folder) => registerJob(registryDir, { argv, cwd: folder, kind: CHECK_KIND, estimatedPeakMb: 0, shard: null })) };
  });
}

/** Runs a part of a check under the check's own entries, which are removed on every way out; the entry of another check, when one runs there. */
async function holding<T>(deps: CloseChecksDeps, project: string, label: string, run: () => Promise<T>): Promise<{ done: T } | { running: HeavyJobEntry; where: string }> {
  if (deps.registryDir === undefined) return { done: await run() };
  const registryDir = deps.registryDir;
  const hold = holdCheck(registryDir, foldersOf(deps, project), [label]);
  if ("running" in hold) return { running: hold.running, where: relative(deps.context.rootDir, hold.folder) };
  const stopHeartbeat = startHeartbeat(registryDir, () => hold.held);
  try {
    return { done: await run() };
  } finally {
    stopHeartbeat();
    for (const entry of hold.held) removeJob(registryDir, entry.id);
  }
}

/** What a task's command is about to run: for each package, the tests it names and the files as they are before it. */
type Covered = Map<string, { tests: CommandTests["tests"]; state: FileState }>;

/**
 * Reads what the command will run, and builds first where the map asks for a build that is due, so that
 * what the command runs is run on the work and not on an old build.
 */
async function prepareCovered(command: string, deps: CloseChecksDeps): Promise<Covered> {
  const covered: Covered = new Map();
  for (const run of testsRunBy(command, deps.context.rootDir)) {
    const found = await findPackage(run.folder, deps.context).catch(() => null);
    if (found === null) continue;
    let state = await readState(found.repositoryDir);
    const memory = memoryFor((await readPassed(deps.context.rootDir, found.project))[found.path] ?? emptyMemory(), state, found.copy);
    if (found.map?.build !== undefined && (await buildIsDue({ ...found, state, memory }, modifiedTime))) {
      const startedAt = (deps.context.now ?? (() => new Date()))().toISOString();
      if ((await deps.runJob(found.map.build, found.packageDir, "build")).exitCode !== 0) continue;
      await updatePassed(deps.context.rootDir, found.project, found.path, (before) => withOwn(before, found.copy, { builtAt: startedAt }));
      state = await readState(found.repositoryDir);
    }
    const earlier = covered.get(found.packageDir);
    const tests = run.tests === "all" || earlier?.tests === "all" ? "all" : [...(earlier?.tests ?? []), ...run.tests];
    covered.set(found.packageDir, { tests, state });
  }
  return covered;
}

/** Takes out of each package's run what the command ran and passed, where the files are still those it ran on. */
async function leaveOutCovered(packages: PackagePlan[], covered: Covered): Promise<void> {
  for (const plan of packages) {
    const ran = covered.get(plan.packageDir);
    if (ran === undefined || plan.toRun === null) continue;
    const { added, changed, removed } = diffStates(ran.state, plan.state);
    if (added.length + changed.length + removed.length > 0 || (await buildIsDue(plan, modifiedTime))) continue;
    if (ran.tests === "all") {
      plan.proven = plan.picks?.picks.map((pick) => pick.test) ?? [];
      plan.toRun = null;
    } else if (plan.toRun !== "all") {
      const proven = plan.toRun.filter((test) => ran.tests.includes(test));
      if (proven.length === 0) continue;
      const rest = plan.toRun.filter((test) => !ran.tests.includes(test));
      plan.proven = proven;
      plan.toRun = rest.length === 0 ? null : rest;
    }
  }
}

/** Runs the tests under the check's entry; the folders of the packages whose whole suite passed, or stood on files unchanged since it passed. */
async function runTests(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField, covered: Covered = new Map()): Promise<string[]> {
  const held = await holding(deps, input.project, `the ${check} of ${task === undefined ? input.project : `task ${task}`}`, () => runAndJudge(check, input, door, task, deps, checks, covered));
  if (!("running" in held)) return held.done;
  checks.notStarted = `${CHECK_RUNNING} ${held.where}: ${describeCheck(held.running)}`;
  return [];
}

/** Runs the package's picks or the whole suite, judges what failed, and adds the result to the checks. */
async function runAndJudge(check: "tests" | "suite", input: TestsForInput, door: KnownFailureDoor, task: string | undefined, deps: CloseChecksDeps, checks: ChecksField, covered: Covered): Promise<string[]> {
  let entry: CheckedCommand = { check, command: testsForCommand(deps, input) };
  let plan: Awaited<ReturnType<typeof planTestsFor>>;
  try {
    plan = await planTestsFor(input, deps.context);
  } catch (error) {
    if (!(error instanceof TestsForRefusal)) throw error;
    checks.notStarted = error.message;
    return [];
  }
  // Where only the plan's change is picked, the check is the tests', and its own command line runs them again.
  const planChange = plan.packages.length > 0 && plan.packages.every((candidate) => candidate.planChange === true && candidate.toRun !== "all");
  if (planChange) entry = { check: "tests", command: plan.packages.flatMap((candidate) => answerFor(candidate, deps.context.cliPath).command ?? []).join(" && ") || entry.command };
  await leaveOutCovered(plan.packages, covered);
  const leftOut = plan.packages.flatMap((candidate) => candidate.proven ?? []);
  const provenBy = `the task's command ran ${leftOut.join(", ")} and passed on the same files`;
  if (leftOut.length > 0 && plan.packages.some((candidate) => candidate.toRun !== null)) entry.leftOut = leftOut;
  const outcome = await runPlan(plan, { rootDir: deps.context.rootDir, cliPath: deps.context.cliPath, runJob: deps.runJob, say: deps.say });
  const cleared = outcome.packages.flatMap((candidate) => (candidate.cleared ?? []).map((test) => `${candidate.package}: ${test}`));
  if (cleared.length > 0) checks.cleared = cleared;
  const wholePassed =
    input.all !== true ? [] : plan.packages.filter((candidate, at) => outcome.packages[at]?.passed === true && (candidate.toRun === "all" || candidate.nothingChanged?.since != null)).map((candidate) => candidate.packageDir);
  // Nothing ran: when the files are unchanged since the tests passed, that pass stands.
  if (outcome.packages.every((candidate) => candidate.ran === "nothing" && candidate.passed)) {
    if (leftOut.length > 0) checks.passed.push({ ...entry, provenBy });
    else if (plan.packages.some((candidate) => candidate.nothingChanged?.since != null)) checks.passed.push(entry);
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
    // Asked first: all its tests may have passed. A second run of the failing ones alone would not show what kept it open.
    if (package_ !== undefined && result.build !== "failed" && result.exitCode === EXIT_ENDED) {
      failing.push(`${result.package}: the run was ended and is no pass${files.length === 0 ? "" : `, with ${files.join(", ")} failing`}`);
      continue;
    }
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
  const ran = checks.passed.filter((entry) => !isUnchanged(entry));
  const what = ran.length === 0 ? "nothing to run" : `${[...new Set(ran.map((entry) => entry.check))].join(" and ")} passed`;
  const elsewhere = checks.wholeSuite === undefined ? "" : ` ${checks.wholeSuite}`;
  return { closes: true, checks, message: `${subject} closes: ${what}.${describeOutside(checks)}${describeProvenBy(checks)}${describeCleared(checks)}${elsewhere}` };
}

const describeProvenBy = (checks: ChecksField): string =>
  checks.passed
    .filter((entry) => entry.provenBy !== undefined || entry.leftOut !== undefined)
    .map((entry) => {
      if (entry.leftOut !== undefined) return ` Not run again: ${entry.leftOut.join(", ")}, which the task's command ran and passed on the same files.`;
      return isUnchanged(entry) ? ` The tests were not run: ${UNCHANGED_SINCE_CLAIM}.` : ` The ${entry.check} command ${entry.command} was not run again: ${entry.provenBy}.`;
    })
    .join("");

export async function checkTask(request: TaskChecksRequest, deps: CloseChecksDeps): Promise<CloseChecked> {
  const subject = `Task ${request.taskId}`;
  const checks = emptyChecks();
  return unlessWithheld(subject, checks, () => taskChecks(request, subject, checks, deps));
}

/** A check that needs git where it is not run stays open with the reason, whatever passed before. */
async function unlessWithheld(subject: string, checks: ChecksField, action: () => Promise<CloseChecked>): Promise<CloseChecked> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof GitWithheld)) throw error;
    checks.notStarted = error.message;
    return answer(subject, checks);
  }
}

async function taskChecks(request: TaskChecksRequest, subject: string, checks: ChecksField, deps: CloseChecksDeps): Promise<CloseChecked> {
  let places: Copies[] = request.copies ?? [new Map()];
  let covered: Covered = new Map();
  if (request.verify.trim() !== "") {
    if (await hasCodebase(deps, request.project)) covered = await prepareCovered(request.verify, deps);
    const entry: CheckedCommand = { check: "verify", command: request.verify };
    checks.ran.push(entry);
    const result = await deps.runVerify(request.verify, deps.context.rootDir);
    if (result.exitCode === EXIT_WAIT_FAILED) return answer(subject, { ...checks, notStarted: CANNOT_START });
    if (result.exitCode !== 0) return answer(subject, { ...checks, failed: [{ ...entry, exitCode: result.exitCode, failing: parseTestOutput(result.output).failingTests }] });
    checks.passed.push(entry);
  }
  if (await hasCodebase(deps, request.project)) {
    const input = { project: request.project };
    for (const copies of places) {
      const there = inPlace(deps, copies);
      if (await unchangedSinceClaim(request.claimed, there.context, request.project)) checks.passed.push({ check: "tests", command: testsForCommand(there, input), provenBy: UNCHANGED_SINCE_CLAIM });
      else await runTests("tests", input, "task", request.taskId, there, checks, covered);
      if (checks.notStarted !== undefined) break;
    }
  }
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
        copies: places[0],
        ...(request.posture === undefined ? {} : { posture: request.posture }),
        ...(request.files === undefined ? {} : { files: request.files }),
        behaviour: request.behaviour as TaskBehaviour,
        scratchDir: deps.scratchDir,
        ...(request.saidAtClose === undefined ? {} : { saidAtClose: request.saidAtClose }),
      },
      { runJob: deps.runJob, runCommand: (command, cwd) => deps.runVerify(command, cwd) },
    );
  const held = await holding(inPlace(deps, places[0]), request.project, `the proof without the work of task ${request.taskId}`, proving);
  if ("running" in held) return answer(subject, { ...checks, notStarted: `the proof was not run without the work because a check is already running in ${held.where}: ${describeCheck(held.running)}` });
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
  /** Tasks whose proof was not run a second time, since nothing asked for it. */
  notAsked?: string[];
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
  const notAsked = closed.flatMap(([task, entry]) => ((entry.proof?.parts ?? []).some((part) => part.shown === "not-asked") ? [task] : []));
  return {
    entries,
    ...(notAsked.length === 0 ? {} : { notAsked }),
    onceOnly: closed.flatMap(([task, entry]) => (entry.proof?.parts ?? []).filter((part) => part.shown === "once-only").map((part) => ({ task, why: part.evidence }))),
    saidAtClose: closed.flatMap(([task, entry]) => (entry.proof?.saidAtClose === undefined ? [] : [{ task, kind: entry.proof.kind, reason: entry.proof.saidAtClose }])),
    weakened: closed.flatMap(([task, entry]) => (entry.weakened ?? []).map((weaker) => ({ task, ...weaker }))),
    aimsToRead: closed.flatMap(([task, entry]) => (entry.proof?.aim === "second reader" ? [{ task, aim: aims[task] ?? "(the aim is not in the plan)" }] : [])),
  };
}

/**
 * The tests of a project's change, as at a close but with no task: what a hook runs before an agent reports.
 * With files named, from the codebase folder, those are the change in place of what differs since the last pass.
 */
export async function checkChange(project: string, deps: CloseChecksDeps, files?: string[]): Promise<CloseChecked> {
  const checks = emptyChecks();
  const subject = `The change of ${project}`;
  return unlessWithheld(subject, checks, () => changeChecks(project, subject, checks, deps, files));
}

async function changeChecks(project: string, subject: string, checks: ChecksField, deps: CloseChecksDeps, files?: string[]): Promise<CloseChecked> {
  if (await hasCodebase(deps, project)) {
    for (const copies of deps.context.copies === undefined ? await openPlaces(project, deps.context) : [deps.context.copies]) {
      await runTests("tests", { project, ...(files === undefined ? {} : { files }) }, "hook", undefined, inPlace(deps, copies), checks);
      if (checks.notStarted !== undefined) break;
    }
  }
  return answer(subject, checks);
}

/** What a plan's end says where the map runs the whole suite elsewhere: whether it ran now, and when it last passed. */
async function saidOfWholeSuite(project: string, since: ReadonlyMap<string, string>, deps: CloseChecksDeps): Promise<string> {
  const plan = await planTestsFor({ project, all: true }, deps.context).catch(() => null);
  if (plan === null) return "When the whole suite last passed could not be read.";
  const said: string[] = [];
  for (const candidate of plan.packages) {
    if (candidate.map?.wholeSuite === undefined) continue;
    const passes = [candidate.memory.whole, ...(plan.passed[candidate.path]?.wholes ?? []), plan.passed[candidate.path]?.whole].filter((state) => state !== undefined);
    const last = passes.sort((a, b) => b.at.localeCompare(a.at))[0];
    const onThis = passes.some((state) => Object.values(diffStates(state.files, candidate.state)).every((paths) => paths.length === 0));
    const when = last === undefined ? "it has never passed on record" : onThis ? `it passed on this state, last on ${last.at}` : `it last passed on ${last.at}, on an earlier state`;
    if (!since.has(candidate.repositoryDir)) {
      said.push(`${candidate.path}: the state at the plan's first claim was not kept, so the whole suite was asked for here; ${when}.`);
    } else {
      said.push(`${candidate.path}: the whole suite runs at night and at a release, not at this close, which ran the tests of the plan's change; ${when}.`);
    }
  }
  return said.join(" ");
}

export async function checkMilestone(request: MilestoneChecksRequest, deps: CloseChecksDeps): Promise<CloseChecked> {
  const subject = `Milestone ${request.milestone}`;
  const checks = emptyChecks();
  return unlessWithheld(subject, checks, () => milestoneChecks(request, subject, checks, deps));
}

async function milestoneChecks(request: MilestoneChecksRequest, subject: string, checks: ChecksField, deps: CloseChecksDeps): Promise<CloseChecked> {
  const wholePassed: string[] = [];
  if (await hasCodebase(deps, request.project)) {
    const lined = request.projectDir === undefined ? false : ((await readTestMap(request.projectDir).catch(() => null))?.repositories.some((entry) => entry.wholeSuite !== undefined) ?? false);
    const since = new Map((request.since ?? []).map((kept) => [keptFolder(deps.context.codebasesDir, kept), kept.tree]));
    for (const copies of request.copies ?? [new Map<string, string>()]) {
      if (request.files.length === 0 && copies.size === 0) continue;
      const there = inPlace(deps, copies);
      if (lined) there.context.since = since;
      wholePassed.push(...(await runTests("suite", { project: request.project, all: true }, "plan", undefined, there, checks)));
      if (lined) checks.wholeSuite = await saidOfWholeSuite(request.project, since, there);
      if (checks.notStarted !== undefined) break;
    }
  }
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
    const { program, args, environment } = bashStart(command);
    const child = spawn(program, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: environment });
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
