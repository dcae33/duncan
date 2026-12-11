import { type MissedTests, failingTestFiles, findMissed, missedLine, readMissedLines } from "../tests-for/missed";
import { type JobRunner, testsForRun } from "../tests-for/run";
import { makeInstall, put, removeRoots } from "./tests-for-fixture";

afterAll(removeRoots);

const { makeProject } = makeInstall("tests-for-missed");

const FAILED = [
  "FAIL src/__tests__/d.test.js",
  "\u001b[1m\u001b[31mFAIL\u001b[39m\u001b[22m src/__tests__/b.test.js (1.2 s)",
  "  ● d › breaks",
  "Tests:       2 failed, 4 passed, 6 total",
].join("\n");

const runner = (exitCode: number, output: string): { runJob: JobRunner; said: string[]; say: (line: string) => void } => {
  const said: string[] = [];
  return { runJob: async () => ({ exitCode, output }), said, say: (line) => said.push(line) };
};

describe("reading the failing files of a run", () => {
  it("takes each file Jest marks as failed, colours and times left out, once", () => {
    expect(failingTestFiles(`${FAILED}\nFAIL src/__tests__/d.test.js\n`)).toEqual(["src/__tests__/b.test.js", "src/__tests__/d.test.js"]);
    expect(failingTestFiles("PASS src/__tests__/a.test.js\n")).toEqual([]);
  });
});

describe("what the picks missed", () => {
  const lastWhole = { "src/a.js": "1", "src/b.js": "1" };
  const current = { "src/a.js": "2", "src/b.js": "1", "src/new.js": "1" };

  it("names the failing files no pick chose, with the files that differ from the last whole run", () => {
    const missed = findMissed({ package: "shop/pkg", output: FAILED, pickedSince: ["src/__tests__/b.test.js"], lastWhole, current });
    expect(missed).toEqual({ package: "shop/pkg", tests: ["src/__tests__/d.test.js"], changed: ["src/a.js", "src/new.js"] });
  });

  it("names none when every failing file had been picked", () => {
    expect(findMissed({ package: "p", output: FAILED, pickedSince: ["src/__tests__/b.test.js", "src/__tests__/d.test.js"], lastWhole, current })).toBeNull();
  });

  it("has none to name for a first whole run", () => {
    expect(findMissed({ package: "p", output: FAILED, pickedSince: [], lastWhole: undefined, current })).toBeNull();
  });

  it("says it in a line the findings read back, and leaves a damaged line out", () => {
    const missed: MissedTests = { package: "shop/pkg", tests: ["a b.test.js"], changed: ["x.ts"] };
    expect(readMissedLines(`output\n${missedLine(missed)}\nmore`)).toEqual([missed]);
    expect(readMissedLines('tests-for missed: {"package":')).toEqual([]);
    expect(readMissedLines('tests-for missed: {"package":1}')).toEqual([]);
  });
});

describe("the run that finds a miss", () => {
  it("names the miss after a whole run that fails, once a whole run had passed", async () => {
    const project = makeProject();
    await testsForRun({ project: project.name, run: true, all: true }, project.context, runner(0, "ok"));
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    const failing = runner(1, FAILED);
    const answer = await testsForRun({ project: project.name, run: true, all: true }, project.context, failing);
    expect(answer.exitCode).toBe(1);
    expect(answer.packages[0].outcome?.missed).toEqual({
      package: project.name,
      tests: ["src/__tests__/b.test.js", "src/__tests__/d.test.js"],
      changed: ["src/a.js"],
    });
    expect(failing.said.some((line) => line.startsWith("tests-for missed: "))).toBe(true);
  });

  it("does not name a test that a pick since the last whole run had chosen", async () => {
    const project = makeProject();
    await testsForRun({ project: project.name, run: true, all: true }, project.context, runner(0, "ok"));
    put(project.app, "src/b.js", 'module.exports = "b2";\n');
    await testsForRun({ project: project.name, run: true }, project.context, runner(1, "FAIL src/__tests__/b.test.js\n"));
    const answer = await testsForRun({ project: project.name, run: true, all: true }, project.context, runner(1, FAILED));
    expect(answer.packages[0].outcome?.missed?.tests).toEqual(["src/__tests__/d.test.js"]);
  });

  it("names nothing on a first whole run, and nothing when a whole run passes", async () => {
    const project = makeProject();
    const first = await testsForRun({ project: project.name, run: true, all: true }, project.context, runner(1, FAILED));
    expect(first.packages[0].outcome?.missed).toBeUndefined();
    const second = makeProject();
    await testsForRun({ project: second.name, run: true, all: true }, second.context, runner(0, "ok"));
    put(second.app, "src/a.js", 'module.exports = "a2";\n');
    const passing = await testsForRun({ project: second.name, run: true, all: true }, second.context, runner(0, "FAIL src/__tests__/d.test.js"));
    expect(passing.packages[0].outcome?.missed).toBeUndefined();
  });
});
