import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { NightError } from "../night/paths";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { freeJobCommand, freeJobTimeoutMs, runNight, writtenDirectories } from "../night/runner";
import { NIGHT_DATE, STUB_AGENT, makeNightFixture, nodeJob, queuePlan, readText, seedBenchmarks, type NightFixture } from "./helpers/night-fixture";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { git } from "./helpers/benchmark-fixture";

let fx: NightFixture;

beforeEach(async () => {
  fx = await makeNightFixture();
});
afterEach(async () => {
  await fx.cleanup();
});

/** A job that writes a marker file when it runs. */
const marker = (name: string): string => `require('fs').writeFileSync(${JSON.stringify(join(fx.benchmark.base, name))}, 'ran')`;
const ran = (name: string): boolean => existsSync(join(fx.benchmark.base, name));

describe("the window", () => {
  it("refuses at 09:00 and starts nothing", async () => {
    await fx.writeStanding([nodeJob("marker", marker("a"))]);
    await expect(runNight({}, fx.context("09:00:00"))).rejects.toThrow(/between 00:50 and 07:30/);
    expect(ran("a")).toBe(false);
    expect(existsSync(fx.paths.nightsDir)).toBe(false);
  });

  it("refuses before 00:50 and accepts 00:50", async () => {
    await expect(runNight({}, fx.context("00:49:00"))).rejects.toThrow(NightError);
    const result = await runNight({}, fx.context("00:50:00"));
    expect(result.date).toBe(NIGHT_DATE);
  });

  it("refuses with an API key in the environment, naming the variable", async () => {
    await expect(runNight({}, fx.context("01:00:00", { environment: { ANTHROPIC_API_KEY: "x" } }))).rejects.toThrow(/ANTHROPIC_API_KEY/);
    await expect(runNight({ dryRun: true }, fx.context("01:00:00", { environment: { CLAUDE_CODE_USE_VERTEX: "1" } }))).rejects.toThrow(/CLAUDE_CODE_USE_VERTEX/);
  });

  it("refuses a work root under a repository", async () => {
    await expect(runNight({}, fx.context("01:00:00", { workRoot: join(fx.benchmark.harnessDir, "work") }))).rejects.toThrow(/not isolated/);
  });

  it("is run once a night: a second start for the same date is refused", async () => {
    await runNight({}, fx.context("01:00:00"));
    await expect(runNight({}, fx.context("01:05:00"))).rejects.toThrow(/already ran/);
  });
});

describe("a dry run", () => {
  it("at any hour marks every job would-run or would-skip and starts no process", async () => {
    await fx.writeStanding([nodeJob("marker", marker("dry")), nodeJob("monday-only", marker("monday"), { days: ["monday"] })]);
    const result = await runNight({ dryRun: true }, fx.context("09:00:00"));

    expect(ran("dry")).toBe(false);
    expect(result.dryRun).toBe(true);
    // The night after 09:00 on the 27th is the one dated the 28th, a Wednesday.
    expect(result.date).toBe("2026-10-28");
    expect(result.plan.jobs).toMatchObject([{ jobId: "free-marker", kind: "free", decision: "would-run" }]);
    expect(result.plan.excluded).toEqual([{ source: "monday-only", reason: "not on wednesday" }]);

    const directory = join(fx.paths.nightDir("2026-10-28"), "dry-run");
    expect(JSON.parse(await readText(join(directory, "plan.json"))).jobs).toHaveLength(1);
    expect(await readText(join(directory, "report.md"))).toContain("free-marker [free] would-run");
    expect(await fx.recordsOf("2026-10-28")).toEqual([]);
    expect(existsSync(join(fx.paths.nightDir("2026-10-28"), "snapshot-before.json"))).toBe(false);
  });

  it("evaluates the gate at the night's first minute, so tonight's plan is not all cutoff", async () => {
    await fx.writeStanding([nodeJob("marker", marker("dry"))]);
    const evening = await runNight({ dryRun: true }, fx.context("20:00:00"));
    expect(evening.date).toBe("2026-10-28");
    expect(evening.plan.jobs[0].decision).toBe("would-run");
  });

  it("shows a heavy free job wrapped in heavy-run and leaves the others as written", async () => {
    const root = fx.context("09:00:00").rootDir;
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
    const wrapped = ["node", join(root, "mcp-server", "dist", "cli.js"), "heavy-run", JSON.stringify({ command: ["npm", "test"], cwd: root })];
    await fx.writeStanding([
      { id: "tests", command: ["npm", "test"], cwd: "." },
      { id: "already", command: wrapped, cwd: "." },
      nodeJob("marker", marker("dry")),
    ]);
    const result = await runNight({ dryRun: true }, fx.context("09:00:00"));
    const details = Object.fromEntries(result.plan.jobs.map((job) => [job.jobId, job.detail]));
    expect(details["free-tests"]).toBe(wrapped.join(" "));
    expect(details["free-already"]).toBe(wrapped.join(" "));
    expect(details["free-marker"]).not.toContain("heavy-run");
    expect(await readText(join(fx.paths.nightDir("2026-10-28"), "dry-run", "report.md"))).toContain(`free-tests [free] would-run`);
  });

  it("routes a heavy command through heavy-run by its kind, whatever the launcher", () => {
    const root = "/harness";
    const job = (command: string[]) => ({ id: "j", command, cwd: "codebases/app", timeoutMinutes: 30 });
    expect(freeJobCommand(job(["npx", "tsc", "--noEmit"]), root)).toEqual([
      "node", "/harness/mcp-server/dist/cli.js", "heavy-run", '{"command":["npx","tsc","--noEmit"],"cwd":"/harness/codebases/app"}',
    ]);
    expect(freeJobCommand(job(["npx", "ng", "build"]), root)[2]).toBe("heavy-run");
    expect(freeJobCommand(job(["git", "fetch", "-q"]), root)).toEqual(["git", "fetch", "-q"]);
  });

  it("wraps a heavy job in the engine folder's built command, keeping the job's folder under the root", () => {
    const job = { id: "j", command: ["npx", "tsc", "--noEmit"], cwd: "codebases/app", timeoutMinutes: 30 };
    expect(freeJobCommand(job, "/install", "/install/engine/1.3.0")).toEqual([
      "node", "/install/engine/1.3.0/mcp-server/dist/cli.js", "heavy-run", '{"command":["npx","tsc","--noEmit"],"cwd":"/install/codebases/app"}',
    ]);
  });

  it("shows the wrapped command with the engine's path when the engine sits in a folder of its own", async () => {
    const root = fx.context("09:00:00").rootDir;
    const engineDir = join(root, "engine", "1.3.0");
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
    await fx.writeStanding([{ id: "tests", command: ["npm", "test"], cwd: "." }]);
    const result = await runNight({ dryRun: true }, fx.context("09:00:00", { engineDir }));
    const wrapped = ["node", join(engineDir, "mcp-server", "dist", "cli.js"), "heavy-run", JSON.stringify({ command: ["npm", "test"], cwd: root })];
    expect(result.plan.jobs.map((job) => job.detail)).toEqual([wrapped.join(" ")]);
    expect(existsSync(engineDir)).toBe(false);
  });

  it("inside the window evaluates the gate at the clock's own time", async () => {
    await fx.writeStanding([nodeJob("marker", marker("dry"))]);
    const inside = await runNight({ dryRun: true }, fx.context("03:00:00"));
    expect(inside.date).toBe(NIGHT_DATE);
    expect(inside.plan.jobs[0].decision).toBe("would-run");
    expect(ran("dry")).toBe(false);
  });
});

describe("a skip file", () => {
  it("plans no jobs and records why", async () => {
    await fx.writeStanding([nodeJob("marker", marker("skipped"))]);
    await mkdir(join(fx.paths.root, "skip"), { recursive: true });
    await writeFile(fx.paths.skipFile(NIGHT_DATE), stringify({ date: NIGHT_DATE, reason: "travelling", setAt: "2026-10-26T20:00:00Z" }));

    const result = await runNight({}, fx.context("01:00:00"));
    expect(result.skipped).toEqual({ reason: "travelling" });
    expect(result.plan.jobs).toEqual([]);
    expect(ran("skipped")).toBe(false);
    expect(JSON.parse(await readText(join(fx.paths.nightDir(NIGHT_DATE), "plan.json")))).toMatchObject({ skipped: { reason: "travelling" }, jobs: [] });
    expect(await readText(join(fx.paths.nightDir(NIGHT_DATE), "runner.log"))).toContain("skipped by a skip file: travelling");
    expect(await fx.recordsOf()).toEqual([]);
  });
});

describe("free jobs", () => {
  const stamp = (name: string, waitMs: number): string =>
    `const fs=require('fs');` +
    `fs.appendFileSync(process.env.ORDER_LOG,${JSON.stringify(`${name} start\n`)});` +
    `setTimeout(()=>{fs.appendFileSync(process.env.ORDER_LOG,${JSON.stringify(`${name} end\n`)})},${waitMs});`;

  it("run one after another, in their own records, with start and end times that never overlap", async () => {
    const log = join(fx.benchmark.base, "order.log");
    await fx.writeStanding([nodeJob("first", stamp("first", 300)), nodeJob("second", stamp("second", 100))]);
    const result = await runNight({}, fx.context("01:00:00", { environment: { ORDER_LOG: log } }));

    expect((await readText(log)).trim().split("\n")).toEqual(["first start", "first end", "second start", "second end"]);
    const [first, second] = result.records;
    expect([first.jobId, second.jobId]).toEqual(["free-first", "free-second"]);
    expect(first.outcome).toBe("completed");
    expect(Date.parse(first.endedAt)).toBeLessThanOrEqual(Date.parse(second.startedAt));
    expect(Date.parse(first.endedAt) - Date.parse(first.startedAt)).toBeGreaterThanOrEqual(250);
    expect(await fx.recordsOf()).toHaveLength(2);
  });

  it("record the exit code and an output tail, and a failing job as failed", async () => {
    await fx.writeStanding([
      nodeJob("noisy", "console.log('x'.repeat(5000)+'END')"),
      nodeJob("breaks", "console.error('boom'); process.exit(3)"),
      { id: "missing", command: ["/nonexistent/program"], cwd: "." },
    ]);
    const [noisy, breaks, missing] = (await runNight({}, fx.context("01:00:00"))).records;
    expect(noisy).toMatchObject({ outcome: "completed", exitCode: 0 });
    expect(noisy.outputTail?.length).toBe(2000);
    expect(noisy.outputTail?.trim().endsWith("END")).toBe(true);
    expect(breaks).toMatchObject({ outcome: "failed", exitCode: 3 });
    expect(breaks.outputTail).toContain("boom");
    expect(missing).toMatchObject({ outcome: "failed", exitCode: null });
    expect(missing.detail).toContain("could not start /nonexistent/program");
  });

  it("kill a job past its timeout and record it as timed out, then go on to the next", async () => {
    await fx.writeStanding([nodeJob("hangs", "setTimeout(()=>{},600000)"), nodeJob("after", marker("after"))]);
    const started = Date.now();
    const result = await runNight({}, fx.context("01:00:00", { freeJobTimeoutMs: 300 }));
    expect(Date.now() - started).toBeLessThan(15000);
    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      ["free-hangs", "timed-out"],
      ["free-after", "completed"],
    ]);
    expect(ran("after")).toBe(true);
  });

  it("cut a timeout so the job ends by 07:55", () => {
    const job = { id: "j", command: ["true"], cwd: ".", timeoutMinutes: 120 };
    const at = (time: string): Date => new Date(`${NIGHT_DATE}T${time}`);
    expect(freeJobTimeoutMs(job, at("07:25:00"))).toBe(30 * 60_000);
    expect(freeJobTimeoutMs({ ...job, timeoutMinutes: 5 }, at("07:25:00"))).toBe(5 * 60_000);
    expect(freeJobTimeoutMs({ ...job, timeoutMinutes: 30 }, at("07:29:00"))).toBe(26 * 60_000);
    expect(freeJobTimeoutMs(job, at("01:00:00"))).toBe(120 * 60_000);
  });

  it("run in their declared directory relative to the config root", async () => {
    await mkdir(join(fx.benchmark.harnessDir, "sub"), { recursive: true });
    await fx.writeStanding([{ id: "where", command: ["node", "-e", "console.log(process.cwd())"], cwd: "sub" }]);
    const [record] = (await runNight({}, fx.context("01:00:00"))).records;
    expect(record.outputTail?.trim()).toBe(realpathSync(join(fx.benchmark.harnessDir, "sub")));
  });

  it("follow the weekday filter", async () => {
    await fx.writeStanding([nodeJob("tuesdays", marker("tue"), { days: ["tuesday"] }), nodeJob("mondays", marker("mon"), { days: ["monday", "friday"] })]);
    const result = await runNight({}, fx.context("01:00:00"));
    expect(result.records.map((record) => record.jobId)).toEqual(["free-tuesdays"]);
    expect(ran("tue")).toBe(true);
    expect(ran("mon")).toBe(false);
    expect(result.plan.excluded).toEqual([{ source: "mondays", reason: "not on tuesday" }]);
  });

  it("stop starting at 07:30: the next job is recorded as skipped by the cutoff", async () => {
    await fx.writeStanding([nodeJob("slow", "setTimeout(()=>{},2500)"), nodeJob("late", marker("late"))]);
    const result = await runNight({}, fx.context("07:29:58"));
    expect(result.records.map((record) => [record.jobId, record.outcome, record.skipRule])).toEqual([
      ["free-slow", "completed", undefined],
      ["free-late", "skipped", "cutoff"],
    ]);
    expect(ran("late")).toBe(false);
    expect(result.records[1].skipFigures).toMatchObject({ cutoffMinutes: 450 });
  });

  it("run with the environment the night started from", async () => {
    await fx.writeStanding([nodeJob("env", "console.log(process.env.FIXTURE_FLAG)")]);
    const [record] = (await runNight({}, fx.context("01:00:00", { environment: { FIXTURE_FLAG: "yes", PATH: process.env.PATH } }))).records;
    expect(record.outputTail?.trim()).toBe("yes");
  });
});

describe("a night's files", () => {
  it("writes the plan, both snapshots, the log, the records and the report, and clears runner.pid at the end", async () => {
    await fx.writeStanding([nodeJob("quick", "0")]);
    await runNight({}, fx.context("01:00:00"));
    const directory = fx.paths.nightDir(NIGHT_DATE);
    expect(readdirSync(directory).sort()).toEqual(["jobs", "plan.json", "report.json", "report.md", "runner.log", "snapshot-after.json", "snapshot-before.json"]);
    expect(JSON.parse(await readText(join(directory, "plan.json")))).toMatchObject({ date: NIGHT_DATE, dryRun: false, jobs: [{ jobId: "free-quick" }] });
    expect(await readText(join(directory, "runner.log"))).toMatch(/night 2026-10-27 started[\s\S]*free-quick completed[\s\S]*snapshot: clean[\s\S]*ended/);
    expect(readdirSync(join(directory, "jobs"))).toEqual(["free-quick.json"]);
  });

  it("keeps runner.pid, with the current job, while a job runs", async () => {
    await fx.writeStanding([nodeJob("slow", "setTimeout(()=>{},1500)")]);
    const night = runNight({}, fx.context("01:00:00"));
    const pidFile = join(fx.paths.nightDir(NIGHT_DATE), "runner.pid");
    let seen: { pid: number; current?: { jobId: string } } | undefined;
    for (let attempt = 0; attempt < 60 && seen?.current === undefined; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      seen = await readFile(pidFile, "utf-8").then((text) => JSON.parse(text), () => undefined);
    }
    expect(seen).toMatchObject({ pid: process.pid, current: { jobId: "free-slow" } });
    await night;
    expect(existsSync(pidFile)).toBe(false);
  });

  it("reports a free job that edits a tracked file, and not one that only fetches", async () => {
    const upstream = join(fx.benchmark.base, "upstream.git");
    git(fx.benchmark.base, ["init", "-q", "--bare", "-b", "main", upstream]);
    git(fx.benchmark.shopDir, ["remote", "add", "origin", upstream]);
    git(fx.benchmark.shopDir, ["push", "-q", "origin", "main"]);

    await fx.writeStanding([{ id: "fetches", command: ["git", "fetch", "-q"], cwd: "codebases/shop" }]);
    const clean = await runNight({}, fx.context("01:00:00"));
    expect(clean.changes).toEqual([]);

    await fx.writeStanding([nodeJob("edits", `require('fs').appendFileSync('README.md', 'edited\\n')`)]);
    const edited = await runNight({}, { ...fx.context("01:00:00"), now: () => new Date("2026-10-28T01:00:00") });
    expect(edited.changes).toMatchObject([{ repository: ".", fields: [{ field: "status" }] }]);
    const [change] = edited.changes;
    const [status] = change.fields;
    expect((status.after as string[]).filter((line) => !(status.before as string[]).includes(line))).toEqual([" M README.md"]);
  });

  it("records a problem with standing.yaml in the plan and runs the rest of the night", async () => {
    await mkdir(fx.paths.root, { recursive: true });
    await writeFile(fx.paths.standingFile, stringify({ jobs: [{ id: "x", command: ["claude", "-p", "hi"], cwd: "." }] }));
    const result = await runNight({}, fx.context("01:00:00"));
    expect(result.records).toEqual([]);
    expect(result.plan.problems.join("\n")).toContain('"claude" is refused');
  });
});

describe("the folders a night writes", () => {
  it("are the nights folder and the run records folder, the real one under assistant/benchmarks in an install", () => {
    const context = fx.context("01:00");
    expect(writtenDirectories(context)).toEqual([fx.paths.nightsDir, join(fx.benchmarksDir, "runs")]);
    const root = fx.benchmark.harnessDir;
    const dir = join(root, "workspaces", "main");
    const places = benchmarkPlaces(
      { mode: "instance", rootDir: root, default: "main", workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir, projectsDir: join(dir, "projects"), personalDir: dir }] },
      root,
    );
    expect(writtenDirectories({ ...context, benchmarksDir: places })).toEqual([fx.paths.nightsDir, join(root, "assistant", "benchmarks", "runs")]);
  });
});

describe("a night on a machine that cannot build the sandbox", () => {
  it("records the session as skipped by model-sandbox with the line that installs bubblewrap, and ends the night's model work as a refused credential does", async () => {
    await seedBenchmarks(fx);
    const planId = await queuePlan(fx, ["find-port"], 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    // An install with no setting runs its sessions sandboxed; the path has no bubblewrap.
    const installRoot = join(fx.benchmark.base, "sandboxed-install");
    await mkdir(installRoot, { recursive: true });
    const emptyPath = join(fx.benchmark.base, "no-bubblewrap");
    await mkdir(emptyPath);
    // The programs the night itself runs, and no bubblewrap.
    for (const program of ["node", "git"]) symlinkSync(execFileSync("which", [program], { encoding: "utf-8" }).trim(), join(emptyPath, program));
    const path = process.env.PATH;
    process.env.PATH = emptyPath;
    let result: Awaited<ReturnType<typeof runNight>>;
    try {
      result = await runNight({}, fx.context("01:00:00", { install: { rootDir: installRoot, workspaces: [] }, probeAgentCommand: ["node", STUB_AGENT, "{instruction}"] }));
    } finally {
      process.env.PATH = path;
    }
    const byId = (jobId: string) => result.records.find((record) => record.jobId === jobId);
    expect(byId("probe")).toMatchObject({ outcome: "skipped", skipRule: "model-sandbox", detail: expect.stringContaining(`Install bubblewrap with: ${INSTALL_LINE}`) as string });
    expect(byId("probe")).not.toHaveProperty("sandbox");
    expect(byId(`benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "model-sandbox", detail: "model work was stopped earlier tonight by model-sandbox" });
    expect(byId("free-after")).toMatchObject({ outcome: "completed" });
  });
});
