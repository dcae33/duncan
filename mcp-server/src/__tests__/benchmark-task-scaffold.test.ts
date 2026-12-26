jest.mock("../config.js", () => ({ config: { rootDir: "/tmp", domain: "it", projectsDir: "/tmp", codebasesDir: "/tmp" } }));

import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { scaffoldTask, type ScaffoldContext } from "../benchmark/scaffold";
import { checkRecordPath, checkRefusal, checkTask, hashTaskText, readCheckRecord, type CheckContext } from "../benchmark/task-check";
import { openInstall } from "./helpers/open-sessions";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { parseTask } from "../benchmark/schema";
import { git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";

let fx: BenchmarkFixture;
let appDir: string;
let baseCommit: string;
let shippedCommit: string;
let benchmarksDir: string;
let projectsDir: string;

const TEST_FILE = "const { add } = require('../src/math.js');\nif (typeof add !== 'function' || add(1, 2) !== 3) {\n  console.error('add is wrong');\n  process.exit(1);\n}\n";

const PLAN = `# demo-feature

## Phase 1: Math

- task: P1.1
  name: Add the add function
  files: [src/math.js, test/math.test.js]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Export an add function from src/math.js that returns the sum of two numbers.
  verify: node test/math.test.js
  done: Numbers can be added.

- task: P1.2
  name: Name a test that does not exist
  files: [src/other.js]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Nothing.
  verify: npx jest nothing-here
  done: Never.
`;

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  projectsDir = join(fx.harnessDir, "domains", "it", "projects");
  appDir = join(fx.codebasesDir, "app");

  await mkdir(join(appDir, "src"), { recursive: true });
  await writeFile(join(appDir, "src", "math.js"), "module.exports = {};\n");
  git(appDir, ["init", "-q", "-b", "main"]);
  git(appDir, ["add", "-A"]);
  git(appDir, ["commit", "-q", "-m", "base"]);
  baseCommit = git(appDir, ["rev-parse", "HEAD"]).trim();

  await mkdir(join(appDir, "test"), { recursive: true });
  await writeFile(join(appDir, "src", "math.js"), "module.exports = { add: (left, right) => left + right };\n");
  await writeFile(join(appDir, "test", "math.test.js"), TEST_FILE);
  git(appDir, ["add", "-A"]);
  git(appDir, ["commit", "-q", "-m", "ship add"]);
  shippedCommit = git(appDir, ["rev-parse", "HEAD"]).trim();

  await mkdir(join(projectsDir, "demo", "plans"), { recursive: true });
  await writeFile(join(projectsDir, "demo", "plans", "20261025-demo-feature.md"), PLAN);
});
afterEach(async () => {
  await fx.cleanup();
});

const scaffoldContext = (): ScaffoldContext => ({ benchmarksDir, projectsDir, codebasesDir: fx.codebasesDir });
const checkContext = (): CheckContext => ({ benchmarksDir, codebasesDir: fx.codebasesDir, harnessDir: fx.harnessDir, runsRoot: fx.runsRoot, install: openInstall(join(fx.base, "install")) });
const input = (extra: Record<string, unknown> = {}) => ({
  project: "demo",
  plan: "20261025-demo-feature.md",
  task: "P1.1",
  shippedCommit,
  base: baseCommit,
  repo: "app",
  ...extra,
});

describe("benchmark-task-scaffold", () => {
  it("leaves out the harness copies of the files the shipped commit changed, and only those", async () => {
    await mkdir(join(fx.harnessDir, "src"), { recursive: true });
    await writeFile(join(fx.harnessDir, "src", "math.js"), "module.exports = { add: (left, right) => left + right };\n");
    const result = await scaffoldTask(input(), { ...scaffoldContext(), harnessDir: fx.harnessDir });
    expect(result.omit).toEqual(["src/math.js"]);
    expect(readFileSync(result.path, "utf-8")).toContain("src/math.js");
  });

  it("leaves nothing out when the harness holds none of the changed files", async () => {
    const result = await scaffoldTask(input(), { ...scaffoldContext(), harnessDir: fx.harnessDir });
    expect(result.omit).toEqual([]);
  });

  it("fills every field of a code task from the plan task and the two commits", async () => {
    const result = await scaffoldTask(input(), scaffoldContext());
    expect(result.taskId).toBe("demo-feature-p1-1");
    expect(result.hiddenTests).toEqual(["test/math.test.js"]);

    const written = parse(readFileSync(result.path, "utf-8"));
    expect(written).toMatchObject({
      id: "demo-feature-p1-1",
      kind: "code",
      description: "Numbers can be added.",
      instruction: "Add the add function. Export an add function from src/math.js that returns the sum of two numbers.",
      sources: [
        { repo: "harness", commit: "head", at: "." },
        { repo: "app", commit: baseCommit, at: "codebases/app" },
      ],
      grader: { repo: "app", shippedCommit, hiddenTests: ["test/math.test.js"], command: "node test/math.test.js" },
    });
    expect(parseTask(readFileSync(result.path, "utf-8"), "demo-feature-p1-1.yaml").problems).toEqual([]);
  });

  it("links the dependency directory the verify's directory has", async () => {
    await mkdir(join(appDir, "node_modules"), { recursive: true });
    const result = await scaffoldTask(input(), scaffoldContext());
    expect(result.linkDependencies).toEqual(["node_modules"]);
  });

  it("refuses to overwrite an existing task, and starts no agent", async () => {
    await scaffoldTask(input(), scaffoldContext());
    const before = await readFile(join(benchmarksDir, "tasks", "demo-feature-p1-1.yaml"), "utf-8");
    await expect(scaffoldTask(input(), scaffoldContext())).rejects.toThrow(/already exists/);
    expect(await readFile(join(benchmarksDir, "tasks", "demo-feature-p1-1.yaml"), "utf-8")).toBe(before);
  });

  it("refuses an unknown task, a mistyped commit and a verify that names no test at the shipped commit", async () => {
    await expect(scaffoldTask(input({ task: "P9.9" }), scaffoldContext())).rejects.toThrow(/no task P9.9/);
    await expect(scaffoldTask(input({ base: "deadbeef" }), scaffoldContext())).rejects.toThrow(/base deadbeef is not a commit/);
    await expect(scaffoldTask(input({ task: "P1.2" }), scaffoldContext())).rejects.toThrow(/No test file named by the verify/);
    await expect(scaffoldTask(input({ base: shippedCommit }), scaffoldContext())).rejects.toThrow(/same commit/);
    expect(existsSync(join(benchmarksDir, "tasks"))).toBe(false);
  });
});

describe("benchmark-task-check", () => {
  const writeTask = async (extra: Record<string, unknown> = {}, grader: Record<string, unknown> = {}) => {
    const task = {
      id: "add-task",
      kind: "code",
      description: "Adds",
      instruction: "Add the function.",
      sources: [
        { repo: "harness", commit: fx.harnessCommit, at: "." },
        { repo: "app", commit: baseCommit, at: "codebases/app" },
      ],
      grader: { repo: "app", shippedCommit, hiddenTests: ["test/math.test.js"], command: "node test/math.test.js", ...grader },
      ...extra,
    };
    await mkdir(join(benchmarksDir, "tasks"), { recursive: true });
    await writeFile(join(benchmarksDir, "tasks", "add-task.yaml"), stringify(task));
  };

  it("measures a task that is red at the base and green when shipped, and records it", async () => {
    await writeTask();
    const record = await checkTask({ task: "add-task" }, checkContext());
    expect(record.verdict).toBe("measures");
    expect(record.base.exitCode).toBe(1);
    expect(record.base.outputTail).toContain("add is wrong");
    expect(record.shipped.exitCode).toBe(0);
    expect(await readCheckRecord(benchmarksDir, "add-task")).toEqual(record);
    expect(record.taskHash).toBe(hashTaskText(readFileSync(join(benchmarksDir, "tasks", "add-task.yaml"), "utf-8")));
    expect(await readdir(join(fx.runsRoot, ".task-checks"))).toEqual([]);
  });

  it("refuses a task whose tests already pass at the base", async () => {
    await writeTask({}, { command: "true" });
    const record = await checkTask({ task: "add-task" }, checkContext());
    expect(record).toMatchObject({ verdict: "refused", reason: expect.stringContaining("already pass at the base") });
  });

  it("refuses a task whose tests fail at the shipped commit", async () => {
    await writeTask({}, { command: "false" });
    const record = await checkTask({ task: "add-task" }, checkContext());
    expect(record).toMatchObject({ verdict: "refused", reason: expect.stringContaining("do not pass at the shipped commit") });
  });

  it("refuses a task whose hidden test needs a file left out by its name through a .claude link, as a run leaves it out", async () => {
    await mkdir(join(appDir, "shared"));
    await writeFile(join(appDir, "shared", "needed.cjs"), "");
    symlinkSync("shared", join(appDir, ".claude"));
    await writeFile(join(appDir, "src", "math.js"), "module.exports = {};\n");
    const commit = (message: string): string => {
      git(appDir, ["add", "-A", "-f", "."]);
      git(appDir, ["commit", "-q", "-m", message]);
      return git(appDir, ["rev-parse", "HEAD"]).trim();
    };
    const linkedBase = commit("a linked .claude");
    await writeFile(join(appDir, "src", "math.js"), "module.exports = { add: (left, right) => left + right };\n");
    await writeFile(join(appDir, "test", "math.test.js"), `require("../shared/needed.cjs");\n${TEST_FILE}`);
    shippedCommit = commit("ship add again");
    const sources = [{ repo: "app", commit: linkedBase, at: "." }];
    await writeTask({ sources });
    expect((await checkTask({ task: "add-task" }, checkContext())).verdict).toBe("measures");
    await writeTask({ sources, omit: [".claude/needed.cjs"] });
    expect((await checkTask({ task: "add-task" }, checkContext())).verdict).toBe("refused");
  });

  it("writes the hidden tests into the base export, which does not hold them", async () => {
    expect(git(appDir, ["ls-tree", "-r", "--name-only", baseCommit]).split("\n")).not.toContain("test/math.test.js");
    await writeTask();
    expect((await checkTask({ task: "add-task" }, checkContext())).base.outputTail).toContain("add is wrong");
  });

  it("reports whether a task may run: no record, a refused record, a changed task, then a current one", async () => {
    await writeTask();
    const task = parseTask(readFileSync(join(benchmarksDir, "tasks", "add-task.yaml"), "utf-8"), "add-task.yaml").item as Parameters<typeof checkRefusal>[1];
    expect(await checkRefusal(benchmarksDir, task, { isOpen: true })).toContain("no check record");

    await checkTask({ task: "add-task" }, checkContext());
    expect(await checkRefusal(benchmarksDir, task, { isOpen: true })).toBeNull();

    await writeFile(join(benchmarksDir, "tasks", "add-task.yaml"), `${readFileSync(join(benchmarksDir, "tasks", "add-task.yaml"), "utf-8")}tags: [changed]\n`);
    expect(await checkRefusal(benchmarksDir, task, { isOpen: true })).toContain("changed since its check");

    await writeTask({}, { command: "true" });
    await checkTask({ task: "add-task" }, checkContext());
    expect(await checkRefusal(benchmarksDir, task, { isOpen: true })).toContain("refused by its check");
  });

  it("refuses an unknown task and a missing one", async () => {
    await expect(checkTask({ task: "nope" }, checkContext())).rejects.toThrow(/Unknown task/);
    await expect(checkTask({}, checkContext())).rejects.toThrow(/Missing required: task/);
  });
});

describe("benchmark-task-scaffold in an install", () => {
  it("writes the task into the benchmarks folder of the project's workspace", async () => {
    const second = join(fx.harnessDir, "workspaces", "second");
    const folder = (name: string) => {
      const wsDir = join(fx.harnessDir, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: wsDir, projectsDir: join(wsDir, "projects"), personalDir: wsDir };
    };
    const places = benchmarkPlaces({ mode: "instance", rootDir: fx.harnessDir, default: "main", workspaces: [folder("main"), folder("second")] }, join(fx.harnessDir, "engine"));
    const result = await scaffoldTask(input(), { benchmarksDir: places, workspace: "second", projectsDir, codebasesDir: fx.codebasesDir });
    expect(result.path).toBe(join(second, "benchmarks", "tasks", "demo-feature-p1-1.yaml"));
    expect(existsSync(result.path)).toBe(true);
    await expect(scaffoldTask(input(), { benchmarksDir: places, workspace: "main", projectsDir, codebasesDir: fx.codebasesDir })).rejects.toThrow(/already exists/);
  });
});

describe("task check records in an install", () => {
  it("are written under assistant/benchmarks and read from there or from the old folder", async () => {
    const wsDir = join(fx.harnessDir, "workspaces", "main");
    const places = benchmarkPlaces(
      { mode: "instance", rootDir: fx.harnessDir, default: "main", workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir: wsDir, projectsDir: join(wsDir, "projects"), personalDir: wsDir }] },
      join(fx.harnessDir, "engine"),
    );
    expect(checkRecordPath(places, "demo-task")).toBe(join(fx.harnessDir, "assistant", "benchmarks", "checks", "demo-task.json"));
    await mkdir(join(benchmarksDir, "checks"), { recursive: true });
    await writeFile(join(benchmarksDir, "checks", "demo-task.json"), JSON.stringify({ taskId: "demo-task", verdict: "measures" }));
    expect((await readCheckRecord(places, "demo-task"))?.verdict).toBe("measures");
    await mkdir(join(fx.harnessDir, "assistant", "benchmarks", "checks"), { recursive: true });
    await writeFile(checkRecordPath(places, "demo-task"), JSON.stringify({ taskId: "demo-task", verdict: "refused" }));
    expect((await readCheckRecord(places, "demo-task"))?.verdict).toBe("refused");
  });
});
