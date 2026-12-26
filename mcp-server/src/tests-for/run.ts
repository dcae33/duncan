import { ROOT_OVERRIDE_ENV } from "../config-root.js";
import { type HeavyRunDeps, formatSummary, runHeavy } from "../heavy/run.js";
import { type PackageAnswer, type PackagePlan, type TestsForAnswer, type TestsForContext, type TestsForPlan, answerFor, parseTestsForInput, planTestsFor, runCommand } from "./command.js";
import { filesChangedSince } from "./judge.js";
import { type MissedTests, findMissed, missedLine } from "./missed.js";
import { updatePassed, withOwn, withPass } from "./passed.js";
import { STARTED_SESSION_VARIABLE, WRITES_NOTHING_VARIABLE } from "./send-back.js";
import { buildIsDue, clearedLine, modifiedTime, rememberWholePass } from "./whole-pass.js";

/**
 * Running what tests-for picked: through the heavy-job runner, after the build where the map names
 * one and a file it builds from is newer than the last build this command made. Packages run one
 * after the other. A pass keeps the state of the files as it was read before the run, so a file
 * changed while the tests ran is tested the next time; a failure keeps the earlier state. A whole run
 * that passes on files that did not change while it ran takes the package's known failures off.
 */

export interface RunnerResult {
  exitCode: number;
  /** Everything the job wrote, as the runner passed it through. */
  output: string;
}

/** Runs one job through the heavy-job runner; the tests of this module stand in for it. */
export type JobRunner = (command: string[], cwd: string, kind: "build" | "test", limitMinutes?: number) => Promise<RunnerResult>;

export interface RunContext {
  rootDir: string;
  cliPath: string;
  runJob: JobRunner;
  /** Where tests-for's own lines go, before and after the runner's output. */
  say?: (line: string) => void;
  now?: () => Date;
  /** The newest change time of a file, or null when it cannot be read. */
  modifiedAt?: (path: string) => Promise<number | null>;
}

export interface PackageOutcome {
  package: string;
  /** What was run: the picks, the whole suite, or nothing. */
  ran: "picks" | "whole" | "nothing";
  build: "built" | "fresh" | "failed" | "none";
  exitCode: number;
  passed: boolean;
  /** After a whole run that failed: the failing test files no pick had chosen. */
  missed?: MissedTests;
  /** After a whole run that passed: the test files taken off the known failures. */
  cleared?: string[];
}

export interface RunOutcome {
  exitCode: number;
  packages: PackageOutcome[];
}

/**
 * The variables a hook's environment adds and a person's terminal lacks: the host's folder of the
 * project, the root Duncan's hooks export from it, and the two marks of a session Duncan started. The jobs
 * of tests-for and of a close run without them, so a test gives the same result from every door.
 */
export const HOOK_VARIABLES = ["CLAUDE_PROJECT_DIR", ROOT_OVERRIDE_ENV, STARTED_SESSION_VARIABLE, WRITES_NOTHING_VARIABLE] as const;

/** Set by the night for its free jobs: when the job has to have ended. A test run does not inherit it. */
export const NIGHT_ENDS_VARIABLE = "DUNCAN_NIGHT_ENDS";

/** An environment as given, less the hook's variables. */
export function withoutHookVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = { ...env };
  for (const name of [...HOOK_VARIABLES, NIGHT_ENDS_VARIABLE]) delete kept[name];
  return kept;
}

/** The job runner of the command: the heavy-job runner's own function, its output passed through and kept. */
export function heavyJobRunner(deps: HeavyRunDeps, write: (text: string) => void, env: NodeJS.ProcessEnv = process.env): JobRunner {
  return async (command, cwd, kind, limitMinutes) => {
    let output = "";
    const take = (text: string): void => {
      output += text;
      write(text);
    };
    const summary = await runHeavy(
      { command, cwd, kind, timeoutMinutes: 30, ...(limitMinutes === undefined ? {} : { limitMinutes }), env: withoutHookVariables(env) },
      { ...deps, print: (line) => take(`${line}\n`), sink: { stdout: take, stderr: take } },
    );
    take(`${formatSummary(summary)}\n`);
    return { exitCode: summary.exitCode, output };
  };
}

export async function runPackage(plan: PackagePlan, project: string, context: RunContext): Promise<{ outcome: PackageOutcome; output: string }> {
  const now = context.now ?? (() => new Date());
  const head = { package: plan.path };
  const toRun = plan.toRun;
  if (toRun === null) {
    // Everything picked was proven elsewhere on these files, which is a pass of the change like a run here.
    if (plan.proven !== undefined) await rememberPicks(plan, project, context, true);
    return { outcome: { ...head, ran: "nothing", build: "none", exitCode: 0, passed: true }, output: "" };
  }

  let build: PackageOutcome["build"] = plan.map?.build === undefined ? "none" : "fresh";
  if (plan.map?.build !== undefined && (await buildIsDue(plan, context.modifiedAt ?? modifiedTime))) {
    const startedAt = now().toISOString();
    const built = await context.runJob(plan.map.build, plan.packageDir, "build");
    // The build is remembered from when it started, so a file changed while it ran is built again.
    if (built.exitCode === 0) {
      await updatePassed(context.rootDir, project, plan.path, (memory) => withOwn(memory, plan.copy, { builtAt: startedAt }));
      build = "built";
    } else {
      await rememberPicks(plan, project, context, false);
      return { outcome: { ...head, ran: "nothing", build: "failed", exitCode: built.exitCode, passed: false }, output: built.output };
    }
  }

  const command = runCommand(plan);
  if (command === null) throw new Error("a package with picks has a command");
  const result = await context.runJob(command, plan.packageDir, "test");
  const passed = result.exitCode === 0;
  const pickedSince = [...plan.memory.picksSinceWhole, ...(plan.picks?.picks.map((entry) => entry.test) ?? [])];
  const missed = toRun === "all" && !passed ? findMissed({ package: plan.path, output: result.output, pickedSince, lastWhole: plan.memory.whole?.files, current: plan.state }) : null;
  if (missed !== null) context.say?.(missedLine(missed));
  const cleared = await rememberPicks(plan, project, context, passed);
  if (cleared.length > 0) context.say?.(`tests-for: ${clearedLine(plan.path, cleared)}`);
  return {
    outcome: { ...head, ran: toRun === "all" ? "whole" : "picks", build, exitCode: result.exitCode, passed, ...(missed === null ? {} : { missed }), ...(cleared.length === 0 ? {} : { cleared }) },
    output: result.output,
  };
}

/**
 * Keep what a run teaches, read before it started: the picks, and on a pass the state of the files. A
 * whole run that passed counts only when the files did not change while it ran, and then takes the
 * package's known failures off; the answer is the test files taken off.
 */
async function rememberPicks(plan: PackagePlan, project: string, context: RunContext, passed: boolean): Promise<string[]> {
  const at = (context.now ?? (() => new Date()))().toISOString();
  const whole = plan.toRun === "all";
  const counts = passed && plan.coversChange && (!whole || (await filesChangedSince(plan.repositoryDir, plan.state))?.length === 0);
  const picked = plan.picks?.picks.map((entry) => entry.test) ?? (Array.isArray(plan.toRun) ? plan.toRun : []);
  const state = { at, files: plan.state, ...(Object.keys(plan.withoutVersion).length === 0 ? {} : { withoutVersion: plan.withoutVersion }) };
  if (counts && whole) return rememberWholePass(context.rootDir, project, plan.path, state, plan.copy);
  await updatePassed(context.rootDir, project, plan.path, (memory) => {
    const since = [...new Set([...memory.picksSinceWhole, ...picked])].sort();
    const next = { ...withOwn(memory, plan.copy, { lastPicks: plan.toRun === "all" ? null : plan.toRun }), picksSinceWhole: since };
    return counts ? withPass(next, state) : next;
  });
  return [];
}

/** Run the plan's packages one after the other; the exit code is the first failure's. */
export async function runPlan(plan: TestsForPlan, context: RunContext): Promise<RunOutcome & { outputs: Map<string, string> }> {
  const packages: PackageOutcome[] = [];
  const outputs = new Map<string, string>();
  for (const entry of plan.packages) {
    context.say?.(`tests-for: ${entry.path}${entry.copy === undefined ? "" : ` in ${entry.copy}`}: ${answerFor(entry, context.cliPath).message}`);
    const { outcome, output } = await runPackage(entry, plan.project, context);
    packages.push(outcome);
    outputs.set(entry.path, output);
  }
  const failed = packages.find((entry) => !entry.passed);
  return { exitCode: failed?.exitCode ?? 0, packages, outputs };
}

export interface TestsForRunAnswer extends TestsForAnswer {
  exitCode: number;
  packages: (PackageAnswer & { outcome?: PackageOutcome })[];
}

/** The command with run: pick, run what was picked, remember, and answer with the picks and what happened. */
export async function testsForRun(data: unknown, context: TestsForContext, runner: Pick<RunContext, "runJob" | "say" | "now" | "modifiedAt">): Promise<TestsForRunAnswer> {
  const input = parseTestsForInput(data);
  const plan = await planTestsFor(input, context);
  const outcome = await runPlan(plan, { rootDir: context.rootDir, cliPath: context.cliPath, ...runner });
  const packages = plan.packages.map((entry, at) => ({ ...answerFor(entry, context.cliPath), outcome: outcome.packages[at] }));
  return { project: plan.project, packages, exitCode: outcome.exitCode, ...(packages.length === 0 ? { message: "Nothing changed in a package of this project" } : {}) };
}
