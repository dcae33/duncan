import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { createClock } from "../../night/clock";
import { nightPaths, type NightPaths } from "../../night/paths";
import type { NightContext } from "../../night/runner";
import { readNightRecords, type JobRecord } from "../../night/records";
import { FIXTURE_PILLARS, makeBenchmarkFixture, type BenchmarkFixture } from "./benchmark-fixture";
import { openInstall } from "./open-sessions";

export const STUB_AGENT = join(__dirname, "..", "fixtures", "benchmark", "stub-agent.mjs");

/**
 * A night over the benchmark fixture: the fixture harness is the config root, the shop is its codebase,
 * and the night's records, work root and clock are all inside a temp directory.
 */
export interface NightFixture {
  benchmark: BenchmarkFixture;
  paths: NightPaths;
  workRoot: string;
  transcriptRoot: string;
  benchmarksDir: string;
  /** A context whose clock starts at the given local time (the date is 2026-10-27) and runs on in real time. */
  context: (time: string, overrides?: Partial<NightContext>) => NightContext;
  writeStanding: (jobs: Record<string, unknown>[]) => Promise<void>;
  recordsOf: (date?: string) => Promise<JobRecord[]>;
  cleanup: () => Promise<void>;
}

export const NIGHT_DATE = "2026-10-27";

/** A free job that runs a short node script. */
export const nodeJob = (id: string, script: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  command: ["node", "-e", script],
  cwd: ".",
  ...extra,
});

export async function makeNightFixture(): Promise<NightFixture> {
  const benchmark = await makeBenchmarkFixture();
  const paths = nightPaths(join(benchmark.harnessDir, "assistant", "night-shift"));
  const workRoot = join(benchmark.base, "night-work");
  const transcriptRoot = join(benchmark.base, "home", ".claude", "projects");
  const benchmarksDir = join(benchmark.harnessDir, "domains", "it", "benchmarks");
  return {
    benchmark,
    paths,
    workRoot,
    transcriptRoot,
    benchmarksDir,
    context: (time, overrides = {}) => ({
      rootDir: benchmark.harnessDir,
      paths,
      workRoot,
      now: createClock(`${NIGHT_DATE}T${time}`),
      environment: {},
      benchmarksDir,
      harnessDir: benchmark.harnessDir,
      codebasesDir: benchmark.codebasesDir,
      runsRoot: benchmark.runsRoot,
      transcriptRoot,
      install: openInstall(join(benchmark.base, "open-install")),
      ...overrides,
    }),
    writeStanding: async (jobs) => {
      await mkdir(paths.root, { recursive: true });
      await writeFile(paths.standingFile, stringify({ jobs }));
    },
    recordsOf: (date = NIGHT_DATE) => readNightRecords(paths, date),
    cleanup: () => benchmark.cleanup(),
  };
}

export const readText = (path: string): Promise<string> => readFile(path, "utf-8");

/** Epoch seconds of a local time on the fixture's night. */
export const epochOf = (localIso: string): number => Math.floor(new Date(localIso).getTime() / 1000);

export interface UsageStep {
  stream?: "normal" | "none" | "warning" | "rejected" | "overage";
  five?: number;
  seven?: number;
  /** Local time the five-hour window resets; default 06:00 on the night, before 8am. */
  fiveResets?: string;
}

/** One entry per agent call for STUB_USAGE_SEQUENCE: the probe first, then each run in order. */
export async function writeUsageSequence(path: string, steps: UsageStep[]): Promise<string> {
  const entries = steps.map((step) => ({
    stream: step.stream ?? "normal",
    five: step.five ?? 0.1,
    seven: step.seven ?? 0.05,
    fiveResets: epochOf(`${NIGHT_DATE}T${step.fiveResets ?? "06:00:00"}`),
    sevenResets: epochOf("2026-10-30T09:00:00"),
  }));
  await writeFile(path, JSON.stringify(entries));
  return path;
}

/** Benchmark tasks and a stub configuration for a night to queue, as the benchmark tests seed them. */
export async function seedBenchmarks(fx: NightFixture): Promise<void> {
  const { benchmark, benchmarksDir } = fx;
  const task = (id: string) => ({
    id,
    kind: "question",
    description: "Finds the port",
    instruction: "Where is the port set?",
    sources: [
      { repo: "harness", commit: benchmark.harnessCommit, at: "." },
      { repo: "shop", commit: benchmark.shopCommit, at: "codebases/shop" },
    ],
    tags: ["smoke"],
    grader: { properties: [{ kind: "contains", text: "src/config.json" }, { kind: "contains", text: "8080" }] },
  });
  const files: Record<string, unknown> = {
    "pillars.yaml": { pillars: FIXTURE_PILLARS },
    "tasks/find-port.yaml": task("find-port"),
    "tasks/find-port-again.yaml": task("find-port-again"),
    "configs/stub.yaml": { name: "stub", description: "stub", off: [], agentCommand: ["node", STUB_AGENT, "{instruction}"] },
  };
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
    await writeFile(join(benchmarksDir, path), stringify(value));
  }
}

/**
 * Plan a round at the fixture's clock and queue it for the night; returns the plan id. Plans queued with
 * a later `minutesLater` sort after earlier ones, which is the order the night runs them in.
 */
export async function queuePlan(fx: NightFixture, tasks: string[], repeats: number, minutesLater = 0): Promise<string> {
  const { planRound } = await import("../../benchmark/runner");
  const { nightQueue } = await import("../../night/queue");
  const now = () => new Date(Date.parse("2026-10-26T20:00:00") + minutesLater * 60_000);
  const planned = await planRound(
    { tasks, configs: ["stub"], repeats },
    { benchmarksDir: fx.benchmarksDir, harnessDir: fx.benchmark.harnessDir, codebasesDir: fx.benchmark.codebasesDir, runsRoot: fx.benchmark.runsRoot, transcriptRoot: fx.transcriptRoot, now },
  );
  await nightQueue(
    { action: "add", kind: "benchmark", planId: planned.plan.planId },
    { paths: fx.paths, now, benchmarksDir: fx.benchmarksDir, harnessDir: fx.benchmark.harnessDir },
  );
  return planned.plan.planId;
}
