import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { CHECK_KIND, registerJob, removeJob } from "../heavy/registry";
import { type RunSummary } from "../heavy/run";
import { type CloseChecksDeps, checkTask } from "../tasks/close-checks";
import { keepClaimedState, unchangedSinceClaim } from "../tasks/claimed-state";
import { answerOf, findPackage, planTestsFor } from "../tests-for/command";
import { namedPlaces, openPlaces, placesOfTask } from "../tests-for/copies";
import { readPassed, writePassed } from "../tests-for/passed";
import type { JobRunner } from "../tests-for/run";
import { runAndRemember } from "../tests-for/whole-pass";
import { commitAll, git, makeInstall, makeRepository, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** A git worktree of a project's repository is the project's work too, wherever it lies. */

let TEST_ROOT = "";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "workspaces", "main", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

const { root, makeProject } = makeInstall("worktree-package");
TEST_ROOT = root;
afterAll(removeRoots);

let copies = 0;

/** A worktree of the project outside codebases, with the installed modules linked. */
function copyOf(project: SmallProject): string {
  copies += 1;
  const folder = join(root, "scratch", `copy-${copies}`);
  git(project.app, "worktree", "add", "-q", "--no-track", "-b", `branch-${copies}`, folder);
  symlinkSync(join(__dirname, "..", "..", "node_modules"), join(folder, "node_modules"));
  return folder;
}

function shop(map?: string): SmallProject {
  const project = makeProject(map);
  put(project.app, "package.json", JSON.stringify({ scripts: { test: "jest" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  commitAll(project.app, "a test script");
  return project;
}

const summary: RunSummary = { kind: "test", outcome: "ran", exitCode: 0, shardsPlanned: 1, shardsRun: 1, shards: [{ shard: null, exitCode: 0, seconds: 0 }] } as unknown as RunSummary;

/** A whole run of a folder that passed, as heavy-run's door sees it. */
async function wholePass(project: SmallProject, cwd: string, command = ["npm", "test"]): Promise<string[]> {
  const lines: string[] = [];
  await runAndRemember({ command, cwd, timeoutMinutes: 1 }, async () => summary, { ...project.context, hookVariables: [], say: (line) => void lines.push(line) });
  return lines;
}

const statusOf = async (project: SmallProject, folder?: string): Promise<string> =>
  answerOf(await planTestsFor({ project: project.name, all: true, ...(folder === undefined ? {} : { folder }) }, project.context), "/cli.js").packages[0].status;

describe("the passes of a working copy", () => {
  it("remembers a whole pass there, holds it in a second copy with the same files and in codebases, and not after a change", async () => {
    const project = shop();
    const [first, second] = [copyOf(project), copyOf(project)];
    put(first, "src/a.js", 'module.exports = "worked";\n');
    put(second, "src/a.js", 'module.exports = "worked";\n');

    const lines = await wholePass(project, first);

    expect(lines).toEqual([expect.stringContaining(`the pass of the whole suite of ${project.name} is remembered`)]);
    expect(await statusOf(project, first)).toBe("nothing-changed");
    expect(await statusOf(project, second)).toBe("nothing-changed");
    put(second, "src/b.js", 'module.exports = "more";\n');
    const answer = answerOf(await planTestsFor({ project: project.name, folder: second }, project.context), "/cli.js").packages[0];
    expect(answer).toMatchObject({ copy: second, status: "picked", picks: [{ test: "src/__tests__/b.test.js" }] });
    expect(await statusOf(project, first)).toBe("nothing-changed");
  });

  it("reads a record written before passes were kept by their content", async () => {
    const project = shop();
    const copy = copyOf(project);
    await wholePass(project, project.app);
    const { passed, whole } = (await readPassed(root, project.name))[project.name];
    await writePassed(root, project.name, { [project.name]: { passed, whole, picksSinceWhole: [] } });

    expect(await statusOf(project, copy)).toBe("nothing-changed");
  });

  it("keeps the last build of each folder by itself", async () => {
    const project = shop("repositories:\n  - path: NAME\n    build: [make, all]\n");
    const copy = copyOf(project);
    await wholePass(project, project.app, ["make", "all"]);
    const lines = await wholePass(project, copy);

    expect(lines).toEqual([expect.stringContaining("the build is due")]);
    await wholePass(project, copy, ["make", "all"]);
    expect(await wholePass(project, copy)).toEqual([expect.stringContaining("is remembered")]);
    expect(Object.keys((await readPassed(root, project.name))[project.name].copies ?? {})).toEqual([copy]);
  });
});

describe("a folder that is a working copy", () => {
  it("counts as the project's package, and a clone or a folder of its own does not", async () => {
    const project = shop();
    const copy = copyOf(project);
    const clone = join(root, "scratch", `clone-${project.name}`);
    git(root, "clone", "-q", project.app, clone);
    const other = makeRepository(join(root, "scratch"), `other-${project.name}`);
    put(other, "package.json", "{}");

    expect(await findPackage(copy, project.context)).toMatchObject({ project: project.name, path: project.name, copy, packageDir: copy });
    expect(await findPackage(clone, project.context)).toBeNull();
    expect(await findPackage(other, project.context)).toBeNull();
    await expect(planTestsFor({ project: project.name, folder: clone }, project.context)).rejects.toThrow("is no working copy");
  });

  it("is taken from the files a plan's tasks name, a task's own before the plan's", async () => {
    const project = shop();
    const [first, second] = [copyOf(project), copyOf(project)];
    const inFirst = `${first}/src/a.js`;
    const codebases = `codebases/${project.name}/src/a.js`;

    expect((await namedPlaces(project.name, [inFirst, `${first}/src/new/file.js`], project.context)).sets).toEqual([new Map([[project.app, first]])]);
    expect(await placesOfTask(project.name, [`${second}/src/a.js`], [inFirst], project.context)).toEqual([new Map([[project.app, second]])]);
    expect(await placesOfTask(project.name, ["notes.md"], [inFirst], project.context)).toEqual([new Map([[project.app, first]])]);
    expect(await placesOfTask(project.name, [codebases], [inFirst], project.context)).toEqual([new Map()]);
  });

  it("is read by tests-for while a task that names it is in progress, and codebases again after", async () => {
    const project = shop();
    const copy = copyOf(project);
    const folder = `workspaces/main/projects/${project.name}`;
    put(root, `${folder}/plans/p.md`, `## Phase 1: x\n\n- task: P1.1\n  name: x\n  files: [${copy}/src/a.js]\n`);
    put(root, `${folder}/state/milestones/p.yaml`, "plan: p.md\ntasks:\n  P1.1:\n    status: in_progress\n");

    expect(await openPlaces(project.name, project.context)).toEqual([new Map([[project.app, copy]])]);
    put(copy, "src/c.js", 'module.exports = "there";\n');
    expect(answerOf(await planTestsFor({ project: project.name }, project.context), "/cli.js").packages).toMatchObject([{ copy, picks: [{ test: "src/__tests__/c.test.js" }] }]);
    put(root, `${folder}/state/milestones/p.yaml`, "plan: p.md\ntasks:\n  P1.1:\n    status: done\n");
    expect(await openPlaces(project.name, project.context)).toEqual([new Map()]);
  });
});

describe("a close in a working copy", () => {
  const depsFor = (project: SmallProject, calls: string[][]): CloseChecksDeps => {
    const runJob: JobRunner = async (command, cwd) => {
      calls.push([cwd, ...command]);
      return { exitCode: 0, output: "" };
    };
    return { context: project.context, registryDir: join(root, "heavy-jobs"), scratchDir: join(root, ".ai", "scratch"), runJob, runVerify: async () => ({ exitCode: 0, output: "" }) };
  };
  const task = (project: SmallProject, copy: string, deps: CloseChecksDeps, claimed?: Awaited<ReturnType<typeof keepClaimedState>>) =>
    checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "", copies: [new Map([[project.app, copy]])], ...(claimed === undefined ? {} : { claimed }) }, deps);

  it("picks the tests of the change there, and names the folder to run them again", async () => {
    const project = shop();
    const copy = copyOf(project);
    const claimed = await keepClaimedState(project.context.codebasesDir, project.name, new Date(), new Map([[project.app, copy]]));
    put(copy, "src/a.js", 'module.exports = "worked";\n');
    const calls: string[][] = [];

    const checked = await task(project, copy, depsFor(project, calls), claimed);

    expect(checked.closes).toBe(true);
    expect(calls).toEqual([[copy, "npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"]]);
    expect(checked.checks.ran[0].command).toContain(`"folder":"scratch/`);
  });

  it("says nothing changed only where the claim was kept in the same folder", async () => {
    const project = shop();
    // The person's own git settings must not decide this: one that converts line ends makes nothing certain.
    git(project.app, "config", "core.autocrlf", "false");
    const copy = copyOf(project);
    const there = new Map([[project.app, copy]]);
    const inCopy = await keepClaimedState(project.context.codebasesDir, project.name, new Date(), there);
    const atHome = await keepClaimedState(project.context.codebasesDir, project.name);

    expect(inCopy).toMatchObject({ repositories: [{ path: project.name, copy: expect.stringContaining("scratch/") }] });
    expect(await unchangedSinceClaim(inCopy, { ...project.context, copies: there }, project.name)).toBe(true);
    expect(await unchangedSinceClaim(atHome, { ...project.context, copies: there }, project.name)).toBe(false);
    put(copy, "src/a.js", 'module.exports = "worked";\n');
    expect(await unchangedSinceClaim(inCopy, { ...project.context, copies: there }, project.name)).toBe(false);
  });

  it("holds its own copy, so a check of codebases does not stop it", async () => {
    const project = shop();
    const copy = copyOf(project);
    put(copy, "src/a.js", 'module.exports = "worked";\n');
    const registry = join(root, "heavy-jobs");
    const elsewhere = registerJob(registry, { argv: ["another check"], cwd: project.app, kind: CHECK_KIND, estimatedPeakMb: 0, shard: null });
    const here = await task(project, copy, depsFor(project, []));
    removeJob(registry, elsewhere.id);
    const busy = registerJob(registry, { argv: ["another check"], cwd: copy, kind: CHECK_KIND, estimatedPeakMb: 0, shard: null });
    put(copy, "src/b.js", 'module.exports = "worked";\n');
    const refused = await task(project, copy, depsFor(project, []));
    removeJob(registry, busy.id);

    expect(here.closes).toBe(true);
    expect(refused.checks.notStarted).toContain("already running in scratch/");
  });

  afterAll(() => rmSync(join(root, "heavy-jobs"), { recursive: true, force: true }));
});
