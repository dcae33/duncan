import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent, type AgentRunRequest } from "../benchmark/agent";
import { isGroupAlive } from "../benchmark/process-group";
import { runProcess, type OutputFollower } from "../benchmark/run-process";
import { parseAgentOutput, readingOfEvent } from "../benchmark/usage";
import { configurationOf } from "./helpers/benchmark-fixture";
import { openInstall } from "./helpers/open-sessions";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");
const TAKEN_AT = "2026-10-27T01:00:00.000Z";

let base: string;
let runDir: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "benchmark-stream-"));
  runDir = join(base, "run-1");
  await mkdir(runDir);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const request = (environment: NodeJS.ProcessEnv): AgentRunRequest => ({
  instruction: "Where is the port set?",
  runDir,
  settingsPath: join(runDir, "settings.json"),
  configuration: configurationOf("stub", [], { agentCommand: ["node", STUB, "{instruction}"] }),
  transcriptRoot: join(base, "transcripts"),
  install: openInstall(join(base, "install")),
  environment: { STUB_NO_TRANSCRIPT: "1", ...environment },
  now: () => new Date(TAKEN_AT),
});

const rateLimitEvent = (overrides: Record<string, unknown> = {}, windows: Record<string, unknown> = {}) => ({
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed",
    isUsingOverage: false,
    overageStatus: "rejected",
    unifiedWindows: {
      five_hour: { utilization: 0.19, resetsAt: 1793000000 },
      seven_day: { utilization: 0.15, resetsAt: 1793400000 },
      ...windows,
    },
    ...overrides,
  },
});

const lines = (...objects: unknown[]): string => objects.map((object) => JSON.stringify(object)).join("\n");

describe("reading a stream", () => {
  it("takes the last rate_limit_event as the reading and the result line as the result", () => {
    const output = lines(
      { type: "system", subtype: "init" },
      rateLimitEvent({}, { five_hour: { utilization: 0.1, resetsAt: 5 } }),
      rateLimitEvent(),
      { type: "result", subtype: "success", result: "done" },
    );
    const parsed = parseAgentOutput(output, TAKEN_AT);
    expect(parsed.result?.result).toBe("done");
    expect(parsed.usage).toEqual({
      status: "allowed",
      fiveHour: { utilization: 0.19, resetsAt: 1793000000 },
      sevenDay: { utilization: 0.15, resetsAt: 1793400000 },
      isUsingOverage: false,
      overageStatus: "rejected",
      takenAt: TAKEN_AT,
    });
  });

  it("leaves the reading out when the stream has no rate_limit_event, never zero", () => {
    const parsed = parseAgentOutput(lines({ type: "system" }, { type: "result", result: "done" }), TAKEN_AT);
    expect(parsed.result?.result).toBe("done");
    expect(parsed).not.toHaveProperty("usage");
  });

  it("parses a single JSON object as before, with the reading unknown", () => {
    const parsed = parseAgentOutput(JSON.stringify({ result: "done", session_id: "s" }), TAKEN_AT);
    expect(parsed.result?.session_id).toBe("s");
    expect(parsed).not.toHaveProperty("usage");
  });

  it("still takes the result entry of a JSON list", () => {
    const parsed = parseAgentOutput(JSON.stringify([{ type: "assistant" }, { type: "result", result: "listed" }]), TAKEN_AT);
    expect(parsed.result?.result).toBe("listed");
  });

  it("gives no result for output that is not JSON, and skips lines that do not parse", () => {
    expect(parseAgentOutput("not json", TAKEN_AT).result).toBeNull();
    const parsed = parseAgentOutput(`garbage\n${lines({ type: "result", result: "ok" })}`, TAKEN_AT);
    expect(parsed.result?.result).toBe("ok");
  });

  it("carries allowed_warning, rejected and isUsingOverage through", () => {
    const read = (info: Record<string, unknown>) => readingOfEvent(rateLimitEvent(info), TAKEN_AT);
    expect(read({ status: "allowed_warning" })?.status).toBe("allowed_warning");
    expect(read({ status: "rejected" })?.status).toBe("rejected");
    expect(read({ isUsingOverage: true })?.isUsingOverage).toBe(true);
  });

  it("refuses an event without a known status or without both windows", () => {
    expect(readingOfEvent(rateLimitEvent({ status: "odd" }), TAKEN_AT)).toBeNull();
    expect(readingOfEvent(rateLimitEvent({ unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1 } } }), TAKEN_AT)).toBeNull();
    expect(readingOfEvent({ type: "rate_limit_event" }, TAKEN_AT)).toBeNull();
  });
});

describe("running the stub agent with a stream", () => {
  it("returns the result figures and the usage reading", async () => {
    const run = await runAgent(request({ STUB_STREAM: "normal", STUB_FIVE: "0.31", STUB_SEVEN: "0.12", STUB_FIVE_RESETS: "1793000000" }));
    expect(run.outcome).toBe("completed");
    expect(run.tokens.output).toBe(40);
    expect(run.reportedCost).toBe(0.0123);
    expect(run.usage).toMatchObject({ status: "allowed", fiveHour: { utilization: 0.31, resetsAt: 1793000000 }, sevenDay: { utilization: 0.12 }, isUsingOverage: false, takenAt: TAKEN_AT });
  });

  it("records the usage as absent when the stream has no rate_limit_event", async () => {
    const run = await runAgent(request({ STUB_STREAM: "none" }));
    expect(run.outcome).toBe("completed");
    expect(run).not.toHaveProperty("usage");
  });

  it("records the legacy single-object output with the usage unknown", async () => {
    const run = await runAgent(request({}));
    expect(run.outcome).toBe("completed");
    expect(run).not.toHaveProperty("usage");
  });

  it("reports allowed_warning and isUsingOverage", async () => {
    expect((await runAgent(request({ STUB_STREAM: "warning" }))).usage?.status).toBe("allowed_warning");
    expect((await runAgent(request({ STUB_STREAM: "overage" }))).usage?.isUsingOverage).toBe(true);
  });

  it("records a rejected limit as a failed run that still carries its reading", async () => {
    const run = await runAgent(request({ STUB_STREAM: "rejected" }));
    expect(run.outcome).toBe("agent-failed");
    expect(run.usage?.status).toBe("rejected");
  });

  it("steps through a sequence file, one entry per invocation, the last repeating", async () => {
    const sequence = join(base, "sequence.json");
    await writeFile(sequence, JSON.stringify([{ stream: "normal", five: 0.2 }, { stream: "warning", five: 0.9 }]));
    const environment = { STUB_USAGE_SEQUENCE: sequence };
    expect((await runAgent(request(environment))).usage?.fiveHour.utilization).toBe(0.2);
    expect((await runAgent(request(environment))).usage?.fiveHour.utilization).toBe(0.9);
    expect((await runAgent(request(environment))).usage?.status).toBe("allowed_warning");
  });
});

describe("following the output", () => {
  const script = (code: string, follow?: OutputFollower, timeoutMs = 20_000) => runProcess(["node", "-e", code], runDir, timeoutMs, {}, undefined, follow);

  it("ends a run on its first line, with the reason and nothing of its group left", async () => {
    let group = 0;
    const started = Date.now();
    const result = await script(
      `require("node:child_process").spawn("sleep", ["600"], { stdio: "inherit" }); console.log(process.pid); console.log("second"); setTimeout(() => {}, 600000);`,
      (line, end) => {
        group = Number(line);
        end("the first line was enough");
      },
    );
    expect(result).toMatchObject({ endedEarly: "the first line was enough", timedOut: false, interrupted: false });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(group).toBeGreaterThan(1);
    expect(isGroupAlive(group)).toBe(false);
  });

  it("reads a line whole that arrives in two chunks, also one cut inside a character, and the last line without a line end", async () => {
    const lines: string[] = [];
    const result = await script(
      `const bytes = Buffer.from("one é two\\nlast"); process.stdout.write(bytes.subarray(0, 5)); setTimeout(() => process.stdout.write(bytes.subarray(5)), 200);`,
      (line) => lines.push(line),
    );
    expect(lines).toEqual(["one é two", "last"]);
    expect(result.stdout).toBe("one é two\nlast");
    expect(result).not.toHaveProperty("endedEarly");
  });

  it("changes nothing for a run that is not followed, or that is followed and not ended", async () => {
    const plain = await script(`console.log("out"); console.error("err"); process.exit(3)`);
    expect(plain).toEqual({ stdout: "out\n", stderr: "err\n", exitCode: 3, timedOut: false, interrupted: false });
    expect(await script(`console.log("out"); console.error("err"); process.exit(3)`, () => undefined)).toEqual(plain);
  });

  it("tells a timeout from an early end", async () => {
    const result = await script("setTimeout(() => {}, 600000)", (_line, end) => end("never"), 300);
    expect(result.timedOut).toBe(true);
    expect(result).not.toHaveProperty("endedEarly");
  });
});
