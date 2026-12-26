import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobActivity, cleanLine, endJob, type ProcessSample, readJobProcesses } from "../heavy/activity";
import { currentPidSpace, listLiveJobs } from "../heavy/registry";
import { type HeavyRunDeps, type HeavyRunRequest, type RunSummary, runHeavy, startJob } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";
import { workspaceFinder } from "../heavy/workspace";
import type { LoadedInstance } from "../workspaces/instance";

/**
 * What a leap of the clock, a leftover that will not let go, a number given out again, a runner that
 * no longer watches and another's words must not do. Every registry here is the test's own, and only
 * processes a case started are ended.
 */

const MINUTE = 60_000;
let registryDir: string;
let folder: string;
let groups: number[];
let running: { signals: EventEmitter; done: Promise<unknown> }[] = [];

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-mended-jobs-"));
  folder = await mkdtemp(join(tmpdir(), "heavy-mended-"));
  groups = [];
});

afterEach(async () => {
  for (const one of running) one.signals.emit("SIGTERM");
  await Promise.all(running.map((one) => one.done.catch(() => undefined)));
  running = [];
  for (const group of groups) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // Gone, as it should be.
    }
  }
  chmodSync(registryDir, 0o755);
  await rm(registryDir, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
});

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const node = (script: string): string[] => [process.execPath, "-e", script];

function run(request: Partial<HeavyRunRequest>, more: Partial<HeavyRunDeps> = {}): { done: Promise<RunSummary>; lines: string[]; signals: EventEmitter } {
  const lines: string[] = [];
  const signals = new EventEmitter();
  const done = runHeavy(
    { command: node("1"), cwd: folder, kind: "other", timeoutMinutes: 1, ...request },
    {
      registryDir,
      headroomMb: 0,
      estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
      readMemory: () => ({ availableMb: 30_000, source: "meminfo" }),
      totalMemoryMb: 32_000,
      heartbeatMs: 250,
      signals,
      print: (line) => lines.push(line),
      sink: { stdout: () => undefined, stderr: () => undefined },
      ...more,
    },
  );
  running.push({ signals, done });
  return { done, lines, signals };
}

/** A package with a stand-in for Jest, which runs the body with the time it was given for its statement. */
function standIn(body: string): void {
  const put = (path: string, content: string): void => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content, { mode: 0o755 });
  };
  put("package.json", "{}");
  put("node_modules/jest/package.json", JSON.stringify({ name: "jest" }));
  put("node_modules/jest-cli/package.json", JSON.stringify({ name: "jest-cli" }));
  put("node_modules/jest-cli/build/index.js", "exports.options = { openHandlesTimeout: { type: 'number' } };\n");
  put("node_modules/.bin/jest", `#!/usr/bin/env node\nconst time = Number((process.argv.find((arg) => arg.startsWith("--openHandlesTimeout=")) ?? "=0").split("=")[1]);\nconst say = () => process.stderr.write("Jest did not exit " + time / 1000 + " seconds after the test run has completed.\\n");\n${body}\n`);
}
const npxJest: Partial<HeavyRunRequest> = { command: ["npx", "jest"] };
const listTests = (): Promise<number> => Promise.resolve(1);

/** A clock that leaps half an hour ahead once, as after a sleep of the machine. */
function leaping(after: number): () => number {
  let shift = 0;
  setTimeout(() => (shift = 30 * MINUTE), after).unref();
  return () => Date.now() + shift;
}

describe("a leap of the clock", () => {
  it("ends no leftover that computes", async () => {
    standIn("say(); const end = process.hrtime.bigint() + 4000000000n; while (process.hrtime.bigint() < end);");
    const summary = await run(npxJest, { endIdleMs: 1500, listTests, now: leaping(2000) }).done;
    expect(summary.ended).toBeUndefined();
    expect(summary.exitCode).toBe(0);
  }, 30_000);

  it("uses up no limit", async () => {
    standIn("setTimeout(() => {}, 1000);");
    const summary = await run(
      { ...npxJest, limitMinutes: 5 },
      { now: leaping(500), workerCount: 3, listTests: () => Promise.resolve(3), estimates: { ...DEFAULT_HEAVY_JOB_ESTIMATES, testInBandMb: 2000, testWorkerMb: 2000 }, readMemory: () => ({ availableMb: 2500, source: "meminfo" }) },
    ).done;
    expect(summary).toMatchObject({ exitCode: 0, shardsRun: 3 });
  }, 30_000);
});

describe("the half minute", () => {
  it("is counted from the statement, not from when the job began to stand still", async () => {
    standIn("setTimeout(() => { say(); setTimeout(() => process.exit(0), 1000); }, 4000);");
    // A job that used nothing from its start, whatever the statement itself costs.
    const idle = [{ pid: 1, ppid: 0, group: 1, session: 1, start: 1, ticks: 5 }];
    const summary = await run(npxJest, { endIdleMs: 2500, listTests, readProcesses: () => idle }).done;
    expect(summary.ended).toBeUndefined();
  }, 30_000);
});

describe("a limit where something in a session of its own holds the output", () => {
  it("ends the run, says what was left alive with its number, and leaves that alone", async () => {
    const left = join(folder, "left.pid");
    const summary = await run({ command: ["sh", "-c", `setsid sh -c 'echo $$ > ${left}; exec sleep 30' & sleep 0.5; echo first is done`], limitMinutes: 0.03 }).done;
    const pid = Number(readFileSync(left, "utf-8"));
    groups.push(pid);
    expect(summary.exitCode).toBe(124);
    expect(summary.wallMs).toBeLessThan(10_000);
    expect(summary.ended).toContain(`left alive, holding the job's output: process ${pid}`);
    expect(isAlive(pid)).toBe(true);
  }, 60_000);
});

describe("a number given out again", () => {
  const sleeper = (): number => {
    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    groups.push(child.pid as number);
    return child.pid as number;
  };
  const sampleOf = (pid: number): ProcessSample => (readJobProcesses(pid) ?? []).find((sample) => sample.pid === pid) as ProcessSample;

  it("ends nothing by the number of a job where that now has another start", async () => {
    const pid = sleeper();
    await endJob(pid, sampleOf(pid).start - 1);
    expect(isAlive(pid)).toBe(true);
    await endJob(pid, sampleOf(pid).start);
    await pause(200);
    expect((readJobProcesses(pid) ?? []).length).toBe(0);
  });

  it("looks at the start of a process outside the group before it ends it", async () => {
    const leader = sleeper();
    const stranger = sleeper();
    const seen = { ...sampleOf(stranger), start: sampleOf(stranger).start - 1 };
    await endJob(leader, sampleOf(leader).start, () => [seen]);
    expect(isAlive(stranger)).toBe(true);
  });
});

describe("what a waiter reads is only what is known now", () => {
  const ago = (minutes: number): string => new Date(Date.now() - minutes * MINUTE).toISOString();
  const entryOf = (more: Record<string, unknown>, touchedMinutesAgo = 0, pid = process.pid): void => {
    const path = join(registryDir, "1-1-aaaaaa.json");
    writeFileSync(path, JSON.stringify({ id: "1-1-aaaaaa", pid, pgid: pid, runnerPid: process.pid, pidSpace: currentPidSpace(), argv: ["npx", "jest"], cwd: "/work", kind: "test", estimatedPeakMb: 1, startedAt: ago(0), shard: null, workspace: null, ...more }));
    const touched = new Date(Date.now() - touchedMinutesAgo * MINUTE);
    utimesSync(path, touched, touched);
  };
  const waitingLine = async (more: Partial<HeavyRunDeps> = {}): Promise<string> => {
    const waiter = run({ timeoutMinutes: 0.001 }, { sleep: () => pause(20), ...more });
    await waiter.done;
    return waiter.lines[0];
  };
  const figures = { stillSince: ago(7), wroteAt: ago(7), lastLine: "asking" };

  it("says of an entry nobody has touched that nobody watches it, and since when, without a figure of processor time", async () => {
    entryOf(figures, 3);
    const line = await waitingLine();
    expect(line).toContain("(nobody has watched it for 3 min)");
    expect(line).not.toMatch(/processor time|asking/);
  });

  it("gives none either where the heavy-run is gone, however fresh the entry", async () => {
    entryOf({ ...figures, runnerPid: 4_190_000 });
    const line = await waitingLine();
    expect(line).toContain("is gone");
    expect(line).not.toMatch(/processor time|asking/);
  });

  it("shows the last line of a job of the reader's workspace", async () => {
    entryOf({ ...figures, workspace: "dev" });
    expect(await waitingLine({ workspaceOf: async () => "dev" })).toContain('it last wrote 7 min ago: "asking"');
  });

  it.each([["another", "life"], ["no", null], ["an unknown", undefined]])("shows of a job of %s workspace only that it wrote, and when", async (_name, workspace) => {
    entryOf({ ...figures, workspace });
    const line = await waitingLine({ workspaceOf: async () => "dev" });
    expect(line).toContain("it last wrote 7 min ago)");
    expect(line).not.toContain("asking");
  });

  it("writes the workspace of the job's folder into its entry", async () => {
    run({ command: node("setTimeout(() => {}, 5000)") }, { workspaceOf: async (of) => (of === folder ? "dev" : null) });
    await pause(1000);
    const [name] = readdirSync(registryDir).filter((file) => file.endsWith(".json"));
    expect(JSON.parse(readFileSync(join(registryDir, name), "utf-8")).workspace).toBe("dev");
  });

  it("counts no job that has ended and is only not cleared away", async () => {
    const file = join(folder, "ended.pid");
    // The parent becomes a sleep, which clears no ended child away.
    const parent = spawn("sh", ["-c", `setsid sh -c 'echo $$ > ${file}' & exec sleep 30`], { detached: true, stdio: "ignore" });
    groups.push(parent.pid as number);
    for (let at = 0; at < 50 && !existsSync(file); at++) await pause(100);
    await pause(300);
    const pid = Number(readFileSync(file, "utf-8"));
    expect(readFileSync(`/proc/${pid}/stat`, "utf-8")).toContain(") Z ");
    entryOf({ runnerPid: 4_190_000 }, 0, pid);
    expect(listLiveJobs(registryDir)).toEqual([]);
  });
});

describe("another's words", () => {
  const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;

  it("lose what has the form of a secret and the password of an address", () => {
    const line = cleanLine(`DATABASE_URL=postgres://admin:hunter2pass@db.invented/prod token ${token} ${"password"}="s3cretword"`);
    expect(line).toContain("postgres://admin:(hidden)@db.invented/prod token (hidden)");
    expect(line).not.toMatch(/hunter2pass|ghp_|s3cretword/);
  });

  it("are hidden before they reach the entry, also where the secret lies across the cut", async () => {
    run({ command: node(`console.log('x'.repeat(150) + ' ${token}'); setTimeout(() => {}, 5000)`) });
    await pause(1000);
    const [name] = readdirSync(registryDir).filter((file) => file.endsWith(".json"));
    const { lastLine } = JSON.parse(readFileSync(join(registryDir, name), "utf-8"));
    expect(lastLine).toContain("xxx");
    expect(lastLine).not.toContain("ghp_");
  });
});

describe("the workspace of a folder", () => {
  it("is that of its own folder or of its project's code, none elsewhere, and unknown where it cannot be read", async () => {
    const dir = join(folder, "workspaces", "dev");
    const codebasesDir = join(folder, "codebases");
    mkdirSync(join(dir, "projects", "shop"), { recursive: true });
    mkdirSync(join(codebasesDir, "shop", "src"), { recursive: true });
    const instance = { rootDir: folder, workspaces: [{ name: "dev", dir, projectsDir: join(dir, "projects"), boundary: "never-leaves" }] } as unknown as LoadedInstance;
    const find = workspaceFinder(instance, { rootDir: folder, codebasesDir, projectDir: () => null });
    expect(await find(join(dir, "projects"))).toBe("dev");
    expect(await find(join(codebasesDir, "shop", "src"))).toBe("dev");
    expect(await find(folder)).toBeNull();
    expect(await find(join(folder, "missing"))).toBeUndefined();
  });
});

describe("work that no processor time shows", () => {
  it("is a process that ended or started", () => {
    const sample = (pid: number): ProcessSample => ({ pid, ppid: 1, group: pid, session: pid, start: 1, ticks: 5 });
    const activity = new JobActivity();
    activity.observe([sample(1), sample(2)], 0);
    activity.observe([sample(1), sample(2)], 5000);
    expect(activity.stillForMs(5000)).toBe(5000);
    activity.observe([sample(1)], 10_000);
    expect(activity.stillForMs(10_000)).toBeNull();
  });
});

describe("an entry that cannot be written once the job has started", () => {
  it("ends the job, which would have no owner", async () => {
    let pid = 0;
    const done = run(
      { command: node("setInterval(() => {}, 1000)") },
      {
        startJob: (...given) => {
          const job = startJob(...given);
          pid = job.pid;
          groups.push(pid);
          chmodSync(registryDir, 0o555);
          return job;
        },
      },
    ).done;
    await expect(done).rejects.toThrow();
    expect(isAlive(-pid)).toBe(false);
  }, 30_000);
});
