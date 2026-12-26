import { EventEmitter } from "node:events";
import { readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentPidSpace } from "../heavy/registry";
import { type HeavyRunDeps, type RunSummary, runHeavy, type StartedJob } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";

/** What a job does is seen: its own heavy-run writes it into the entry, and those who wait are told. Every registry here is the test's own. */

const MINUTE = 60_000;
let registryDir: string;
let running: { signals: EventEmitter; done: Promise<RunSummary> }[];

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-still-"));
  running = [];
});

afterEach(async () => {
  for (const run of running) run.signals.emit("SIGTERM");
  await Promise.all(running.map((run) => run.done));
  await rm(registryDir, { recursive: true, force: true });
});

const quietSink = { stdout: () => undefined, stderr: () => undefined };

function deps(more: Partial<HeavyRunDeps> = {}): HeavyRunDeps {
  return {
    registryDir,
    headroomMb: 0,
    estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
    readMemory: () => ({ availableMb: 30_000, source: "meminfo" }),
    totalMemoryMb: 32_000,
    signals: new EventEmitter(),
    print: () => undefined,
    sink: quietSink,
    ...more,
  };
}

/** A real job of node running the script, its entry read while it runs. */
function job(script: string, more: Partial<HeavyRunDeps> = {}): void {
  const signals = new EventEmitter();
  const done = runHeavy({ command: [process.execPath, "-e", script], cwd: registryDir, kind: "other", timeoutMinutes: 1 }, deps({ signals, heartbeatMs: 250, ...more }));
  running.push({ signals, done });
}

type Entry = Record<string, unknown>;
const entries = (): Entry[] =>
  readdirSync(registryDir)
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .map((name) => JSON.parse(readFileSync(join(registryDir, name), "utf-8")) as Entry);

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function until(condition: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long: ${JSON.stringify(entries())}`);
    await pause(50);
  }
}

const isStill = (): boolean => typeof entries()[0]?.stillSince === "string";

describe("what a job's entry says", () => {
  it("says of a job that waits since when it used no processor time", async () => {
    job("setInterval(() => {}, 3600000)");
    await until(isStill);
    const since = entries()[0].stillSince;
    await pause(1000);
    expect(entries()[0].stillSince).toBe(since);
  });

  it("does not call a job still that computes in a child", async () => {
    job("require('node:child_process').spawnSync(process.execPath, ['-e', 'for (;;);'])");
    await pause(2500);
    expect(entries()[0].stillSince).toBeUndefined();
    expect(entries()[0].isCpuUnknown).toBeUndefined();
  });

  it("does not call a job still whose children come and go", async () => {
    job("const { spawn } = require('node:child_process'); setInterval(() => spawn('sleep', ['0.1']), 100)");
    await pause(2500);
    expect(entries()[0].stillSince).toBeUndefined();
  });

  it("says when a job that only writes last wrote, and what", async () => {
    job("let n = 0; setInterval(() => console.log('tick ' + (n += 1)), 200)");
    await until(() => /^tick \d+$/.test(String(entries()[0]?.lastLine)));
    const first = String(entries()[0].lastLine);
    await until(() => String(entries()[0].lastLine) !== first);
    expect(Date.now() - Date.parse(String(entries()[0].wroteAt))).toBeLessThan(2000);
  });

  it("keeps the last line on one line, without colours and unseen signs, and cut to 160 signs", async () => {
    job("process.stdout.write('before\\n\\u001b]0;title\\u0007\\u001b[31mred\\u001b[0m\\u202e\\u200b\\t\"quoted\" ' + 'x'.repeat(5000) + '\\n\\n'); setInterval(() => {}, 3600000)");
    await until(() => typeof entries()[0]?.lastLine === "string");
    const line = String(entries()[0].lastLine);
    expect(line.startsWith("red 'quoted' xxx")).toBe(true);
    expect([...line]).toHaveLength(160);
  });

  it("tells only the silence where the system does not say what a process used", async () => {
    job("console.log('only words'); setInterval(() => {}, 3600000)", { readProcesses: () => null });
    await until(() => entries()[0]?.isCpuUnknown === true && entries()[0].lastLine === "only words");
    expect(entries()[0].stillSince).toBeUndefined();
  });

  it("is written only when what it says changed, and keeps every field of before", async () => {
    job("setInterval(() => {}, 3600000)");
    await until(isStill);
    const [file] = readdirSync(registryDir).filter((name) => name.endsWith(".json"));
    const inode = (): number => require("node:fs").statSync(join(registryDir, file)).ino;
    const before = inode();
    await pause(1000);
    expect(inode()).toBe(before);
    expect(Object.keys(entries()[0])).toEqual(expect.arrayContaining(["id", "pid", "pgid", "runnerPid", "pidSpace", "argv", "cwd", "kind", "estimatedPeakMb", "startedAt", "shard"]));
  });
});

describe("what one who waits reads", () => {
  const NOW = Date.parse("2026-12-25T12:00:00Z");
  const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString();
  const other = (more: Entry = {}): void => {
    const entry = { id: "1-1-aaaaaa", pid: process.pid, pgid: process.pid, runnerPid: process.pid, pidSpace: currentPidSpace(), argv: ["npx", "jest"], cwd: "/work", kind: "test", estimatedPeakMb: 1024, startedAt: ago(12), shard: null, workspace: null, ...more };
    writeFileSync(join(registryDir, "1-1-aaaaaa.json"), JSON.stringify(entry));
    utimesSync(join(registryDir, "1-1-aaaaaa.json"), new Date(NOW), new Date(NOW));
  };
  const plain = `pid ${process.pid} test "npx jest" in /work, 12 min, 1.0 GB`;

  async function wait(): Promise<{ summary: RunSummary; lines: string[] }> {
    const clock = { now: NOW };
    const lines: string[] = [];
    const summary = await runHeavy(
      { command: ["true"], cwd: registryDir, kind: "other", timeoutMinutes: 0.05 },
      deps({ isAlive: () => true, now: () => clock.now, sleep: async (ms) => void (clock.now += ms), pollMs: 1000, print: (line) => lines.push(line) }),
    );
    return { summary, lines };
  }

  const waiting = `heavy-run: waiting (0 min) for ${plain}`;
  const rule = " to finish: one job run whole at a time";

  it.each([
    ["a still job", { stillSince: ago(7), wroteAt: ago(9), lastLine: "Ran all test suites." }, ' (it has used no processor time for 7 min, it last wrote 9 min ago: "Ran all test suites.")'],
    ["a still job that never wrote", { stillSince: ago(7) }, " (it has used no processor time for 7 min, it has written nothing)"],
    ["a silent job where the processor time cannot be read", { isCpuUnknown: true, wroteAt: ago(3), lastLine: "step 2" }, ' (it has written nothing for 3 min, its last line: "step 2")'],
    ["a job that works", { wroteAt: ago(3), lastLine: "step 2" }, ""],
    ["a job still for less than a minute", { stillSince: ago(0.9) }, ""],
    ["a job of an earlier version", {}, ""],
  ])("says of %s what it does, in the line and in the reason for giving up", async (_name, fields, told) => {
    other(fields);
    const { summary, lines } = await wait();
    expect(lines[0]).toBe(`${waiting}${told}${rule}`);
    expect(summary.reason).toContain(`still waiting for ${plain}${told}${rule}`);
  });

  it("cleans a line that another wrote into the registry", async () => {
    other({ stillSince: ago(2), wroteAt: ago(2), lastLine: `\u001b[31mred\u202e${"y".repeat(500)}` });
    const { lines } = await wait();
    expect(lines[0]).toContain(`: "red${"y".repeat(157)}"`);
  });

  it("says that the heavy-run of a job is gone, and leaves its end to the person", async () => {
    other({ runnerPid: 4_190_000 });
    const { summary, lines } = await wait();
    expect(lines[0]).toContain(` (the heavy-run that started it is gone and the job goes on: only the person ends it, by its process group ${process.pid})`);
    expect(summary.reason).toContain("is gone");
  });
});

describe("what the owner reads", () => {
  it("says of its own job after five minutes, and every five after, that it stands still and goes on", async () => {
    const clock = { now: 0 };
    const lines: string[] = [];
    let end!: () => void;
    const startJob = (_argv: string[], _cwd: string, sink: { stdout: (text: string) => void }): StartedJob => {
      sink.stdout("all tests were run\n");
      return { pid: 4_190_000, done: new Promise((resolve) => (end = () => resolve({ exitCode: 0, output: "" }))) };
    };
    const reading = [{ pid: 4_190_000, ppid: 1, group: 4_190_000, session: 4_190_000, start: 1, ticks: 5 }];
    const done = runHeavy(
      { command: ["true"], cwd: registryDir, kind: "other", timeoutMinutes: 1 },
      deps({ startJob, readProcesses: () => reading, now: () => clock.now, elapsed: () => clock.now, heartbeatMs: 20, print: (line) => lines.push(line) }),
    );
    const told = (): string[] => lines.filter((line) => line.includes("goes on"));
    const at = async (minutes: number): Promise<void> => {
      clock.now = minutes * MINUTE;
      await pause(100);
    };
    await at(0);
    await at(4.9);
    expect(told()).toEqual([]);
    await at(5.1);
    await at(7);
    expect(told()).toEqual(['heavy-run: the job has used no processor time for 5 min, it last wrote 5 min ago: "all tests were run"; it goes on']);
    await at(10.1);
    expect(told()).toHaveLength(2);
    end();
    await done;
  });
});
