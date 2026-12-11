import { utimesSync } from "node:fs";
import { join } from "node:path";
import { planTestsFor } from "../tests-for/command";
import { readPassed } from "../tests-for/passed";
import { type JobRunner, type RunContext, runPlan, testsForRun } from "../tests-for/run";
import { type SmallProject, makeInstall, put, removeRoots } from "./tests-for-fixture";

const { root, makeProject } = makeInstall("tests-for-run");
type Project = SmallProject;

afterAll(removeRoots);

interface Call {
  command: string[];
  kind: string;
}

function stub(exitCodes: Record<string, number> = {}, during?: () => void): { runJob: JobRunner; calls: Call[] } {
  const calls: Call[] = [];
  const runJob: JobRunner = async (command, _cwd, kind) => {
    calls.push({ command, kind });
    if (kind === "test") during?.();
    return { exitCode: exitCodes[kind] ?? 0, output: `${kind} output\n` };
  };
  return { runJob, calls };
}

const run = (project: Project, input: Record<string, unknown>, runner: Pick<RunContext, "runJob" | "now" | "modifiedAt">) =>
  testsForRun({ project: project.name, run: true, ...input }, project.context, runner);

const MAP = `repositories:
  - path: NAME
    build: [make, all]
    from: ["src/**"]
`;

describe("running the picks", () => {
  it("runs the picks of a change, a pass keeps the state, and the next call runs none", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const first = stub();
    const answer = await run(project, {}, first);
    expect(first.calls).toEqual([{ command: ["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"], kind: "test" }]);
    expect(answer.exitCode).toBe(0);
    expect(answer.packages[0].outcome).toMatchObject({ ran: "picks", build: "none", exitCode: 0, passed: true });
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.passed?.files["src/a.js"]).toBeDefined();
    expect(kept.picksSinceWhole).toEqual(["src/__tests__/a.test.js"]);
    expect(kept.lastPicks).toEqual(["src/__tests__/a.test.js"]);

    const second = stub();
    const again = await run(project, {}, second);
    expect(second.calls).toEqual([]);
    expect(again.packages[0]).toMatchObject({ status: "nothing-changed", passedAt: kept.passed?.at });
    expect(again.exitCode).toBe(0);
  });

  it("runs the last picks once more when asked again", async () => {
    const project = makeProject();
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    await run(project, {}, stub());
    const second = stub();
    await run(project, { again: true }, second);
    expect(second.calls).toEqual([{ command: ["npx", "jest", "--runTestsByPath", "src/__tests__/b.test.js"], kind: "test" }]);
  });

  it("does not say the change passed when files were named, nor when the last picks ran again", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    await run(project, { files: ["src/a.js"] }, stub());
    expect((await readPassed(root, project.name))[project.name].passed).toBeUndefined();
    await run(project, {}, stub({ test: 1 }));
    await run(project, { again: true }, stub());
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.passed).toBeUndefined();
    expect(kept.picksSinceWhole).toEqual(["src/__tests__/a.test.js", "src/__tests__/b.test.js"]);
  });

  it("keeps the earlier state when the tests fail, and picks the same tests next time", async () => {
    const project = makeProject();
    put(project.app, "src/c.js", 'module.exports = "c2";\n');
    const failing = stub({ test: 1 });
    const answer = await run(project, {}, failing);
    expect(answer.exitCode).toBe(1);
    expect(answer.packages[0].outcome).toMatchObject({ ran: "picks", exitCode: 1, passed: false });
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.passed).toBeUndefined();
    expect(kept.picksSinceWhole).toEqual(["src/__tests__/c.test.js"]);

    const fixed = stub();
    await run(project, {}, fixed);
    expect(fixed.calls.map((call) => call.command.at(-1))).toEqual(["src/__tests__/c.test.js"]);
    expect((await readPassed(root, project.name))[project.name].passed).toBeDefined();
  });

  it("tests the next time a file that changed while the tests ran", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    await run(project, {}, stub({}, () => put(project.app, "src/b.js", 'module.exports = "b2";\n')));
    const next = stub();
    await run(project, {}, next);
    expect(next.calls.map((call) => call.command.at(-1))).toEqual(["src/__tests__/b.test.js"]);
  });

  it("runs nothing when nothing changed since the last commit", async () => {
    const project = makeProject();
    const quiet = stub();
    const answer = await run(project, {}, quiet);
    expect(quiet.calls).toEqual([]);
    expect(answer.exitCode).toBe(0);
    expect(answer.packages).toEqual([]);
  });

  it("runs nothing for a change no test was found for, and names the file", async () => {
    const project = makeProject();
    put(project.app, "notes.md", "notes\n");
    const quiet = stub();
    const answer = await run(project, {}, quiet);
    expect(quiet.calls).toEqual([]);
    expect(answer.packages[0]).toMatchObject({ status: "nothing-to-run", noTestFound: ["notes.md"] });
    expect(answer.packages[0].outcome).toMatchObject({ ran: "nothing", passed: true });
  });
});

describe("the whole suite", () => {
  it("runs the whole suite when asked, starts the picks since afresh on a pass, and is not repeated on files unchanged since", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    await run(project, {}, stub({ test: 1 }));
    expect((await readPassed(root, project.name))[project.name].picksSinceWhole).toEqual(["src/__tests__/a.test.js"]);

    const whole = stub();
    const answer = await run(project, { all: true }, whole);
    expect(whole.calls).toEqual([{ command: ["npx", "jest"], kind: "test" }]);
    expect(answer.packages[0].outcome).toMatchObject({ ran: "whole", passed: true });
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.whole?.files).toEqual(kept.passed?.files);
    expect(kept.picksSinceWhole).toEqual([]);
    expect(kept.lastPicks).toBeNull();

    const repeated = stub();
    const second = await run(project, { all: true }, repeated);
    expect(repeated.calls).toEqual([]);
    expect(second.packages[0].status).toBe("nothing-changed");

    const forced = stub();
    await run(project, { all: true, again: true }, forced);
    expect(forced.calls).toHaveLength(1);
  });

  it("keeps the picks and the earlier whole state when a whole run fails", async () => {
    const project = makeProject();
    await run(project, { all: true }, stub());
    const before = (await readPassed(root, project.name))[project.name].whole;
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    await run(project, {}, stub());
    await run(project, { all: true }, stub({ test: 1 }));
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.whole).toEqual(before);
    expect(kept.picksSinceWhole).toEqual(["src/__tests__/b.test.js"]);
  });
});

describe("the build", () => {
  it("runs before the tests when none was made, and not again while no file it builds from is newer", async () => {
    const project = makeProject(MAP);
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const first = stub();
    const answer = await run(project, {}, first);
    expect(first.calls.map((call) => call.kind)).toEqual(["build", "test"]);
    expect(first.calls[0].command).toEqual(["make", "all"]);
    expect(answer.packages[0].outcome).toMatchObject({ build: "built" });

    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    const old = Date.now() - 3_600_000;
    const second = stub();
    const next = await run(project, {}, { ...second, modifiedAt: async () => old });
    expect(second.calls.map((call) => call.kind)).toEqual(["test"]);
    expect(next.packages[0].outcome).toMatchObject({ build: "fresh" });
  });

  it("runs again when a file it builds from is newer than the last build", async () => {
    const project = makeProject(MAP);
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    await run(project, {}, stub());
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(project.app, "src/b.js"), later, later);
    const second = stub();
    await run(project, {}, second);
    expect(second.calls.map((call) => call.kind)).toEqual(["build", "test"]);
  });

  it("ends there when the build fails, with the build's exit code, and keeps the earlier state", async () => {
    const project = makeProject(MAP);
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const failing = stub({ build: 2 });
    const answer = await run(project, {}, failing);
    expect(failing.calls.map((call) => call.kind)).toEqual(["build"]);
    expect(answer.exitCode).toBe(2);
    expect(answer.packages[0].outcome).toMatchObject({ build: "failed", ran: "nothing", passed: false });
    const kept = (await readPassed(root, project.name))[project.name];
    expect(kept.passed).toBeUndefined();
    expect(kept.builtAt).toBeUndefined();
  });

  it("is not made when there is nothing to run", async () => {
    const project = makeProject(MAP);
    const quiet = stub();
    await run(project, {}, quiet);
    expect(quiet.calls).toEqual([]);
  });
});

describe("the plan alone", () => {
  it("changes nothing in what passed", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const plan = await planTestsFor({ project: project.name }, project.context);
    expect(plan.packages[0].toRun).toEqual(["src/__tests__/a.test.js"]);
    expect(await readPassed(root, project.name)).toEqual({});
    const outcome = await runPlan(plan, { rootDir: root, cliPath: "/x", ...stub() });
    expect(outcome.exitCode).toBe(0);
  });
});
