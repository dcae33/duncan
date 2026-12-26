import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONVERSATION_PLACEHOLDER, totalTokens, type HelperAgents } from "./agent.js";
import { commitMade, deriveFigures, type Figure } from "./figures.js";
import { gradeQuestion, gradedParts, type CodeTask, type Grade } from "./grade.js";
import { AGENT_DIFF_FILE, AGENT_PID_FILE, gradeCode, type CodeGrade } from "./grade-code.js";
import { installInterruptHandlers, interruption } from "../utils/process-group.js";
import { runsOutsideForTests, type ModelInstall } from "../models/session.js";
import { checkRefusal } from "./task-check.js";
import { PILLAR_IDS, loadPillars, type PillarId } from "./pillars.js";
import { PLANS_DIR, placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import {
  FULL_CONFIGURATION,
  PILLARS_TOKEN,
  decidePillarRound,
  generatePillarConfiguration,
  offConfigurationName,
  pillarOfConfigurationName,
  type PillarLine,
} from "./pillar-round.js";
import {
  ANSWER_CAP_CHARS,
  RECORD_SCHEMA_VERSION,
  medianTokens,
  readRecords,
  recordExists,
  writeRecord,
  inWords,
  type RunRecord,
} from "./records.js";
import { BenchmarkError, assertRunsRootIsolated, buildRunDirectory, dependencyFolders, dropStart, ensureHarnessBuild, headCommit, laySettings, linkedPaths, type LinkedDependencies } from "./run-dir.js";
import { workThrough, type Work } from "./sessions.js";
import { readComparison, type Comparison } from "./verdict.js";
import { fingerprintSide, holdingsOf, type PlannedSide } from "./side.js";
import { HEAD_COMMIT, loadConfigurations, loadTasks, type Configuration, type Task, type TaskSource } from "./schema.js";
import { writePlain } from "../utils/plain-write.js";
import { removeTree } from "../utils/remove-tree.js";

/**
 * A benchmark round in two steps. The plan step validates the inputs, writes the round plan with its
 * estimate and starts nothing. The run step takes a plan id, which only the plan step produces, so
 * model tokens are never spent by a call that has not first been shown what it will cost.
 */

export { PLANS_DIR };
export const DEFAULT_REPEATS = 3;
export const MAX_REPEATS = 20;
export const PLAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PlannedRun {
  task: string;
  configuration: string;
  repeat: number;
  /** The sources the run will export, with a harness head resolved to its sha, so the plan runs what it showed. */
  sources: TaskSource[];
}

export interface RoundPlan {
  planId: string;
  createdAt: string;
  /** Set when a task has a harness source or a pillar round is planned. */
  harnessCommit?: string;
  /** The version of the engine in use, where there is no harness commit. */
  engineVersion?: string;
  tasks: string[];
  configurations: string[];
  repeats: number;
  /** For a pillar round: each pillar as run or reused from an earlier round, and why. */
  pillars?: PillarLine[];
  /** Each configuration that starts from a prepared folder, with that folder as it was. */
  sides?: PlannedSide[];
  /** The rule by which the round's verdict is given, fixed before it runs. */
  compare?: Comparison;
  runs: PlannedRun[];
  estimate: {
    perRun: { task: string; configuration: string; tokens: number | "unknown" }[];
    /** "unknown" when any run has no past record to estimate from. */
    totalTokens: number | "unknown";
    knownTokens: number;
    unknownRuns: number;
  };
}

export interface BenchmarkRunInput {
  /** Task ids, or a set name such as smoke. */
  tasks?: unknown;
  /** Configuration names; `pillars` stands for the whole pillar round and is the default. */
  configs?: unknown;
  repeats?: unknown;
  /** Plan every pillar of a pillar round instead of reusing matched pairs. */
  force?: unknown;
  /** The side that has to win, the side it is held against, and by how many tasks. */
  compare?: unknown;
  planId?: unknown;
}

export interface BenchmarkRunContext {
  benchmarksDir: BenchmarkLocation;
  /** The harness repository; the source named `harness` is exported from it. */
  harnessDir: string;
  /** The version of the engine in use, which stands for the harness in a round that exports none. */
  engineVersion?: string;
  codebasesDir: string;
  runsRoot: string;
  transcriptRoot: string;
  agentEnvironment?: NodeJS.ProcessEnv;
  /** The install whose setting says where the agents' models come from. */
  install?: ModelInstall;
  timeoutMs?: number;
  now?: () => Date;
  /** Told when each run starts and ends; the CLI writes these to stderr so a long round is not silent. */
  progress?: (line: string) => void;
}

export interface PlanResult {
  plan: RoundPlan;
  /** The command that runs this plan. */
  confirm: string;
  note: string;
}

export interface RunSummary {
  task: string;
  configuration: string;
  repeat: number;
  outcome: RunRecord["outcome"];
  pass: boolean | null;
  tokens: number;
}

export interface RoundResult {
  planId: string;
  runs: RunSummary[];
  recordsDir: string;
  /** How the sessions of the round's runs ran: all inside the sandbox, all open, or some of each, so that its figures are never read as of one kind when they are not. Absent when no run says. */
  sandbox?: "sandboxed" | "open" | "mixed";
  /**
   * Set when the round stopped before a run, by beforeEachRun or because its session was refused, whose
   * rule is then given: the records already written stand, and these runs were not started.
   */
  stopped?: { reason: string; rule?: string; notStarted: string[] };
}

export interface RunStart {
  run: PlannedRun;
  runId: string;
  /** Zero-based position in the plan. */
  index: number;
  total: number;
  /** The record of the run before, absent for the first. */
  previous?: RunRecord;
}

export type RunDecision = { action: "continue" } | { action: "stop"; reason: string };

export interface RoundHooks {
  /** Called before each run starts; a stop ends the round there, keeping the records already written. */
  beforeEachRun?: (start: RunStart) => Promise<RunDecision | undefined>;
}

/** Where a new plan is written: the benchmarks folder of the workspace its tasks come from. */
const planPath = (context: Pick<BenchmarkRunContext, "benchmarksDir">, planId: string, workspace?: string): string =>
  join(placesOf(context.benchmarksDir).home(workspace), PLANS_DIR, `${planId}.json`);

/** A task's sources with the harness head replaced by the sha the harness is at now. */
async function resolveSources(task: Task, context: BenchmarkRunContext): Promise<TaskSource[]> {
  return Promise.all(
    task.sources.map(async (source) =>
      source.commit === HEAD_COMMIT ? { ...source, commit: await headCommit(context.harnessDir) } : source,
    ),
  );
}

const repositoryOf = (repo: string, context: Pick<BenchmarkRunContext, "harnessDir" | "codebasesDir">): string => (repo === "harness" ? context.harnessDir : join(context.codebasesDir, repo));

/** What no run may see: the root with its codebases and workspaces, and every folder of the benchmark's own. */
function unseenBy(context: BenchmarkRunContext): string[] {
  const places = placesOf(context.benchmarksDir);
  return [
    context.harnessDir,
    context.codebasesDir,
    context.runsRoot,
    ...(context.install === undefined ? [] : [context.install.rootDir, ...context.install.workspaces.map((workspace) => workspace.dir)]),
    ...[...places.tasks, ...places.plans].map((folder) => folder.dir),
    ...places.runs,
    ...places.checks,
  ];
}

/** What a code task links, for each repository it is graded in. */
const linksOf = (task: CodeTask): LinkedDependencies[] =>
  gradedParts(task).flatMap((part) => (part.linkDependencies.length === 0 ? [] : [{ repo: part.repo, paths: part.linkDependencies }]));

/** Refuse a code task whose dependencies cannot be shown to a run without more, before anything is planned on them. */
async function refuseUnshowable(tasks: Task[], context: BenchmarkRunContext): Promise<void> {
  for (const task of tasks) {
    if (task.kind !== "code") continue;
    const repositoryFor = (repo: string): string => repositoryOf(repo, context);
    await dependencyFolders(linkedPaths(linksOf(task), repositoryFor), [...gradedParts(task).map((part) => repositoryFor(part.repo)), ...unseenBy(context)]);
  }
}

/** The folder a configuration starts from: absolute, or relative to the root. */
const startOf = (configuration: Configuration, context: Pick<BenchmarkRunContext, "harnessDir">): string | undefined =>
  configuration.start === undefined ? undefined : resolve(context.harnessDir, configuration.start);

/** What a configuration's runs export: a start stands in place of a harness at the top of the run directory. */
const sourcesFor = (configuration: Configuration, sources: TaskSource[]): TaskSource[] =>
  configuration.start === undefined ? sources : sources.filter((source) => source.repo !== "harness" || source.at !== ".");

/** Refuse a configuration and a task that do not fit: one side of the two must give the run what it works in. */
function refuseUnfitting(tasks: Task[], configurations: Configuration[], isPillarRound: boolean): void {
  const withStart = configurations.filter((configuration) => configuration.start !== undefined);
  const pillarNamed = withStart.find((configuration) => isPillarRound || configuration.name === FULL_CONFIGURATION || pillarOfConfigurationName(configuration.name) !== null);
  if (pillarNamed !== undefined) {
    throw new BenchmarkError(`Configuration "${pillarNamed.name}" has a start, so it joins no pillar round and cannot carry the name of one of its configurations.`);
  }
  for (const task of tasks) {
    const withoutStart = configurations.find((configuration) => configuration.start === undefined);
    if (task.sources.length === 0 && withoutStart !== undefined) {
      throw new BenchmarkError(`Task "${task.id}" has no sources, so configuration "${withoutStart.name}", which has no start, would give its run nothing to read.`);
    }
    const [first] = withStart;
    if (first !== undefined && task.kind === "code" && gradedParts(task).some((part) => !sourcesFor(first, task.sources).some((source) => source.repo === part.repo))) {
      throw new BenchmarkError(`Task "${task.id}" grades the harness at the top of the run directory, where configuration "${first.name}" puts its start.`);
    }
  }
}

/** Refuse a configuration whose own command cannot continue a conversation, for a task that corrects one. */
function refuseUncontinuable(tasks: Task[], configurations: Configuration[]): void {
  const corrected = tasks.find((task) => task.corrections !== undefined);
  const unable = configurations.find((configuration) => configuration.agentCommand?.some((argument) => argument.includes(CONVERSATION_PLACEHOLDER)) === false);
  if (corrected === undefined || unable === undefined) return;
  throw new BenchmarkError(
    `Task "${corrected.id}" has corrections, which continue a conversation, and the agentCommand of configuration "${unable.name}" does not say where the conversation goes: give it an argument with ${CONVERSATION_PLACEHOLDER}.`,
  );
}

function engineVersionOf(context: Pick<BenchmarkRunContext, "engineVersion">): string {
  if (!context.engineVersion) throw new BenchmarkError("The version of the engine in use is not known, and this round has no harness commit to record instead.");
  return context.engineVersion;
}

const harnessCommitOf = (run: PlannedRun, plan: RoundPlan): string | undefined =>
  run.sources.find((source) => source.repo === "harness")?.commit ?? plan.harnessCommit;

const runIdOf = (run: PlannedRun): string => `${run.task}--${run.configuration}--r${run.repeat}`;

function names(value: unknown, field: string): string[] {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0 || list.some((entry) => typeof entry !== "string" || entry === "")) {
    throw new BenchmarkError(`Missing required: ${field} (a list of names)`);
  }
  return [...new Set(list as string[])];
}

function selectTasks(requested: string[], tasks: Task[]): Task[] {
  const selected = new Map<string, Task>();
  for (const name of requested) {
    const byId = tasks.find((task) => task.id === name);
    const bySet = tasks.filter((task) => task.tags.includes(name));
    if (byId === undefined && bySet.length === 0) {
      throw new BenchmarkError(`Unknown task or set "${name}". Tasks: ${tasks.map((task) => task.id).join(", ") || "(none)"}.`);
    }
    for (const task of byId === undefined ? bySet : [byId]) selected.set(task.id, task);
  }
  return [...selected.values()];
}

/** A configuration by name: the operator's file, else the generated off-<pillar> one built from the full configuration. */
function configurationNamed(name: string, configurations: Configuration[]): Configuration {
  const found = configurations.find((configuration) => configuration.name === name);
  if (found !== undefined) return found;

  const pillar = pillarOfConfigurationName(name);
  const full = configurations.find((configuration) => configuration.name === FULL_CONFIGURATION);
  if (pillar !== null && full !== undefined) return generatePillarConfiguration(full, pillar);

  const known = [...configurations.map((entry) => entry.name), PILLARS_TOKEN, ...(full === undefined ? [] : PILLAR_IDS.map(offConfigurationName))];
  throw new BenchmarkError(
    pillar !== null
      ? `The pillar round needs a "${FULL_CONFIGURATION}" configuration to copy from; none exists.`
      : `Unknown configuration "${name}". Configurations: ${known.join(", ") || "(none)"}.`,
  );
}

/** The request's configuration names with the pillars token expanded to the full configuration and every off-<pillar>. */
function expandConfigurationNames(requested: string[]): string[] {
  return [...new Set(requested.flatMap((name) => (name === PILLARS_TOKEN ? [FULL_CONFIGURATION, ...PILLAR_IDS.map(offConfigurationName)] : [name])))];
}

async function loadInputs(context: BenchmarkRunContext) {
  const [tasks, configurations, pillars] = await Promise.all([
    loadTasks(context.benchmarksDir),
    loadConfigurations(context.benchmarksDir),
    loadPillars(context.benchmarksDir),
  ]);
  const problems = [...tasks.problems, ...configurations.problems, ...pillars.problems];
  if (problems.length > 0 || pillars.pillars === null) {
    throw new BenchmarkError(`The benchmark files have problems:\n${problems.join("\n")}`);
  }
  return { tasks: tasks.items, workspaces: tasks.workspaces ?? {}, configurations: configurations.items, pillars: pillars.pillars };
}

/** A code task runs only with a current check record that measures; the first task that does not is named. */
async function refuseUncheckedTasks(tasks: Task[], context: BenchmarkRunContext): Promise<void> {
  for (const task of tasks) {
    const refusal = task.kind === "code" ? await checkRefusal(context.benchmarksDir, task, { isOpen: runsOutsideForTests(context.install) }) : null;
    if (refusal !== null) throw new BenchmarkError(refusal);
  }
}

/**
 * The paths a code task's other sources must not hold: the hidden tests, as the same relative paths
 * under each other source. A harness that already carries the shipped change would otherwise hand the
 * agent the answer.
 */
function hiddenTestOmissions(task: CodeTask, sources: TaskSource[]): string[] {
  return gradedParts(task).flatMap((part) =>
    sources
      .filter((source) => source.repo !== part.repo)
      .flatMap((source) => part.hiddenTests.map((path) => (source.at === "." ? path : `${source.at}/${path}`))),
  );
}

/** Plan a round: validate, estimate, write the plan and start no agent. */
export async function planRound(input: BenchmarkRunInput, context: BenchmarkRunContext): Promise<PlanResult> {
  const now = (context.now ?? (() => new Date()))();
  assertRunsRootIsolated(context.runsRoot);
  const loaded = await loadInputs(context);

  const tasks = selectTasks(names(input.tasks, "tasks"), loaded.tasks);
  // A plan carries its tasks' content, so a round across workspaces would write one workspace's tasks into another's.
  const workspaces = [...new Set(tasks.flatMap((task) => loaded.workspaces[task.id] ?? []))];
  if (workspaces.length > 1) {
    throw new BenchmarkError(
      `The tasks of this round come from more than one workspace (${workspaces.join(", ")}), and a plan would carry one workspace's tasks into another. Plan one round per workspace.`,
    );
  }
  await refuseUncheckedTasks(tasks, context);
  await refuseUnshowable(tasks, context);
  if (input.force !== undefined && typeof input.force !== "boolean") throw new BenchmarkError("Invalid force: expected true or false");
  const requested = expandConfigurationNames(names(input.configs ?? PILLARS_TOKEN, "configs")).map((name) =>
    configurationNamed(name, loaded.configurations),
  );

  const repeats = input.repeats === undefined ? DEFAULT_REPEATS : input.repeats;
  if (typeof repeats !== "number" || !Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) {
    throw new BenchmarkError(`Invalid repeats: expected a whole number from 1 to ${MAX_REPEATS}`);
  }

  const records = await readRecords(context.benchmarksDir);
  // A configuration generated for a pillar is part of a pillar round: it runs unless its matched pair stands.
  const generatedPillars = requested.flatMap((configuration) => {
    const pillar = pillarOfConfigurationName(configuration.name);
    return pillar !== null && !loaded.configurations.some((entry) => entry.name === configuration.name) ? [pillar] : [];
  });
  const isPillarRound = generatedPillars.length > 0;
  refuseUnfitting(tasks, isPillarRound ? [configurationNamed(FULL_CONFIGURATION, loaded.configurations), ...requested] : requested, isPillarRound);
  refuseUncontinuable(tasks, requested);
  const needsHarness = isPillarRound || tasks.some((task) => task.sources.some((source) => source.repo === "harness"));
  const harnessCommit = needsHarness ? await headCommit(context.harnessDir) : undefined;
  const engineVersion = harnessCommit === undefined ? engineVersionOf(context) : undefined;
  let pillarLines: PillarLine[] | undefined;
  let configurations = requested;
  if (isPillarRound && harnessCommit !== undefined) {
    const full = configurationNamed(FULL_CONFIGURATION, loaded.configurations);
    pillarLines = await decidePillarRound({
      pillars: generatedPillars,
      definitions: loaded.pillars,
      full,
      records,
      tasks: tasks.map((task) => task.id),
      repeats,
      harnessDir: context.harnessDir,
      harnessCommit,
      force: input.force === true,
    });
    const running = new Set(pillarLines.filter((line) => line.status === "run").map((line) => offConfigurationName(line.pillar)));
    const generatedNames = new Set(generatedPillars.map(offConfigurationName));
    // Full is run whenever any pillar is, and only then: it exists to be the other half of their pairs.
    const keep = (configuration: Configuration): boolean =>
      generatedNames.has(configuration.name) ? running.has(configuration.name) : configuration.name !== FULL_CONFIGURATION || running.size > 0;
    configurations = [
      ...(running.size > 0 && !requested.some((configuration) => configuration.name === FULL_CONFIGURATION) ? [full] : []),
      ...requested.filter(keep),
    ];
  }

  const compare = input.compare === undefined ? undefined : readComparison(input.compare, configurations.map((configuration) => configuration.name));

  const resolvedSources = new Map<string, TaskSource[]>();
  for (const task of tasks) resolvedSources.set(task.id, await resolveSources(task, context));
  const runs: PlannedRun[] = tasks.flatMap((task) =>
    configurations.flatMap((configuration) =>
      Array.from({ length: repeats }, (_, index) => ({
        task: task.id,
        configuration: configuration.name,
        repeat: index + 1,
        sources: sourcesFor(configuration, resolvedSources.get(task.id) ?? []),
      })),
    ),
  );

  const sides: PlannedSide[] = [];
  for (const configuration of configurations) {
    const start = startOf(configuration, context);
    if (start !== undefined) sides.push({ configuration: configuration.name, start, fingerprint: await fingerprintSide(configuration.name, start), holds: await holdingsOf(configuration, start) });
  }

  const perRun = runs.map((run) => ({
    task: run.task,
    configuration: run.configuration,
    tokens: medianTokens(records, run.task, run.configuration) ?? ("unknown" as const),
  }));
  const knownTokens = perRun.reduce((total, entry) => total + (entry.tokens === "unknown" ? 0 : entry.tokens), 0);
  const unknownRuns = perRun.filter((entry) => entry.tokens === "unknown").length;

  const plan: RoundPlan = {
    planId: `round-${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${randomBytes(3).toString("hex")}`,
    createdAt: now.toISOString(),
    ...(harnessCommit === undefined ? {} : { harnessCommit }),
    ...(engineVersion === undefined ? {} : { engineVersion }),
    tasks: tasks.map((task) => task.id),
    configurations: configurations.map((configuration) => configuration.name),
    repeats,
    ...(pillarLines === undefined ? {} : { pillars: pillarLines }),
    ...(sides.length === 0 ? {} : { sides }),
    ...(compare === undefined ? {} : { compare }),
    runs,
    estimate: { perRun, totalTokens: unknownRuns === 0 ? knownTokens : "unknown", knownTokens, unknownRuns },
  };

  const path = planPath(context, plan.planId, workspaces[0]);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx" });

  return {
    plan,
    confirm: `node mcp-server/dist/cli.js benchmark-run '{"planId":"${plan.planId}"}'`,
    note: "No agent was started and no tokens were spent. Running the plan spends model tokens; run the confirm command only on the operator's go-ahead.",
  };
}

/** What reading a plan needs: where the plans are, and what tells whether one still holds. */
export type PlanContext = Pick<BenchmarkRunContext, "benchmarksDir" | "harnessDir" | "engineVersion" | "now">;

/** A plan by id, refused when it is unknown, older than a day, or planned against a harness, an engine or a side that is another now. */
export async function loadPlan(planId: string, context: PlanContext): Promise<RoundPlan> {
  if (!/^[\w-]+$/.test(planId)) throw new BenchmarkError(`Invalid planId "${planId}".`);
  const folders = placesOf(context.benchmarksDir).plans.map((folder) => folder.dir);
  const file = folders.map((folder) => join(folder, `${planId}.json`)).find((candidate) => existsSync(candidate));
  if (file === undefined) {
    throw new BenchmarkError(`Unknown plan "${planId}": no plan file in ${folders.join(", ")}. Plan first, without a planId.`);
  }
  const text = await readFile(file, "utf-8");
  const plan = JSON.parse(text) as RoundPlan;

  const age = (context.now ?? (() => new Date()))().getTime() - Date.parse(plan.createdAt);
  if (!(age <= PLAN_MAX_AGE_MS)) {
    throw new BenchmarkError(`Plan ${planId} is stale: it is older than 24 hours. Plan again.`);
  }
  if (plan.harnessCommit !== undefined) {
    const head = await headCommit(context.harnessDir);
    if (head !== plan.harnessCommit) {
      throw new BenchmarkError(`Plan ${planId} is stale: the harness commit moved from ${plan.harnessCommit} to ${head}. Plan again.`);
    }
  } else if (engineVersionOf(context) !== plan.engineVersion) {
    throw new BenchmarkError(`Plan ${planId} is stale: the engine in use changed from ${plan.engineVersion} to ${context.engineVersion}. Plan again.`);
  }
  for (const side of plan.sides ?? []) {
    if ((await fingerprintSide(side.configuration, side.start)) !== side.fingerprint) {
      throw new BenchmarkError(`Plan ${planId} is stale: ${side.start}, the start of configuration "${side.configuration}", changed since. Plan again.`);
    }
  }
  return plan;
}

const CONVERSATIONS_DIR = ".conversations";

/** Where a run's conversations are kept: beside the rounds, outside every run directory. */
const conversationsOf = (runsRoot: string, roundId: string, runId: string): string => join(resolve(runsRoot), CONVERSATIONS_DIR, roundId, runId);

/** The sum of a figure over a run's sessions, or nothing when one of them did not report it. */
function summed<Field>(runs: Work["runs"], figure: "reportedCost" | "turns", field: (total: number) => Field): Field | Record<string, never> {
  const values = runs.flatMap((run) => run[figure] ?? []);
  return values.length < runs.length ? {} : field(values.reduce((total, value) => total + value, 0));
}

/** The helper agents of a run's sessions together, known only when each session's are. */
function helperAgentsOf(runs: Work["runs"]): Figure<HelperAgents> {
  const counted = runs.flatMap((run) => (run.helperAgents.basis === "measured" ? [run.helperAgents.value] : []));
  if (counted.length < runs.length) return { basis: "unmeasured" };
  return { basis: "measured", value: { count: counted.reduce((total, helpers) => total + helpers.count, 0), tokens: totalTokens(counted.map((helpers) => helpers.tokens)) } };
}

/** What a record says of the corrections; a run that was interrupted never came to say how many it took. */
function correctionsOf(task: Task, work: Work): Pick<RunRecord, "attempts" | "corrections"> {
  if (task.corrections === undefined) return {};
  const corrections = work.grade?.pass === true ? work.attempts.length - 1 : ("never" as const);
  return { attempts: work.attempts, ...(work.outcome === "interrupted" ? {} : { corrections }) };
}

/** Run a confirmed plan: every run in order, each recorded once. */
export async function runRound(planId: string, context: BenchmarkRunContext, hooks: RoundHooks = {}): Promise<RoundResult> {
  const now = context.now ?? (() => new Date());
  assertRunsRootIsolated(context.runsRoot);
  const plan = await loadPlan(planId, context);
  const loaded = await loadInputs(context);

  const tasks = plan.tasks.map((id) => loaded.tasks.find((task) => task.id === id));
  if (tasks.includes(undefined)) {
    throw new BenchmarkError(`Plan ${planId} names a task that no longer exists. Plan again.`);
  }
  let configurations: Configuration[];
  try {
    configurations = plan.configurations.map((name) => configurationNamed(name, loaded.configurations));
  } catch {
    throw new BenchmarkError(`Plan ${planId} names a configuration that no longer exists. Plan again.`);
  }
  const moved = configurations.find((configuration) => startOf(configuration, context) !== plan.sides?.find((side) => side.configuration === configuration.name)?.start);
  if (moved !== undefined) throw new BenchmarkError(`Plan ${planId} is stale: the start of configuration "${moved.name}" is another folder now. Plan again.`);
  await refuseUncheckedTasks(tasks as Task[], context);
  refuseUncontinuable(tasks as Task[], configurations);

  // Checked before the first run so a repeated plan id fails without spending anything.
  const taken = plan.runs.find((run) => recordExists(context.benchmarksDir, plan.planId, runIdOf(run)));
  if (taken !== undefined) {
    throw new BenchmarkError(`Plan ${planId} has already been run: a record exists for ${runIdOf(taken)}. A plan runs once.`);
  }

  // Built before the first run so a failing build stops the round with no agent started.
  const harnessDist: Record<string, string> = {};
  for (const run of plan.runs) {
    for (const source of run.sources.filter((entry) => entry.repo === "harness" && harnessDist[entry.commit] === undefined)) {
      harnessDist[source.commit] = await ensureHarnessBuild(context.harnessDir, source.commit, context.runsRoot);
    }
  }

  const repositoryFor = (repo: string): string => repositoryOf(repo, context);

  const summaries: RunSummary[] = [];
  const modes = new Set<"sandboxed" | "open">();
  let stopped: RoundResult["stopped"];
  let previous: RunRecord | undefined;
  const recordsDir = join(placesOf(context.benchmarksDir).runsWrite, plan.planId);
  const uninstall = installInterruptHandlers();
  try {
    for (const [index, run] of plan.runs.entries()) {
      let startKept: string | undefined;
      try {
        const decision = await hooks.beforeEachRun?.({
          run,
          runId: runIdOf(run),
          index,
          total: plan.runs.length,
          ...(previous === undefined ? {} : { previous }),
        });
        if (decision?.action === "stop") {
          stopped = { reason: decision.reason, notStarted: plan.runs.slice(index).map(runIdOf) };
          break;
        }
        const task = loaded.tasks.find((entry) => entry.id === run.task)!;
        const configuration = configurations.find((entry) => entry.name === run.configuration)!;
        const start = startOf(configuration, context);
        const harnessCommit = harnessCommitOf(run, plan);
        const runId = runIdOf(run);
        if (interruption.requested) throw new BenchmarkError("the round was interrupted before this run started.");
        const startedAt = now();
        context.progress?.(`[${summaries.length + 1}/${plan.runs.length}] ${runId} started`);

        const directory = await buildRunDirectory({
          runsRoot: context.runsRoot,
          roundId: plan.planId,
          runId,
          sources: run.sources,
          ...(start === undefined ? {} : { side: { start, task: task.id } }),
          repositoryFor,
          configuration,
          pillars: loaded.pillars,
          harnessDist,
          unseen: unseenBy(context),
          ...(context.install === undefined ? {} : { installRoot: context.install.rootDir }),
          omit: task.kind === "code" ? [...task.omit, ...hiddenTestOmissions(task, run.sources)] : task.omit,
          ...(task.keepMedia === undefined ? {} : { keepMedia: task.keepMedia }),
          ...(task.kind === "code"
            ? {
                allowCommands: task.allowCommands,
                linkDependencies: linksOf(task),
              }
            : {}),
        });

        startKept = directory.runDir;
        const pidFile = join(directory.runDir, AGENT_PID_FILE);
        const conversationsDir = conversationsOf(context.runsRoot, plan.planId, runId);
        let diff: string | undefined;
        let changeNotKept: string | undefined;
        const work = await workThrough({
          task,
          conversationsDir,
          // Made before the session starts, so that the sandbox can show it read-only: a session cannot put another number in it.
          prepare: async () => {
            await laySettings(directory.runDir);
            await removeTree(pidFile);
            writePlain(pidFile, "");
          },
          // Opened first: in a folder the session closed, the process file would stay and be part of the change.
          finish: async () => {
            await chmod(directory.runDir, 0o700).catch(() => undefined);
            await rm(pidFile, { force: true });
          },
          session: {
            runDir: directory.runDir,
            settingsPath: directory.settingsPath,
            pidFile,
            readable: directory.dependencies,
            withoutInstall: true,
            now,
            configuration,
            purpose: `benchmark run ${runId}`,
            transcriptRoot: context.transcriptRoot,
            ...(context.timeoutMs === undefined ? {} : { timeoutMs: context.timeoutMs }),
            ...(context.agentEnvironment === undefined ? {} : { environment: context.agentEnvironment }),
            ...(context.install === undefined ? {} : { install: context.install }),
          },
          grade: async (answer): Promise<Grade | CodeGrade> => {
            if (task.kind === "question") return gradeQuestion(task, answer);
            const graded = await gradeCode({
              task,
              runDir: directory.runDir,
              placeOf: (repo) => run.sources.find((source) => source.repo === repo)!.at,
              repositoryFor,
              dependencies: directory.dependencies,
              isOpen: runsOutsideForTests(context.install),
            });
            ({ diff, changeNotKept } = graded);
            return graded.grade;
          },
        });
        // Written when no session is left to find it.
        const diffFile = join(directory.runDir, AGENT_DIFF_FILE);
        // The session may have left something else at the name.
        if ((await lstat(diffFile).catch(() => undefined))?.isFile() === false) await removeTree(diffFile).catch(() => undefined);
        try {
          if (diff !== undefined) writePlain(diffFile, diff);
        } catch (error) {
          changeNotKept = inWords(error);
        }
        // Whatever the session put there is not the change.
        if (changeNotKept !== undefined || (task.kind === "code" && diff === undefined)) await removeTree(diffFile).catch(() => undefined);

        if (work.refused !== undefined && work.runs.length === 0) {
          // Nothing ran here, so nothing is left in the way of running the plan later.
          for (const folder of [directory.runDir, conversationsDir]) {
            await rm(folder, { recursive: true, force: true });
            await rmdir(dirname(folder)).catch(() => undefined);
          }
          stopped = { ...work.refused, notStarted: plan.runs.slice(index).map(runIdOf) };
          context.progress?.(`[${summaries.length + 1}/${plan.runs.length}] ${runId} not started: ${stopped.reason}`);
          break;
        }

        const { grade, sessions } = work;
        const agent = work.runs[work.runs.length - 1];
        const transcript = work.transcripts?.at(-1);
        const told = {
          answer: agent.answer,
          ...(grade === undefined ? {} : { grade }),
          claims: work.attempts.flatMap((attempt) => attempt.claimedSuccess ?? []),
        };
        const unread = work.runs.flatMap((entry) => entry.transcriptUnread ?? []);
        const figures = await deriveFigures({ ...(transcript === undefined ? {} : { ...transcript, earlier: work.transcripts?.slice(0, -1) }), ...told }).catch((error: Error) => {
          unread.push(`The figures of the transcripts could not be read: ${error.message}.`);
          return deriveFigures(told);
        });

        const record: RunRecord = {
          schemaVersion: RECORD_SCHEMA_VERSION,
          roundId: plan.planId,
          runId,
          planId: plan.planId,
          task: run.task,
          configuration: run.configuration,
          configurationResolved: configuration,
          repeat: run.repeat,
          ...(harnessCommit === undefined ? { engineVersion: plan.engineVersion } : { harnessCommit }),
          startedAt: startedAt.toISOString(),
          endedAt: now().toISOString(),
          outcome: work.outcome,
          ...(work.failure === undefined ? {} : { failure: work.failure }),
          sessions,
          ...correctionsOf(task, work),
          ...(task.noCommits === true ? { committed: await commitMade(directory.runDir, directory.baselineCommit, { isOpen: runsOutsideForTests(context.install) }) } : {}),
          ...(grade === undefined ? {} : { grade }),
          ...(unread.length === 0 ? {} : { unread }),
          ...(changeNotKept === undefined ? {} : { changeNotKept }),
          answer: agent.answer.slice(0, ANSWER_CAP_CHARS),
          tokens: totalTokens(sessions.map((session) => session.tokens)),
          helperAgents: helperAgentsOf(work.runs),
          ...summed(work.runs, "reportedCost", (usd) => ({ reportedCost: { usd, basis: "notional" as const } })),
          ...summed(work.runs, "turns", (turns) => ({ turns })),
          ...(agent.usage === undefined ? {} : { usage: agent.usage }),
          wallMs: sessions.reduce((total, session) => total + session.wallMs, 0),
          ...(agent.sandbox === undefined ? {} : { sandbox: agent.sandbox }),
          ...(work.runs.every((entry) => entry.refusedHosts === undefined) ? {} : { refusedHosts: [...new Set(work.runs.flatMap((entry) => entry.refusedHosts ?? []))] }),
          ...(agent.sessionId === undefined ? {} : { sessionId: agent.sessionId }),
          ...(agent.transcriptPath === undefined ? {} : { transcriptPath: agent.transcriptPath }),
          runDir: directory.runDir,
          mediaLeftOut: directory.mediaLeftOut,
          figures,
        };
        await writeRecord(context.benchmarksDir, record);
        previous = record;
        context.progress?.(
          `[${summaries.length + 1}/${plan.runs.length}] ${runId} ${record.outcome}${grade === undefined ? "" : grade.pass ? " pass" : " fail"}`,
        );
        if (work.outcome === "interrupted" && work.refused === undefined && (work.isNotGraded !== true || interruption.requested)) throw new BenchmarkError("the run was interrupted and recorded as interrupted; the round stops here.");

        summaries.push({
          task: run.task,
          configuration: run.configuration,
          repeat: run.repeat,
          outcome: record.outcome,
          pass: grade?.pass ?? null,
          tokens: record.tokens.input + record.tokens.output + record.tokens.cacheRead + record.tokens.cacheCreation,
        });
        if (record.sandbox !== undefined) modes.add(record.sandbox);
        if (work.refused !== undefined) {
          stopped = { ...work.refused, notStarted: plan.runs.slice(index + 1).map(runIdOf) };
          break;
        }
      } catch (error) {
        throw new BenchmarkError(
          `Round stopped at ${runIdOf(run)}: ${(error as Error).message} ${summaries.length} earlier run(s) are recorded in ${recordsDir}.`,
        );
      } finally {
        if (startKept !== undefined) await dropStart(startKept);
      }
    }

  } finally {
    uninstall();
  }

  const sandbox = modes.size === 0 ? undefined : modes.size > 1 ? ("mixed" as const) : [...modes][0];
  return { planId: plan.planId, runs: summaries, recordsDir, ...(sandbox === undefined ? {} : { sandbox }), ...(stopped === undefined ? {} : { stopped }) };
}

/** The command's single entry: a plan id runs a plan, anything else makes one. */
export async function benchmarkRun(input: BenchmarkRunInput, context: BenchmarkRunContext): Promise<PlanResult | RoundResult> {
  if (input.planId !== undefined) {
    if (typeof input.planId !== "string") throw new BenchmarkError("Invalid planId: expected a string");
    if (input.compare !== undefined) throw new BenchmarkError("The rule of a comparison stands in its plan and cannot be changed when the plan is run. Leave compare out, or plan again.");
    return runRound(input.planId, context);
  }
  return planRound(input, context);
}
