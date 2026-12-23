import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { benchmarkRun, runRound, type PlanResult, type RoundResult, type BenchmarkRunContext } from "../benchmark/runner";
import type { Grade } from "../benchmark/grade";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { readRecords, writeRecord } from "../benchmark/records";
import { builtCommand } from "./helpers/built-command";
import { makeInstallFixture } from "./helpers/install-fixture";
import { FIXTURE_PILLARS, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { openInstall } from "./helpers/open-sessions";
import { machineCheck } from "./helpers/sandbox-fixture";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");

let fx: BenchmarkFixture;
let benchmarksDir: string;
let argvLog: string;
let transcriptRoot: string;

async function seedBenchmarks(): Promise<void> {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind: "question",
    description: "Finds the port",
    instruction: "Where is the port set?",
    sources: [
      { repo: "harness", commit: fx.harnessCommit, at: "." },
      { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
    ],
    tags: ["smoke"],
    grader: { properties: [{ kind: "contains", text: "src/config.json" }, { kind: "contains", text: "8080" }] },
    ...extra,
  });
  const configuration = (name: string, off: string[]) => ({
    name,
    description: name,
    off,
    agentCommand: ["node", STUB, "{instruction}"],
  });
  const files: Record<string, unknown> = {
    "pillars.yaml": { pillars: FIXTURE_PILLARS },
    "tasks/find-port.yaml": task("find-port"),
    "tasks/find-port-again.yaml": task("find-port-again"),
    "tasks/write-code.yaml": task("write-code", {
      kind: "code",
      tags: ["later"],
      grader: { repo: "shop", shippedCommit: fx.shopCommit, hiddenTests: ["src/server.test.ts"], command: "true" },
    }),
    "configs/stub.yaml": configuration("stub", []),
    "configs/stub-no-knowledge.yaml": configuration("stub-no-knowledge", ["knowledge"]),
  };
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
    await writeFile(join(benchmarksDir, path), stringify(value));
  }
}

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  transcriptRoot = join(fx.base, "home", ".claude", "projects");
  argvLog = join(fx.base, "argv.jsonl");
  await seedBenchmarks();
});
afterEach(async () => {
  await fx.cleanup();
});

const context = (overrides: Partial<BenchmarkRunContext> = {}): BenchmarkRunContext => ({
  benchmarksDir,
  harnessDir: fx.harnessDir,
  codebasesDir: fx.codebasesDir,
  runsRoot: fx.runsRoot,
  transcriptRoot,
  install: openInstall(join(fx.base, "install")),
  agentEnvironment: { STUB_TRANSCRIPT_ROOT: transcriptRoot, STUB_RECORD_ARGV: argvLog },
  ...overrides,
});

const plan = async (input: Record<string, unknown> = {}, overrides: Partial<BenchmarkRunContext> = {}) =>
  (await benchmarkRun({ tasks: "smoke", configs: ["stub", "stub-no-knowledge"], repeats: 2, ...input }, context(overrides))) as PlanResult;

const agentCalls = (): number => (existsSync(argvLog) ? readFileSync(argvLog, "utf-8").trim().split("\n").length : 0);

describe("planning a round", () => {
  it("prints the runs and an unknown estimate, writes the plan and starts no agent", async () => {
    const result = await plan();
    expect(result.plan.runs).toHaveLength(2 * 2 * 2);
    expect(result.plan.tasks).toEqual(["find-port-again", "find-port"]);
    expect(result.plan.estimate.totalTokens).toBe("unknown");
    expect(result.plan.estimate.perRun.every((entry) => entry.tokens === "unknown")).toBe(true);
    expect(result.confirm).toContain(`"planId":"${result.plan.planId}"`);
    expect(existsSync(join(benchmarksDir, "plans", `${result.plan.planId}.json`))).toBe(true);
    expect(agentCalls()).toBe(0);
    expect(existsSync(fx.runsRoot)).toBe(false);
  });

  it("refuses unknown tasks and configurations, an unchecked code task and bad repeats", async () => {
    await expect(plan({ tasks: ["nope"] })).rejects.toThrow(/Unknown task or set "nope"/);
    await expect(plan({ configs: ["nope"] })).rejects.toThrow(/Unknown configuration "nope"/);
    await expect(plan({ tasks: ["write-code"] })).rejects.toThrow(/no check record/);
    await expect(plan({ repeats: 0 })).rejects.toThrow(/Invalid repeats/);
  });

  it("refuses a runs root under a repository", async () => {
    await expect(plan({}, { runsRoot: join(fx.harnessDir, "runs") })).rejects.toThrow(/not isolated/);
  });
});

describe("running a confirmed plan", () => {
  it("builds each run directory outside every repository, runs the stub and writes one graded record per run", async () => {
    const { plan: planned } = await plan({ configs: ["stub"], repeats: 2 });
    const result = (await benchmarkRun({ planId: planned.planId }, context())) as RoundResult;

    expect(result.runs).toHaveLength(4);
    expect(result.runs.every((run) => run.outcome === "graded" && run.pass === true && run.tokens === 650)).toBe(true);
    expect(agentCalls()).toBe(4);
    expect(readdirSync(result.recordsDir)).toHaveLength(4);

    const records = await readRecords(benchmarksDir);
    expect(records).toHaveLength(4);
    for (const record of records) {
      expect((record.grade as Grade).properties.map((verdict) => verdict.passed)).toEqual([true, true]);
      expect(record.reportedCost).toEqual({ usd: 0.0123, basis: "notional" });
      expect(record.figures.failedToolCalls.basis).toBe("measured");
      expect(record.harnessCommit).toBe(fx.harnessCommit);
      expect(record.runDir.startsWith(fx.runsRoot)).toBe(true);
      expect(existsSync(join(record.runDir, "mcp-server", "dist", "cli.js"))).toBe(true);
      expect(git(record.runDir, ["rev-parse", "--show-toplevel"]).trim()).toBe(record.runDir);
    }
  });

  it("stops the round before any agent starts when the harness build fails", async () => {
    await writeFile(join(fx.harnessDir, "mcp-server", "package.json"), JSON.stringify({ scripts: { build: "exit 1" } }));
    git(fx.harnessDir, ["add", "-A"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "break the build"]);
    const broken = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
    const text = (await readFile(join(benchmarksDir, "tasks", "find-port.yaml"), "utf-8")).replace(fx.harnessCommit, broken);
    await writeFile(join(benchmarksDir, "tasks", "find-port.yaml"), text);

    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    await expect(benchmarkRun({ planId: planned.planId }, context())).rejects.toThrow(/build failed/);
    expect(agentCalls()).toBe(0);
    expect(await readRecords(benchmarksDir)).toEqual([]);
  });

  it("records a failing answer as graded with a failed property", async () => {
    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    const environment = { STUB_TRANSCRIPT_ROOT: transcriptRoot, STUB_ANSWER: "I do not know." };
    const result = (await benchmarkRun({ planId: planned.planId }, context({ agentEnvironment: environment }))) as RoundResult;
    expect(result.runs[0]).toMatchObject({ outcome: "graded", pass: false });
  });

  it("records the usage reading after a run when the stream had one, and none when it did not", async () => {
    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    const environment = { STUB_TRANSCRIPT_ROOT: transcriptRoot, STUB_STREAM: "normal", STUB_FIVE: "0.4" };
    await benchmarkRun({ planId: planned.planId }, context({ agentEnvironment: environment }));
    const [withStream] = await readRecords(benchmarksDir);
    expect(withStream.usage).toMatchObject({ status: "allowed", fiveHour: { utilization: 0.4 } });

    const { plan: second } = await plan({ tasks: ["find-port-again"], configs: ["stub"], repeats: 1 });
    await benchmarkRun({ planId: second.planId }, context());
    const records = await readRecords(benchmarksDir);
    expect(records.find((record) => record.planId === second.planId)).not.toHaveProperty("usage");
  });

  it("stops at a beforeEachRun stop, keeping the records written and naming the runs not started, and sees the run before", async () => {
    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 3 });
    const seen: { runId: string; index: number; previous?: string }[] = [];
    const result = await runRound(planned.planId, context(), {
      beforeEachRun: async ({ runId, index, previous }) => {
        seen.push({ runId, index, ...(previous === undefined ? {} : { previous: previous.runId }) });
        return index === 2 ? { action: "stop", reason: "the gate said no" } : undefined;
      },
    });

    expect(result.runs).toHaveLength(2);
    expect(result.stopped).toEqual({ reason: "the gate said no", notStarted: ["find-port--stub--r3"] });
    expect(seen).toEqual([
      { runId: "find-port--stub--r1", index: 0 },
      { runId: "find-port--stub--r2", index: 1, previous: "find-port--stub--r1" },
      { runId: "find-port--stub--r3", index: 2, previous: "find-port--stub--r2" },
    ]);
    expect(agentCalls()).toBe(2);
    expect(await readRecords(benchmarksDir)).toHaveLength(2);
  });

  it("records an agent failure as an outcome without a grade", async () => {
    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    const result = (await benchmarkRun({ planId: planned.planId }, context({ agentEnvironment: { STUB_MODE: "fail" } }))) as RoundResult;
    expect(result.runs[0]).toMatchObject({ outcome: "agent-failed", pass: null });
  });

  it("cannot overwrite a record, and runs a plan only once", async () => {
    const { plan: planned } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    await benchmarkRun({ planId: planned.planId }, context());
    const [record] = await readRecords(benchmarksDir);
    const before = await readFile(join(benchmarksDir, "runs", planned.planId, `${record.runId}.json`), "utf-8");

    await expect(writeRecord(benchmarksDir, record)).rejects.toThrow(/already exists/);
    await expect(benchmarkRun({ planId: planned.planId }, context())).rejects.toThrow(/already been run/);
    expect(agentCalls()).toBe(1);
    expect(await readFile(join(benchmarksDir, "runs", planned.planId, `${record.runId}.json`), "utf-8")).toBe(before);
  });

  it("refuses an unknown plan, a plan older than a day and a plan whose harness commit moved", async () => {
    await expect(benchmarkRun({ planId: "round-missing" }, context())).rejects.toThrow(/Unknown plan/);

    const { plan: old } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    const later = new Date(Date.parse(old.createdAt) + 25 * 60 * 60 * 1000);
    await expect(benchmarkRun({ planId: old.planId }, context({ now: () => later }))).rejects.toThrow(/older than 24 hours/);

    const { plan: moved } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    await writeFile(join(fx.harnessDir, "moved.txt"), "x");
    git(fx.harnessDir, ["add", "moved.txt"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "move"]);
    await expect(benchmarkRun({ planId: moved.planId }, context())).rejects.toThrow(/harness commit moved/);
    expect(agentCalls()).toBe(0);
  });

  it("turns the estimate into a number once records exist", async () => {
    const { plan: first } = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    await benchmarkRun({ planId: first.planId }, context());

    const second = await plan({ tasks: ["find-port", "find-port-again"], configs: ["stub"], repeats: 1 });
    expect(second.plan.estimate.perRun).toEqual([
      { task: "find-port", configuration: "stub", tokens: 650 },
      { task: "find-port-again", configuration: "stub", tokens: "unknown" },
    ]);
    expect(second.plan.estimate).toMatchObject({ totalTokens: "unknown", knownTokens: 650, unknownRuns: 1 });

    const third = await plan({ tasks: ["find-port"], configs: ["stub"], repeats: 2 });
    expect(third.plan.estimate.totalTokens).toBe(1300);
  });
});

describe("the benchmark-run command", () => {
  function runCli(args: unknown) {
    return spawnSync("node", [builtCommand(), "benchmark-run", JSON.stringify(args)], {
      encoding: "utf-8",
      cwd: fx.harnessDir,
      env: {
        ...process.env,
        DUNCAN_ROOT: fx.harnessDir,
        AI_BENCHMARK_RUNS_DIR: fx.runsRoot,
        HOME: join(fx.base, "home"),
        STUB_TRANSCRIPT_ROOT: transcriptRoot,
        STUB_RECORD_ARGV: argvLog,
        NODE_OPTIONS: "",
      },
    });
  }

  /** The stand-in program inside the install, of which the run sees the program its configuration names and nothing else. */
  async function standInInInstall(): Promise<void> {
    const program = join(fx.harnessDir, "agent-bin", "stub-agent.mjs");
    await mkdir(join(program, ".."), { recursive: true });
    await copyFile(STUB, program);
    await chmod(program, 0o755);
    await writeFile(join(benchmarksDir, "configs", "stub.yaml"), stringify({ name: "stub", description: "stub", off: [], agentCommand: [program, "{instruction}"] }));
  }

  it("plans without an agent, then runs the plan it printed inside the sandbox, which nothing given to the command opens, and grades it, or stops on a trial with the trial's sentence", async () => {
    if (machineCheck.available) await standInInInstall();
    const planned = runCli({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    expect(planned.status).toBe(0);
    expect(agentCalls()).toBe(0);
    const { plan: printed } = JSON.parse(planned.stdout) as PlanResult;

    const ran = runCli({ planId: printed.planId });
    expect(ran.status).toBe(0);
    const result = JSON.parse(ran.stdout) as RoundResult;
    if (machineCheck.available) {
      expect(result).toMatchObject({ runs: [{ task: "find-port", configuration: "stub", repeat: 1, outcome: "graded", pass: true, tokens: 650 }], sandbox: "sandboxed" });
      const [record] = await readRecords(benchmarksDir);
      expect((record.grade as Grade).properties.map((verdict) => verdict.passed)).toEqual([true, true]);
    } else expect(result.stopped?.reason).toMatch(/^This install is a trial of Duncan/);
  });

  it("exits 1 with a JSON error for an unknown configuration and a missing plan", () => {
    for (const args of [{ tasks: ["find-port"], configs: ["nope"] }, { planId: "round-missing" }]) {
      const result = runCli(args);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr).error).toBeTruthy();
    }
    expect(agentCalls()).toBe(0);
  });
});

describe("a round in an install", () => {
  const folder = (name: string) => {
    const dir = join(fx.harnessDir, "workspaces", name);
    return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
  };
  const places = () => benchmarkPlaces({ mode: "instance", rootDir: fx.harnessDir, default: "main", workspaces: [folder("main"), folder("second")] }, fx.harnessDir);

  async function secondWorkspaceTask(): Promise<void> {
    const text = readFileSync(join(benchmarksDir, "tasks", "find-port.yaml"), "utf-8").replace("id: find-port", "id: second-task");
    await mkdir(join(fx.harnessDir, "workspaces", "second", "benchmarks", "tasks"), { recursive: true });
    await writeFile(join(fx.harnessDir, "workspaces", "second", "benchmarks", "tasks", "second-task.yaml"), text);
  }

  it("lands the plan in the workspace its tasks come from, loads it again and writes records under assistant/benchmarks", async () => {
    await secondWorkspaceTask();
    const { plan: planned } = await plan({ tasks: ["second-task"], configs: ["stub"], repeats: 1 }, { benchmarksDir: places() });
    expect(existsSync(join(fx.harnessDir, "workspaces", "second", "benchmarks", "plans", `${planned.planId}.json`))).toBe(true);
    expect(existsSync(join(benchmarksDir, "plans"))).toBe(false);
    const result = (await benchmarkRun({ planId: planned.planId }, context({ benchmarksDir: places() }))) as RoundResult;
    expect(result.recordsDir).toBe(join(fx.harnessDir, "assistant", "benchmarks", "runs", planned.planId));
    expect(await readRecords(places())).toHaveLength(1);
    expect(await readRecords(benchmarksDir)).toEqual([]);
  });

  it("refuses a round across two workspaces, naming both, before anything is written", async () => {
    await secondWorkspaceTask();
    await expect(plan({ tasks: ["find-port", "second-task"], configs: ["stub"], repeats: 1 }, { benchmarksDir: places() })).rejects.toThrow(
      /more than one workspace \(main, second\).*Plan one round per workspace/,
    );
    expect(existsSync(join(fx.harnessDir, "workspaces"))).toBe(true);
    expect(existsSync(join(fx.harnessDir, "workspaces", "main", "benchmarks"))).toBe(false);
    expect(existsSync(join(fx.harnessDir, "workspaces", "second", "benchmarks", "plans"))).toBe(false);
    expect(existsSync(join(benchmarksDir, "plans"))).toBe(false);
  });

  it("finds a plan held by the old folder", async () => {
    const { plan: planned } = await plan({ configs: ["stub"], repeats: 1 });
    expect(existsSync(join(benchmarksDir, "plans", `${planned.planId}.json`))).toBe(true);
    const result = (await benchmarkRun({ planId: planned.planId }, context({ benchmarksDir: places() }))) as RoundResult;
    expect(result.runs.length).toBeGreaterThan(0);
  });
});

describe("a benchmark command on a fixture install", () => {
  it("finds the pillars file and the shipped configuration in the engine folder", async () => {
    const install = await makeInstallFixture("benchmark-install-");
    try {
      const refused = install.runRaw("benchmark-run", { tasks: ["nope"], configs: ["full"] });
      expect(refused.status).toBe(1);
      const message = JSON.parse(refused.stderr).error as string;
      expect(message).not.toContain("file not found");
      expect(message).toContain('Unknown task or set "nope"');
    } finally {
      await install.cleanup();
    }
  }, 120_000);
});
