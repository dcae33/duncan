import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { appendFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { runHeavy } from "../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../heavy/settings";
import { type CloseChecked, type CloseChecksDeps, checkChange, checkMilestone, checkTask } from "../tasks/close-checks";
import { type PackageMemory, passedFile, readPassed, updatePassed } from "../tests-for/passed";
import { type JobRunner, type RunnerResult, testsForRun } from "../tests-for/run";
import { runAndRemember } from "../tests-for/whole-pass";
import { commitAll, makeInstall, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** One whole pass on a tree, whichever way it was run, is enough for every reader of the record, and none of them passes a tree that differs. */

const { root, makeProject } = makeInstall("whole-record-doors");
afterAll(removeRoots);

const passes: RunnerResult = { exitCode: 0, output: "Tests:       4 passed, 4 total\n" };
const failsA: RunnerResult = { exitCode: 1, output: "FAIL src/__tests__/a.test.js\n  ● a\nTests:       1 failed, 3 passed, 4 total\n" };
const WHOLE = ["npx", "jest"];

/** A stand-in for the jobs: it counts what it is asked to start and answers from a list, then with passes. */
function runner(answers: RunnerResult[] = []): { runJob: JobRunner; started: string[][] } {
  const started: string[][] = [];
  return { started, runJob: async (command) => answers[started.push(command) - 1] ?? passes };
}

const depsOf = (project: SmallProject, runJob: JobRunner): CloseChecksDeps => ({
  context: project.context,
  scratchDir: join(root, ".ai", "scratch"),
  runVerify: async () => passes,
  runJob,
});

type Way = (project: SmallProject, runJob: JobRunner) => Promise<CloseChecked | void>;

const testsFor = async (project: SmallProject, runJob: JobRunner, input: Record<string, unknown>): Promise<void> => {
  await testsForRun({ project: project.name, run: true, ...input }, project.context, { runJob });
};
const hook: Way = (project, runJob) => checkChange(project.name, depsOf(project, runJob));
const taskClose: Way = (project, runJob) => checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check" }, depsOf(project, runJob));
const planClose: Way = (project, runJob) => checkMilestone({ project: project.name, milestone: "m1", files: ["src/a.js"] }, depsOf(project, runJob));

/** The heavy-run command's door around the real runner, whose one started job is the stand-in's. */
const heavyRun: Way = async (project, runJob) => {
  const command = ["npm", "test"];
  await runAndRemember(
    { command, cwd: project.app, timeoutMinutes: 1 },
    async () =>
      runHeavy(
        { command, cwd: project.app, timeoutMinutes: 1 },
        {
          registryDir: await mkdtemp(join(root, "jobs-")),
          headroomMb: 0,
          estimates: DEFAULT_HEAVY_JOB_ESTIMATES,
          readMemory: () => ({ availableMb: 30_000, source: "meminfo" }),
          totalMemoryMb: 32_000,
          workerCount: 1,
          listTests: async () => 4,
          startJob: () => ({ pid: 0, done: runJob(WHOLE, project.app, "test") }),
          print: () => undefined,
          sink: { stdout: () => undefined, stderr: () => undefined },
        },
      ),
    { ...project.context, hookVariables: [], say: () => undefined },
  );
};

const WRITERS: [string, Way][] = [
  ["the heavy-run command", heavyRun],
  ["tests-for with all and run", (project, runJob) => testsFor(project, runJob, { all: true })],
  ["the hook's check", hook],
  ["the close of a task whose picks were the whole suite", taskClose],
  ["the close of a plan", planClose],
];
const READERS: [string, Way][] = [
  ["tests-for", (project, runJob) => testsFor(project, runJob, {})],
  ["the hook's check", hook],
  ["the close of a task", taskClose],
  ["the close of a plan", planClose],
];
const PAIRS = WRITERS.flatMap(([writer, write]) => READERS.map(([reader, read]) => [writer, reader, write, read] as const));

/** A project whose change since its commit is in the configuration of its tests, so that every picking way runs the whole suite. */
function changedProject(): SmallProject {
  const project = makeProject();
  put(project.app, "package.json", JSON.stringify({ scripts: { test: "jest" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  return project;
}

const recordOf = async (project: SmallProject): Promise<PackageMemory | undefined> => (await readPassed(root, project.name))[project.name];

describe("after one whole run that passed", () => {
  it.each(PAIRS)("by %s, %s starts no job on the same tree, and its job after one byte changed", async (_writer, _reader, write, read) => {
    const project = changedProject();
    const writing = runner();
    await write(project, writing.runJob);
    expect(writing.started).toEqual([WHOLE]);

    const same = runner();
    const stood = await read(project, same.runJob);
    expect(same.started).toEqual([]);
    if (stood !== undefined) expect(stood).toMatchObject({ closes: true, checks: { failed: [] } });

    await appendFile(join(project.app, "src/a.js"), "\n");
    const differs = runner();
    await read(project, differs.runJob);
    expect(differs.started).toHaveLength(1);
  });

  it.each(READERS.slice(2))("%s names the tests it did not run among those passed", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    const checked = (await read(project, runner().runJob)) as CloseChecked;
    expect(checked.checks.ran.filter((entry) => entry.check !== "verify")).toEqual([]);
    expect(checked.checks.passed.map((entry) => entry.check)).toContain(read === planClose ? "suite" : "tests");
  });
});

describe("a whole run in which a test failed", () => {
  const verdicts: [string, RunnerResult[]][] = [
    ["judged flaky", [failsA, passes]],
    ["judged broken before", [failsA, failsA, failsA]],
    ["the change's own", [failsA, failsA, passes]],
  ];
  const judging = WRITERS.slice(2);

  it.each(judging.flatMap(([writer, write]) => verdicts.map(([verdict, answers]) => [writer, verdict, write, answers] as const)))(
    "leaves both states as they were by %s, the failure %s, and writes the last picks",
    async (_writer, _verdict, write, answers) => {
      const project = changedProject();
      const earlier = { at: "2026-12-19T10:00:00.000Z", files: { "src/a.js": "an earlier content" } };
      await updatePassed(root, project.name, project.name, () => ({ passed: earlier, whole: earlier, picksSinceWhole: ["src/__tests__/b.test.js"], lastPicks: ["src/__tests__/b.test.js"] }));

      const failing = runner([...answers]);
      await write(project, failing.runJob);
      expect(failing.started[0]).toEqual(WHOLE);
      const kept = await recordOf(project);
      expect(kept?.passed).toEqual(earlier);
      expect(kept?.whole).toEqual(earlier);
      expect(kept?.lastPicks).toBeNull();

      const next = runner();
      await write(project, next.runJob);
      expect(next.started[0]).toEqual(WHOLE);
    },
  );

  it.each(WRITERS.slice(0, 2))("leaves no state behind by %s", async (_writer, write) => {
    const project = changedProject();
    await write(project, runner([failsA]).runJob);
    const kept = await recordOf(project);
    expect(kept?.passed).toBeUndefined();
    expect(kept?.whole).toBeUndefined();
  });

  it("is why the close after a hook's run repeats the suite: the turn ends, and no pass is on record", async () => {
    const project = changedProject();
    const checked = (await hook(project, runner([failsA, passes]).runJob)) as CloseChecked;
    expect(checked).toMatchObject({ closes: true, checks: { outside: [{ verdict: "flaky" }] } });
    const close = runner();
    await taskClose(project, close.runJob);
    expect(close.started).toEqual([WHOLE]);
  });
});

describe("a doubt about the tree means the run happens", () => {
  it.each(READERS)("%s runs when the record cannot be read", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    writeFileSync(passedFile(root, project.name), "{ half a record");
    const { runJob, started } = runner();
    await read(project, runJob);
    expect(started).toEqual([WHOLE]);
  });

  it.each(READERS)("%s runs when the states on record cannot be read", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    const kept = await recordOf(project);
    writeFileSync(passedFile(root, project.name), JSON.stringify({ format: 1, packages: { [project.name]: { ...kept, passed: { at: kept?.passed?.at }, whole: { at: kept?.whole?.at } } } }));
    const { runJob, started } = runner();
    await read(project, runJob);
    expect(started).toEqual([WHOLE]);
  });

  it("a folder that is no repository is never answered with nothing changed", async () => {
    const project = changedProject();
    commitAll(project.app, "the script");
    put(root, `workspaces/main/projects/${project.name}/test-map.yaml`, `repositories:\n  - path: ${project.name}\n`);
    await heavyRun(project, runner().runJob);
    const aside = join(root, `aside-${project.name}`);
    mkdirSync(aside);
    renameSync(join(project.app, ".git"), join(aside, ".git"));
    const { runJob, started } = runner();

    await expect(testsFor(project, runJob, {})).rejects.toThrow(/is wrong/);
    for (const read of [hook, taskClose, planClose]) {
      const checked = (await read(project, runJob)) as CloseChecked;
      expect(checked.closes).toBe(false);
      expect(checked.checks.notStarted).toBeDefined();
      expect(checked.checks.passed.filter((entry) => entry.check !== "verify")).toEqual([]);
    }
    expect(started).toEqual([]);
  });
});
