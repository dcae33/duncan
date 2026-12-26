import { execFileSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentArgvFor,
  defaultAgentArgv,
  expandAgentCommand,
  findTranscript,
  runAgent,
  type AgentCommandValues,
  type AgentRunRequest,
} from "../benchmark/agent";
import { configurationOf } from "./helpers/benchmark-fixture";
import { transcriptFolderName } from "../utils/claude-transcripts";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { openInstall } from "./helpers/open-sessions";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");

let base: string;
let runDir: string;
let transcriptRoot: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "benchmark-agent-"));
  runDir = join(base, "run-1");
  transcriptRoot = join(base, "transcripts");
  await mkdir(runDir);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const values: AgentCommandValues = {
  instruction: "Where is the port set?",
  runDir: "/runs/r1",
  settingsPath: "/runs/r1/.claude/settings.json",
  model: "some-model",
  effort: "high",
  guardUsd: 3,
};

function request(environment: NodeJS.ProcessEnv = {}, overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    instruction: values.instruction,
    runDir,
    settingsPath: join(runDir, "settings.json"),
    configuration: configurationOf("stub", [], { agentCommand: ["node", STUB, "{instruction}"] }),
    transcriptRoot,
    install: openInstall(join(base, "install")),
    environment: { STUB_TRANSCRIPT_ROOT: transcriptRoot, ...environment },
    ...overrides,
  };
}

describe("the agent command", () => {
  it("builds the default claude argv with the settings path, setting sources, model, effort and cap", () => {
    const argv = defaultAgentArgv(values);
    expect(argv.slice(0, 3)).toEqual(["claude", "-p", "Where is the port set?"]);
    const pair = (flag: string): string => argv[argv.indexOf(flag) + 1];
    expect(pair("--output-format")).toBe("stream-json");
    expect(argv).toContain("--verbose");
    expect(pair("--settings")).toBe(values.settingsPath);
    expect(pair("--setting-sources")).toBe("project,local");
    expect(pair("--permission-mode")).toBe("dontAsk");
    expect(pair("--max-budget-usd")).toBe("3");
    expect(pair("--model")).toBe("some-model");
    expect(pair("--effort")).toBe("high");
  });

  it("leaves out the model and effort flags when the configuration sets none", () => {
    const argv = defaultAgentArgv({ ...values, model: undefined, effort: undefined });
    expect(argv).not.toContain("--model");
    expect(argv).not.toContain("--effort");
  });

  it("expands every placeholder of a configuration's template and uses the default when there is none", () => {
    const template = ["agent", "--run", "{runDir}", "--cap={guardUsd}", "{model}:{effort}", "{instruction}", "{settingsPath}"];
    expect(expandAgentCommand(template, values)).toEqual([
      "agent",
      "--run",
      "/runs/r1",
      "--cap=3",
      "some-model:high",
      "Where is the port set?",
      "/runs/r1/.claude/settings.json",
    ]);
    expect(agentArgvFor(configurationOf("c", [], { agentCommand: template }), values)[0]).toBe("agent");
    expect(agentArgvFor(configurationOf("c"), values)[0]).toBe("claude");
  });

  it("names the conversation to continue, and leaves that argument out of a session that starts one", () => {
    const template = ["agent", "{instruction}", "--resume={conversation}"];
    expect(expandAgentCommand(template, values)).toEqual(["agent", "Where is the port set?"]);
    expect(expandAgentCommand(template, { ...values, conversation: "c-1" })).toEqual(["agent", "Where is the port set?", "--resume=c-1"]);
    expect(defaultAgentArgv(values)).not.toContain("--resume");
    expect(defaultAgentArgv({ ...values, conversation: "c-1" }).slice(-2)).toEqual(["--resume", "c-1"]);
  });

  it("does not expand a placeholder that an instruction itself contains", () => {
    const argv = expandAgentCommand(["{instruction}", "{runDir}"], { ...values, instruction: "mentions {runDir}" });
    expect(argv).toEqual(["mentions {runDir}", "/runs/r1"]);
  });
});

describe("running the stub agent", () => {
  it("captures the result and reads the transcript with the metrics reader", async () => {
    const run = await runAgent(request());
    expect(run.outcome).toBe("completed");
    expect(run.answer).toBe("The port is 8080, set in src/config.json.");
    expect(run.tokens).toEqual({ input: 10, output: 40, cacheRead: 500, cacheCreation: 100 });
    expect(run.reportedCost).toBe(0.0123);
    expect(run.turns).toBe(2);
    expect(run.durationMs).toBe(2000);
    expect(run.sessionId).toBe("stub-run-1");
    expect(run.transcriptPath).toBe(await findTranscript(transcriptRoot, "stub-run-1"));
    expect(run.events?.some((event) => event.kind === "message")).toBe(true);
  });

  it("runs from the run directory and expands the template", async () => {
    const record = join(base, "argv.jsonl");
    await runAgent(request({ STUB_RECORD_ARGV: record }));
    expect(JSON.parse((await readFile(record, "utf-8")).trim())).toEqual(["Where is the port set?"]);
  });

  it("does not hand the run the operator's root override, so its CLI and hooks stay in the run directory", async () => {
    const record = join(base, "root.json");
    const before = process.env.DUNCAN_ROOT;
    process.env.DUNCAN_ROOT = "/operator/repository";
    try {
      await runAgent(request({ STUB_RECORD_ROOT: record }));
    } finally {
      if (before === undefined) delete process.env.DUNCAN_ROOT;
      else process.env.DUNCAN_ROOT = before;
    }
    expect(JSON.parse(await readFile(record, "utf-8"))).toEqual({ root: null });
  });

  it("records a non-zero exit as an outcome with the stderr excerpt", async () => {
    const run = await runAgent(request({ STUB_MODE: "fail" }));
    expect(run.outcome).toBe("agent-failed");
    expect(run.exitCode).toBe(3);
    expect(run.failure).toContain("stub agent failing on purpose");
    expect(run.answer).toBe("");
  });

  it("records a timeout as an outcome", async () => {
    const run = await runAgent(request({ STUB_MODE: "hang" }, { timeoutMs: 300 }));
    expect(run.outcome).toBe("timed-out");
    expect(run.wallMs).toBeLessThan(5000);
  });

  it("records a spent cap as capped, keeping the figures it reported", async () => {
    const run = await runAgent(request({ STUB_MODE: "capped" }));
    expect(run.outcome).toBe("capped");
    expect(run.reportedCost).toBe(0.0123);
  });

  it("records a command that cannot start as an outcome", async () => {
    const run = await runAgent(request({}, { configuration: configurationOf("c", [], { agentCommand: ["/nonexistent/agent"] }) }));
    expect(run.outcome).toBe("agent-failed");
    expect(run.failure).toContain("could not start /nonexistent/agent");
  });

  it("finds the transcript of a run directory whose long name the CLI cut and added to", async () => {
    const long = join(runDir, "a".repeat(100), "b".repeat(100));
    await mkdir(long, { recursive: true });
    const folder = join(transcriptRoot, `${transcriptFolderName(await realpath(long)).slice(0, 200)}-1x2y`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "stub-" + "b".repeat(100) + ".jsonl"), "");
    const run = await runAgent(request({ STUB_NO_TRANSCRIPT: "1" }, { runDir: long }));
    expect(run.transcriptPath).toBe(join(folder, "stub-" + "b".repeat(100) + ".jsonl"));
  });

  it("returns the result without a transcript when none is found", async () => {
    const run = await runAgent(request({ STUB_NO_TRANSCRIPT: "1" }));
    expect(run.outcome).toBe("completed");
    expect(run.transcriptPath).toBeUndefined();
    expect(run.events).toBeUndefined();
    expect(run.tokens.output).toBe(40);
  });
});

describe("how the run's session ran", () => {
  it("says open when the tests run the install's sessions outside the sandbox, and names no refused host", async () => {
    const run = await runAgent(request());
    expect(run.sandbox).toBe("open");
    expect(run).not.toHaveProperty("refusedHosts");
  });

  it("is not started, with the rule and the line that installs bubblewrap, where the machine cannot build the sandbox, and says nothing of how it ran", async () => {
    // An install with no setting runs its sessions sandboxed; the path has the programs the stub needs and no bubblewrap.
    const withoutBubblewrap = join(base, "no-bubblewrap");
    await mkdir(withoutBubblewrap);
    symlinkSync(execFileSync("which", ["node"], { encoding: "utf-8" }).trim(), join(withoutBubblewrap, "node"));
    const path = process.env.PATH;
    process.env.PATH = withoutBubblewrap;
    try {
      const run = await runAgent(request({}, { install: { rootDir: join(base, "sandboxed-install"), workspaces: [] } }));
      expect(run.outcome).toBe("not-started");
      expect(run.notStarted).toEqual({ rule: "model-sandbox", reason: expect.stringContaining(`Install bubblewrap with: ${INSTALL_LINE}`) as string });
      expect(run).not.toHaveProperty("sandbox");
    } finally {
      process.env.PATH = path;
    }
  });
});
