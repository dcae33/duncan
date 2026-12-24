import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type ClaimedState, keepClaimedState } from "../tasks/claimed-state";
import { type CloseChecked, type CloseChecksDeps, type TaskChecksRequest, checkTask, planProofs } from "../tasks/close-checks";
import { describeProof, secondRunAsked } from "../tasks/proof-without";
import { parseTestMap } from "../tests-for/map";
import type { JobRunner } from "../tests-for/run";
import { testsRunBy } from "../tests-for/whole-pass";
import { commitAll, makeInstall, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** A close runs each test once, and runs a proof a second time only where that says something. */

const { root, makeProject } = makeInstall("close-once");
afterAll(removeRoots);

const registryDir = join(root, "heavy-jobs");
afterAll(() => rmSync(registryDir, { recursive: true, force: true }));

/** A project whose a.js and b.js changed after its commit, so that two tests are picked. */
function changed(map?: string): SmallProject {
  const project = makeProject(map);
  put(project.app, "package.json", JSON.stringify({ scripts: { test: "jest" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  commitAll(project.app, "a test script");
  put(project.app, "src/a.js", 'module.exports = "changed";\n');
  put(project.app, "src/b.js", 'module.exports = "changed";\n');
  return project;
}

async function close(project: SmallProject, verify: string, extra: Partial<TaskChecksRequest> = {}, during?: () => void): Promise<{ checked: CloseChecked; jobs: string[][] }> {
  const jobs: string[][] = [];
  const runJob: JobRunner = async (command) => {
    jobs.push(command);
    return { exitCode: 0, output: "" };
  };
  const deps: CloseChecksDeps = {
    context: project.context,
    registryDir,
    scratchDir: join(root, ".ai", "scratch"),
    runJob,
    runVerify: async () => {
      during?.();
      return { exitCode: 0, output: "" };
    },
  };
  const checked = await checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify, ...extra }, deps);
  return { checked, jobs };
}

const heavy = (project: SmallProject, ...command: string[]): string => `./duncan heavy-run '${JSON.stringify({ command, cwd: `codebases/${project.name}` })}'`;
const A = "src/__tests__/a.test.js";
const B = "src/__tests__/b.test.js";

describe("each test once at a close", () => {
  it("runs nothing again where the task's command ran every picked file, and says so", async () => {
    const project = changed();
    const { checked, jobs } = await close(project, heavy(project, "npx", "jest", "--runTestsByPath", A, B));

    expect(jobs).toEqual([]);
    expect(checked.closes).toBe(true);
    expect(checked.message).toContain(`the task's command ran ${A}, ${B} and passed on the same files`);
    // What the command proved is remembered as a pass, so the next close has nothing to run either.
    expect((await close(project, "")).jobs).toEqual([]);
  });

  it("runs only the rest where the command ran some, and names what it left out", async () => {
    const project = changed();
    const { checked, jobs } = await close(project, `cd codebases/${project.name} && npx jest ${A}`);

    expect(jobs).toEqual([["npx", "jest", "--runTestsByPath", B]]);
    expect(checked.message).toContain(`Not run again: ${A}, which the task's command ran and passed on the same files.`);
  });

  it("counts a whole run in the command for every pick", async () => {
    const project = changed();

    expect((await close(project, heavy(project, "npm", "test"))).jobs).toEqual([]);
  });

  it("runs all the picks where the command ran none of them or cannot be read", async () => {
    const picks = [["npx", "jest", "--runTestsByPath", A, B]];
    for (const command of [
      (name: string) => `cd codebases/${name} && npx jest src/__tests__/d.test.js`,
      (name: string) => `cd codebases/${name} && npx jest -t one ${A} ${B}`,
      (name: string) => `cd codebases/${name} && npx jest ${A} ${B} | tail -1`,
      (name: string) => `cd codebases/${name} && npx jest ${A} ${B} || true`,
      (name: string) => `cd codebases/${name} && npx jest $FILES`,
      () => "npm run check",
    ]) {
      const project = changed();
      const { jobs } = await close(project, command(project.name));
      expect(jobs).toEqual(picks);
    }
  });

  it("runs the picks again where a file changed after the command ran it", async () => {
    const project = changed();
    const { jobs } = await close(project, `cd codebases/${project.name} && npx jest`, {}, () => put(project.app, "src/a.js", 'module.exports = "again";\n'));

    expect(jobs).toEqual([["npx", "jest", "--runTestsByPath", A, B]]);
  });

  it("builds before the command where a build is due, so that what it ran counts", async () => {
    const project = changed("repositories:\n  - path: NAME\n    build: [make, all]\n");
    const { jobs } = await close(project, heavy(project, "npm", "test"));

    expect(jobs).toEqual([["make", "all"]]);
  });

  it("reads the files a command names from the package's folder", () => {
    expect(testsRunBy(`cd codebases/x && npx jest --config jest.config.cjs ./${A} && node tool.mjs`, root)).toEqual([{ folder: join(root, "codebases/x"), tests: [A] }]);
    expect(testsRunBy("npx jest --shard=1/2", root)).toEqual([]);
  });
});

describe("the second run of a proof", () => {
  const unchangedClaim = (project: SmallProject): Promise<ClaimedState> => keepClaimedState(project.context.codebasesDir, project.name);
  const verifyNothing = "npm run check";

  async function proven(extra: Partial<TaskChecksRequest>, map?: string): Promise<CloseChecked> {
    const project = makeProject(map);
    const claimed = await unchangedClaim(project);
    put(project.app, "src/c.js", 'module.exports = "worked";\n');
    const folder = join(root, `workspaces/main/projects/${project.name}`);
    mkdirSync(folder, { recursive: true });
    return (await close(project, verifyNothing, { behaviour: { kind: "new", declared: true }, claimed, projectDir: folder, ...extra })).checked;
  }

  const notAsked = "the second run was not asked for";

  it("is not asked for new behaviour, and the close says so in words that are no proof", async () => {
    const checked = await proven({});

    expect(checked.closes).toBe(true);
    expect(checked.proof?.parts).toMatchObject([{ shown: "not-asked" }]);
    expect(checked.message).toContain(`the proof: ${notAsked}`);
    expect(planProofs([], { "P1.1": { proof: checked.proof } }, {})).toMatchObject({ notAsked: ["P1.1"], onceOnly: [] });
  });

  it("keeps a mended fault open where its proof does not notice the work", async () => {
    const project = makeProject();
    const claimed = await unchangedClaim(project);
    put(project.app, "src/c.js", 'module.exports = "worked";\n');
    const verify = heavy(project, "bash", "-c", "true");
    const { checked } = await close(project, verify, { behaviour: { kind: "fix", declared: true }, claimed, projectDir: join(root, "workspaces/main/projects", project.name) });

    expect(checked.closes).toBe(false);
    expect(checked.message).toContain("the proof does not notice the work");
  });

  it("is asked for a mended fault, a posture above standard, a risky boundary and by the map", () => {
    const none = { kind: "new" as const, files: ["src/price.ts", "src/__tests__/guard.test.ts", "docs/release.md"], map: [] };
    const map = parseTestMap("repositories:\n  - path: shop\n    secondProof: every-task\n").repositories;

    expect(secondRunAsked(none)).toBeNull();
    expect(secondRunAsked({ ...none, posture: "standard" })).toBeNull();
    expect(secondRunAsked({ ...none, kind: "fix" })).toContain("fault");
    expect(secondRunAsked({ ...none, posture: "driver" })).toContain("driver");
    expect(secondRunAsked({ ...none, map })).toContain("test map");
    for (const file of ["src/heavy/guard.ts", "src/hooks/scratchpad-guard.ts", "src/secrets/list.ts", "src/release/build.ts", "db/migrations/1.sql"]) {
      expect(secondRunAsked({ ...none, files: [file] })).toContain(file);
    }
  });

  it("is run for a task on a guard without being asked, from the files it changed too", async () => {
    const project = makeProject();
    const claimed = await unchangedClaim(project);
    put(project.app, "src/write-guard.js", "module.exports = 1;\n");
    const { checked } = await close(project, "npm run check", { behaviour: { kind: "new", declared: true }, claimed, projectDir: join(root, "workspaces/main/projects", project.name) });

    expect(checked.proof?.parts).toMatchObject([{ shown: "once-only" }]);
  });

  it("is run for every task where the project's test map says so", async () => {
    const checked = await proven({}, "repositories:\n  - path: NAME\n    secondProof: every-task\n");

    expect(checked.proof && describeProof(checked.proof)).not.toContain(notAsked);
  });
});
