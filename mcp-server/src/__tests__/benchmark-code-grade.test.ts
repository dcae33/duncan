import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import type { CodeGrade } from "../benchmark/grade-code";
import { readRecords } from "../benchmark/records";
import { benchmarkRun, type BenchmarkRunContext, type PlanResult, type RoundResult } from "../benchmark/runner";
import { checkTask } from "../benchmark/task-check";
import { FIXTURE_PILLARS, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { openInstall } from "./helpers/open-sessions";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");

const TEST_FILE = "const { add } = require('../src/math.js');\nif (typeof add !== 'function' || add(1, 2) !== 3) {\n  console.error('add is wrong');\n  process.exit(1);\n}\n";
const CORRECT = "module.exports = { add: (left, right) => left + right };\n";

let fx: BenchmarkFixture;
let appDir: string;
let baseCommit: string;
let shippedCommit: string;
let benchmarksDir: string;
let transcriptRoot: string;
let probeLog: string;

const taskFile = (harnessCommit: string): string =>
  stringify({
    id: "add-task",
    kind: "code",
    description: "Adds",
    instruction: "Add the function.",
    sources: [
      { repo: "harness", commit: harnessCommit, at: "." },
      { repo: "app", commit: baseCommit, at: "codebases/app" },
    ],
    grader: { repo: "app", shippedCommit, hiddenTests: ["test/math.test.js"], command: "node test/math.test.js" },
  });

async function seed(harnessCommit = fx.harnessCommit): Promise<void> {
  const files: Record<string, string> = {
    "pillars.yaml": stringify({ pillars: FIXTURE_PILLARS }),
    "tasks/add-task.yaml": taskFile(harnessCommit),
    "configs/stub.yaml": stringify({ name: "stub", description: "stub", off: [], agentCommand: ["node", STUB, "{instruction}"] }),
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
    await writeFile(join(benchmarksDir, path), text);
  }
}

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  transcriptRoot = join(fx.base, "home", ".claude", "projects");
  probeLog = join(fx.base, "probe.json");
  appDir = join(fx.codebasesDir, "app");

  await mkdir(join(appDir, "src"), { recursive: true });
  await writeFile(join(appDir, "src", "math.js"), "module.exports = {};\n");
  git(appDir, ["init", "-q", "-b", "main"]);
  git(appDir, ["add", "-A"]);
  git(appDir, ["commit", "-q", "-m", "base"]);
  baseCommit = git(appDir, ["rev-parse", "HEAD"]).trim();
  await mkdir(join(appDir, "test"), { recursive: true });
  await writeFile(join(appDir, "src", "math.js"), CORRECT);
  await writeFile(join(appDir, "test", "math.test.js"), TEST_FILE);
  git(appDir, ["add", "-A"]);
  git(appDir, ["commit", "-q", "-m", "ship"]);
  shippedCommit = git(appDir, ["rev-parse", "HEAD"]).trim();
});
afterEach(async () => {
  await fx.cleanup();
});

const context = (environment: NodeJS.ProcessEnv = {}): BenchmarkRunContext => ({
  benchmarksDir,
  harnessDir: fx.harnessDir,
  codebasesDir: fx.codebasesDir,
  runsRoot: fx.runsRoot,
  transcriptRoot,
  install: openInstall(join(fx.base, "install")),
  agentEnvironment: { STUB_TRANSCRIPT_ROOT: transcriptRoot, ...environment },
});

const check = () => checkTask({ task: "add-task" }, { benchmarksDir, codebasesDir: fx.codebasesDir, harnessDir: fx.harnessDir, runsRoot: fx.runsRoot, install: openInstall(join(fx.base, "install")) });

async function runRound(environment: NodeJS.ProcessEnv = {}): Promise<RoundResult> {
  const { plan } = (await benchmarkRun({ tasks: ["add-task"], configs: ["stub"], repeats: 1 }, context(environment))) as PlanResult;
  return (await benchmarkRun({ planId: plan.planId }, context(environment))) as RoundResult;
}

describe("a checked code task", () => {
  beforeEach(async () => {
    await seed();
    await check();
  });

  it("is graded pass when the stub writes the correct implementation, naming the hidden test", async () => {
    const result = await runRound({ STUB_WRITES: JSON.stringify({ "codebases/app/src/math.js": CORRECT }) });
    expect(result.runs[0]).toMatchObject({ outcome: "graded", pass: true });

    const [record] = await readRecords(benchmarksDir);
    const grade = record.grade as CodeGrade;
    expect(grade).toMatchObject({ kind: "code", pass: true, exitCode: 0, hiddenTests: ["test/math.test.js"] });

    const diff = readFileSync(join(record.runDir, "agent.diff"), "utf-8");
    expect(diff).toContain("codebases/app/src/math.js");
    expect(diff).not.toContain("math.test.js");
    expect(existsSync(join(record.runDir, "codebases/app/test/math.test.js"))).toBe(false);
  });

  it("is graded fail when the stub writes nothing, with the hidden test named and the failure in the output", async () => {
    const result = await runRound();
    expect(result.runs[0]).toMatchObject({ outcome: "graded", pass: false });

    const [record] = await readRecords(benchmarksDir);
    const grade = record.grade as CodeGrade;
    expect(grade).toMatchObject({ kind: "code", pass: false, exitCode: 1, hiddenTests: ["test/math.test.js"] });
    expect(grade.outputTail).toContain("add is wrong");
    expect(readFileSync(join(record.runDir, "agent.diff"), "utf-8")).toBe("");
  });

  it("keeps the hidden test out of the run directory while the agent works", async () => {
    await runRound({ STUB_PROBE_LOG: probeLog, STUB_PROBE_PATHS: JSON.stringify(["codebases/app/test/math.test.js", "codebases/app/src/math.js"]) });
    expect(JSON.parse(await readFile(probeLog, "utf-8"))).toEqual({ "codebases/app/test/math.test.js": false, "codebases/app/src/math.js": true });
  });

  it("keeps the hidden test out of another source that already carries it", async () => {
    await mkdir(join(fx.harnessDir, "test"), { recursive: true });
    await writeFile(join(fx.harnessDir, "test", "math.test.js"), TEST_FILE);
    git(fx.harnessDir, ["add", "-A"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "ported"]);
    await seed(git(fx.harnessDir, ["rev-parse", "HEAD"]).trim());
    await check();

    await runRound({ STUB_PROBE_LOG: probeLog, STUB_PROBE_PATHS: JSON.stringify(["test/math.test.js", "codebases/app/test/math.test.js"]) });
    expect(JSON.parse(await readFile(probeLog, "utf-8"))).toEqual({ "test/math.test.js": false, "codebases/app/test/math.test.js": false });
  });

  it("records a failed agent without a grade", async () => {
    const result = await runRound({ STUB_MODE: "fail" });
    expect(result.runs[0]).toMatchObject({ outcome: "agent-failed", pass: null });
    expect((await readRecords(benchmarksDir))[0].grade).toBeUndefined();
  });
});

describe("a code task that has not been checked", () => {
  const plan = () => benchmarkRun({ tasks: ["add-task"], configs: ["stub"], repeats: 1 }, context());

  it("is refused with no check record", async () => {
    await seed();
    await expect(plan()).rejects.toThrow(/no check record/);
  });

  it("is refused when its task file changed after the check", async () => {
    await seed();
    await check();
    await writeFile(join(benchmarksDir, "tasks", "add-task.yaml"), `${taskFile(fx.harnessCommit)}tags: [changed]\n`);
    await expect(plan()).rejects.toThrow(/changed since its check/);
  });

  it("is refused when the plan was made before the check went stale", async () => {
    await seed();
    await check();
    const { plan: planned } = (await plan()) as PlanResult;
    await writeFile(join(benchmarksDir, "tasks", "add-task.yaml"), `${taskFile(fx.harnessCommit)}tags: [changed]\n`);
    await expect(benchmarkRun({ planId: planned.planId }, context())).rejects.toThrow(/changed since its check/);
  });

  it("is refused when its check measured nothing", async () => {
    await seed();
    await writeFile(join(benchmarksDir, "tasks", "add-task.yaml"), taskFile(fx.harnessCommit).replace("node test/math.test.js", "exit 0"));
    await check();
    await expect(plan()).rejects.toThrow(/refused by its check/);
  });
});
