import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HeavyRunDeps, type HeavyRunRequest, type RunSummary, formatSummary, parseHeavyRunInput, runHeavy, type JobStarter } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";

/**
 * A run ends where its Jest says it is over and does not exit, or at the limit it was given, and at
 * nothing else. Real jobs, and where the real Jest says too little a stand-in that says the same.
 * Every registry here is the test's own.
 */

let registryDir: string;
let folder: string;
let running: { signals: EventEmitter; done: Promise<unknown> }[] = [];

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-ended-jobs-"));
  folder = await mkdtemp(join(tmpdir(), "heavy-ended-"));
});

afterEach(async () => {
  // A case that failed leaves its job running, which nothing else would end.
  for (const one of running) one.signals.emit("SIGTERM");
  await Promise.all(running.map((one) => one.done));
  running = [];
  await rm(registryDir, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
});

const realModules = join(__dirname, "..", "..", "node_modules");

/** A package with invented tests, run by the real Jest of this checkout. */
function realJest(tests: Record<string, string>, script = "jest"): void {
  symlinkSync(realModules, join(folder, "node_modules"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "invented", scripts: { test: script }, jest: { testEnvironment: "node" } }));
  for (const [name, body] of Object.entries(tests)) writeFileSync(join(folder, `${name}.test.js`), body);
}

/** A stand-in for Jest: its package, with or without the setting, and a program that runs the body given what it was called with. */
function standIn(body: string, knowsSetting = true): void {
  const put = (path: string, content: string): void => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content, { mode: 0o755 });
  };
  put("package.json", JSON.stringify({ name: "invented", scripts: { test: "jest" } }));
  put("node_modules/jest/package.json", JSON.stringify({ name: "jest", version: "1.0.0" }));
  put("node_modules/jest-cli/package.json", JSON.stringify({ name: "jest-cli", version: "1.0.0" }));
  put("node_modules/jest-cli/build/index.js", knowsSetting ? "exports.options = { openHandlesTimeout: { type: 'number' } };\n" : "exports.options = {};\n");
  put("node_modules/.bin/jest", `#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args.includes("--listTests")) process.exit(0);\nconst shard = (args.find((arg) => arg.startsWith("--shard=")) ?? "=1/1").split("=")[1];\nconst time = Number((args.find((arg) => arg.startsWith("--openHandlesTimeout=")) ?? "=0").split("=")[1]);\n${body}\n`);
}

const said = (suffix: string): string => `process.stderr.write("Jest did not exit " + (time / 1000) + ${JSON.stringify(suffix)});`;

interface Ran {
  summary: RunSummary;
  lines: string[];
  output: string;
  started: number[];
}

async function run(request: Partial<HeavyRunRequest> = {}, more: Partial<HeavyRunDeps> = {}): Promise<Ran> {
  const lines: string[] = [];
  let output = "";
  const started: number[] = [];
  const take = (text: string): void => void (output += text);
  const signals = new EventEmitter();
  const done = runHeavy(
    { command: ["npm", "test"], cwd: folder, timeoutMinutes: 1, ...request },
    {
      registryDir,
      headroomMb: 0,
      estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
      readMemory: () => ({ availableMb: 30_000, source: "meminfo" }),
      totalMemoryMb: 32_000,
      workerCount: 1,
      heartbeatMs: 500,
      signals,
      print: (line) => lines.push(line),
      sink: { stdout: take, stderr: take },
      ...more,
    },
  );
  running.push({ signals, done });
  const summary = await done;
  return { summary, lines, output, started };
}

const entriesLeft = (): string[] => readdirSync(registryDir).filter((name) => name.endsWith(".json"));
const openServer = 'test("adds", () => { require("node:http").createServer().listen(0); expect(1 + 1).toBe(2); });\n';

describe("a Jest that says it did not exit", () => {
  it("is ended once it uses nothing, is no pass, and its counts are told", async () => {
    realJest({ one: openServer });
    const { summary, lines, output } = await run({}, { endIdleMs: 3000 });
    expect(output).toMatch(/Jest did not exit 2(\.\d+)? seconds after the test run has completed/);
    expect(summary).toMatchObject({ outcome: "ran", exitCode: 124, counts: { passed: 1, failed: 0, total: 1 } });
    expect(formatSummary(summary)).toContain("all its tests were done, Jest did not exit and something a test opened is still open");
    expect(lines.join("\n")).toContain("Jest did not exit");
    expect(summary.shards[0].command).toEqual(["npm", "test", "--", "--runInBand"]);
    expect(entriesLeft()).toEqual([]);
  }, 60_000);

  it("is ended as one shard of three, the shards that follow run, and the failing test beside it is named", async () => {
    realJest({ one: openServer, two: 'test("breaks", () => expect(1).toBe(2));\n', three: 'test("holds", () => expect(1).toBe(1));\n' });
    const { summary } = await run(
      { command: ["npx", "jest"] },
      { endIdleMs: 3000, workerCount: 3, estimates: { ...DEFAULT_HEAVY_JOB_ESTIMATES, testInBandMb: 2000, testWorkerMb: 2000 }, readMemory: () => ({ availableMb: 2500, source: "meminfo" }) },
    );
    expect(summary.shardsRun).toBe(3);
    expect(summary.exitCode).toBe(124);
    expect(summary.counts).toEqual({ passed: 2, failed: 1, total: 3 });
    expect(summary.failingTests).toEqual(["breaks"]);
  }, 90_000);

  it.each([
    ["one that exits by itself", 'test("adds", () => expect(2).toBe(2));\n'],
    ["one that exits ten seconds after its statement", 'test("adds", () => { const server = require("node:http").createServer().listen(0); setTimeout(() => server.close(), 12000); });\n'],
    ["one whose test prints the statement word for word and waits", `test("waits", async () => { process.stderr.write("Jest did not exit one second after the test run has completed.\\n"); await new Promise((wake) => setTimeout(wake, 40000)); }, 60000);\n`],
  ])("is left alone: %s", async (_name, body) => {
    realJest({ one: body });
    const { summary } = await run();
    expect(summary.exitCode).toBe(0);
    expect(summary.ended).toBeUndefined();
  }, 90_000);

  it("is left alone while its leftover still computes", async () => {
    const computes = 'const end = Date.now() + 12000; while (Date.now() < end);';
    realJest({ one: `test("adds", () => { const { Worker } = require("node:worker_threads"); new Worker(${JSON.stringify(computes)}, { eval: true }); });\n` });
    const { summary, output } = await run({}, { endIdleMs: 3000 });
    expect(output).toContain("Jest did not exit");
    expect(summary.exitCode).toBe(0);
  }, 60_000);

  it("is found when its statement comes in two pieces", async () => {
    standIn(`process.stderr.write("Jest did not ex"); setTimeout(() => process.stderr.write("it " + (time / 1000) + " seconds after the test run has completed.\\n"), 300); setInterval(() => {}, 1000);`);
    const { summary } = await run({}, { endIdleMs: 1500, heartbeatMs: 250 });
    expect(summary.exitCode).toBe(124);
  }, 30_000);

  it("is never ended where the system does not say what a process used", async () => {
    standIn(`${said(" seconds after the test run has completed.\n")} setTimeout(() => {}, 4000);`);
    const { summary } = await run({}, { endIdleMs: 500, heartbeatMs: 100, readProcesses: () => null });
    expect(summary.exitCode).toBe(0);
  }, 30_000);
});

describe("the setting heavy-run gives Jest", () => {
  const given = async (command: string[], script = "jest", knowsSetting = true): Promise<string[]> => {
    standIn("", knowsSetting);
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "invented", scripts: { test: script } }));
    let started: string[] = [];
    const startJob: JobStarter = (argv) => {
      started = argv;
      return { pid: 0, done: Promise.resolve({ exitCode: 0, output: "" }) };
    };
    await run({ command }, { startJob, listTests: () => Promise.resolve(1) });
    return started;
  };
  const setting = /^--openHandlesTimeout=2\d{3}$/;

  it.each([
    [["npm", "test"], ["npm", "test", "--", "--runInBand"]],
    [["npx", "jest"], ["npx", "jest", "--runInBand"]],
  ])("is added to %j after what the run adds itself", async (command, without) => {
    const started = await given(command);
    expect(started.slice(0, -1)).toEqual(without);
    expect(started.at(-1)).toMatch(setting);
  });

  it("differs from run to run", async () => {
    const values = new Set<string>();
    for (let at = 0; at < 6; at++) values.add((await given(["npx", "jest"])).at(-1) as string);
    expect(values.size).toBeGreaterThan(1);
  });

  it.each([
    ["asks for open handles", ["npx", "jest", "--detectOpenHandles"], "jest", true],
    ["makes Jest exit by force", ["npm", "test"], "jest --forceExit", true],
    ["is a chained script", ["npm", "test"], "jest && echo done", true],
    ["gives the time itself", ["npx", "jest", "--openHandlesTimeout=5000"], "jest", true],
    ["runs a Jest that does not know it", ["npm", "test"], "jest", false],
    ["is no Jest", ["node", "-e", "1"], "jest", true],
  ])("is not added to a command that %s", async (_name, command, script, knows) => {
    const started = await given(command, script, knows);
    expect(started.filter((word) => setting.test(word))).toEqual([]);
  });
});

describe("a limit for the run", () => {
  const node = (script: string): string[] => [process.execPath, "-e", script];
  const busy = "const end = Date.now() + 60000; while (Date.now() < end);";

  it("ends a busy job and all it started, and says so with what it last did", async () => {
    const pids = join(folder, "child");
    const script = `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(busy)}], { detached: true, stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(pids)}, String(child.pid)); console.log('halfway there'); ${busy}`;
    const { summary, lines } = await run({ command: node(script), limitMinutes: 0.05 });
    expect(summary).toMatchObject({ outcome: "ran", exitCode: 124 });
    expect(summary.wallMs).toBeLessThan(15_000);
    expect(summary.ended).toContain("reached its limit of 0.05 min");
    expect(summary.ended).toContain("halfway there");
    expect(lines.join("\n")).toContain("reached its limit");
    expect(() => process.kill(Number(readFileSync(pids, "utf-8")), 0)).toThrow();
  }, 30_000);

  it("does not count the wait", async () => {
    let waited = false;
    const { summary } = await run(
      { command: node("setTimeout(() => {}, 1000)"), limitMinutes: 0.05 },
      {
        readMemory: () => ({ availableMb: waited ? 30_000 : 0, source: "meminfo" }),
        sleep: () => new Promise((resolve) => setTimeout(() => ((waited = true), resolve()), 3500)),
      },
    );
    expect(summary.exitCode).toBe(0);
  }, 30_000);

  it("counts over all shards, and starts no further one", async () => {
    standIn("setTimeout(() => {}, 1500);");
    const { summary } = await run(
      { command: ["npx", "jest"], limitMinutes: 0.04 },
      { workerCount: 3, listTests: () => Promise.resolve(3), estimates: { ...DEFAULT_HEAVY_JOB_ESTIMATES, testInBandMb: 2000, testWorkerMb: 2000 }, readMemory: () => ({ availableMb: 2500, source: "meminfo" }) },
    );
    expect(summary).toMatchObject({ exitCode: 124, shardsPlanned: 3, shardsRun: 2 });
    expect(summary.shards.map((shard) => shard.exitCode)).toEqual([0, 124]);
  }, 30_000);

  it("is none when none is given", async () => {
    const { summary } = await run({ command: node("setTimeout(() => {}, 2000)") });
    expect(summary.exitCode).toBe(0);
  });

  it.each([0, -1])("of %d is refused", (limitMinutes) => {
    expect(() => parseHeavyRunInput({ command: ["true"], limitMinutes }, folder)).toThrow("limitMinutes");
    expect(parseHeavyRunInput({ command: ["true"], limitMinutes: 2 }, folder).request.limitMinutes).toBe(2);
  });
});
