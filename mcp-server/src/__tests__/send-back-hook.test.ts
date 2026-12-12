import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CloseChecked, checkChange } from "../tasks/close-checks";
import { type SendBackDeps, STARTED_SESSION_VARIABLE, decideSendBack } from "../tests-for/send-back";
import type { JobRunner, RunnerResult } from "../tests-for/run";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";
import { type SmallProject, makeInstall, put, removeRoots } from "./tests-for-fixture";

const { root, makeProject } = makeInstall("send-back");

afterAll(removeRoots);

const ok: RunnerResult = { exitCode: 0, output: "" };
const failedA: RunnerResult = { exitCode: 1, output: "FAIL src/__tests__/a.test.js\n  ● a\n" };

const subAgentStops = (extra: Record<string, unknown> = {}): string => JSON.stringify({ hook_event_name: "SubagentStop", stop_hook_active: false, agent_id: "agent-1", ...extra });
const sessionStops = (extra: Record<string, unknown> = {}): string => JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, ...extra });
const started = { [STARTED_SESSION_VARIABLE]: "1" };

/** The decision on the real checks of a fixture project, the runners standing in. */
function onProject(project: SmallProject, jobs: RunnerResult[]): { deps: SendBackDeps; commands: string[][] } {
  const commands: string[][] = [];
  const runJob: JobRunner = async (command) => {
    commands.push(command);
    return jobs[commands.length - 1] ?? ok;
  };
  const checks = { context: project.context, scratchDir: join(root, ".ai", "scratch"), runVerify: async () => ok, runJob };
  return { deps: { projects: async () => [project.name], check: (name) => checkChange(name, checks) }, commands };
}

const closed = (message = "closes"): CloseChecked => ({ closes: true, message, checks: { ran: [], passed: [], failed: [], outside: [] } });
const open = (message: string, notStarted?: string): CloseChecked => ({ closes: false, message, checks: { ran: [], passed: [], failed: [], outside: [], ...(notStarted === undefined ? {} : { notStarted }) } });

describe("when a turn ends", () => {
  it("lets a sub-agent end when the tests of its change pass", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps, commands } = onProject(project, [ok]);
    expect(await decideSendBack(subAgentStops(), {}, deps)).toEqual({ exit: 0, message: "" });
    expect(commands).toHaveLength(1);
  });

  it("sends a sub-agent back with the failures when its tests fail with the change", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps } = onProject(project, [failedA, failedA, ok]);
    const answer = await decideSendBack(subAgentStops(), {}, deps);
    expect(answer.exit).toBe(2);
    expect(answer.message).toContain("The tests of your change fail");
    expect(answer.message).toContain("src/__tests__/a.test.js");
    expect(answer.message).toContain("run it again with: node /built/cli.js tests-for");
  });

  it("sends back once: the continuation the host flags ends the turn, and runs nothing", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps, commands } = onProject(project, []);
    const answer = await decideSendBack(subAgentStops({ stop_hook_active: true }), {}, deps);
    expect(answer.exit).toBe(0);
    expect(answer.message).toContain("already sent back once");
    expect(commands).toEqual([]);
  });

  it("runs nothing when nothing changed", async () => {
    const project = makeProject();
    const { deps, commands } = onProject(project, []);
    expect(await decideSendBack(subAgentStops(), {}, deps)).toEqual({ exit: 0, message: "" });
    expect(commands).toEqual([]);
  });

  it("lets the turn end when a failure is outside the change", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps } = onProject(project, [failedA, ok]);
    expect((await decideSendBack(subAgentStops(), {}, deps)).exit).toBe(0);
  });

  it("lets the turn end and says why when the runner cannot start", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps } = onProject(project, [{ exitCode: 75, output: "" }]);
    const answer = await decideSendBack(subAgentStops(), {}, deps);
    expect(answer.exit).toBe(0);
    expect(answer.message).toContain("not run");
    expect(answer.message).toContain("could not start for lack of memory");
  });

  it("treats a session Duncan started as a sub-agent", async () => {
    const project = makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps } = onProject(project, [failedA, failedA, ok]);
    expect((await decideSendBack(sessionStops(), started, deps)).exit).toBe(2);
  });

  it("leaves a person's own session alone, and checks nothing", async () => {
    const calls: string[] = [];
    const deps: SendBackDeps = { projects: async () => ["demo"], check: async (project) => (calls.push(project), open("fails")) };
    expect(await decideSendBack(sessionStops(), {}, deps)).toEqual({ exit: 0, message: "" });
    expect(await decideSendBack(sessionStops(), { [STARTED_SESSION_VARIABLE]: "0" }, deps)).toEqual({ exit: 0, message: "" });
    expect(calls).toEqual([]);
  });

  it("ignores events other than the two that end a turn, and input it cannot read", async () => {
    const deps: SendBackDeps = { projects: async () => ["demo"], check: async () => open("fails") };
    expect((await decideSendBack(JSON.stringify({ hook_event_name: "PreToolUse" }), started, deps)).exit).toBe(0);
    expect((await decideSendBack("not json", started, deps)).exit).toBe(0);
    expect((await decideSendBack("null", started, deps)).exit).toBe(0);
    expect((await decideSendBack("", started, deps)).exit).toBe(0);
  });

  it("names the failures of every project that has some", async () => {
    const deps: SendBackDeps = {
      projects: async () => ["one", "two", "three"],
      check: async (project) => (project === "two" ? closed() : open(`${project} fails`)),
    };
    const answer = await decideSendBack(subAgentStops(), {}, deps);
    expect(answer.exit).toBe(2);
    expect(answer.message).toContain("one fails");
    expect(answer.message).toContain("three fails");
    expect(answer.message).not.toContain("two");
  });
});

/**
 * The entry and its adapter, driven the way the host drives them, on a fixture install whose project
 * runs its tests for real through the built command. They need the build, as the hooks of an install do.
 */
(hasBuild ? describe : describe.skip)("the hook entry and its adapter", () => {
  const mcpRoot = join(__dirname, "..", "..");
  let engineRoot: string;

  beforeAll(async () => {
    engineRoot = await mkdtemp(join(tmpdir(), "send-back-engine-"));
  });
  afterAll(() => rm(engineRoot, { recursive: true, force: true }));

  /** The adapter run on an input, in the fixture install, as a sub-agent's or a started session's stop. */
  function drive(project: SmallProject, input: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
    const hooks = installEngineFolder(engineRoot, `v${Math.random().toString(36).slice(2)}`);
    const result = spawnSync("bash", [join(hooks, "send-back.sh")], {
      input,
      encoding: "utf-8",
      cwd: tmpdir(),
      env: { ...process.env, NODE_OPTIONS: "", CLAUDE_PROJECT_DIR: join(project.context.rootDir), AI_HEAVY_JOBS_DIR: join(engineRoot, "jobs"), ...env },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("exits 2 with the failures on stderr for a sub-agent whose change breaks a test", () => {
    const project = makeInstall("send-back-entry").makeProject();
    put(project.app, "src/__tests__/a.test.js", 'require("../a");\ntest("a", () => { throw new Error("broken on purpose"); });\n');
    const result = drive(project, subAgentStops());
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("The tests of your change fail");
    expect(result.stderr).toContain("src/__tests__/a.test.js");
  });

  it("exits 0 on the continuation, and for a passing change, a person's session and input it cannot read", () => {
    const project = makeInstall("send-back-entry").makeProject();
    put(project.app, "src/a.js", 'module.exports = "changed";\n');
    expect(drive(project, subAgentStops()).status).toBe(0);
    expect(drive(project, subAgentStops({ stop_hook_active: true })).status).toBe(0);
    expect(drive(project, sessionStops()).status).toBe(0);
    expect(drive(project, "not json", started).status).toBe(0);
  });

  it("exits 0 when the dist is missing, naming nothing", () => {
    const folder = join(engineRoot, "unbuilt");
    mkdirSync(join(folder, "dist-hooks"), { recursive: true });
    copyFileSync(join(mcpRoot, "dist-hooks", "send-back.mjs"), join(folder, "dist-hooks", "send-back.mjs"));
    const result = spawnSync("node", [join(folder, "dist-hooks", "send-back.mjs")], { input: subAgentStops(), encoding: "utf-8" });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});

describe("a sub-agent that changed nothing", () => {
  const failing: SendBackDeps = { projects: async () => ["demo"], check: async () => open("fails") };

  it("is not sent back for tests it did not touch", async () => {
    const deps: SendBackDeps = { ...failing, changedSinceStart: async () => false };
    expect(await decideSendBack(subAgentStops(), {}, deps)).toEqual({ exit: 0, message: "" });
  });

  it("is sent back when it changed a file", async () => {
    const deps: SendBackDeps = { ...failing, changedSinceStart: async () => true };
    expect((await decideSendBack(subAgentStops(), {}, deps)).exit).toBe(2);
  });

  it("is checked as before when its start was not noted", async () => {
    const deps: SendBackDeps = { ...failing, changedSinceStart: async () => undefined };
    expect((await decideSendBack(subAgentStops(), {}, deps)).exit).toBe(2);
  });

  it("has its start noted, and is never sent back from the start", async () => {
    const noted: string[] = [];
    const deps: SendBackDeps = { ...failing, recordStart: async (agentId) => void noted.push(agentId) };
    expect(await decideSendBack(JSON.stringify({ hook_event_name: "SubagentStart", agent_id: "agent-7" }), {}, deps)).toEqual({ exit: 0, message: "" });
    expect(noted).toEqual(["agent-7"]);
  });
});
