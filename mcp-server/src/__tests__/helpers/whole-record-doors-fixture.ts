import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { appendFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { runHeavy } from "../../heavy/run";
import { DEFAULT_HEAVY_JOB_ESTIMATES } from "../../heavy/settings";
import { type CloseChecked, type CloseChecksDeps, checkChange, checkMilestone, checkTask } from "../../tasks/close-checks";
import { type PackageMemory, passedFile, readPassed, updatePassed } from "../../tests-for/passed";
import { type JobRunner, type RunnerResult, testsForRun } from "../../tests-for/run";
import { runAndRemember } from "../../tests-for/whole-pass";
import { commitAll, makeInstall, put, removeRoots, type SmallProject } from "../tests-for-fixture";

/** The ways a whole suite is run and the ways its record is read, for the two files that test them. */

export const { root, makeProject } = makeInstall("whole-record-doors");
afterAll(removeRoots);

export const passes: RunnerResult = { exitCode: 0, output: "Tests:       4 passed, 4 total\n" };
export const failsA: RunnerResult = { exitCode: 1, output: "FAIL src/__tests__/a.test.js\n  ● a\nTests:       1 failed, 3 passed, 4 total\n" };
export const WHOLE = ["npx", "jest"];

/** A stand-in for the jobs: it counts what it is asked to start and answers from a list, then with passes. */
export function runner(answers: RunnerResult[] = []): { runJob: JobRunner; started: string[][] } {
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

export const testsFor = async (project: SmallProject, runJob: JobRunner, input: Record<string, unknown>): Promise<void> => {
  await testsForRun({ project: project.name, run: true, ...input }, project.context, { runJob });
};
export const hook: Way = (project, runJob) => checkChange(project.name, depsOf(project, runJob));
export const taskClose: Way = (project, runJob) => checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check" }, depsOf(project, runJob));
export const planClose: Way = (project, runJob) => checkMilestone({ project: project.name, milestone: "m1", files: ["src/a.js"] }, depsOf(project, runJob));

/** The heavy-run command's door around the real runner, whose one started job is the stand-in's. */
export const heavyRun: Way = async (project, runJob) => {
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

export const WRITERS: [string, Way][] = [
  ["the heavy-run command", heavyRun],
  ["tests-for with all and run", (project, runJob) => testsFor(project, runJob, { all: true })],
  ["the hook's check", hook],
  ["the close of a task whose picks were the whole suite", taskClose],
  ["the close of a plan", planClose],
];
export const READERS: [string, Way][] = [
  ["tests-for", (project, runJob) => testsFor(project, runJob, {})],
  ["the hook's check", hook],
  ["the close of a task", taskClose],
  ["the close of a plan", planClose],
];

/** A project whose change since its commit is in the configuration of its tests, so that every picking way runs the whole suite. */
export function changedProject(): SmallProject {
  const project = makeProject();
  put(project.app, "package.json", JSON.stringify({ scripts: { test: "jest" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  return project;
}

export const recordOf = async (project: SmallProject): Promise<PackageMemory | undefined> => (await readPassed(root, project.name))[project.name];
