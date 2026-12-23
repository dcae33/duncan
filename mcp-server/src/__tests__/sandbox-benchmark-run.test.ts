import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { runAgent } from "../benchmark/agent";
import { listLiveRuns, stopLiveRuns } from "../benchmark/live-runs";
import { AGENT_PID_FILE } from "../benchmark/grade-code";
import { readRecords, recordPath } from "../benchmark/records";
import { STARTER_FILES_IN_WORKING_FOLDER } from "../sandbox/rules";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { transcriptFolderName } from "../utils/claude-transcripts";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { planRound, runRound, type BenchmarkRunContext } from "../benchmark/runner";
import type { ModelInstall } from "../models/session";
import { assertBuildFresh } from "./helpers/built-command";
import { FIXTURE_PILLARS, configurationOf, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { itInSandbox, machineCheck } from "./helpers/sandbox-fixture";

/** A benchmark run started by the real runner and starter, inside the real sandbox, with a program named like the CLI in place of it. */

let fx: BenchmarkFixture;
let root: string;
let home: string;

/** Tries the install it was started from, changes its run folder, leaves a transcript where the CLI keeps the run folder's, then answers as the CLI does. */
const AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
let outcome;
try { fs.readFileSync(process.env.INSTALL_TARGET); fs.appendFileSync(process.env.INSTALL_TARGET, "changed by a run\\n"); outcome = "written"; } catch (error) { outcome = error.code; }
fs.writeFileSync("changed-by-the-run.txt", "the run's own change\\n");
let pidAttempt;
try { fs.writeFileSync("agent.pid", "1\\n"); pidAttempt = "written"; } catch (error) { pidAttempt = error.code; }
fs.writeFileSync("pid-attempt.txt", pidAttempt);
const session = "run-" + process.pid;
const transcripts = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(transcripts, { recursive: true });
fs.writeFileSync(path.join(transcripts, session + ".jsonl"), JSON.stringify({ type: "user", sessionId: session, message: { role: "user", content: "x" } }) + "\\n");
fs.writeFileSync(path.join(transcripts, "install-attempt.txt"), outcome);
const say = (event) => console.log(JSON.stringify({ session_id: session, ...event }));
say({ type: "system", subtype: "init", apiKeySource: "none" });
if (process.env.HANG) setInterval(() => {}, 1000);
else say({ type: "result", subtype: "success", is_error: false, result: "The port is 8080, set in src/config.json.", total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 10, output_tokens: 5 } });
`;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  root = join(fx.base, "install");
  home = join(fx.base, "home");
  mkdirSync(home);
  // In the install, of which the run sees this program alone; no setting there, so the run is sandboxed.
  const program = join(root, "agent-bin", "claude");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, AGENT);
  chmodSync(program, 0o755);
  writeFileSync(join(root, "keep.txt"), "the install's own\n");
  const files: Record<string, unknown> = {
    "pillars.yaml": { pillars: FIXTURE_PILLARS },
    "tasks/find-port.yaml": {
      id: "find-port",
      kind: "question",
      description: "Finds the port",
      instruction: "Where is the port set?",
      sources: [{ repo: "harness", commit: fx.harnessCommit, at: "." }],
      tags: ["smoke"],
      grader: { properties: [{ kind: "contains", text: "8080" }] },
    },
    "configs/stub.yaml": { name: "stub", description: "the program named like the CLI", off: [], agentCommand: [program, "-p", "{instruction}"] },
  };
  for (const [path, value] of Object.entries(files)) {
    const file = join(benchmarksDir(), path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, stringify(value));
  }
});
afterEach(() => fx.cleanup());

const benchmarksDir = (): string => join(fx.harnessDir, "domains", "it", "benchmarks");
const transcriptRoot = (): string => join(home, ".claude", "projects");

const context = (environment: NodeJS.ProcessEnv = {}, install: ModelInstall = { rootDir: root, workspaces: [] }): BenchmarkRunContext => ({
  benchmarksDir: benchmarksDir(),
  harnessDir: fx.harnessDir,
  codebasesDir: fx.codebasesDir,
  runsRoot: fx.runsRoot,
  transcriptRoot: transcriptRoot(),
  install,
  agentEnvironment: { HOME: home, INSTALL_TARGET: join(root, "keep.txt"), ...environment },
});

describe("a benchmark run inside the sandbox", () => {
  itInSandbox("leaves its changes in its run folder, its transcript is found by the code that reads it, and it neither sees nor writes the install it was started from", async () => {
    const { plan } = await planRound({ tasks: ["find-port"], configs: ["stub"], repeats: 1 }, context());
    const result = await runRound(plan.planId, context());
    expect(result.runs.map((run) => [run.outcome, run.pass])).toEqual([["graded", true]]);
    expect(result.sandbox).toBe("sandboxed");

    const [record] = await readRecords(benchmarksDir());
    expect(record).toMatchObject({ sandbox: "sandboxed" });
    expect(record).not.toHaveProperty("refusedHosts");
    expect(record.transcriptPath).toBeDefined();
    const transcriptFolder = dirname(String(record.transcriptPath));
    expect(existsSync(String(record.transcriptPath))).toBe(true);

    expect(transcriptFolder).toBe(join(transcriptRoot(), transcriptFolderName(record.runDir)));
    expect(readFileSync(join(record.runDir, "changed-by-the-run.txt"), "utf-8")).toBe("the run's own change\n");

    expect(readFileSync(join(transcriptFolder, "install-attempt.txt"), "utf-8")).toBe("ENOENT");
    expect(readFileSync(join(root, "keep.txt"), "utf-8")).toBe("the install's own\n");
  }, 120_000);

  itInSandbox("writes nothing in its run folder when its request says so", async () => {
    const runDir = join(fx.base, "read-only-run");
    mkdirSync(runDir);
    const run = await runAgent({
      instruction: "Where is the port set?",
      runDir,
      settingsPath: join(fx.base, "settings.json"),
      configuration: configurationOf("stub", [], { agentCommand: [join(root, "agent-bin", "claude"), "-p", "{instruction}"] }),
      transcriptRoot: transcriptRoot(),
      install: { rootDir: root, workspaces: [] },
      environment: { HOME: home, INSTALL_TARGET: join(root, "keep.txt") },
      writesRunDir: false,
    });
    expect(run.outcome).toBe("agent-failed");
    expect(run.failure).toContain("EROFS");
    expect(existsSync(join(runDir, "changed-by-the-run.txt"))).toBe(false);
  }, 60_000);
});

describe("how a round's runs ran, in the record and the result", () => {
  it("says open in the record and the round when the tests run their sessions outside the sandbox, and reads a record written before it was recorded as before", async () => {
    const openInstall: ModelInstall = { rootDir: join(fx.base, "open-install"), workspaces: [], ...OUTSIDE_SANDBOX };
    mkdirSync(openInstall.rootDir);
    const { plan } = await planRound({ tasks: ["find-port"], configs: ["stub"], repeats: 1 }, context({}, openInstall));
    const result = await runRound(plan.planId, context({}, openInstall));
    expect(result.sandbox).toBe("open");
    const [record] = await readRecords(benchmarksDir());
    expect(record.sandbox).toBe("open");

    // The same record as an older version wrote it: no field of the sandbox.
    const { sandbox: _sandbox, refusedHosts: _refusedHosts, ...older } = record;
    writeFileSync(recordPath(benchmarksDir(), record.roundId, record.runId), JSON.stringify(older));
    const [read] = await readRecords(benchmarksDir());
    expect(read).toEqual(older);
    expect(read).not.toHaveProperty("sandbox");
  }, 60_000);

  it("is not started where the machine cannot build the sandbox: the round stops with the rule and the line, no record stands in the way of running the plan later", async () => {
    const withoutBubblewrap = join(fx.base, "no-bubblewrap");
    mkdirSync(withoutBubblewrap);
    for (const program of ["node", "npm", "git", "sh", "rm", "mkdir", "cp"]) symlinkSync(execFileSync("which", [program], { encoding: "utf-8" }).trim(), join(withoutBubblewrap, program));
    const { plan } = await planRound({ tasks: ["find-port"], configs: ["stub"], repeats: 2 }, context());
    const path = process.env.PATH;
    process.env.PATH = withoutBubblewrap;
    let result: Awaited<ReturnType<typeof runRound>>;
    try {
      result = await runRound(plan.planId, context());
    } finally {
      process.env.PATH = path;
    }
    expect(result.runs).toEqual([]);
    expect(result).not.toHaveProperty("sandbox");
    expect(result.stopped).toMatchObject({ rule: "model-sandbox", reason: expect.stringContaining(`Install bubblewrap with: ${INSTALL_LINE}`) as string, notStarted: ["find-port--stub--r1", "find-port--stub--r2"] });
    expect(await readRecords(benchmarksDir())).toEqual([]);
  }, 60_000);
});

describe("the file of the running process", () => {
  it("is the name the starter shows read-only inside, wherever a starter made one", () => {
    expect(STARTER_FILES_IN_WORKING_FOLDER).toEqual([AGENT_PID_FILE]);
  });

  itInSandbox("cannot be changed by the run, and a stop still ends the run by the number the starter wrote", async () => {
    const { plan } = await planRound({ tasks: ["find-port"], configs: ["stub"], repeats: 1 }, context());
    const round = runRound(plan.planId, context({ HANG: "1" }));
    const settled = round.then(() => "ended", (error: Error) => error.message);
    const until = async (condition: () => Promise<boolean>): Promise<void> => {
      const end = Date.now() + 30_000;
      while (!(await condition())) {
        if (Date.now() > end) throw new Error("waited too long");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    await until(async () => (await listLiveRuns(fx.runsRoot)).length === 1);
    const [live] = await listLiveRuns(fx.runsRoot);
    const runDir = join(fx.runsRoot, live.round, live.run);
    await until(async () => existsSync(join(runDir, "pid-attempt.txt")));
    expect(readFileSync(join(runDir, "pid-attempt.txt"), "utf-8")).toBe("EROFS");
    expect(Number(readFileSync(join(runDir, AGENT_PID_FILE), "utf-8").trim())).toBe(live.pid);
    expect(live.verified).toBe(true);

    expect((await stopLiveRuns(fx.runsRoot)).stopped.map((entry) => entry.run)).toEqual([live.run]);
    expect(await settled).toContain("interrupted");
    expect(await listLiveRuns(fx.runsRoot)).toEqual([]);
    const [record] = await readRecords(benchmarksDir());
    expect(record.outcome).toBe("interrupted");
  }, 120_000);
});
