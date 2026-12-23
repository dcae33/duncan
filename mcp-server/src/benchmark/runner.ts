import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { runAgent } from "./agent.js";
import { deriveFigures } from "./figures.js";
import { gradeQuestion, type CodeTask } from "./grade.js";
import { AGENT_PID_FILE, InterruptedError, gradeCode } from "./grade-code.js";
import { installInterruptHandlers, interruption } from "../utils/process-group.js";
import type { ModelInstall } from "../models/session.js";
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
  type RunRecord,
} from "./records.js";
import { BenchmarkError, assertRunsRootIsolated, buildRunDirectory, ensureHarnessBuild, headCommit } from "./run-dir.js";
import { HEAD_COMMIT, loadConfigurations, loadTasks, type Configuration, type Task, type TaskSource } from "./schema.js";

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
  harnessCommit: string;
  tasks: string[];
  configurations: string[];
  repeats: number;
  /** For a pillar round: each pillar as run or reused from an earlier round, and why. */
  pillars?: PillarLine[];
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
  planId?: unknown;
}

export interface BenchmarkRunContext {
  benchmarksDir: BenchmarkLocation;
  /** The harness repository; the source named `harness` is exported from it. */
  harnessDir: string;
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

const harnessCommitOf = (run: PlannedRun, plan: RoundPlan): string =>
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
    const refusal = task.kind === "code" ? await checkRefusal(context.benchmarksDir, task) : null;
    if (refusal !== null) throw new BenchmarkError(refusal);
  }
}

/**
 * The paths a code task's other sources must not hold: the hidden tests, as the same relative paths
 * under each other source. A harness that already carries the shipped change would otherwise hand the
 * agent the answer.
 */
function hiddenTestOmissions(task: CodeTask, sources: TaskSource[]): string[] {
  return sources
    .filter((source) => source.repo !== task.grader.repo)
    .flatMap((source) => task.grader.hiddenTests.map((path) => (source.at === "." ? path : `${source.at}/${path}`)));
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
  if (input.force !== undefined && typeof input.force !== "boolean") throw new BenchmarkError("Invalid force: expected true or false");
  const requested = expandConfigurationNames(names(input.configs ?? PILLARS_TOKEN, "configs")).map((name) =>
    configurationNamed(name, loaded.configurations),
  );

  const repeats = input.repeats === undefined ? DEFAULT_REPEATS : input.repeats;
  if (typeof repeats !== "number" || !Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) {
    throw new BenchmarkError(`Invalid repeats: expected a whole number from 1 to ${MAX_REPEATS}`);
  }

  const records = await readRecords(context.benchmarksDir);
  const harnessCommit = await headCommit(context.harnessDir);

  // A configuration generated for a pillar is part of a pillar round: it runs unless its matched pair stands.
  const generatedPillars = requested.flatMap((configuration) => {
    const pillar = pillarOfConfigurationName(configuration.name);
    return pillar !== null && !loaded.configurations.some((entry) => entry.name === configuration.name) ? [pillar] : [];
  });
  let pillarLines: PillarLine[] | undefined;
  let configurations = requested;
  if (generatedPillars.length > 0) {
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

  const resolvedSources = new Map<string, TaskSource[]>();
  for (const task of tasks) resolvedSources.set(task.id, await resolveSources(task, context));
  const runs: PlannedRun[] = tasks.flatMap((task) =>
    configurations.flatMap((configuration) =>
      Array.from({ length: repeats }, (_, index) => ({
        task: task.id,
        configuration: configuration.name,
        repeat: index + 1,
        sources: resolvedSources.get(task.id) ?? [],
      })),
    ),
  );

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
    harnessCommit,
    tasks: tasks.map((task) => task.id),
    configurations: configurations.map((configuration) => configuration.name),
    repeats,
    ...(pillarLines === undefined ? {} : { pillars: pillarLines }),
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

/** A plan by id, refused when it is unknown, older than a day or planned against a harness commit that has moved. */
export async function loadPlan(planId: string, context: Pick<BenchmarkRunContext, "benchmarksDir" | "harnessDir" | "now">): Promise<RoundPlan> {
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
  const head = await headCommit(context.harnessDir);
  if (head !== plan.harnessCommit) {
    throw new BenchmarkError(`Plan ${planId} is stale: the harness commit moved from ${plan.harnessCommit} to ${head}. Plan again.`);
  }
  return plan;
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
  await refuseUncheckedTasks(tasks as Task[], context);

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

  const repositoryFor = (repo: string): string => (repo === "harness" ? context.harnessDir : join(context.codebasesDir, repo));

  const summaries: RunSummary[] = [];
  const modes = new Set<"sandboxed" | "open">();
  let stopped: RoundResult["stopped"];
  let previous: RunRecord | undefined;
  const recordsDir = join(placesOf(context.benchmarksDir).runsWrite, plan.planId);
  const uninstall = installInterruptHandlers();
  try {
    for (const [index, run] of plan.runs.entries()) {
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
        const runId = runIdOf(run);
        if (interruption.requested) throw new BenchmarkError("the round was interrupted before this run started.");
        const startedAt = now();
        context.progress?.(`[${summaries.length + 1}/${plan.runs.length}] ${runId} started`);

        const directory = await buildRunDirectory({
          runsRoot: context.runsRoot,
          roundId: plan.planId,
          runId,
          sources: run.sources,
          repositoryFor,
          configuration,
          pillars: loaded.pillars,
          harnessDist,
          ...(context.install === undefined ? {} : { installRoot: context.install.rootDir }),
          omit: task.kind === "code" ? [...task.omit, ...hiddenTestOmissions(task, run.sources)] : task.omit,
          ...(task.keepMedia === undefined ? {} : { keepMedia: task.keepMedia }),
          ...(task.kind === "code"
            ? {
                allowCommands: task.allowCommands,
                ...(task.linkDependencies.length === 0 ? {} : { linkDependencies: { repo: task.grader.repo, paths: task.linkDependencies } }),
              }
            : {}),
        });

        // Made before the session starts, so that the sandbox can show it read-only: a session cannot put another number in it.
        const pidFile = join(directory.runDir, AGENT_PID_FILE);
        await writeFile(pidFile, "");
        const agent = await runAgent({
          instruction: task.instruction,
          runDir: directory.runDir,
          settingsPath: directory.settingsPath,
          pidFile,
          now,
          configuration,
          purpose: `benchmark run ${runId}`,
          transcriptRoot: context.transcriptRoot,
          ...(context.timeoutMs === undefined ? {} : { timeoutMs: context.timeoutMs }),
          ...(context.agentEnvironment === undefined ? {} : { environment: context.agentEnvironment }),
          ...(context.install === undefined ? {} : { install: context.install }),
        });
        await rm(pidFile, { force: true });

        if (agent.outcome === "not-started") {
          // Nothing ran here, so nothing is left in the way of running the plan later.
          await rm(directory.runDir, { recursive: true, force: true });
          await rmdir(dirname(directory.runDir)).catch(() => undefined);
          const { rule, reason } = agent.notStarted ?? {};
          stopped = { reason: reason ?? "the session was refused", ...(rule === undefined ? {} : { rule }), notStarted: plan.runs.slice(index).map(runIdOf) };
          context.progress?.(`[${summaries.length + 1}/${plan.runs.length}] ${runId} not started: ${stopped.reason}`);
          break;
        }

        let grade: RunRecord["grade"];
        let interrupted = agent.outcome === "interrupted";
        if (agent.outcome === "completed") {
          if (task.kind === "question") grade = gradeQuestion(task, agent.answer);
          else {
            const graded = run.sources.find((source) => source.repo === task.grader.repo)!;
            try {
              grade = await gradeCode({
                task,
                runDir: directory.runDir,
                baselineCommit: directory.baselineCommit,
                sourceDir: join(directory.runDir, graded.at),
                repositoryDir: repositoryFor(graded.repo),
              });
            } catch (error) {
              if (!(error instanceof InterruptedError)) throw error;
              interrupted = true;
            }
          }
        }
        const figures = await deriveFigures({
          ...(agent.transcriptPath === undefined ? {} : { transcriptPath: agent.transcriptPath }),
          ...(agent.events === undefined ? {} : { events: agent.events }),
          answer: agent.answer,
          ...(grade === undefined ? {} : { grade }),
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
          harnessCommit: harnessCommitOf(run, plan),
          startedAt: startedAt.toISOString(),
          endedAt: now().toISOString(),
          outcome: interrupted ? "interrupted" : agent.outcome === "completed" ? "graded" : agent.outcome,
          ...(grade === undefined ? {} : { grade }),
          answer: agent.answer.slice(0, ANSWER_CAP_CHARS),
          tokens: agent.tokens,
          ...(agent.reportedCost === undefined ? {} : { reportedCost: { usd: agent.reportedCost, basis: "notional" as const } }),
          ...(agent.turns === undefined ? {} : { turns: agent.turns }),
          ...(agent.usage === undefined ? {} : { usage: agent.usage }),
          wallMs: agent.wallMs,
          ...(agent.sandbox === undefined ? {} : { sandbox: agent.sandbox }),
          ...(agent.refusedHosts === undefined ? {} : { refusedHosts: agent.refusedHosts }),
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
        if (interrupted) throw new BenchmarkError("the run was interrupted and recorded as interrupted; the round stops here.");

        summaries.push({
          task: run.task,
          configuration: run.configuration,
          repeat: run.repeat,
          outcome: record.outcome,
          pass: grade?.pass ?? null,
          tokens: record.tokens.input + record.tokens.output + record.tokens.cacheRead + record.tokens.cacheCreation,
        });
        if (record.sandbox !== undefined) modes.add(record.sandbox);
      } catch (error) {
        throw new BenchmarkError(
          `Round stopped at ${runIdOf(run)}: ${(error as Error).message} ${summaries.length} earlier run(s) are recorded in ${recordsDir}.`,
        );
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
    return runRound(input.planId, context);
  }
  return planRound(input, context);
}
