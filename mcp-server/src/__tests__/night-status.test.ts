import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listLiveRuns } from "../benchmark/live-runs";
import { listLiveNights, stopNight } from "../night/live";
import { NIGHT_DATE, makeNightFixture, nodeJob, type NightFixture } from "./helpers/night-fixture";

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let fx: NightFixture;
const cleanups: (() => void)[] = [];

beforeEach(async () => {
  fx = await makeNightFixture();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  await fx.cleanup();
});

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitFor(condition: () => boolean | Promise<boolean>, milliseconds = 60000): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
    await sleep(100);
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

/** A process that sleeps in its own group, working in the given directory; killed at the end of the test. */
function sleeper(cwd: string): ChildProcess {
  const child = spawn("sleep", ["60"], { cwd, detached: true, stdio: "ignore" });
  cleanups.push(() => {
    try {
      process.kill(-(child.pid ?? 0), "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  return child;
}

async function writeRunnerFile(date: string, file: Record<string, unknown>): Promise<void> {
  await mkdir(fx.paths.nightDir(date), { recursive: true });
  await writeFile(join(fx.paths.nightDir(date), "runner.pid"), JSON.stringify(file));
}

describe("a live night", () => {
  it("is listed with its current job, stopped by night-stop, and the job recorded as interrupted", async () => {
    const childFile = join(fx.benchmark.base, "child.pid");
    await fx.writeStanding([
      nodeJob("hang", `const c=require('child_process').spawn('sleep',['600'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(childFile)},String(c.pid));setTimeout(()=>{},600000)`),
      nodeJob("never", "0"),
    ]);
    const home = join(fx.benchmark.base, "home");
    const runner = spawn("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "night-shift-run", "{}"], {
      cwd: fx.benchmark.harnessDir,
      detached: true,
      env: {
        ...process.env,
        DUNCAN_ROOT: fx.benchmark.harnessDir,
        AI_NIGHT_WORK_DIR: fx.workRoot,
        AI_BENCHMARK_RUNS_DIR: fx.benchmark.runsRoot,
        AI_NIGHT_CLOCK: `${NIGHT_DATE}T01:00:00`,
        HOME: home,
        NODE_OPTIONS: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => {
      try {
        process.kill(-(runner.pid ?? 0), "SIGKILL");
      } catch {
        // Already gone.
      }
    });
    let stderr = "";
    runner.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => runner.on("close", resolve));

    await waitFor(() => existsSync(childFile));
    await waitFor(async () => (await listLiveNights(fx.paths))[0]?.current?.group !== undefined);

    const [live] = await listLiveNights(fx.paths);
    expect(live).toMatchObject({ date: NIGHT_DATE, pid: runner.pid, verified: true, current: { jobId: "free-hang", kind: "free", verified: true } });

    const result = await stopNight(fx.paths);
    expect(result.stopped.map((night) => night.pid)).toEqual([runner.pid]);
    await exited;
    expect(stderr).toContain("free-hang interrupted");

    const child = Number(await readFile(childFile, "utf-8"));
    await waitFor(() => !isAlive(child));
    expect(await listLiveNights(fx.paths)).toEqual([]);
    expect((await fx.recordsOf()).map((record) => [record.jobId, record.outcome])).toEqual([["free-hang", "interrupted"]]);
    expect(existsSync(join(fx.paths.nightDir(NIGHT_DATE), "runner.pid"))).toBe(false);
    expect(existsSync(join(fx.paths.nightDir(NIGHT_DATE), "snapshot-after.json"))).toBe(true);
  }, 120000);
});

describe("pid files that are not a live night", () => {
  it("ignores a stale file whose process has gone", async () => {
    await writeRunnerFile(NIGHT_DATE, { pid: 999999, group: 999999, root: fx.benchmark.harnessDir, startedAt: "2026-10-27T00:00:00.000Z" });
    expect(await listLiveNights(fx.paths)).toEqual([]);
  });

  it("never takes a live process working elsewhere for the runner, so a reused pid is never stopped", async () => {
    const elsewhere = sleeper(fx.benchmark.base);
    await writeRunnerFile(NIGHT_DATE, { pid: elsewhere.pid, group: elsewhere.pid, root: fx.benchmark.harnessDir, startedAt: "2026-10-27T00:00:00.000Z" });
    expect(await listLiveNights(fx.paths)).toEqual([]);
    expect(await stopNight(fx.paths, 200)).toEqual({ stopped: [], unverified: [] });
    expect(isAlive(elsewhere.pid ?? 0)).toBe(true);
  });

  it("ignores a file whose recorded group is not the process's own", async () => {
    const inRoot = sleeper(fx.benchmark.harnessDir);
    await writeRunnerFile(NIGHT_DATE, { pid: inRoot.pid, group: 2, root: fx.benchmark.harnessDir, startedAt: "2026-10-27T00:00:00.000Z" });
    expect(await listLiveNights(fx.paths)).toEqual([]);
    expect(isAlive(inRoot.pid ?? 0)).toBe(true);
  });

  it("lists a process in its recorded group that works in the config root, and stops it", async () => {
    const runner = sleeper(fx.benchmark.harnessDir);
    await writeRunnerFile(NIGHT_DATE, { pid: runner.pid, group: runner.pid, root: fx.benchmark.harnessDir, startedAt: "2026-10-27T00:00:00.000Z" });
    expect(await listLiveNights(fx.paths)).toMatchObject([{ date: NIGHT_DATE, pid: runner.pid, verified: true }]);
    expect((await stopNight(fx.paths, 5000)).stopped).toHaveLength(1);
    await waitFor(() => !isAlive(runner.pid ?? 0));
  });
});

describe("benchmark runs started by hand", () => {
  it("are neither listed as a night nor touched by night-stop", async () => {
    const runDir = join(fx.benchmark.runsRoot, "round-1", "run-1");
    await mkdir(runDir, { recursive: true });
    const byHand = sleeper(runDir);
    await writeFile(join(runDir, "agent.pid"), `${byHand.pid}\n`);
    expect(await listLiveRuns(fx.benchmark.runsRoot)).toHaveLength(1);

    expect(await listLiveNights(fx.paths)).toEqual([]);
    expect(await stopNight(fx.paths, 200)).toEqual({ stopped: [], unverified: [] });
    expect(isAlive(byHand.pid ?? 0)).toBe(true);
  });
});
