import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { currentPidSpace, listLiveJobs, markJobStarted, registerJob } from "../heavy/registry";
import { runHeavy, type StartedJob } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";

/**
 * What holds the line is a job that runs and whose owner can be named: it goes with its heavy-run,
 * does not wait for the job it is part of, and is told from a later process with its number. Every
 * registry here is the test's own, and only processes a case started are ended.
 */

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
const cliArgs = (input: unknown): string[] => ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "heavy-run", JSON.stringify(input)];

let registryDir: string;
let groups: number[];

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-owner-"));
  groups = [];
});

afterEach(async () => {
  for (const group of groups) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // Gone, as it should be.
    }
  }
  await rm(registryDir, { recursive: true, force: true });
});

const environment = (): NodeJS.ProcessEnv => {
  const { DUNCAN_HEAVY_JOB: _outer, ...clean } = process.env;
  return { ...clean, AI_HEAVY_JOBS_DIR: registryDir, AI_HEAVY_HEADROOM_MB: "0", NODE_OPTIONS: "" };
};

interface Command {
  child: ChildProcess;
  output: () => string;
  code: Promise<number | string | null>;
}

function heavyRun(input: Record<string, unknown>): Command {
  const child = spawn(process.execPath, cliArgs({ cwd: registryDir, ...input }), { cwd: registryDir, detached: true, stdio: ["ignore", "pipe", "pipe"], env: environment() });
  groups.push(child.pid as number);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk) => (output += chunk));
  return { child, output: () => output, code: new Promise((resolve) => child.on("close", (code, signal) => resolve(code ?? signal))) };
}

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const entryFiles = (): string[] => readdirSync(registryDir).filter((name) => name.endsWith(".json") && !name.startsWith("."));

async function startedJob(): Promise<{ pid: number; pgid: number }> {
  for (let at = 0; at < 200; at++) {
    const [entry] = listLiveJobs(registryDir);
    if (entry?.pgid != null) {
      groups.push(entry.pgid);
      return { pid: entry.pid, pgid: entry.pgid };
    }
    await pause(100);
  }
  throw new Error("no job started");
}

const node = (script: string): string[] => [process.execPath, "-e", script];
const idle = "setInterval(() => {}, 1000)";

describe("a job goes with its heavy-run", () => {
  it("is ended when the terminal ends, and leaves no entry", async () => {
    const holder = heavyRun({ command: node(idle) });
    const job = await startedJob();
    await pause(500);
    holder.child.kill("SIGHUP");
    expect(await holder.code).toBe(129);
    expect(isAlive(-job.pgid)).toBe(false);
    expect(entryFiles()).toEqual([]);
  }, 30_000);

  it("is ended though writing to the closed terminal fails", async () => {
    const holder = heavyRun({ command: node("setInterval(() => console.log('tick'), 50)") });
    const job = await startedJob();
    holder.child.stdout?.destroy();
    holder.child.stderr?.destroy();
    await pause(1000);
    holder.child.kill("SIGHUP");
    expect(await holder.code).toBe(129);
    expect(isAlive(-job.pgid)).toBe(false);
  }, 30_000);

  it("is gone, though it does not listen, before the two seconds are over after which the night ends a heavy-run by force", async () => {
    const holder = heavyRun({ command: node(`process.on('SIGTERM', () => {}); ${idle}`) });
    const job = await startedJob();
    await pause(1000);
    process.kill(-(holder.child.pid as number), "SIGTERM");
    await pause(1900);
    expect(isAlive(-job.pgid)).toBe(false);
    await holder.code;
    expect(entryFiles()).toEqual([]);
  }, 30_000);

  it("is left alone by those who wait when its heavy-run was killed outright", async () => {
    const holder = heavyRun({ command: node(idle) });
    const job = await startedJob();
    holder.child.kill("SIGKILL");
    await holder.code;
    const waiter = heavyRun({ command: node("1"), timeoutMinutes: 0.02 });
    expect(await waiter.code).toBe(75);
    expect(isAlive(-job.pgid)).toBe(true);
  }, 30_000);
});

describe("a caller told to end", () => {
  it("starts no further job in the same process", async () => {
    const signals = new EventEmitter();
    let starts = 0;
    const run = () =>
      runHeavy(
        { command: ["true"], cwd: registryDir, kind: "other", timeoutMinutes: 1 },
        { registryDir, headroomMb: 0, estimates: DEFAULT_HEAVY_JOB_ESTIMATES, readMemory: () => ({ availableMb: 3000, source: "meminfo" }), totalMemoryMb: 32_000, signals, print: () => undefined, startJob: () => ((starts += 1), signals.emit("SIGTERM"), { pid: 0, done: Promise.resolve({ exitCode: 0, output: "" }) }) },
      );
    expect((await run()).exitCode).toBe(143);
    expect(await run()).toMatchObject({ outcome: "interrupted", exitCode: 143 });
    expect(starts).toBe(1);
  });
});

describe("a job does not wait for the job it is part of", () => {
  const callsHeavyRun = (timeoutMinutes: number): string[] =>
    node(
      `const r = require('node:child_process').spawnSync(process.execPath, ${JSON.stringify(cliArgs({ command: node("console.log('inner ran')"), cwd: tmpdir(), timeoutMinutes }))}, { encoding: 'utf-8' }); process.stdout.write(r.stdout + r.stderr); process.exit(r.status)`,
    );

  it("runs a heavy-run called by a job run whole at once", async () => {
    const outer = heavyRun({ command: callsHeavyRun(0.1) });
    expect(await outer.code).toBe(0);
    expect(outer.output()).toContain("inner ran");
  }, 60_000);

  it("still waits for another's job", async () => {
    registerJob(registryDir, { argv: ["ng", "build"], cwd: "/web", kind: "build", estimatedPeakMb: 1, shard: "1/2" });
    registerJob(registryDir, { argv: ["npx", "tsc"], cwd: "/web", kind: "typecheck", estimatedPeakMb: 1, shard: null });
    const handed: (NodeJS.ProcessEnv | undefined)[] = [];
    const run = (env: NodeJS.ProcessEnv) =>
      runHeavy(
        { command: ["true"], cwd: registryDir, kind: "other", timeoutMinutes: 0.001, env },
        {
          registryDir,
          headroomMb: 0,
          estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
          readMemory: () => ({ availableMb: 3000, source: "meminfo" }),
          totalMemoryMb: 32_000,
          sleep: () => pause(20),
          signals: new EventEmitter(),
          print: () => undefined,
          startJob: (_argv, _cwd, _sink, _env, system): StartedJob => (handed.push(system?.handed), { pid: 0, done: Promise.resolve({ exitCode: 0, output: "" }) }),
        },
      );
    const whole = listLiveJobs(registryDir).find((entry) => entry.shard === null)?.id as string;
    const sharded = listLiveJobs(registryDir).find((entry) => entry.shard !== null)?.id as string;
    // Part of the sharded one only: the one run whole is another's.
    expect((await run({ DUNCAN_HEAVY_JOB: sharded })).exitCode).toBe(75);
    // A mark of a job that is gone means nothing.
    expect((await run({ DUNCAN_HEAVY_JOB: "1-1-aaaaaa" })).exitCode).toBe(75);
    expect((await run({ DUNCAN_HEAVY_JOB: whole })).exitCode).toBe(0);
    // The job is handed the whole chain it is part of.
    expect(handed[0]?.DUNCAN_HEAVY_JOB?.split(" ")).toEqual([whole, expect.any(String)]);
  });

  it("does not count the memory of the job it is part of", async () => {
    const outer = registerJob(registryDir, { argv: ["npx", "jest"], cwd: "/w", kind: "test", estimatedPeakMb: 30_000, shard: "1/2" });
    const summary = await runHeavy(
      { command: ["true"], cwd: registryDir, kind: "other", timeoutMinutes: 0.001, env: { DUNCAN_HEAVY_JOB: outer.id } },
      { registryDir, headroomMb: 0, estimates: DEFAULT_HEAVY_JOB_ESTIMATES, readMemory: () => ({ availableMb: 3000, source: "meminfo" }), totalMemoryMb: 32_000, sleep: () => pause(20), signals: new EventEmitter(), print: () => undefined, startJob: () => ({ pid: 0, done: Promise.resolve({ exitCode: 0, output: "" }) }) },
    );
    expect(summary.exitCode).toBe(0);
  });
});

describe("a number given out again holds nothing", () => {
  function sleeper(): number {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    groups.push(child.pid as number);
    return child.pid as number;
  }
  const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
  const earlier = (pid: number, startedAt: string): void =>
    writeFileSync(join(registryDir, "1-1-aaaaaa.json"), JSON.stringify({ id: "1-1-aaaaaa", pid, pgid: pid, runnerPid: 4_190_000, pidSpace: currentPidSpace(), argv: ["npx", "jest"], cwd: "/w", kind: "test", estimatedPeakMb: 1, startedAt, shard: null }));

  it("drops an entry of an earlier version that is much older than the process with its number", () => {
    earlier(sleeper(), hoursAgo(3));
    expect(listLiveJobs(registryDir)).toEqual([]);
    expect(entryFiles()).toEqual([]);
  });

  it("counts an entry of an earlier version whose job runs, its process a little younger than it", () => {
    earlier(sleeper(), new Date(Date.now() - 60_000).toISOString());
    expect(listLiveJobs(registryDir)).toHaveLength(1);
  });

  it("records the start of the process it names, and drops the entry when the number has another start", () => {
    const entry = registerJob(registryDir, { argv: ["npx", "jest"], cwd: "/w", kind: "test", estimatedPeakMb: 1, shard: null });
    const pid = sleeper();
    const started = markJobStarted(registryDir, entry, pid, pid);
    const startOf = (of: number): number => Number(readFileSync(`/proc/${of}/stat`, "utf-8").split(") ")[1].split(" ")[19]);
    expect(entry.start).toBe(startOf(process.pid));
    expect(started.start).toBe(startOf(pid));
    expect(listLiveJobs(registryDir)).toHaveLength(1);
    writeFileSync(join(registryDir, `${entry.id}.json`), JSON.stringify({ ...started, start: startOf(pid) - 1 }));
    expect(listLiveJobs(registryDir)).toEqual([]);
  });

  it("counts a job whose first process ended while its children run", async () => {
    const leader = spawn("sh", ["-c", "sleep 30 & sleep 0.3"], { detached: true, stdio: "ignore" });
    groups.push(leader.pid as number);
    const entry = registerJob(registryDir, { argv: ["sh"], cwd: "/w", kind: "other", estimatedPeakMb: 1, shard: null });
    markJobStarted(registryDir, entry, leader.pid as number, leader.pid as number);
    await new Promise((resolve) => leader.on("exit", resolve));
    expect(listLiveJobs(registryDir)).toHaveLength(1);
  });
});
