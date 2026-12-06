import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTEXT_BUDGET_STATE_PATH,
  STATE_RETENTION_MS,
  hookInputOf,
  readLatestContext,
  readSensorState,
  runContextBudget,
  sessionKeyOf,
  transcriptOf,
  writeSensorState,
} from "../governor/claude-sensor";
import type { ContextBudgetWarning } from "../governor/budget";
import { at, bash, message, metadata, prompt, result, sessionPath, text, usage, writeLines, writeSubagent } from "./helpers/claude-transcript";

const cap = 300_000;
const now = new Date("2026-10-16T12:00:00.000Z");

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "context-budget-sensor-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** A session whose latest API message was sent with the given context, its tool call still open. */
async function transcript(sessionId: string, context: number, path = sessionPath(home, "proj", sessionId)): Promise<string> {
  const anchors = { sessionId };
  return writeLines(path, [
    ...metadata(sessionId),
    prompt(anchors, at(0)),
    ...message(anchors, at(1), "m-1", usage(10, 2_000, 20_000, 50), [text("looking"), bash("t-1", "ls")]),
    result(anchors, at(2), "t-1"),
    ...message(anchors, at(3), "m-2", usage(5, 1_000, context - 1_005, 80), [bash("t-2", "cat file")]),
  ]);
}

/** The hook's stdin; a subagent's call carries its parent's transcript path and its own agent id. */
const hookStdin = (sessionId: string, transcriptPath: string, agentId?: string): string =>
  JSON.stringify({
    session_id: sessionId,
    transcript_path: transcriptPath,
    ...(agentId === undefined ? {} : { agent_id: agentId }),
    cwd: home,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "cat file" },
    tool_response: { stdout: "contents" },
  });

const run = (stdin: string, options: { cap?: number; at?: Date; warning?: ContextBudgetWarning } = {}): Promise<string> =>
  runContextBudget(stdin, { rootDir: home, cap: options.cap ?? cap, warning: options.warning ?? "on", now: options.at ?? now });

describe("the hook input", () => {
  it("reads the session id and transcript path", () => {
    expect(hookInputOf(hookStdin("s-1", "/x/s-1.jsonl"))).toEqual({ sessionId: "s-1", transcriptPath: "/x/s-1.jsonl" });
  });

  it("is null for malformed stdin or a missing transcript path", () => {
    expect(hookInputOf("not json")).toBeNull();
    expect(hookInputOf(JSON.stringify({ session_id: "s-1" }))).toBeNull();
    expect(hookInputOf("[]")).toBeNull();
  });

  it("reads a subagent's agent id", () => {
    expect(hookInputOf(hookStdin("s-1", "/x/s-1.jsonl", "a7"))).toEqual({
      sessionId: "s-1",
      transcriptPath: "/x/s-1.jsonl",
      agentId: "a7",
    });
    expect(hookInputOf(JSON.stringify({ session_id: "s-1", transcript_path: "/x/s-1.jsonl", agent_id: "" }))).toEqual({
      sessionId: "s-1",
      transcriptPath: "/x/s-1.jsonl",
    });
  });

  it("keys a subagent apart from its parent session, by agent id or by its own transcript", () => {
    expect(sessionKeyOf({ sessionId: "s-1", transcriptPath: "/p/s-1.jsonl" })).toBe("s-1");
    expect(sessionKeyOf({ sessionId: "s-1", transcriptPath: "/p/s-1.jsonl", agentId: "a7" })).toBe("s-1/agent-a7");
    expect(sessionKeyOf({ sessionId: "s-1", transcriptPath: "/p/s-1/subagents/agent-a7.jsonl" })).toBe("s-1/agent-a7");
  });

  it("reads a subagent's context from its own transcript beside the parent's", () => {
    expect(transcriptOf({ sessionId: "s-1", transcriptPath: "/p/s-1.jsonl" })).toBe("/p/s-1.jsonl");
    expect(transcriptOf({ sessionId: "s-1", transcriptPath: "/p/s-1.jsonl", agentId: "a7" })).toBe("/p/s-1/subagents/agent-a7.jsonl");
    expect(transcriptOf({ sessionId: "s-1", transcriptPath: "/p/s-1/subagents/agent-a7.jsonl", agentId: "a7" })).toBe(
      "/p/s-1/subagents/agent-a7.jsonl",
    );
  });
});

describe("the transcript tail", () => {
  it("takes the latest assistant usage as input plus cache read plus cache creation", async () => {
    const path = await transcript("s-1", 312_000);
    expect((await readLatestContext(path))?.context).toBe(312_000);
  });

  it("skips a trailing synthetic message without usage and a half-written last line", async () => {
    const path = await transcript("s-1", 312_000);
    const anchors = { sessionId: "s-1" };
    const synthetic = message(anchors, at(4), "m-3", usage(0, 0, 0, 0), [text("API error")]);
    await writeFile(path, `${await readFile(path, "utf-8")}${synthetic.map((line) => JSON.stringify(line)).join("\n")}\n{"type":"assistant","mess`);
    expect((await readLatestContext(path))?.context).toBe(312_000);
  });

  it("reads only the tail of a large transcript", async () => {
    const anchors = { sessionId: "s-big" };
    const filler = "x".repeat(20_000);
    const lines = [prompt(anchors, at(0))];
    for (let index = 0; index < 300; index++) {
      lines.push(...message(anchors, at(index + 1), `m-${index}`, usage(1, 1, 100_000, 1), [bash(`t-${index}`, "ls")]));
      lines.push(result(anchors, at(index + 1), `t-${index}`, { content: filler }));
    }
    lines.push(...message(anchors, at(400), "m-last", usage(10, 10, 333_000, 5), [bash("t-last", "ls")]));
    const path = await writeLines(sessionPath(home, "proj", "s-big"), lines);

    const { size } = await stat(path);
    const latest = await readLatestContext(path);
    expect(size).toBeGreaterThan(5_000_000);
    expect(latest?.context).toBe(333_020);
    expect(latest?.bytesRead).toBeLessThan(size / 10);
  });

  it("grows the read past a long trailing result, within its limit", async () => {
    const path = await transcript("s-1", 312_000);
    const longResult = result({ sessionId: "s-1" }, at(4), "t-2", { content: "y".repeat(200_000) });
    await writeFile(path, `${await readFile(path, "utf-8")}${JSON.stringify(longResult)}\n`);
    expect((await readLatestContext(path))?.context).toBe(312_000);
    expect(await readLatestContext(path, { initialBytes: 1_024, maxBytes: 100_000 })).toBeNull();
  });
});

describe("the sensor", () => {
  it("above the cap emits the PostToolUse additionalContext JSON once", async () => {
    const path = await transcript("s-1", 312_000);
    const output = await run(hookStdin("s-1", path));

    const parsed = JSON.parse(output) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("312k");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("checkpoint with handoff true");
    expect(output).not.toContain("\n");

    expect(await run(hookStdin("s-1", path))).toBe("");
  });

  it("warns again once at the next step", async () => {
    const path = await transcript("s-1", 312_000);
    await run(hookStdin("s-1", path));
    await transcript("s-1", 395_000, path);
    expect(await run(hookStdin("s-1", path))).toBe("");
    await transcript("s-1", 401_000, path);
    expect(await run(hookStdin("s-1", path))).toContain("401k");
    expect(await run(hookStdin("s-1", path))).toBe("");
  });

  it("below the cap emits nothing and writes no state", async () => {
    const path = await transcript("s-1", 120_000);
    expect(await run(hookStdin("s-1", path))).toBe("");
    await expect(stat(join(home, CONTEXT_BUDGET_STATE_PATH))).rejects.toThrow();
  });

  it("follows the cap it is given", async () => {
    const path = await transcript("s-1", 120_000);
    expect(await run(hookStdin("s-1", path), { cap: 100_000 })).toContain("100k soft cap");
  });

  it("emits nothing, without throwing, for a malformed or missing transcript or malformed stdin", async () => {
    const garbage = await writeLines(join(home, "proj", "s-bad.jsonl"), ["{not json", "also not", "[]"]);
    await writeFile(join(home, "proj", "s-empty.jsonl"), "");
    expect(await run(hookStdin("s-bad", garbage))).toBe("");
    expect(await run(hookStdin("s-empty", join(home, "proj", "s-empty.jsonl")))).toBe("");
    expect(await run(hookStdin("s-gone", join(home, "proj", "s-gone.jsonl")))).toBe("");
    expect(await run(hookStdin("s-dir", home))).toBe("");
    expect(await run("not json")).toBe("");
    expect(await run("")).toBe("");
  });

  it("still warns when the state file is unreadable, and shrugs when it cannot be written", async () => {
    const path = await transcript("s-1", 312_000);
    await writeLines(join(home, CONTEXT_BUDGET_STATE_PATH), ["{broken"]);
    expect(await run(hookStdin("s-1", path))).toContain("312k");

    const blocked = await mkdtemp(join(tmpdir(), "context-budget-blocked-"));
    try {
      await writeFile(join(blocked, "assistant"), "occupied", "utf-8");
      await expect(runContextBudget(hookStdin("s-1", path), { rootDir: blocked, cap, warning: "on", now })).resolves.toContain("312k");
    } finally {
      await rm(blocked, { recursive: true, force: true });
    }
  });

  it("keeps separate state for two sessions, and for a subagent apart from its parent", async () => {
    const first = await transcript("s-1", 312_000);
    const second = await transcript("s-2", 330_000);
    const subagent = await writeSubagent(home, "proj", "s-1", "a7", [
      ...message({ sessionId: "s-1", agentId: "a7" }, at(1), "sm-1", usage(1, 1, 305_000, 1), [bash("st-1", "ls")]),
    ], { toolUseId: "t-2" });

    expect(await run(hookStdin("s-1", first))).toContain("312k");
    expect(await run(hookStdin("s-2", second))).toContain("330k");
    expect(await run(hookStdin("s-1", subagent))).toContain("305k");
    expect(await run(hookStdin("s-1", first))).toBe("");

    const state = await readSensorState(join(home, CONTEXT_BUDGET_STATE_PATH));
    expect(Object.keys(state.sessions).sort()).toEqual(["s-1", "s-1/agent-a7", "s-2"]);
    expect(Object.values(state.sessions).every((entry) => entry.step === cap)).toBe(true);
  });

  it("measures a subagent's call, given the parent's transcript, against the subagent's own", async () => {
    const parent = await transcript("s-1", 120_000);
    await writeSubagent(home, "proj", "s-1", "a7", [
      ...message({ sessionId: "s-1", agentId: "a7" }, at(1), "sm-1", usage(1, 1, 305_000, 1), [bash("st-1", "ls")]),
    ], { toolUseId: "t-2" });

    expect(await run(hookStdin("s-1", parent, "a7"))).toContain("305k");
    expect(await run(hookStdin("s-1", parent))).toBe("");
    const state = await readSensorState(join(home, CONTEXT_BUDGET_STATE_PATH));
    expect(Object.keys(state.sessions)).toEqual(["s-1/agent-a7"]);
  });

  it("does not warn a subagent with the parent's context when its own transcript is missing", async () => {
    const parent = await transcript("s-1", 312_000);
    expect(await run(hookStdin("s-1", parent, "a-gone"))).toBe("");
  });

  it("is off unless switched on, and with subagents warns only subagents", async () => {
    const parent = await transcript("s-1", 312_000);
    await writeSubagent(home, "proj", "s-1", "a7", [
      ...message({ sessionId: "s-1", agentId: "a7" }, at(1), "sm-1", usage(1, 1, 305_000, 1), [bash("st-1", "ls")]),
    ], { toolUseId: "t-2" });

    expect(await run(hookStdin("s-1", parent), { warning: "off" })).toBe("");
    expect(await run(hookStdin("s-1", parent, "a7"), { warning: "off" })).toBe("");
    await expect(stat(join(home, CONTEXT_BUDGET_STATE_PATH))).rejects.toThrow();

    expect(await run(hookStdin("s-1", parent), { warning: "subagents" })).toBe("");
    expect(await run(hookStdin("s-1", parent, "a7"), { warning: "subagents" })).toContain("305k");
  });

  it("prunes sessions older than seven days when it writes", async () => {
    const statePath = join(home, CONTEXT_BUDGET_STATE_PATH);
    const old = new Date(now.getTime() - STATE_RETENTION_MS - 1_000).toISOString();
    const recent = new Date(now.getTime() - STATE_RETENTION_MS + 60_000).toISOString();
    await writeSensorState(statePath, { sessions: { old: { step: cap, ts: old }, recent: { step: cap, ts: recent } } }, new Date(old));

    const path = await transcript("s-1", 312_000);
    await run(hookStdin("s-1", path));

    const state = await readSensorState(statePath);
    expect(Object.keys(state.sessions).sort()).toEqual(["recent", "s-1"]);
  });
});
