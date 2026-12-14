import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inferHeavyJob, stripCommandPrefix } from "../heavy/infer";
import { listLiveJobs, registerJob } from "../heavy/registry";
import { parseTestOutput } from "../heavy/results";
import {
  EXIT_WAIT_FAILED,
  type HeavyRunDeps,
  type JobStarter,
  type StartedJob,
  formatSummary,
  planShards,
  runHeavy,
  shardCommand,
  startJob,
} from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";
import { shellCommands } from "../heavy/shell";

const estimates = DEFAULT_HEAVY_JOB_ESTIMATES;
const scripts: Record<string, Record<string, string>> = {
  "/api": {
    test: "jest --config jest.config.cjs",
    build: "nest build",
    lint: "eslint \"src/**/*.ts\" --fix",
    check: "npm run lint && npm run build && npm test",
    typecheck: "tsc --noEmit -p tsconfig.json",
    "test:unit": "NODE_OPTIONS=--max-old-space-size=4096 jest src",
    start: "nest start",
  },
  "/web": { build: "ng build --configuration production", test: "ng test", start: "ng serve", vt: "vitest run" },
};
const readPackage = (directory: string): Record<string, string> | null => scripts[directory] ?? null;

describe("the job kind inferred from argv", () => {
  it.each([
    [["npx", "jest"], "/api", "test", "jest", "jest"],
    [["npx", "--yes", "jest", "heavy-run", "--runInBand"], "/api", "test", "jest", "jest"],
    [["npm", "test"], "/api", "test", "jest", "jest"],
    [["npm", "run", "test:unit"], "/api", "test", "jest", "jest"],
    [["yarn", "test"], "/api", "test", "jest", "jest"],
    [["pnpm", "run", "test"], "/api", "test", "jest", "jest"],
    [["npm", "--prefix", "/web", "run", "vt"], "/api", "test", "vitest", "vitest"],
    [["npx", "tsc", "--noEmit"], "/api", "typecheck", "tsc", null],
    [["tsc"], "/api", "build", "tsc", null],
    [["npm", "run", "typecheck"], "/api", "typecheck", "tsc", null],
    [["npm", "run", "build"], "/api", "build", "nest-build", null],
    [["npm", "run", "build"], "/web", "build", "ng-build", null],
    [["npx", "ng", "build"], "/web", "build", "ng-build", null],
    [["ng", "test"], "/web", "test", "ng-test", null],
    [["npm", "run", "lint"], "/api", "lint", "eslint", null],
    [["./node_modules/.bin/eslint", "src"], "/api", "lint", "eslint", null],
    [["npm", "run", "check"], "/api", "test", "jest", null],
    [["npm", "run", "build"], "/elsewhere", "build", "script", null],
    [["env", "CI=1", "timeout", "600", "npx", "jest"], "/api", "test", "jest", "jest"],
  ])("%j in %s is %s via %s", (argv, cwd, kind, tool, runner) => {
    const job = inferHeavyJob(argv, cwd, readPackage);
    expect(job).toMatchObject({ kind, tool, shardableRunner: runner });
  });

  it.each([
    [["git", "status"]],
    [["ls", "-la"]],
    [["npm", "install"]],
    [["npm", "run", "start"]],
    [["npx", "ng", "serve"]],
    [["npx", "prettier", "--check", "."]],
    [["npx", "tsc", "--version"]],
    [["npx", "jest", "--help"]],
    [["node", "dist/cli.js", "heavy-run", "{}"]],
  ])("%j is not heavy", (argv) => {
    expect(inferHeavyJob(argv, "/api", readPackage)).toBeNull();
  });

  it("knows explicit test arguments from option values", () => {
    expect(inferHeavyJob(["npx", "jest", "heavy-run", "--runInBand"], "/api", readPackage)?.hasExplicitTests).toBe(true);
    expect(inferHeavyJob(["npx", "jest", "-c", "jest.config.cjs", "--ci"], "/api", readPackage)?.hasExplicitTests).toBe(false);
    expect(inferHeavyJob(["npm", "test", "--", "night"], "/api", readPackage)?.hasExplicitTests).toBe(true);
    expect(inferHeavyJob(["npx", "vitest", "run"], "/api", readPackage)?.hasExplicitTests).toBe(false);
  });

  it("does not shard a watch run or one that already names its shard", () => {
    expect(inferHeavyJob(["npx", "jest", "--watch"], "/api", readPackage)?.shardableRunner).toBeNull();
    expect(inferHeavyJob(["npx", "jest", "--shard=1/2"], "/api", readPackage)?.shardableRunner).toBeNull();
  });

  it("reads the workers a test command asks for", () => {
    expect(inferHeavyJob(["npx", "jest", "--runInBand"], "/api", readPackage)?.requestedWorkers).toBe(1);
    expect(inferHeavyJob(["npx", "jest", "--maxWorkers", "4"], "/api", readPackage)?.requestedWorkers).toBe(4);
    expect(inferHeavyJob(["npm", "test", "--", "--maxWorkers=2"], "/api", readPackage)?.requestedWorkers).toBe(2);
    expect(inferHeavyJob(["npx", "jest"], "/api", readPackage)?.requestedWorkers).toBeNull();
    expect(inferHeavyJob(["npx", "tsc", "--noEmit"], "/api", readPackage)?.requestedWorkers).toBeNull();
  });

  it("strips environment assignments and wrappers in front", () => {
    expect(stripCommandPrefix(["A=1", "nice", "-n", "5", "time", "npx", "jest"])).toEqual(["npx", "jest"]);
  });

  it("splits shell lines into commands", () => {
    expect(shellCommands("cd 'my dir' && npx jest a 2>&1 | tail -5; echo \"done now\"")).toEqual([
      ["cd", "my dir"],
      ["npx", "jest", "a"],
      ["tail", "-5"],
      ["echo", "done now"],
    ]);
    expect(shellCommands("echo $(date)")).toBeNull();
  });
});

describe("the shard plan", () => {
  const plan = (capacityMb: number, fileCount: number | null = 200, explicitTests = false) =>
    planShards({ capacityMb, estimates, workerCount: 31, fileCount, explicitTests });

  it("splits into more shards as the capacity left shrinks", () => {
    const roomy = plan(13_000);
    const tight = plan(6_000);
    expect(roomy).toMatchObject({ shards: 3, workers: 12 });
    expect(tight).toMatchObject({ shards: 7, workers: 5 });
    expect(tight?.reason).toContain("free for heavy jobs");
  });

  it("runs whole when the default worker count fits", () => {
    expect(plan(40_000)).toMatchObject({ shards: 1, workers: 31 });
  });

  it("runs in band shards when only one worker fits, never more shards than test files", () => {
    const heavyWorkers = { ...estimates, testWorkerMb: 1_500 };
    const inBand = (fileCount: number) =>
      planShards({ capacityMb: 2_100, estimates: heavyWorkers, workerCount: 31, fileCount, explicitTests: false });
    expect(inBand(200)).toMatchObject({ shards: 31, workers: 1 });
    expect(inBand(4)).toMatchObject({ shards: 4, workers: 1 });
  });

  it("runs named tests whole", () => {
    expect(plan(6_000, 2, true)).toMatchObject({ shards: 1, workers: 2 });
  });

  it("gives no plan when not even one process in band fits", () => {
    expect(plan(1_000)).toBeNull();
  });
});

describe("the shard command", () => {
  const job = (argv: string[]) => {
    const inferred = inferHeavyJob(argv, "/api", readPackage);
    if (inferred === null) throw new Error("not heavy");
    return inferred;
  };

  it("appends worker and shard options to a direct run, replacing the command's own", () => {
    const argv = ["npx", "jest", "--runInBand", "--ci"];
    expect(shardCommand(argv, job(argv), 4, { index: 2, of: 3 })).toEqual([
      "npx", "jest", "--ci", "--maxWorkers=4", "--shard=2/3", "--passWithNoTests",
    ]);
  });

  it("puts them after -- for an npm script", () => {
    expect(shardCommand(["npm", "test"], job(["npm", "test"]), 1, { index: 1, of: 2 })).toEqual([
      "npm", "test", "--", "--runInBand", "--shard=1/2", "--passWithNoTests",
    ]);
    const argv = ["npm", "test", "--", "night", "--maxWorkers", "8"];
    expect(shardCommand(argv, job(argv), 2, null)).toEqual(["npm", "test", "--", "night", "--maxWorkers=2"]);
  });

  it("uses Vitest's own option for a single worker", () => {
    const argv = ["npx", "vitest", "run"];
    expect(shardCommand(argv, job(argv), 1, null)).toEqual(["npx", "vitest", "run", "--no-file-parallelism"]);
  });
});

describe("test output", () => {
  it("reads Jest's counts and failing tests, once each", () => {
    const output = [
      "FAIL src/__tests__/a.test.ts",
      "  ● suite › adds up",
      "PASS src/__tests__/b.test.ts",
      "FAIL src/__tests__/c.test.ts",
      "  ● Test suite failed to run",
      "Summary of all failing tests",
      "  ● suite › adds up",
      "Tests:       1 failed, 2 skipped, 9 passed, 12 total",
    ].join("\n");
    expect(parseTestOutput(output)).toEqual({
      counts: { passed: 9, failed: 1, total: 12 },
      failingTests: ["suite › adds up", "src/__tests__/c.test.ts: Test suite failed to run"],
    });
  });

  it("reads Vitest's", () => {
    const output = " FAIL  src/a.test.ts > suite > adds up\n      Tests  1 failed | 9 passed (10)\n";
    expect(parseTestOutput(output)).toEqual({
      counts: { passed: 9, failed: 1, total: 10 },
      failingTests: ["src/a.test.ts > suite > adds up"],
    });
  });
});

let registryDir: string;

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-run-"));
});

afterEach(async () => {
  await rm(registryDir, { recursive: true, force: true });
});

interface Harness {
  deps: HeavyRunDeps;
  started: string[][];
  printed: string[];
  clock: { now: number };
}

/** A stub test runner: every start succeeds with a Jest summary unless the argv is given a failure. */
function harness(options: {
  memory?: number[];
  totalMemoryMb?: number;
  failOn?: (argv: string[]) => boolean;
  fileCount?: number | null;
}): Harness {
  const started: string[][] = [];
  const printed: string[] = [];
  const clock = { now: 0 };
  const memory = options.memory ?? [17_000];
  let reads = 0;
  const startJob: JobStarter = (argv): StartedJob => {
    started.push(argv);
    // Each shard's own entry is live while it runs.
    expect(listLiveJobs(registryDir, () => true).some((entry) => entry.argv.join(" ") === argv.join(" "))).toBe(true);
    const failing = options.failOn?.(argv) ?? false;
    const output = failing
      ? "FAIL src/x.test.ts\n  ● x › breaks\nTests:       1 failed, 4 passed, 5 total\n"
      : "Tests:       5 passed, 5 total\n";
    clock.now += 1000;
    return { pid: 1_000_000 + started.length, done: Promise.resolve({ exitCode: failing ? 1 : 0, output }) };
  };
  const deps: HeavyRunDeps = {
    registryDir,
    headroomMb: 4096,
    estimates,
    readMemory: () => ({ availableMb: memory[Math.min(reads++, memory.length - 1)], source: "meminfo" }),
    isAlive: () => true,
    totalMemoryMb: options.totalMemoryMb ?? 32_000,
    workerCount: 31,
    readPackage,
    startJob,
    listTests: () => Promise.resolve(options.fileCount === undefined ? 200 : options.fileCount),
    now: () => clock.now,
    sleep: (milliseconds) => {
      clock.now += milliseconds;
      return Promise.resolve();
    },
    pollMs: 5_000,
    waitLineMs: 60_000,
    signals: new EventEmitter(),
    print: (line) => printed.push(line),
    sink: { stdout: () => undefined, stderr: () => undefined },
  };
  return { deps, started, printed, clock };
}

const request = (command: string[], cwd = "/api") => ({ command, cwd, timeoutMinutes: 30 });

describe("running a test suite", () => {
  it("grows the split when another heavy job is registered", async () => {
    const alone = harness({});
    const aloneSummary = await runHeavy(request(["npm", "test"]), alone.deps);

    registerJob(registryDir, { argv: ["sleep", "600"], cwd: "/", kind: "build", estimatedPeakMb: 6_000, shard: null });
    const beside = harness({});
    const besideSummary = await runHeavy(request(["npm", "test"]), beside.deps);

    expect(aloneSummary.shardsPlanned).toBe(3);
    expect(besideSummary.shardsPlanned).toBeGreaterThan(aloneSummary.shardsPlanned);
    expect(besideSummary.capacity).toMatchObject({ reservedMb: 6_000, registeredJobs: 1 });
    expect(besideSummary.exitCode).toBe(0);
    expect(besideSummary.counts).toEqual({ passed: 5 * besideSummary.shardsRun, failed: 0, total: 5 * besideSummary.shardsRun });
  });

  it("runs every shard exactly once, one at a time, and leaves the registry as it found it", async () => {
    const { deps, started } = harness({});
    const summary = await runHeavy(request(["npm", "test"]), deps);
    const shards = started.map((argv) => argv.find((arg) => arg.startsWith("--shard=")));
    expect(shards).toEqual(["--shard=1/3", "--shard=2/3", "--shard=3/3"]);
    expect(summary.shards.map((shard) => shard.shard)).toEqual(["1/3", "2/3", "3/3"]);
    expect(listLiveJobs(registryDir, () => true)).toEqual([]);
  });

  it("fails the run when a shard fails and names the shard and the test", async () => {
    const { deps } = harness({ failOn: (argv) => argv.includes("--shard=2/3") });
    const summary = await runHeavy(request(["npm", "test"]), deps);
    expect(summary.exitCode).toBe(1);
    expect(summary.shardsRun).toBe(3);
    expect(summary.shards.find((shard) => shard.exitCode !== 0)?.shard).toBe("2/3");
    expect(summary.failingTests).toEqual(["x › breaks"]);
    expect(formatSummary(summary)).toContain("failing: x › breaks");
    expect(formatSummary(summary)).toContain("shard 2/3: exit 1");
  });

  it("runs a later shard with the workers that fit when memory dips, rather than waiting", async () => {
    const { deps, started, printed } = harness({ memory: [17_000, 17_000, 9_000] });
    const summary = await runHeavy(request(["npm", "test"]), deps);
    expect(summary.shards.map((shard) => shard.workers)).toEqual([12, 4, 4]);
    expect(started[1]).toContain("--maxWorkers=4");
    expect(started[1]).toContain("--shard=2/3");
    expect(summary.waitedMs).toBe(0);
    expect(printed.some((line) => line.includes("waiting"))).toBe(false);
  });

  it("runs named tests whole when they fit", async () => {
    const { deps, started } = harness({ fileCount: 2 });
    const summary = await runHeavy(request(["npx", "jest", "heavy-run", "--runInBand"]), deps);
    expect(summary.shardsPlanned).toBe(1);
    expect(started).toEqual([["npx", "jest", "heavy-run", "--maxWorkers=2"]]);
  });
});

describe("running a job that cannot be split", () => {
  it("waits until its estimate fits, saying what it waits for each minute, then runs", async () => {
    registerJob(registryDir, { argv: ["npx", "jest"], cwd: "/other", kind: "test", estimatedPeakMb: 2_048, shard: "1/4" });
    const low = Array.from({ length: 30 }, () => 8_000);
    const { deps, started, printed } = harness({ memory: [...low, 12_000] });
    const summary = await runHeavy(request(["npm", "run", "build"], "/web"), deps);

    expect(started).toEqual([["npm", "run", "build"]]);
    expect(summary.exitCode).toBe(0);
    expect(summary.waitedMs).toBeGreaterThanOrEqual(150_000);
    const waiting = printed.filter((line) => line.includes("waiting"));
    expect(waiting.length).toBeGreaterThanOrEqual(3);
    expect(waiting[0]).toContain("for 4.0 GB");
    expect(waiting[0]).toContain('test shard 1/4 "npx jest" in /other');
  });

  it("waits for another job run whole even when memory is plenty", async () => {
    registerJob(registryDir, { argv: ["ng", "build"], cwd: "/web", kind: "build", estimatedPeakMb: 1, shard: null });
    const { deps, printed, started } = harness({ memory: [30_000] });
    const summary = await runHeavy({ ...request(["npx", "tsc", "--noEmit"]), timeoutMinutes: 1 }, deps);
    expect(started).toEqual([]);
    expect(summary.outcome).toBe("timed-out");
    expect(printed[0]).toContain("one job run whole at a time");
  });

  it("gives up at the timeout with exit 75 and the reason", async () => {
    const { deps, started, printed } = harness({ memory: [5_000] });
    const summary = await runHeavy({ ...request(["npx", "ng", "build"], "/web"), timeoutMinutes: 2 }, deps);
    expect(started).toEqual([]);
    expect(summary.exitCode).toBe(EXIT_WAIT_FAILED);
    expect(summary.outcome).toBe("timed-out");
    expect(summary.reason).toContain("gave up after 2 min");
    expect(printed.at(-1)).toContain("gave up after 2 min");
  });

  it("sizes a test run it cannot split by the workers the command asks for", async () => {
    const { deps, started } = harness({ memory: [7_000] });
    const summary = await runHeavy(request(["npx", "jest", "--runInBand", "--shard=1/1"]), deps);
    expect(started).toEqual([["npx", "jest", "--runInBand", "--shard=1/1"]]);
    expect(summary.shards[0].estimatedPeakMb).toBe(2_048);
  });

  it("refuses at once a job that can never fit this machine", async () => {
    const { deps, started } = harness({ memory: [5_000], totalMemoryMb: 6_000 });
    const summary = await runHeavy(request(["npx", "ng", "build"], "/web"), deps);
    expect(started).toEqual([]);
    expect(summary).toMatchObject({ outcome: "never-fits", exitCode: EXIT_WAIT_FAILED });
    expect(summary.reason).toContain("run its parts separately");
  });
});

describe("the environment of a job", () => {
  it("starts a job with its own environment when none is given", async () => {
    const printHome = ["node", "-e", "process.stdout.write('HOME=' + process.env.HOME + '\\n')"];
    const job = startJob(printHome, tmpdir(), { stdout: () => undefined, stderr: () => undefined });
    expect((await job.done).output).toBe(`HOME=${process.env.HOME}\n`);
  });

  it("hands the job the environment a caller gives, and only then", async () => {
    const given: (NodeJS.ProcessEnv | undefined)[] = [];
    const { deps } = harness({});
    const recording: JobStarter = (argv, cwd, sink, env) => {
      given.push(env);
      return deps.startJob?.(argv, cwd, sink) as StartedJob;
    };
    await runHeavy(request(["npx", "ng", "build"], "/web"), { ...deps, startJob: recording });
    await runHeavy({ ...request(["npx", "ng", "build"], "/web"), env: { ONLY: "this" } }, { ...deps, startJob: recording });
    expect(given).toEqual([undefined, { ONLY: "this" }]);
  });
});

describe("a signal", () => {
  it("kills the job's whole process group and removes its registry entry", async () => {
    const signals = new EventEmitter();
    let child: StartedJob | null = null;
    const { deps } = harness({});
    const realStart: JobStarter = (_argv, cwd) => {
      // A shell that leaves a grandchild in the group, as npm does with jest.
      const process = spawn("sh", ["-c", "sleep 30 & sleep 30; wait"], { cwd, detached: true, stdio: "ignore" });
      const done = new Promise<{ exitCode: number; output: string }>((resolve) =>
        process.on("close", (code) => resolve({ exitCode: code ?? 1, output: "" })),
      );
      child = { pid: process.pid ?? 0, done };
      setTimeout(() => signals.emit("SIGTERM"), 200);
      return child;
    };
    const summary = await runHeavy(request(["npx", "ng", "build"], tmpdir()), {
      ...deps,
      isAlive: undefined,
      startJob: realStart,
      signals,
      now: Date.now,
    });

    expect(summary.outcome).toBe("interrupted");
    expect(summary.exitCode).toBe(143);
    expect(listLiveJobs(registryDir)).toEqual([]);
    const group = (child as StartedJob | null)?.pid ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(() => process.kill(-group, 0)).toThrow();
  });
});
