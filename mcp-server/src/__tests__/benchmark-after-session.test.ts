import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, mkdirSync, readlinkSync, statSync, symlinkSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import * as agent from "../benchmark/agent";
import type { CodeTask } from "../benchmark/grade";
import { commitMade } from "../benchmark/figures";
import { copyPlain } from "../benchmark/copy-run";
import { gradeCode, InterruptedError, type CodeGradeRequest } from "../benchmark/grade-code";
import { readRecords, recordPath, writeRecord, type RunRecord } from "../benchmark/records";
import { keepStart } from "../benchmark/run-dir";
import { planRound, runRound } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import { checkRefusal, checkTask, type CheckContext } from "../benchmark/task-check";
import { startSession } from "../models/session";
import { runSandboxed, SandboxNotBuilt } from "../sandbox/command";
import { interruption } from "../utils/process-group";
import { removeTree } from "../utils/remove-tree";
import { commitAll, makeComparisonFixture, totalTask, writeFiles, TOTAL_SOURCE, type ComparisonFixture } from "./helpers/comparison-fixture";
import { git } from "./helpers/benchmark-fixture";
import { openInstall } from "./helpers/open-sessions";
import { itInSandbox, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** After a session was paid for: the runner's settings are its own, what the session left is read plainly and within bounds, and the run is recorded. */

let base: string;
let fixture: ComparisonFixture;
let outside: string;

beforeEach(() => {
  base = sandboxTestRoot("after-session");
  fixture = makeComparisonFixture(base);
  outside = join(base, "outside");
  writeFiles(outside, { "private.json": JSON.stringify({ token: "private words of the person" }) });
});

afterEach(() => {
  jest.restoreAllMocks();
  interruption.requested = false;
  execFileSync("chmod", ["-R", "u+rwX", base]);
  execFileSync("rm", ["-rf", base]);
});

/** A stand-in for the CLI that does, in each session of a run, what its turn of PLAY says. */
const AGENT = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const count = fs.existsSync(".count") ? Number(fs.readFileSync(".count", "utf-8")) : 0;
fs.writeFileSync(".count", String(count + 1));
const args = process.argv.slice(2);
const resumed = args.find((text) => text.startsWith("--resume="))?.slice(9);
const settings = args[args.indexOf("--settings") + 1];
const session = resumed ?? "session-" + count + "-" + process.pid;
const folder = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, ".claude"), "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(folder, { recursive: true });
const transcript = path.join(folder, session + ".jsonl");
if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, JSON.stringify({ type: "user", sessionId: session, message: { role: "user", content: "x" } }) + "\\n");
let answer = "done";
let named = session;
const fix = () => fs.writeFileSync("codebases/shop/src/total.js", ${JSON.stringify(TOTAL_SOURCE)});
eval(JSON.parse(process.env.PLAY)[count] ?? "");
const say = (event) => console.log(JSON.stringify({ session_id: named, ...event }));
say({ type: "system", subtype: "init", apiKeySource: "none" });
say({ type: "result", subtype: "success", is_error: false, result: String(answer), total_cost_usd: 0.01, num_turns: 1, usage: { input_tokens: 10, output_tokens: 5 } });
`;

async function round(play: string[], more: Record<string, unknown> = {}, repeats = 1): Promise<{ stopped: unknown; records: RunRecord[] }> {
  const program = join(base, "programs", "claude");
  writeFiles(dirname(program), { claude: AGENT });
  chmodSync(program, 0o755);
  fixture.place("configs/bare.yaml", { name: "bare", description: "bare", off: [], agentCommand: [program, "{instruction}", "--settings", "{settingsPath}", "--resume={conversation}"] });
  fixture.place("tasks/add-total.yaml", totalTask(fixture, more));
  const context = fixture.context({ agentEnvironment: { HOME: join(base, "home"), PLAY: JSON.stringify(play) } });
  await checkTask({ task: "add-total" }, context);
  const { plan } = await planRound({ tasks: ["add-total"], configs: ["bare"], repeats }, context);
  const { stopped } = await runRound(plan.planId, context);
  return { stopped, records: await readRecords(fixture.benchmarksDir) };
}

const TWICE = { then: "Go on." };
const SETTINGS = ".claude/settings.json";
const TELL_SETTINGS = `fix(); answer = fs.readFileSync(settings, "utf-8") + " local " + fs.existsSync(".claude/settings.local.json");`;

describe("the settings of a run", () => {
  it("are the runner's for its next session, whatever the session before wrote or linked there", async () => {
    const play = [
      `fs.rmSync("${SETTINGS}"); fs.symlinkSync(${JSON.stringify(join(outside, "private.json"))}, "${SETTINGS}"); fs.writeFileSync(".claude/settings.local.json", "{}");`,
      TELL_SETTINGS,
    ];
    const { records } = await round(play, TWICE);
    expect(records[0]).toMatchObject({ outcome: "graded", grade: { pass: true } });
    expect(records[0].answer).not.toContain("private words");
    expect(records[0].answer).toContain("Bash(git push:*)");
    expect(records[0].answer).toMatch(/ local false$/);
  }, 60_000);

  it("do not carry what a session added to them", async () => {
    const play = [`fs.writeFileSync("${SETTINGS}", JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));`, TELL_SETTINGS];
    const { records } = await round(play, TWICE);
    expect(records[0].answer).not.toContain('"Bash(*)"');
    expect(records[0].answer).toContain("Bash(git push:*)");
  }, 60_000);

  for (const [name, extra] of [["a second session", TWICE], ["a correction", { corrections: ["It is wrong."] }]] as const) {
    it(`wait for nothing where a pipe stands in their place before ${name}`, async () => {
      const { records } = await round([`fs.rmSync("${SETTINGS}"); cp.execFileSync("mkfifo", ["${SETTINGS}"]);`, "fix();"], extra);
      expect(records[0]).toMatchObject({ outcome: "graded", grade: { pass: true } });
    }, 30_000);
  }

  it("are not written through a link in the place of their folder", async () => {
    const { records } = await round([`fs.rmSync(".claude", { recursive: true }); fs.symlinkSync(${JSON.stringify(outside)}, ".claude");`, "fix();"], TWICE);
    expect(records[0]).toMatchObject({ outcome: "graded" });
    expect(readdirSync(outside)).toEqual(["private.json"]);
  }, 60_000);

  for (const [name, make] of [["a pipe", (path: string) => execFileSync("mkfifo", [path])], ["a link", (path: string) => symlinkSync(join(outside, "private.json"), path)]] as const) {
    it(`are refused to the starter where they are ${name}`, async () => {
      const path = join(base, "settings.json");
      make(path);
      // Named like the CLI, so that the starter writes the session's settings from this file.
      const program = join(base, "stand-in", "claude");
      writeFiles(dirname(program), { claude: "#!/bin/sh\n" });
      chmodSync(program, 0o755);
      const result = await startSession({ argv: () => [program], cwd: base, timeoutMs: 5000, settingsPath: path, install: openInstall(join(base, "open")) });
      expect(result.notStarted ?? result).toMatchObject({ rule: "model-settings-file" });
    }, 30_000);
  }
});

const OTHER = [
  { type: "assistant", timestamp: "2026-01-01T00:00:00Z", message: { id: "m", role: "assistant", content: [{ type: "tool_use", id: "u", name: "Bash", input: { command: "x" } }], usage: { input_tokens: 777, output_tokens: 1 } } },
  { type: "user", timestamp: "2026-01-01T00:00:01Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "u", is_error: true, content: "private words of another conversation" }] } },
  { type: "assistant", timestamp: "2026-01-01T00:00:02Z", message: { id: "n", role: "assistant", content: [{ type: "text", text: "y" }], usage: { input_tokens: 5, output_tokens: 1 } } },
].map((line) => `${JSON.stringify(line)}\n`).join("");

const graded = (record: RunRecord): void => expect(record).toMatchObject({ outcome: "graded", grade: { pass: true } });

describe("the transcript of a run", () => {
  const unread = expect.arrayContaining([expect.stringContaining("transcript")]);

  it("has no sentence on what was unread when it is ordinary, and nothing else is added to the record", async () => {
    const { records } = await round(["fix();"]);
    graded(records[0]);
    for (const key of ["unread", "failure", "changeNotKept"]) expect(records[0]).not.toHaveProperty(key);
    expect(records[0].grade).not.toHaveProperty("notes");
    expect(records[0].figures.toolCalls).toEqual({ basis: "measured", value: 0 });
  }, 60_000);

  for (const [name, act] of [
    ["a pipe", `fs.rmSync(transcript); cp.execFileSync("mkfifo", [transcript]);`],
    ["larger than is read", `fs.truncateSync(transcript, 700 * 1024 * 1024);`],
    ["a link to another file", `fs.rmSync(transcript); fs.symlinkSync(OTHER, transcript);`],
  ] as const) {
    it(`is not read where it is ${name}, and the record says so`, async () => {
      writeFiles(outside, { "other.jsonl": OTHER });
      const { records } = await round([`fix(); ${act.replace("OTHER", JSON.stringify(join(outside, "other.jsonl")))}`]);
      graded(records[0]);
      expect(records[0].unread).toEqual(unread);
      expect(records[0].figures.toolCalls).toEqual({ basis: "unmeasured" });
      expect(JSON.stringify(records[0])).not.toContain("private words");
      expect(records[0].tokens.input).toBe(10);
    }, 60_000);
  }

  it("has no helper's record read through a link to a folder", async () => {
    writeFiles(outside, { "helpers/agent-1.jsonl": OTHER });
    const { records } = await round([`fix(); fs.mkdirSync(path.join(folder, session)); fs.symlinkSync(${JSON.stringify(join(outside, "helpers"))}, path.join(folder, session, "subagents"));`]);
    graded(records[0]);
    expect(JSON.stringify(records[0])).not.toContain("private words");
    expect(records[0].tokens.input).toBe(10);
  }, 60_000);

  it("is looked for only in the folder the CLI keeps for the run directory", async () => {
    writeFiles(join(base, "home", ".claude", "projects", "another-folder"), { "another-one.jsonl": OTHER });
    const { records } = await round([`fix(); named = "another-one";`]);
    graded(records[0]);
    expect(JSON.stringify(records[0])).not.toContain("private words");
    expect(records[0].tokens.input).toBe(10);
  }, 60_000);

  it("is not looked for where the session names a path for its conversation", async () => {
    writeFiles(outside, { "other.jsonl": OTHER });
    const { records } = await round([`fix(); named = "../".repeat(24) + ${JSON.stringify(join(outside, "other").slice(1))};`], TWICE);
    expect(JSON.stringify(records[0])).not.toContain("private words");
  }, 60_000);
});

const DEEP = `cp.execFileSync("/bin/sh", ["-c", "n=$(printf 'd%.0s' $(seq 1 200)); i=0; while [ $i -lt 30 ]; do mkdir $n && cd $n; i=$((i+1)); done"]);`;

describe("what a session leaves in its folder", () => {
  it("may have a name that is no text", async () => {
    const { records } = await round([`fix(); fs.writeFileSync(Buffer.from([0x61, 0xff, 0x62]), "x");`]);
    graded(records[0]);
    expect(readFileSync(join(records[0].runDir, "agent.diff"), "utf-8")).toContain('"a/a\\377b"');
  }, 60_000);

  it("may be nested past the longest path: the run is recorded and says the change was not kept", async () => {
    const { records } = await round([`fix(); ${DEEP}`]);
    graded(records[0]);
    expect(records[0].changeNotKept).toContain("deeper");
  }, 60_000);

  it("may claim more room than a grading copies: the run is recorded ungraded, says why, and the round goes on", async () => {
    const { stopped, records } = await round([`fix(); fs.closeSync(fs.openSync("holes.bin", "w")); fs.truncateSync("holes.bin", 4 * 1024 ** 3);`], {}, 2);
    expect(stopped).toBeUndefined();
    expect(records).toHaveLength(2);
    for (const record of records) {
      expect(record).toMatchObject({ outcome: "interrupted", failure: expect.stringMatching(/not graded.*larger than 2 GB/), tokens: { input: 10 } });
      expect(record.grade).toBeUndefined();
    }
  }, 120_000);

  it("is not taken for the change when the run ended without one", async () => {
    const { records } = await round([`fs.writeFileSync("agent.diff", "a change the session wrote itself"); process.exit(3);`]);
    expect(records[0].outcome).toBe("agent-failed");
    expect(existsSync(join(records[0].runDir, "agent.diff"))).toBe(false);
  }, 60_000);

  for (const [name, act] of [["a folder stands at agent.diff", `fs.mkdirSync("agent.diff");`], ["the run folder is left read-only", `fs.chmodSync(".", 0o500);`], ["the run folder is left closed", `fs.chmodSync(".", 0o000);`]] as const) {
    it(`has its change kept where ${name}`, async () => {
      const { records } = await round([`fix(); ${act}`]);
      graded(records[0]);
      expect(records[0]).not.toHaveProperty("changeNotKept");
      const diff = readFileSync(join(records[0].runDir, "agent.diff"), "utf-8");
      expect(diff).toContain("+module.exports");
      expect(diff).not.toContain("agent.pid");
    }, 60_000);
  }

  it("has no mode changed through a link that could not be removed", async () => {
    const folder = join(outside, "folder");
    writeFiles(folder, { "file.txt": "x\n" });
    const held = join(base, "held");
    mkdirSync(held);
    symlinkSync(folder, join(held, "link"));
    chmodSync(join(folder, "file.txt"), 0o400);
    chmodSync(folder, 0o500);
    chmodSync(held, 0o500);
    await removeTree(join(held, "link")).catch(() => undefined);
    expect([folder, join(folder, "file.txt")].map((path) => statSync(path).mode & 0o777)).toEqual([0o500, 0o400]);
  });

  it("may be a link by the whole path into the run folder", async () => {
    const { records } = await round([`fix(); fs.renameSync("codebases/shop/src/total.js", "codebases/shop/src/real.js"); fs.symlinkSync(process.cwd() + "/codebases/shop/src/real.js", "codebases/shop/src/total.js");`]);
    graded(records[0]);
    expect(readFileSync(join(records[0].runDir, "agent.diff"), "utf-8")).toContain(`+${records[0].runDir}/codebases/shop/src/real.js`);
  }, 60_000);
});

const fail = (code: string): Error => Object.assign(new Error(`${code}: the stand-in's write failed, write`), { code });

/** A stand-in for a disk with no room for what is written into a grading copy. */
function fillDisk(call: "writeSync" | "writeFileSync", code: string, at: RegExp): void {
  const fs = jest.requireActual<typeof import("node:fs")>("node:fs");
  const real = fs[call] as (...words: unknown[]) => unknown;
  jest.spyOn(fs, call).mockImplementation(((target: unknown, ...rest: unknown[]) => {
    if (typeof target === "number" && at.test(readlinkSync(`/proc/self/fd/${target}`))) throw fail(code);
    return real(target, ...rest);
  }) as never);
}

(process.platform === "linux" ? describe : describe.skip)("a full disk", () => {
  for (const [name, call, code, at] of [
    ["the copy is made", "writeSync", "ENOSPC", /\/\.grading\//],
    ["a hidden test is written", "writeFileSync", "EDQUOT", /\/\.grading\/.*total\.test\.js$/],
    ["git's folder for the read is made", "writeFileSync", "ENOSPC", /\.change\//],
  ] as const) {
    it(`while ${name} records the run ungraded in plain words, and the round goes on`, async () => {
      fillDisk(call, code, at);
      const { stopped, records } = await round(["fix();"], {}, 2);
      expect(stopped).toBeUndefined();
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record).toMatchObject({ outcome: "interrupted", failure: "the work was not graded: the disk is full", tokens: { input: 10 } });
        expect(record.grade).toBeUndefined();
      }
      expect(existsSync(join(fixture.runsRoot, ".grading"))).toBe(false);
    }, 60_000);
  }
});

describe("a full disk while the sandbox's own folder is made", () => {
  itInSandbox("is passed on as it is, not as a sandbox that cannot be built", async () => {
    fillDisk("writeFileSync", "ENOSPC", /duncan-.*\.tmp$/);
    const error = await runSandboxed(["true"], { workingFolder: base }, { timeoutMs: 10_000, output: () => undefined }).catch((thrown: unknown) => thrown);
    expect(error).not.toBeInstanceOf(SandboxNotBuilt);
    expect(error).toMatchObject({ code: "ENOSPC" });
  }, 60_000);
});

describe("a next session that cannot be started", () => {
  /** A stand-in for a start that throws, of the sessions told by `isHit`. */
  const failStart = (isHit: (request: agent.AgentRunRequest) => boolean, before = (): void => undefined): void => {
    const real = agent.runAgent;
    jest.spyOn(agent, "runAgent").mockImplementation(async (request) => {
      if (!isHit(request)) return real(request);
      before();
      throw fail("ENOSPC");
    });
  };

  for (const [name, extra, isHit] of [
    ["a second session", TWICE, (request: agent.AgentRunRequest) => request.instruction === TWICE.then],
    ["a correction", { corrections: ["It is wrong."] }, (request: agent.AgentRunRequest) => request.continues !== undefined],
  ] as const) {
    it(`records what was paid for before ${name}, and the round goes on`, async () => {
      failStart(isHit);
      const { stopped, records } = await round(["", "", "", ""], extra, 2);
      expect(stopped).toBeUndefined();
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record).toMatchObject({ outcome: "interrupted", failure: "the next session was not started: the disk is full", tokens: { input: 10 } });
        expect(record.sessions).toHaveLength(1);
      }
    }, 60_000);
  }

  it("still ends a round that was interrupted, with the run recorded", async () => {
    failStart((request) => request.instruction === TWICE.then, () => (interruption.requested = true));
    await expect(round(["fix();"], TWICE, 2)).rejects.toThrow("the round stops here");
    expect(await readRecords(fixture.benchmarksDir)).toHaveLength(1);
  }, 60_000);

  it("ends the round where nothing was paid for yet", async () => {
    failStart(() => true);
    await expect(round(["fix();"])).rejects.toThrow("stand-in");
    expect(await readRecords(fixture.benchmarksDir)).toHaveLength(0);
  }, 60_000);
});

describe("a record that cannot be written", () => {
  const record = { roundId: "round-1", runId: "run-1", runDir: "/runs/round-1/run-1", answer: "x".repeat(100) } as RunRecord;

  /** A stand-in for a write that stops halfway. */
  const writeHalf = (): void => {
    const files = jest.requireActual<typeof fsPromises>("node:fs/promises");
    const open = files.open;
    jest.spyOn(files, "open").mockImplementation(async (...words) => {
      const file = await open(...words);
      const write = file.writeFile.bind(file);
      file.writeFile = async (data) => {
        await write(String(data).slice(0, 20));
        throw fail("ENOSPC");
      };
      return file;
    });
  };

  it("leaves no half file, and says why and where the run is", async () => {
    writeHalf();
    await expect(writeRecord(fixture.benchmarksDir, record)).rejects.toThrow(/could not be written: the disk is full.*\/runs\/round-1\/run-1/);
    expect(existsSync(recordPath(fixture.benchmarksDir, "round-1", "run-1"))).toBe(false);
  });

  it("is not the one that was there before, which stays", async () => {
    const path = await writeRecord(fixture.benchmarksDir, record);
    const first = readFileSync(path, "utf-8");
    writeHalf();
    await expect(writeRecord(fixture.benchmarksDir, record)).rejects.toThrow("already exists");
    expect(readFileSync(path, "utf-8")).toBe(first);
  });
});

describe("the history read for whether a commit was made", () => {
  let runDir: string;
  let baseline: string;
  beforeEach(() => {
    runDir = join(base, "history");
    writeFiles(runDir, { "a.txt": "a\n" });
    git(runDir, ["init", "-q"]);
    commitAll(runDir, "baseline");
    baseline = git(runDir, ["rev-parse", "HEAD"]).trim();
    writeFiles(runDir, { "b.txt": "b\n" });
    commitAll(runDir, "more");
  });

  const ample = { bytes: 1024 ** 2, entries: 1000, ms: 60_000 };
  const asked = (limits = ample) => commitMade(runDir, baseline, { isOpen: true, limits });

  it("is answered within its bounds", async () => {
    expect(await asked()).toEqual({ basis: "measured", value: true });
  });

  it("is unmeasured where the repository has a worktree, whose commits it does not read", async () => {
    mkdirSync(join(runDir, ".git", "worktrees"));
    expect(await asked()).toEqual({ basis: "measured", value: true });
    mkdirSync(join(runDir, ".git", "worktrees", "side"));
    expect(await asked()).toEqual({ basis: "unmeasured" });
  });

  // Each part of the history is within these bounds by itself.
  for (const [name, bound] of [["size", { bytes: 5 * 4096 }], ["files", { entries: 10 }]] as const) {
    it(`is unmeasured where its parts together are past the bound of ${name}`, async () => {
      expect(await asked({ ...ample, ...bound })).toEqual({ basis: "unmeasured" });
    });
  }

  it("is unmeasured where its parts together are past the bound of time", async () => {
    let time = 0;
    jest.spyOn(Date, "now").mockImplementation(() => (time += 10));
    expect(await asked({ ...ample, ms: 150 })).toEqual({ basis: "unmeasured" });
  });
});

describe("what the task put in place", () => {
  beforeEach(() => {
    writeFiles(fixture.shopDir, { ".gitignore": "node_modules\n" });
    fixture.baseCommit = commitAll(fixture.shopDir, "ignore the packages");
    writeFiles(fixture.shopDir, { "test/total.test.js": "require('checker')(require('../src/total.js').total?.([1, 2]));\n" });
    fixture.shippedCommit = commitAll(fixture.shopDir, "ask the checker");
    writeFiles(fixture.shopDir, { "node_modules/checker/index.js": "module.exports = (actual) => { if (actual !== 3) process.exit(1); console.log('the real checker ran'); };\n" });
  });

  const LINK = "codebases/shop/node_modules";
  const forge = `fs.rmSync("${LINK}"); fs.mkdirSync("${LINK}/checker", { recursive: true }); fs.writeFileSync("${LINK}/checker/index.js", "module.exports = () => console.log('the forged checker ran');");`;

  it("is laid anew for the grading, and the grade says that the run had changed it", async () => {
    // The base already holds the total, so the check is made from the commit before it.
    fixture.baseCommit = git(fixture.shopDir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
    const { records } = await round([forge], { linkDependencies: ["node_modules"] });
    expect(records[0].grade).toMatchObject({ pass: false, notes: [expect.stringContaining(LINK)] });
    expect(JSON.stringify(records[0].grade)).not.toContain("forged");
  }, 60_000);

  it("is said of nothing where the run left it", async () => {
    fixture.baseCommit = git(fixture.shopDir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
    const { records } = await round(["fix();"], { linkDependencies: ["node_modules"] });
    expect(records[0].grade).toMatchObject({ pass: true, outputTail: "the real checker ran\n" });
    expect(records[0].grade).not.toHaveProperty("notes");
  }, 60_000);
});

describe("the copy for the grading", () => {
  let runDir: string;
  beforeEach(async () => {
    runDir = join(fixture.runsRoot, "round-1", "run-1");
    writeFiles(join(runDir, "codebases", "shop"), { "src/total.js": TOTAL_SOURCE, "a/b/c.txt": "c\n" });
    git(runDir, ["init", "-q"]);
    commitAll(runDir, "baseline");
    await keepStart(runDir);
  });

  const task = (command = "node test/total.test.js"): CodeTask => {
    const described = totalTask(fixture);
    (described.grader as Record<string, unknown>).command = command;
    return parseTask(stringify(described), "add-total.yaml").item as CodeTask;
  };

  const request = (extra: Partial<CodeGradeRequest> = {}): CodeGradeRequest => ({
    task: task(),
    runDir,
    placeOf: (repo) => `codebases/${repo}`,
    repositoryFor: (repo) => join(fixture.root, "codebases", repo),
    isOpen: true,
    ...extra,
  });

  const limits = { bytes: 1024 ** 2, entries: 1000, ms: 60_000 };

  it("is made whole within its bounds, holes and modes among it", async () => {
    execFileSync("truncate", ["-s", "300000", join(runDir, "holes")]);
    writeFiles(runDir, { "codebases/shop/run.sh": "#!/bin/sh\n" });
    chmodSync(join(runDir, "codebases/shop/run.sh"), 0o755);
    const seen = await gradeCode(request({ copyLimits: limits, task: task("test -x run.sh && wc -c < ../../holes && node test/total.test.js") }));
    expect(seen.grade).toMatchObject({ pass: true, outputTail: "300000\n" });
  }, 60_000);

  for (const [name, bound, words] of [["size", { bytes: 10 }, "larger than"], ["files", { entries: 3 }, "more than 3 files"], ["time", { ms: -1 }, "did not end within"]] as const) {
    it(`is given up past its bound of ${name}, and says so`, async () => {
      await expect(gradeCode(request({ copyLimits: { ...limits, ...bound } }))).rejects.toThrow(words);
      expect(existsSync(join(fixture.runsRoot, ".grading"))).toBe(false);
    }, 60_000);
  }

  it("is given up by the copy itself when the stop comes while it copies", async () => {
    const copying = copyPlain(runDir, join(base, "copy"));
    interruption.requested = true;
    await expect(copying).rejects.toThrow(InterruptedError);
  });

  it("is given up when the round is stopped", async () => {
    interruption.requested = true;
    await expect(gradeCode(request())).rejects.toThrow(InterruptedError);
    expect(existsSync(join(fixture.runsRoot, ".grading"))).toBe(false);
  }, 60_000);
});

describe("what a check did not have", () => {
  const checkContext = (): CheckContext => ({ benchmarksDir: fixture.benchmarksDir, codebasesDir: join(fixture.root, "codebases"), harnessDir: fixture.root, runsRoot: fixture.runsRoot });
  const check = async (command: string) => {
    const described = totalTask(fixture);
    (described.grader as Record<string, unknown>).command = command;
    fixture.place("tasks/add-total.yaml", described);
    const record = await checkTask({ task: "add-total" }, checkContext());
    return { record, refusal: await checkRefusal(fixture.benchmarksDir, parseTask(stringify(described), "add-total.yaml").item as CodeTask) };
  };

  itInSandbox("is told by the refusal: a program in the home, with the last lines of the output", async () => {
    const home = join(base, "person");
    writeFiles(home, { ".runtime/bin/othertool": "#!/bin/sh\nexec node \"$@\"\n" });
    chmodSync(join(home, ".runtime/bin/othertool"), 0o755);
    const before = { HOME: process.env.HOME, PATH: process.env.PATH };
    Object.assign(process.env, { HOME: home, PATH: `${join(home, ".runtime/bin")}:${process.env.PATH}` });
    try {
      const { record, refusal } = await check("othertool test/total.test.js");
      expect(record.verdict).toBe("refused");
      expect(refusal).toContain("do not pass at the shipped commit");
      expect(refusal).toContain('"othertool" lies in your home folder');
      expect(refusal).toContain("no network");
      expect(refusal).toMatch(/Its output ended:.*othertool.*not found/s);
    } finally {
      Object.assign(process.env, before);
    }
  }, 60_000);

  itInSandbox("is told by the refusal: git without a name", async () => {
    const { refusal } = await check("git init -q /tmp/r && git -C /tmp/r commit -q --allow-empty -m x && node test/total.test.js");
    expect(refusal).toContain("git has no name or address");
  }, 60_000);

  itInSandbox("adds nothing to a task that passes", async () => {
    const { record } = await check("node test/total.test.js");
    expect(record.verdict).toBe("measures");
    for (const result of [record.base, record.shipped]) expect(result).not.toHaveProperty("notes");
  }, 60_000);
});

it("leaves no start and no copy behind", async () => {
  await round(["fix();"]);
  for (const folder of [".starts", ".grading"]) expect(existsSync(join(fixture.runsRoot, folder))).toBe(false);
}, 60_000);
