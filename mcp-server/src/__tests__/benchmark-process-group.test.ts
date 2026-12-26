import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { runAgent } from "../benchmark/agent";
import { runGraderCommand } from "../benchmark/grade-code";
import { listLiveRuns, stopLiveRuns } from "../benchmark/live-runs";
import { isGroupAlive } from "../utils/process-group";
import { readRecords } from "../benchmark/records";
import { benchmarkRun, type PlanResult } from "../benchmark/runner";
import { FIXTURE_PILLARS, makeBenchmarkFixture, configurationOf, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { builtCommand } from "./helpers/built-command";
import { openInstall } from "./helpers/open-sessions";
import { commitAll } from "./helpers/comparison-fixture";
import { itInSandbox } from "./helpers/sandbox-fixture";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");
const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let base: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "benchmark-group-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitFor(condition: () => boolean | Promise<boolean>, milliseconds = 15000): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
    await sleep(50);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const childPid = async (file: string): Promise<number> => Number(await readFile(file, "utf-8"));

describe("a run's process group", () => {
  const childFile = (): string => join(base, "child.pid");

  /** A run directory the way the runner lays them out: <runs root>/<round>/<run>. */
  async function liveRequest(extra = {}) {
    const runDir = join(base, "runs", "round-1", "run-1");
    await mkdir(runDir, { recursive: true });
    return {
      instruction: "x",
      runDir,
      settingsPath: join(runDir, "settings.json"),
      configuration: configurationOf("c", [], { agentCommand: ["node", STUB] }),
      transcriptRoot: join(base, "transcripts"),
      install: openInstall(join(base, "install")),
      environment: { STUB_MODE: "spawn-child", STUB_CHILD_PID: childFile() },
      pidFile: join(runDir, "agent.pid"),
      ...extra,
    };
  }

  it("is ended at the timeout, with what the agent started", async () => {
    const run = await runAgent(await liveRequest({ timeoutMs: 700 }));
    expect(run.outcome).toBe("timed-out");
    const pid = await childPid(childFile());
    await waitFor(() => !isAlive(pid));
    expect(existsSync(join(base, "runs", "round-1", "run-1", "agent.pid"))).toBe(false);
  });

  it("is listed while live, stopped by benchmark-stop, and recorded as interrupted", async () => {
    const request = await liveRequest();
    const running = runAgent(request);
    await waitFor(() => existsSync(childFile()) && existsSync(request.pidFile));

    const live = await listLiveRuns(join(base, "runs"));
    expect(live).toMatchObject([{ round: "round-1", run: "run-1", minutes: expect.any(Number), verified: true }]);
    expect(live[0].pid).toBe(Number((await readFile(request.pidFile, "utf-8")).trim()));

    expect(await stopLiveRuns(join(base, "runs"), "another-run")).toEqual({ stopped: [], unverified: [] });
    expect((await stopLiveRuns(join(base, "runs"), "run-1")).stopped).toHaveLength(1);
    expect((await running).outcome).toBe("interrupted");

    const pid = await childPid(childFile());
    await waitFor(() => !isAlive(pid));
    expect(await listLiveRuns(join(base, "runs"))).toEqual([]);
    expect(existsSync(request.pidFile)).toBe(false);
  });

  it("never takes a live group working elsewhere for the run, so a reused pid is never stopped", async () => {
    const runDir = join(base, "runs", "round-1", "run-1");
    await mkdir(runDir, { recursive: true });
    const elsewhere = spawn("sleep", ["30"], { cwd: base, detached: true, stdio: "ignore" });
    try {
      await writeFile(join(runDir, "agent.pid"), `${elsewhere.pid}\n`);
      expect(await listLiveRuns(join(base, "runs"))).toEqual([]);
      expect(await stopLiveRuns(join(base, "runs"))).toEqual({ stopped: [], unverified: [] });
      expect(isAlive(elsewhere.pid!)).toBe(true);
    } finally {
      process.kill(-elsewhere.pid!, "SIGKILL");
    }
  });

  it("ignores a stale pid file", async () => {
    const runDir = join(base, "runs", "round-1", "run-1");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "agent.pid"), "999999\n");
    expect(await listLiveRuns(join(base, "runs"))).toEqual([]);
  });

  it("ends a grader command's children at its timeout", async () => {
    const file = join(base, "grader-child.pid");
    const result = await runGraderCommand(`sleep 600 & echo $! > ${file}; wait`, base, 700, { isOpen: true });
    expect(result.exitCode).toBe(-1);
    await waitFor(() => existsSync(file));
    const pid = await childPid(file);
    await waitFor(() => !isAlive(pid));
  });
});

describe("an interrupted round", () => {
  let fx: BenchmarkFixture;
  beforeEach(async () => {
    fx = await makeBenchmarkFixture();
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  it("kills the live run on SIGINT, records it as interrupted and stops", async () => {
    const benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
    const files: Record<string, unknown> = {
      "pillars.yaml": { pillars: FIXTURE_PILLARS },
      "configs/stub.yaml": { name: "stub", description: "stub", off: [], agentCommand: ["node", STUB, "{instruction}"] },
      "tasks/find-port.yaml": {
        id: "find-port",
        kind: "question",
        description: "d",
        instruction: "Where?",
        sources: [{ repo: "harness", commit: fx.harnessCommit, at: "." }],
        tags: ["smoke"],
        grader: { properties: [{ kind: "contains", text: "8080" }] },
      },
      "tasks/second.yaml": {
        id: "second",
        kind: "question",
        description: "d",
        instruction: "Where?",
        sources: [{ repo: "harness", commit: fx.harnessCommit, at: "." }],
        tags: ["smoke"],
        grader: { properties: [{ kind: "contains", text: "8080" }] },
      },
    };
    for (const [path, value] of Object.entries(files)) {
      await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
      await writeFile(join(benchmarksDir, path), stringify(value));
    }
    const home = join(fx.base, "home");
    const { plan } = (await benchmarkRun(
      { tasks: ["smoke"], configs: ["stub"], repeats: 1 },
      { benchmarksDir, harnessDir: fx.harnessDir, codebasesDir: fx.codebasesDir, runsRoot: fx.runsRoot, transcriptRoot: home },
    )) as PlanResult;

    const childFile = join(fx.base, "child.pid");
    // A round of its own process, as the command runs one, with the install whose sessions the tests run outside the sandbox.
    const context = { benchmarksDir, harnessDir: fx.harnessDir, codebasesDir: fx.codebasesDir, runsRoot: fx.runsRoot, transcriptRoot: home, install: openInstall(fx.harnessDir) };
    const round = join(fx.base, "round.mjs");
    await writeFile(
      round,
      [
        `import { benchmarkRun } from ${JSON.stringify(pathToFileURL(join(mcpRoot, "src", "benchmark", "runner.ts")).href)};`,
        `const progress = (line) => process.stderr.write(line + "\\n");`,
        `benchmarkRun({ planId: ${JSON.stringify(plan.planId)} }, { ...${JSON.stringify(context)}, progress }).then((result) => process.stdout.write(JSON.stringify(result)), (error) => { process.stderr.write(error.message); process.exitCode = 1; });`,
      ].join("\n"),
    );
    const runner = spawn("node", ["--import", tsxLoader, round], {
      cwd: fx.harnessDir,
      env: {
        ...process.env,
        HOME: home,
        STUB_MODE: "spawn-child",
        STUB_CHILD_PID: childFile,
        NODE_OPTIONS: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    runner.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => runner.on("close", resolve));

    await waitFor(() => existsSync(childFile), 60000);
    const pid = await childPid(childFile);
    runner.kill("SIGINT");

    expect(await exited).toBe(1);
    await waitFor(() => !isAlive(pid));
    expect(stderr).toContain("started");
    expect(stderr).toContain("interrupted");

    const records = await readRecords(benchmarksDir);
    expect(records).toHaveLength(1);
    expect(records[0].outcome).toBe("interrupted");
  }, 90000);

  itInSandbox("ends the built command's own round inside the sandbox on SIGINT, records the run as interrupted and leaves nothing running", async () => {
    // The stand-in comes with the harness into the run directory, since a run is not shown the install; the environment does not reach inside, so the hanging one is its own file.
    const agentBin = join(fx.harnessDir, "agent-bin");
    await mkdir(agentBin, { recursive: true });
    await copyFile(STUB, join(agentBin, "stub-agent.mjs"));
    await writeFile(join(agentBin, "hang.mjs"), 'import { join } from "node:path";\nprocess.env.STUB_MODE = "spawn-child";\nprocess.env.STUB_CHILD_PID = join(process.cwd(), "child.pid");\nawait import("./stub-agent.mjs");\n');
    const harnessCommit = commitAll(fx.harnessDir, "the stand-in");
    const benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
    const files: Record<string, unknown> = {
      "pillars.yaml": { pillars: FIXTURE_PILLARS },
      "configs/stub.yaml": { name: "stub", description: "stub", off: [], agentCommand: ["node", "{runDir}/agent-bin/hang.mjs", "{instruction}"] },
      "tasks/find-port.yaml": {
        id: "find-port",
        kind: "question",
        description: "d",
        instruction: "Where?",
        sources: [{ repo: "harness", commit: harnessCommit, at: "." }],
        tags: ["smoke"],
        grader: { properties: [{ kind: "contains", text: "8080" }] },
      },
    };
    for (const [path, value] of Object.entries(files)) {
      await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
      await writeFile(join(benchmarksDir, path), stringify(value));
    }
    const home = join(fx.base, "home");
    await mkdir(home, { recursive: true });
    const environment = { ...process.env, DUNCAN_ROOT: fx.harnessDir, AI_BENCHMARK_RUNS_DIR: fx.runsRoot, HOME: home, NODE_OPTIONS: "" };
    const command = (args: unknown) => spawn("node", [builtCommand(), "benchmark-run", JSON.stringify(args)], { cwd: fx.harnessDir, env: environment, stdio: ["ignore", "pipe", "pipe"] });

    const planning = command({ tasks: ["find-port"], configs: ["stub"], repeats: 1 });
    let planned = "";
    planning.stdout.on("data", (chunk: Buffer) => (planned += chunk.toString()));
    expect(await new Promise<number | null>((resolve) => planning.on("close", resolve))).toBe(0);
    const { plan } = JSON.parse(planned) as PlanResult;

    const runner = command({ planId: plan.planId });
    let stderr = "";
    runner.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => runner.on("close", resolve));

    await waitFor(async () => (await listLiveRuns(fx.runsRoot)).length === 1, 60000);
    const [live] = await listLiveRuns(fx.runsRoot);
    await waitFor(async () => existsSync(join(fx.runsRoot, live.round, live.run, "child.pid")), 30000);
    expect(isGroupAlive(live.pid)).toBe(true);
    runner.kill("SIGINT");

    expect(await exited).toBe(1);
    await waitFor(async () => !isGroupAlive(live.pid));
    expect(await listLiveRuns(fx.runsRoot)).toEqual([]);
    expect(stderr).toContain("interrupted");

    const records = await readRecords(benchmarksDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome: "interrupted", sandbox: "sandboxed" });
  }, 120000);
});
