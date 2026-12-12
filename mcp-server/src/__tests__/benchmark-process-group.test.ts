import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { runAgent } from "../benchmark/agent";
import { runGraderCommand } from "../benchmark/grade-code";
import { listLiveRuns, stopLiveRuns } from "../benchmark/live-runs";
import { readRecords } from "../benchmark/records";
import { benchmarkRun, type PlanResult } from "../benchmark/runner";
import { FIXTURE_PILLARS, makeBenchmarkFixture, configurationOf, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { openInstall, setSessionsOpen } from "./helpers/open-sessions";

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

async function waitFor(condition: () => boolean, milliseconds = 15000): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!condition()) {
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
    const result = await runGraderCommand(`sleep 600 & echo $! > ${file}; wait`, base, 700);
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
    setSessionsOpen(fx.harnessDir);
    const runner = spawn("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "benchmark-run", JSON.stringify({ planId: plan.planId })], {
      cwd: fx.harnessDir,
      env: {
        ...process.env,
        DUNCAN_ROOT: fx.harnessDir,
        AI_BENCHMARK_RUNS_DIR: fx.runsRoot,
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
});
