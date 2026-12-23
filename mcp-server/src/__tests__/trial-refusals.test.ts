import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The review's plan reaches config.ts through the plan's own modules: mock it before the imports.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));
// The machine's check answers that no sandbox can be built, for every test of this file.
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () => ({ available: false, reason: "bubblewrap is not installed: there is no bwrap on the path", installLine: "sudo apt install bubblewrap" }),
}));

import { runAgent } from "../benchmark/agent";
import { createHostRuns } from "../host/runs";
import { readEvents, readSession } from "../host/sessions";
import { planRecallEval, runRecallEval } from "../evals/recall-eval";
import { runNight } from "../night/runner";
import { renderNightReportText, buildNightReport } from "../night/report";
import { planReviewChange } from "../review/plan";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { installStanding, trialSentence } from "../sandbox/setting";
import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files";
import type { LoadedWorkspace } from "../workspaces/instance";
import { configurationOf } from "./helpers/benchmark-fixture";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { NIGHT_DATE, STUB_AGENT, makeNightFixture, nodeJob, queuePlan, seedBenchmarks } from "./helpers/night-fixture";

const SENTENCE = `This install is a trial of Duncan, since this machine cannot build the sandbox: bubblewrap is not installed: there is no bwrap on the path. The workflow works here; what Duncan starts by itself, a model session, does not. The install becomes full once bubblewrap is installed. Install bubblewrap with: ${INSTALL_LINE}`;

let base: string;
let root: string;
let fake: FakeClaude;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "trial-refusals-")));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "main", "projects", "demo"), { recursive: true });
  fake = makeFakeClaude(base);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** An install with nothing that opens its sessions: only the machine's answer counts. */
const install = () => ({ rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }] });

it("is the trial's one sentence, made from the machine's answer", () => {
  const standing = installStanding();
  expect(standing).toEqual({ kind: "trial", reason: "bubblewrap is not installed: there is no bwrap on the path", fullLine: INSTALL_LINE });
  expect(standing.kind === "trial" && trialSentence(standing)).toBe(SENTENCE);
});

describe("on a trial, everything that starts a session is refused with the trial's sentence and starts nothing", () => {
  it("the review", async () => {
    const repository = join(root, "codebases", "demo");
    mkdirSync(repository, { recursive: true });
    execFileSync("git", ["init", "-q", repository]);
    const context = { codebasesDir: join(root, "codebases"), projectDir: () => join(root, "workspaces", "main", "projects", "demo"), install: install(), environment: { PATH: process.env.PATH } };
    await expect(planReviewChange({ project: "demo", from: "HEAD", model: "sonnet" }, context)).rejects.toThrow(SENTENCE);
    expect(existsSync(join(root, ".ai"))).toBe(false);
  });

  it("the benchmark", async () => {
    const work = join(base, "work");
    mkdirSync(work);
    const run = await runAgent({
      instruction: "hello",
      runDir: work,
      settingsPath: join(work, "settings.json"),
      configuration: configurationOf("fake", [], { agentCommand: [fake.program, "-p", "{instruction}"] }),
      transcriptRoot: join(base, "transcripts"),
      install: install(),
    });
    expect(run).toMatchObject({ outcome: "not-started", failure: SENTENCE, notStarted: { rule: "model-sandbox", reason: SENTENCE } });
    expect(fake.calls()).toEqual([]);
  });

  it("the recall check", async () => {
    const dir = join(root, "workspaces", "main");
    mkdirSync(join(dir, "evals"), { recursive: true });
    writeFileSync(join(dir, "evals", "memory-recall.yaml"), "items:\n  - id: one\n    kind: ask\n    prompt: What do you give me?\n    require: [\"one line\"]\n");
    const workspace: LoadedWorkspace = { name: "main", sphere: "main", boundary: "never-leaves", path: "workspaces/main", dir, projectsDir: join(dir, "projects"), personalDir: dir };
    const instance = { mode: "instance" as const, rootDir: root, default: "main", workspaces: [workspace] };
    const context = { agentCommand: [fake.program], install: install(), transcriptRoot: join(base, "transcripts"), environment: {}, now: new Date("2026-12-15T10:00:00Z") };
    await expect(runRecallEval(instance, workspace, {}, planRecallEval(workspace, {}, context.install).confirm, context)).rejects.toThrow(`with no scores written: ${SENTENCE}`);
    expect(fake.calls()).toEqual([]);
  });

  it("a night's model jobs: the probe says the sentence, the queued round and the memory compaction are stopped by it, and the job that starts no model runs", async () => {
    const fx = await makeNightFixture();
    try {
      await seedBenchmarks(fx);
      const planId = await queuePlan(fx, ["find-port"], 1);
      await fx.writeStanding([nodeJob("after", "0")]);
      const argvLog = join(fx.benchmark.base, "argv.jsonl");
      const dir = join(fx.benchmark.base, "instance", "workspaces", "work");
      mkdirSync(join(dir, "memory"), { recursive: true });
      for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]) writeFileSync(join(dir, "memory", `feedback_${name}.md`), `---\nname: ${name}\ndescription: The ${name} rule.\nmetadata:\n  type: feedback\n---\n\nBody.\n`);
      writeFileSync(join(dir, "memory", "MEMORY.md"), "# Memory index\n");
      const workspace: LoadedWorkspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
      const instance = { mode: "instance" as const, rootDir: join(fx.benchmark.base, "instance"), default: "work", workspaces: [workspace] };
      const compaction = { instance, cliPath: "/opt/duncan/mcp-server/dist/cli.js", playbookPath: "/opt/duncan/compact-memory/SKILL.md", agentCommand: ["node", STUB_AGENT, "{instruction}"] };
      const result = await runNight(
        {},
        fx.context("01:00:00", { install: { rootDir: join(fx.benchmark.base, "trial-install"), workspaces: [] }, compaction, probeAgentCommand: ["node", STUB_AGENT, "{instruction}"], agentEnvironment: { STUB_RECORD_ARGV: argvLog } }),
      );
      const byId = (jobId: string) => result.records.find((record) => record.jobId === jobId);
      expect(byId("probe")).toMatchObject({ outcome: "skipped", skipRule: "model-sandbox", detail: SENTENCE });
      const stopped = { outcome: "skipped", skipRule: "model-sandbox", detail: "model work was stopped earlier tonight by model-sandbox" };
      expect(byId(`benchmark-${planId.toLowerCase()}`)).toMatchObject(stopped);
      expect(byId("compact-work")).toMatchObject(stopped);
      expect(byId("free-after")).toMatchObject({ outcome: "completed" });
      expect(existsSync(argvLog)).toBe(false);
      expect(renderNightReportText(await buildNightReport(fx.paths, NIGHT_DATE))).toContain(SENTENCE);
    } finally {
      await fx.cleanup();
    }
  });

  it("the console's sessions", async () => {
    const hold = join(base, "hold");
    mkdirSync(hold);
    const runs = createHostRuns({ install: { ...install(), checkSpending: () => undefined }, program: [fake.program], environment: { FAKE_HOLD: hold } });
    const answer = runs.start({ project: null, words: "Hello." });
    if (!("session" in answer)) throw new Error(answer.refused);
    const { id } = answer.session;
    await runs.idle();
    expect(readSession(root, id)?.lastEnd).toEqual({ how: "refused", at: expect.any(String) as string, reason: SENTENCE });
    expect(readEvents(root, id)).toEqual([{ run: 1, at: expect.any(String) as string, host: `The run was not started: ${SENTENCE}` }]);
    expect(fake.calls()).toEqual([]);
    expect(readdirSync(hold)).toEqual([]);
  });
});

it("reads the old file in none of them: the sentence holds where it says open", async () => {
  writeFileSync(join(root, SANDBOX_SETTING_FILE), "sessions: open\n");
  const work = join(base, "work");
  mkdirSync(work);
  const run = await runAgent({ instruction: "hello", runDir: work, settingsPath: join(work, "settings.json"), configuration: configurationOf("fake", [], { agentCommand: [fake.program] }), transcriptRoot: join(base, "transcripts"), install: install() });
  expect(run.failure).toBe(SENTENCE);
  expect(readFileSync(join(root, SANDBOX_SETTING_FILE), "utf-8")).toBe("sessions: open\n");
});
