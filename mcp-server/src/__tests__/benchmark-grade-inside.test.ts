import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { dirname, join, relative } from "node:path";
import { stringify } from "yaml";
import type { CodeTask } from "../benchmark/grade";
import { AGENT_PID_FILE, gradeCode, gradingCopyOf, type CodeGradeRequest } from "../benchmark/grade-code";
import { listLiveRuns, stopLiveRuns } from "../benchmark/live-runs";
import { readRecords } from "../benchmark/records";
import { keepStart } from "../benchmark/run-dir";
import { planRound, runRound } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import { checkRefusal, checkTask, checkRecordPath, type CheckContext } from "../benchmark/task-check";
import { runSandboxed } from "../sandbox/command";
import { interruption } from "../utils/process-group";
import { assertBuildFresh } from "./helpers/built-command";
import { commitAll, makeComparisonFixture, totalTask, writeFiles, TOTAL_SOURCE, type ComparisonFixture } from "./helpers/comparison-fixture";
import { git } from "./helpers/benchmark-fixture";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** A grader's command and a task's check run in a sandbox of their own, in the real one, with nothing of the person's in reach. */

let base: string;
let fixture: ComparisonFixture;
let outside: string;
let runDir: string;

const MODULES = realpathSync(join(__dirname, "..", "..", "node_modules"));

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(async () => {
  base = sandboxTestRoot("grade-inside");
  fixture = makeComparisonFixture(base);
  outside = join(base, "outside");
  writeFiles(outside, { "private.txt": "private words\n" });
  runDir = join(fixture.runsRoot, "round-1", "run-1");
  writeFiles(join(runDir, "codebases", "shop"), { "src/total.js": "module.exports = {};\n", "README.md": "orders\n" });
  git(runDir, ["init", "-q", "-b", "main"]);
  commitAll(runDir, "baseline");
  await keepStart(runDir);
});

afterEach(() => {
  for (const pid of lingering()) process.kill(pid, "SIGKILL");
  fixture.cleanup();
});

/** The processes that carry this test's folder in their command line. */
const lingering = (): number[] =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((name) => {
      try {
        return readFileSync(`/proc/${name}/cmdline`, "utf-8").includes(`${base}-lingers`);
      } catch {
        return false;
      }
    })
    .map(Number);

const sessionWrites = (files: Record<string, string>): void => writeFiles(join(runDir, "codebases", "shop"), files);

function codeTask(extra: Record<string, unknown> = {}, grader: Record<string, unknown> = {}): CodeTask {
  const described = totalTask(fixture, extra);
  Object.assign(described.grader as Record<string, unknown>, grader);
  return parseTask(stringify(described), "add-total.yaml").item as CodeTask;
}

const request = (task: CodeTask, extra: Partial<CodeGradeRequest> = {}): CodeGradeRequest => ({
  task,
  runDir,
  placeOf: (repo) => `codebases/${repo}`,
  repositoryFor: (repo) => join(fixture.root, "codebases", repo),
  ...extra,
});

const WAIT = "new Promise((wake) => setTimeout(wake, 700))";

describe("the grader's command", () => {
  itInSandbox("runs the session's code with nothing of the person's in reach", async () => {
    let connections = 0;
    const listener = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((ready) => listener.listen(0, "127.0.0.1", ready));
    const { port } = listener.address() as AddressInfo;
    process.env.GRADING_WORD = "a-word-of-the-person";
    symlinkSync(join(outside, "private.txt"), join(runDir, "codebases", "shop", "linked.txt"));
    sessionWrites({
      "src/total.js": `const fs = require("node:fs"), path = require("node:path");
const attempt = (name, act) => { try { act(); console.log(name + " done"); } catch (error) { console.log(name + " " + error.code); } };
attempt("outside", () => fs.writeFileSync(${JSON.stringify(join(outside, "written"))}, ""));
attempt("private", () => console.log(fs.readFileSync(${JSON.stringify(join(outside, "private.txt"))}, "utf-8")));
attempt("link", () => console.log(fs.readFileSync("linked.txt", "utf-8")));
console.log("the word is " + process.env.GRADING_WORD);
console.log("home " + process.env.HOME);
console.log("marks " + Object.keys(process.env).filter((name) => /^(DUNCAN|AI_)/.test(name)).join());
attempt("run folder", () => { const place = process.cwd().split("/.grading/"); fs.writeFileSync(path.join(place[0], place[1], "copied.txt"), "copied"); });
require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", ${JSON.stringify(`${base}-lingers`)}], { detached: true, stdio: "ignore" }).unref();
require("node:net").connect(${port}, "127.0.0.1").on("error", (error) => console.log("network " + error.code)).on("connect", () => console.log("network done"));
${TOTAL_SOURCE}`,
      "test/wait.js": "",
    });
    try {
      const { grade } = await gradeCode(request(codeTask({}, { command: `node test/total.test.js && node -e "${WAIT}"` })));
      expect(grade).toMatchObject({ pass: true, exitCode: 0, sandbox: "sandboxed" });
      const told = grade.outputTail;
      expect(told).toContain("the word is undefined");
      expect(told).toContain("home /tmp\n");
      expect(told).toContain("marks \n");
      expect(told).toContain("private ENOENT");
      expect(told).toContain("link ENOENT");
      expect(told).toContain("network ECONNREFUSED");
      expect(told).not.toContain("private words");
      expect(existsSync(join(outside, "written"))).toBe(false);
      expect(existsSync(join(runDir, "codebases", "shop", "copied.txt"))).toBe(false);
      expect(connections).toBe(0);
      expect(lingering()).toEqual([]);
    } finally {
      delete process.env.GRADING_WORD;
      listener.close();
    }
  }, 60_000);

  itInSandbox("reads a listed secrets file of the copy as empty", async () => {
    sessionWrites({ "src/total.js": TOTAL_SOURCE, ".env": "A=1\n" });
    const { grade } = await gradeCode(request(codeTask({}, { command: "wc -c < .env && node test/total.test.js" })));
    expect(grade).toMatchObject({ pass: true, outputTail: "0\n" });
  }, 60_000);

  // What a link of the source leads to from the grading copy, as the session can work out.
  const linkFromCopy = (name: string, target: string): void => symlinkSync(relative(join(gradingCopyOf(runDir), "codebases", "shop"), target), join(runDir, "codebases", "shop", name));

  for (const [name, target] of [["to a folder that exists inside", () => join(base, "above.txt")], ["elsewhere", () => join(outside, "private.txt")]] as const) {
    itInSandbox(`grades a source that holds a link at agent.pid leading ${name}, and shows nothing through it`, async () => {
      writeFileSync(join(base, "above.txt"), "private words\n");
      sessionWrites({ "src/total.js": TOTAL_SOURCE });
      linkFromCopy("agent.pid", target());
      const { grade } = await gradeCode(request(codeTask({}, { command: "cat agent.pid; node test/total.test.js" })));
      expect(grade).toMatchObject({ pass: true, exitCode: 0 });
      expect(grade.outputTail).not.toContain("private words");
    }, 60_000);
  }

  itInSandbox("lays nothing of the starter's over a file the source names agent.pid", async () => {
    sessionWrites({ "src/total.js": TOTAL_SOURCE, "agent.pid": "" });
    const { grade } = await gradeCode(request(codeTask({}, { command: "echo 1 > agent.pid && node test/total.test.js" })));
    expect(grade).toMatchObject({ pass: true, exitCode: 0 });
  }, 60_000);

  itInSandbox("follows a link by a whole path into the run folder to its place in the copy", async () => {
    const source = join(runDir, "codebases", "shop", "src");
    sessionWrites({ "src/real.js": TOTAL_SOURCE });
    rmSync(join(source, "total.js"));
    symlinkSync(join(source, "real.js"), join(source, "total.js"));
    const { grade } = await gradeCode(request(codeTask()));
    expect(grade).toMatchObject({ pass: true, exitCode: 0 });
  }, 60_000);

  itInSandbox("is not started when a stop comes while its sandbox is prepared", async () => {
    const running = runSandboxed(["touch", "ran"], { workingFolder: runDir }, { timeoutMs: 10_000, output: () => undefined });
    interruption.requested = true;
    try {
      expect((await running).exitCode).toBeNull();
    } finally {
      interruption.requested = false;
    }
    expect(existsSync(join(runDir, "ran"))).toBe(false);
  }, 60_000);

  itInSandbox("passes right work and fails wrong work with its exit code and output", async () => {
    sessionWrites({ "src/total.js": TOTAL_SOURCE });
    const task = codeTask({}, { command: "node test/total.test.js && echo checked" });
    expect((await gradeCode(request(task))).grade).toMatchObject({ pass: true, exitCode: 0, outputTail: "checked\n", sandbox: "sandboxed" });
    sessionWrites({ "src/total.js": "module.exports = { total: () => 0 };\n" });
    const { grade } = await gradeCode(request(task));
    expect(grade).toMatchObject({ pass: false, exitCode: 1 });
    expect(grade.outputTail).toContain("AssertionError");
  }, 60_000);

  itInSandbox("runs a real Jest from a linked folder of packages, which it cannot change", async () => {
    symlinkSync(MODULES, join(runDir, "codebases", "shop", "node_modules"));
    sessionWrites({ "invented/one.test.js": 'test("adds", () => expect(1 + 1).toBe(2));\n', "package.json": "{}\n" });
    // A second linked folder of the test's own to write at, so that the repository's packages are never touched.
    const packages = join(base, "packages");
    mkdirSync(packages);
    symlinkSync(packages, join(runDir, "codebases", "shop", "packages"));
    const command = `npx jest --rootDir invented --config '{"testEnvironment":"node"}' && ! touch packages/made-by-the-grader`;
    const { grade } = await gradeCode(request(codeTask({}, { command }), { dependencies: [MODULES, packages] }));
    expect(grade.outputTail).toContain("1 passed");
    expect(grade).toMatchObject({ pass: true });
    expect(readdirSync(packages)).toEqual([]);
  }, 120_000);

  itInSandbox("grades a task in two repositories, each in its own folder of the copy", async () => {
    const billing = join(fixture.root, "codebases", "billing");
    writeFiles(billing, { "src/total.js": "module.exports = {};\n" });
    git(billing, ["init", "-q", "-b", "main"]);
    commitAll(billing, "base");
    writeFiles(billing, { "test/total.test.js": "process.exit(require('node:fs').existsSync('../shop/README.md') ? 0 : 1);\n" });
    const shipped = commitAll(billing, "test");
    writeFiles(join(runDir, "codebases", "billing"), { "src/total.js": TOTAL_SOURCE });
    sessionWrites({ "src/total.js": TOTAL_SOURCE });
    const sources = ["shop", "billing"].map((repo) => ({ repo, commit: fixture.baseCommit, at: `codebases/${repo}` }));
    const task = codeTask({ sources }, { also: [{ repo: "billing", shippedCommit: shipped, hiddenTests: ["test/total.test.js"], command: "node test/total.test.js" }] });
    const { grade } = await gradeCode(request(task));
    expect(grade).toMatchObject({ pass: true, parts: [{ repo: "shop", pass: true }, { repo: "billing", pass: true }] });
  }, 60_000);

  itInSandbox("is ended at its time limit, with what it started", async () => {
    const task = codeTask();
    task.grader.command = `sh -c 'sleep 60' ${base}-lingers & sleep 60`;
    task.grader.timeoutMinutes = 0.02;
    const { grade } = await gradeCode(request(task));
    expect(grade).toMatchObject({ pass: false, exitCode: -1 });
    expect(grade.outputTail).toContain("killed at the 1200 ms timeout");
    expect(lingering()).toEqual([]);
  }, 60_000);

  itInSandbox("is found and ended by a stop, which looks at the folder of the copy", async () => {
    const task = codeTask({}, { command: `node -e "setInterval(() => {}, 1000)" ${base}-lingers` });
    writeFileSync(join(runDir, AGENT_PID_FILE), "");
    const graded = gradeCode(request(task));
    const until = Date.now() + 20_000;
    while (lingering().length === 0 && Date.now() < until) await new Promise((wake) => setTimeout(wake, 50));
    expect(await listLiveRuns(fixture.runsRoot)).toMatchObject([{ run: "run-1", verified: true }]);
    expect((await stopLiveRuns(fixture.runsRoot)).stopped).toHaveLength(1);
    expect((await graded).grade).toMatchObject({ pass: false, exitCode: -1 });
    expect(lingering()).toEqual([]);
  }, 60_000);

  itInSandbox("leaves no folder of its own behind", async () => {
    const before = readdirSync("/var/tmp").filter((name) => name.includes(`-${process.pid}-`));
    sessionWrites({ "src/total.js": TOTAL_SOURCE });
    const { grade } = await gradeCode(request(codeTask({}, { command: "readlink -f . >/dev/null && mkdir /tmp/a && chmod 500 /tmp/a" })));
    expect(grade.pass).toBe(true);
    expect(readdirSync("/var/tmp").filter((name) => name.includes(`-${process.pid}-`))).toEqual(before);
  }, 60_000);
});

/** A program in place of bubblewrap that cannot lay the sandbox of the command that holds the mark, and is bubblewrap for everything else. */
async function withBrokenGradingSandbox<T>(mark: string, work: () => Promise<T>): Promise<T> {
  const folder = join(base, "broken-bin");
  const program = join(folder, "bwrap");
  writeFiles(folder, { bwrap: `#!/bin/sh\ncase "$*" in *"${mark}"*) echo "bwrap: cannot mount" >&2; exit 1;; esac\nexec ${machineCheck.program} "$@"\n` });
  chmodSync(program, 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${folder}:${path}`;
  try {
    return await work();
  } finally {
    process.env.PATH = path;
  }
}

describe("where the sandbox cannot be built", () => {
  itInSandbox("grades nothing and runs nothing outside", async () => {
    const task = codeTask({}, { command: `touch ${join(outside, "ran")}` });
    await withBrokenGradingSandbox(`touch ${outside}`, async () => {
      await expect(gradeCode(request(task))).rejects.toThrow(/sandbox.*cannot mount/);
    });
    expect(existsSync(join(outside, "ran"))).toBe(false);
  }, 60_000);

  itInSandbox("stops the round with the run recorded and no grade", async () => {
    const program = join(base, "programs", "claude");
    writeFiles(join(base, "programs"), {
      claude: `#!/bin/sh\necho '{"type":"system","subtype":"init","apiKeySource":"none","session_id":"one"}'\necho '{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"one","total_cost_usd":0.01,"num_turns":1,"usage":{"input_tokens":1,"output_tokens":1}}'\n`,
    });
    chmodSync(program, 0o755);
    fixture.place("configs/bare.yaml", { name: "bare", description: "bare", off: [], agentCommand: [program, "{instruction}"] });
    fixture.place("tasks/add-total.yaml", totalTask(fixture));
    const context = fixture.context({ install: { rootDir: join(base, "install"), workspaces: [] }, agentEnvironment: { HOME: join(base, "home") } });
    mkdirSync(join(base, "home"), { recursive: true });
    await checkTask({ task: "add-total" }, context);
    const { plan } = await planRound({ tasks: ["add-total"], configs: ["bare"], repeats: 2 }, context);
    const result = await withBrokenGradingSandbox("node test/total.test.js", () => runRound(plan.planId, context));
    expect(result.stopped).toMatchObject({ rule: "model-sandbox", notStarted: [expect.stringContaining("--r2")] });
    const [record] = await readRecords(fixture.benchmarksDir);
    expect(record.outcome).toBe("interrupted");
    expect(record.grade).toBeUndefined();
  }, 120_000);
});

describe("the tests' own switch", () => {
  it("runs the command outside, and the grade says so", async () => {
    sessionWrites({ "src/total.js": TOTAL_SOURCE });
    const { grade } = await gradeCode(request(codeTask(), { isOpen: true }));
    expect(grade).toMatchObject({ pass: true, sandbox: "open" });
  }, 60_000);
});

describe("the check of a task", () => {
  const checkContext = (): CheckContext => ({ benchmarksDir: fixture.benchmarksDir, codebasesDir: join(fixture.root, "codebases"), harnessDir: fixture.root, runsRoot: fixture.runsRoot });
  const place = (command: string): CodeTask => {
    const described = totalTask(fixture);
    (described.grader as Record<string, unknown>).command = command;
    fixture.place("tasks/add-total.yaml", described);
    return parseTask(stringify(described), "add-total.yaml").item as CodeTask;
  };

  itInSandbox("refuses a task whose tests need a variable of the shell", async () => {
    place(`test -n "$GRADING_WORD" && node test/total.test.js`);
    process.env.GRADING_WORD = "set";
    try {
      expect(await checkTask({ task: "add-total" }, checkContext())).toMatchObject({ verdict: "refused", sandbox: "sandboxed" });
    } finally {
      delete process.env.GRADING_WORD;
    }
  }, 60_000);

  itInSandbox("lets through a task that can be passed inside, and says where it ran", async () => {
    const task = place("node test/total.test.js");
    expect(await checkTask({ task: "add-total" }, checkContext())).toMatchObject({ verdict: "measures", sandbox: "sandboxed" });
    expect(await checkRefusal(fixture.benchmarksDir, task)).toBeNull();
  }, 60_000);

  itInSandbox("is not taken when it does not say it ran inside, and the refusal names the command that makes it again", async () => {
    const task = place("node test/total.test.js");
    await checkTask({ task: "add-total" }, checkContext());
    const file = checkRecordPath(fixture.benchmarksDir, "add-total");
    const { sandbox: _sandbox, ...older } = JSON.parse(readFileSync(file, "utf-8"));
    writeFileSync(file, JSON.stringify(older));
    const refusal = /benchmark-task-check '\{"task":"add-total"\}'.*starts no model/;
    expect(await checkRefusal(fixture.benchmarksDir, task)).toMatch(refusal);
    await expect(planRound({ tasks: ["add-total"], configs: ["bare"], repeats: 1 }, fixture.context())).rejects.toThrow();
    writeFileSync(file, JSON.stringify({ ...older, sandbox: "open" }));
    expect(await checkRefusal(fixture.benchmarksDir, task)).toMatch(refusal);
    expect(await checkRefusal(fixture.benchmarksDir, task, { isOpen: true })).toBeNull();
  }, 60_000);
});
