import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type HeavyRunDeps, type RunSummary, runHeavy } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";
import { planTestsFor } from "../tests-for/command";
import { readKnownFailures, recordKnownFailure } from "../tests-for/known-failures";
import { type PackageMemory, readPassed, updatePassed } from "../tests-for/passed";
import { withoutHookVariables } from "../tests-for/run";
import { type HeavyDoorContext, runAndRemember } from "../tests-for/whole-pass";
import { commitAll, makeInstall, makeRoot, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** The heavy-run command runs what it is given every time, and a whole run that passed is remembered when it is certain what passed. */

const { root, makeProject } = makeInstall("whole-record-heavy-run");
afterAll(removeRoots);

const MAP = `repositories:
  - path: NAME
    build: [make, all]
    from: ["src/**"]
`;

function shop(map?: string, scripts: Record<string, string> = { test: "jest" }): SmallProject {
  const project = makeProject(map);
  put(project.app, "package.json", JSON.stringify({ version: "1.0.0", scripts, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  commitAll(project.app, "a test script");
  return project;
}

interface Options {
  command?: string[];
  cwd?: string;
  /** What a started job does and the code it ends with. */
  job?: (argv: string[], signals: EventEmitter) => number | void;
  /** The memory read each time, which sizes the shards; the last figure stays. */
  memory?: number[];
  context?: Partial<HeavyDoorContext>;
}

/** The command's door with a stand-in for the jobs it starts; the runner between them is the real one. */
async function heavyRun(project: SmallProject, options: Options = {}): Promise<{ summary: RunSummary; lines: string[]; started: string[][] }> {
  const started: string[][] = [];
  const lines: string[] = [];
  const signals = new EventEmitter();
  const memory = options.memory ?? [30_000];
  let reads = 0;
  let clock = 0;
  const deps: HeavyRunDeps = {
    registryDir: mkdtempSync(join(root, "jobs-")),
    headroomMb: 0,
    estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
    readMemory: () => ({ availableMb: memory[Math.min(reads++, memory.length - 1)], source: "meminfo" }),
    isAlive: () => true,
    totalMemoryMb: 32_000,
    workerCount: 4,
    listTests: async () => 4,
    startJob: (argv) => {
      started.push(argv);
      const exitCode = options.job?.(argv, signals) ?? 0;
      return { pid: 0, done: Promise.resolve({ exitCode, output: exitCode === 0 ? "Tests:       5 passed, 5 total\n" : "FAIL src/__tests__/a.test.js\n  ● a\nTests:       1 failed, 4 passed, 5 total\n" }) };
    },
    now: () => clock,
    sleep: async (milliseconds) => void (clock += milliseconds),
    signals,
    print: () => undefined,
    sink: { stdout: () => undefined, stderr: () => undefined },
  };
  const request = { command: options.command ?? ["npm", "test"], cwd: options.cwd ?? project.app, timeoutMinutes: 1 };
  const summary = await runAndRemember(request, () => runHeavy(request, deps), { ...project.context, hookVariables: [], say: (line) => void lines.push(line), ...options.context });
  return { summary, lines, started };
}

const recordOf = async (project: SmallProject): Promise<PackageMemory | undefined> => (await readPassed(root, project.name))[project.name];
const small = DEFAULT_HEAVY_JOB_ESTIMATES.testWorkerMb;

describe("a run heavy-run ended", () => {
  it("is said to be no pass because it was ended", async () => {
    const project = shop();
    const { summary } = await heavyRun(project);
    const lines: string[] = [];
    await runAndRemember({ command: ["npm", "test"], cwd: project.app, timeoutMinutes: 1 }, async () => ({ ...summary, exitCode: 124, ended: "at its limit" }), { ...project.context, hookVariables: [], say: (line) => void lines.push(line) });
    expect(lines.join("\n")).toContain("heavy-run ended the run, so it is no pass");
  });
});

describe("a whole run that passed", () => {
  it.each([[["npm", "test"]], [["npx", "jest"]]])("given as %j writes both states, empties the picks since and takes the known failures off", async (command) => {
    const project = shop();
    await updatePassed(root, project.name, project.name, (memory) => ({ ...memory, picksSinceWhole: ["src/__tests__/a.test.js"], lastPicks: ["src/__tests__/a.test.js"] }));
    await recordKnownFailure(root, project.name, { package: project.name, test: "src/__tests__/b.test.js", names: [], judgement: "flaky", commit: "none", at: "2026-12-19T10:00:00.000Z" });

    const { summary, lines } = await heavyRun(project, { command });

    const kept = await recordOf(project);
    const plan = (await planTestsFor({ project: project.name, all: true }, project.context)).packages[0];
    expect(kept?.whole?.files).toEqual(plan.state);
    expect(kept?.whole?.withoutVersion).toEqual(plan.withoutVersion);
    expect(kept?.passed).toEqual(kept?.whole);
    expect(kept).toMatchObject({ picksSinceWhole: [], lastPicks: null });
    expect(plan.nothingChanged).toEqual({ since: kept?.whole?.at });
    expect(await readKnownFailures(root, project.name)).toEqual([]);
    expect(summary.remembered).toEqual({ package: project.name, written: true });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(`the whole suite of ${project.name} is remembered`);
    expect(lines[0]).toContain("tests-for and a close do not run it again while the files stay the same");
    expect(lines[1]).toContain("no longer known failures: src/__tests__/b.test.js");
  });

  it("runs the suite again on the same tree, whatever is on record", async () => {
    const project = shop();
    expect((await heavyRun(project)).started).toHaveLength(1);
    const second = await heavyRun(project);
    expect(second.started).toHaveLength(1);
    expect(second.summary.remembered?.written).toBe(true);
  });

  it("counts every shard of a run that was split", async () => {
    const project = shop();
    const { summary, started } = await heavyRun(project, { memory: [small * 2] });
    expect(started.length).toBeGreaterThan(1);
    expect(summary).toMatchObject({ shardsPlanned: started.length, remembered: { written: true } });
  });
});

describe("a run that is not remembered says why", () => {
  it.each<[string, Options, string]>([
    ["a named test file", { command: ["npx", "jest", "src/__tests__/a.test.js"] }, "not the whole suite"],
    ["a -t option", { command: ["npm", "test", "--", "-t", "a"] }, "not the whole suite"],
  ])("%s, with no entry in the summary", async (_name, options, reason) => {
    const project = shop();
    const { summary, lines } = await heavyRun(project, options);
    expect(summary.exitCode).toBe(0);
    expect("remembered" in summary).toBe(false);
    expect(lines).toEqual([expect.stringContaining(reason)]);
    expect(lines[0]).toContain("the tests passed");
    expect(await recordOf(project)).toBeUndefined();
  });

  it("a test script that does more than the suite", async () => {
    const project = shop(undefined, { test: "jest", pretest: "node prepare.js" });
    const { summary, lines } = await heavyRun(project);
    expect("remembered" in summary).toBe(false);
    expect(lines[0]).toContain("not the whole suite");
    expect(await recordOf(project)).toBeUndefined();
  });

  it.each<[string, (project: SmallProject) => Options, string]>([
    ["a failing shard", () => ({ memory: [small * 2], job: (argv) => (argv.includes("--shard=2/2") ? 1 : 0) }), "shard 2/2 ended with 1"],
    ["a run that was interrupted", () => ({ job: (_argv, signals) => void signals.emit("SIGINT") }), "interrupted"],
    ["a run whose later shard found no room", () => ({ memory: [small * 2, small * 2, 1] }), "shard 2/2 ended with 75"],
    ["a file changed while it ran", (project) => ({ job: () => appendFileSync(join(project.app, "src/a.js"), "\n") }), "src/a.js"],
    ["a hook variable set", () => ({ context: { hookVariables: ["CLAUDE_PROJECT_DIR"] } }), "CLAUDE_PROJECT_DIR is set"],
  ])("%s", async (_name, options, reason) => {
    const project = shop();
    const { summary, lines } = await heavyRun(project, options(project));
    expect(summary.remembered).toMatchObject({ package: project.name, written: false, reason: expect.stringContaining(reason) });
    expect(lines).toEqual([expect.stringContaining(reason)]);
    expect(lines[0]).toContain(summary.exitCode === 0 ? "the tests passed" : "no pass of the whole suite");
    expect(await recordOf(project)).toBeUndefined();
  });

  it("a run in which fewer shards ran than were planned", async () => {
    const project = shop();
    const { summary } = await heavyRun(project);
    await updatePassed(root, project.name, project.name, () => ({ picksSinceWhole: [] }));
    const lines: string[] = [];
    const answer = await runAndRemember(
      { command: ["npm", "test"], cwd: project.app, timeoutMinutes: 1 },
      async () => ({ ...summary, remembered: undefined, shardsPlanned: 2 }),
      { ...project.context, hookVariables: [], say: (line) => void lines.push(line) },
    );
    expect(answer.remembered).toMatchObject({ written: false, reason: "1 of 2 planned shards ran" });
    expect(lines).toEqual([expect.stringContaining("1 of 2 planned shards ran")]);
    expect((await recordOf(project))?.whole).toBeUndefined();
  });

  it("a folder outside the codebases", async () => {
    const project = shop();
    const outside = makeRoot("whole-record-outside");
    put(outside, "package.json", JSON.stringify({ scripts: { test: "jest" } }));
    const { summary, lines } = await heavyRun(project, { cwd: outside });
    expect("remembered" in summary).toBe(false);
    expect(lines).toEqual([expect.stringContaining("is not a package of a project's codebase")]);
    expect(await recordOf(project)).toBeUndefined();
  });

  it("a project no mounted workspace holds", async () => {
    const project = shop();
    const { lines } = await heavyRun(project, { context: { projectDir: () => null } });
    expect(lines).toEqual([expect.stringContaining("is not a package of a project's codebase")]);
    expect(await recordOf(project)).toBeUndefined();
  });
});

describe("a package whose map names a build", () => {
  it("is remembered only after its build, which is remembered from its start", async () => {
    const project = shop(MAP);
    const early = await heavyRun(project);
    expect(early.summary.remembered).toMatchObject({ written: false, reason: expect.stringContaining("the build is due") });
    expect(early.lines[0]).toContain("make all");
    expect((await recordOf(project))?.whole).toBeUndefined();

    const failed = await heavyRun(project, { command: ["make", "all"], job: () => 2 });
    expect(failed.summary.exitCode).toBe(2);
    expect((await recordOf(project))?.builtAt).toBeUndefined();

    const startedAt = new Date(Date.now() + 60_000);
    const times = [startedAt, new Date(startedAt.getTime() + 60_000)];
    const built = await heavyRun(project, { command: ["make", "all"], context: { now: () => times.shift() ?? startedAt } });
    expect(built.lines).toEqual([]);
    expect((await recordOf(project))?.builtAt).toBe(startedAt.toISOString());

    const after = await heavyRun(project);
    expect(after.summary.remembered).toEqual({ package: project.name, written: true });
  });
});

describe("a run that is no test run", () => {
  it("prints nothing about the record", async () => {
    const { summary, lines } = await heavyRun(shop(), { command: ["npx", "tsc", "--noEmit"] });
    expect(lines).toEqual([]);
    expect("remembered" in summary).toBe(false);
  });
});

describe("the command itself", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

  it("keeps stdout for the summary alone in json format, with every field of before, and says the line on stderr", () => {
    const project = shop();
    const result = spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "heavy-run", JSON.stringify({ command: ["npm", "test"], cwd: project.app, format: "json" })], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...withoutHookVariables(process.env), DUNCAN_ROOT: root, AI_HEAVY_JOBS_DIR: mkdtempSync(join(root, "jobs-")), AI_HEAVY_HEADROOM_MB: "0", NODE_OPTIONS: "" },
      timeout: 60_000,
    });
    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout) as RunSummary;
    expect(Object.keys(summary)).toEqual([
      "command", "cwd", "kind", "tool", "capacity", "waitedMs", "wallMs", "outcome", "shardsPlanned", "shardsRun", "workersPerShard", "reason", "shards", "counts", "failingTests", "exitCode", "remembered",
    ]);
    expect(summary.counts).toEqual({ passed: 4, failed: 0, total: 4 });
    // The root the test gives is one of the hook's variables, so the pass is not written.
    expect(summary.remembered).toMatchObject({ package: project.name, written: false, reason: expect.stringContaining("DUNCAN_ROOT is set") });
    expect(result.stderr).toContain("heavy-run: the tests passed, and this is not remembered as a pass of the whole suite: DUNCAN_ROOT is set");
  }, 60_000);
});
