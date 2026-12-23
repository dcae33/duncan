import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEvent, isAgentEvent } from "../metrics/agent-event";
import {
  CLAUDE_CODE_HOST,
  FIXED_IMAGE_TOKENS,
  estimateImageTokens,
  readClaudeSession,
  readTranscriptFile,
} from "../metrics/hosts/claude-transcripts";
import { listTranscriptFiles } from "../utils/claude-transcripts";
import {
  appendLines,
  at,
  bash,
  image,
  message,
  metadata,
  prompt,
  result,
  sessionPath,
  text,
  thinking,
  toolUse,
  usage,
  writeLines,
  writeSubagent,
} from "./helpers/claude-transcript";

const DIR = "-work-repo";
const S = { sessionId: "sess-1" };

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "claude-transcripts-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const calls = (events: AgentEvent[]): AgentEvent[] => events.filter((event) => event.kind === "tool-call");

describe("usage is counted once per message id", () => {
  it("counts a message split over four records once, on its first call", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      prompt(S, at(0)),
      ...message(S, at(1), "msg_1", usage(3, 100, 5000, 40), [
        thinking(),
        text("reading two files"),
        toolUse("tu_a", "Read", { file_path: "/work/repo/a.ts" }),
        toolUse("tu_b", "Read", { file_path: "/work/repo/b.ts" }),
      ]),
      result(S, at(2), "tu_a"),
      result(S, at(3), "tu_b"),
      ...message(S, at(4), "msg_2", usage(1, 0, 5200, 10), [text("done")]),
    ]);

    const read = await readClaudeSession(path);
    expect(read.messagesDeduplicated).toBe(3);

    const [first, second] = calls(read.events);
    expect(first.tokens).toEqual({ input: 3, cacheRead: 5000, cacheCreation: 100, output: 40 });
    expect(first.contextSize).toBe(5103);
    expect(second.tokens).toBeUndefined();
    expect(second.messageId).toBe("msg_1");

    const outputs = read.events.reduce((sum, event) => sum + (event.tokens?.output ?? 0), 0);
    expect(outputs).toBe(50);
    expect(read.events.every(isAgentEvent)).toBe(true);
  });

  it("sums tokens over events to exactly each message's usage, once", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      prompt(S, at(0)),
      ...message(S, at(1), "msg_three", usage(7, 200, 9000, 60), [
        text("three reads"),
        toolUse("tu_1", "Read", { file_path: "/work/repo/1.ts" }),
        toolUse("tu_2", "Read", { file_path: "/work/repo/2.ts" }),
        toolUse("tu_3", "Read", { file_path: "/work/repo/3.ts" }),
      ]),
      result(S, at(2), "tu_1"),
      result(S, at(2), "tu_2"),
      result(S, at(3), "tu_3"),
      ...message(S, at(4), "msg_none", usage(2, 50, 9300, 25), [thinking(), text("summary")]),
    ]);
    const read = await readClaudeSession(path);
    expect(calls(read.events)).toHaveLength(3);
    expect(read.events.filter((event) => event.tokens !== undefined)).toHaveLength(2);

    const sum = { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 };
    for (const event of read.events) {
      for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += event.tokens?.[key] ?? 0;
    }
    expect(sum).toEqual({ input: 7 + 2, cacheRead: 9000 + 9300, cacheCreation: 200 + 50, output: 60 + 25 });
  });

  it("records a message that issued no call as a message event", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      prompt(S, at(0)),
      ...message(S, at(1), "msg_1", usage(2, 10, 900, 30), [thinking(), text("an answer")]),
    ]);
    const read = await readClaudeSession(path);
    const answers = read.events.filter((event) => event.kind === "message");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ messageId: "msg_1", contextSize: 912, tokens: { output: 30 } });
  });
});

describe("calls pair with their results", () => {
  it("carries duration and status from the matching result", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [bash("tu_ok", "git status"), bash("tu_bad", "npm test")]),
      result(S, at(2), "tu_ok"),
      result(S, at(30), "tu_bad", { isError: true, content: "1 failed" }),
      ...message(S, at(31), "msg_2", usage(1, 0, 0, 1), [toolUse("tu_lost", "Read", { file_path: "/x" })]),
      ...message(S, at(40), "msg_3", usage(1, 0, 0, 1), [text("moved on")]),
    ]);
    const read = await readClaudeSession(path);
    const byId = Object.fromEntries(calls(read.events).map((event) => [event.toolUseId, event]));
    expect(byId.tu_ok).toMatchObject({ status: "ok", durationMs: 2000, tool: "Bash", target: "git status" });
    expect(byId.tu_bad).toMatchObject({ status: "error", durationMs: 30000, target: "npm test" });
    // The conversation moved past a call whose result never came: emitted, without an outcome.
    expect(byId.tu_lost.status).toBeUndefined();
    expect(byId.tu_lost.durationMs).toBeUndefined();
  });
});

describe("images in tool results", () => {
  it("estimates from the dimensions when the host gives them, and a fixed figure otherwise", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [
        toolUse("tu_png", "Read", { file_path: "/work/repo/shot.png" }),
        toolUse("tu_shot", "mcp__browser__screenshot", {}),
      ]),
      result(S, at(1), "tu_png", {
        content: [image()],
        toolUseResult: { type: "image", file: { dimensions: { displayWidth: 1000, displayHeight: 300 } } },
      }),
      result(S, at(2), "tu_shot", { content: [text("two views"), image(), image()] }),
    ]);
    const read = await readClaudeSession(path);
    const byId = Object.fromEntries(calls(read.events).map((event) => [event.toolUseId, event]));
    expect(byId.tu_png.images).toEqual({ count: 1, estimatedTokens: 400, basis: "dimensions" });
    expect(byId.tu_shot.images).toEqual({ count: 2, estimatedTokens: 2 * FIXED_IMAGE_TOKENS, basis: "fixed" });
  });

  it("scales a large image to the API's long edge and caps the estimate", () => {
    expect(estimateImageTokens(750, 100)).toBe(100);
    expect(estimateImageTokens(3136, 200)).toBe(Math.ceil((1568 * 100) / 750));
    expect(estimateImageTokens(4000, 4000)).toBe(FIXED_IMAGE_TOKENS);
  });
});

describe("result size", () => {
  it("estimates each result from its text length, adds its images once, and keeps no text", async () => {
    const body = "x".repeat(4001);
    const secret = "the-result-text-itself";
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [
        toolUse("tu_read", "Read", { file_path: "/work/repo/big.ts" }),
        toolUse("tu_shot", "mcp__browser__screenshot", {}),
        bash("tu_fail", "npm test"),
        toolUse("tu_search", "ToolSearch", { query: "select:X" }),
      ]),
      result(S, at(1), "tu_read", { content: body }),
      result(S, at(2), "tu_shot", { content: [text(`${secret}!!`), image()] }),
      result(S, at(3), "tu_fail", { isError: true, content: "Error: 12 chars" }),
      result(S, at(4), "tu_search", { content: [{ type: "tool_reference", tool_name: "X" }] }),
    ]);
    const read = await readClaudeSession(path);
    const byId = Object.fromEntries(calls(read.events).map((event) => [event.toolUseId, event]));

    expect(byId.tu_read.resultTokens).toBe(1001);
    expect(byId.tu_read.resultTokensBasis).toBe("estimated");
    // 24 characters of text is six tokens; the image adds its own estimate, not its base64 length.
    expect(byId.tu_shot.resultTokens).toBe(6 + FIXED_IMAGE_TOKENS);
    expect(byId.tu_fail.resultTokens).toBe(4);
    expect(byId.tu_search.resultTokens).toBe(0);
    expect(JSON.stringify(read.events)).not.toContain(secret);
    expect(read.events.every(isAgentEvent)).toBe(true);
  });

  it("leaves a call with no result yet without a size", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [bash("tu_lost", "sleep 999")]),
      ...message(S, at(5), "msg_2", usage(1, 0, 0, 1), [bash("tu_open", "sleep 1")]),
    ]);
    const read = await readTranscriptFile({ path, sessionId: "sess-1" });
    const emitted = calls(read.events);
    expect(emitted.map((event) => event.toolUseId)).toEqual(["tu_lost"]);
    expect(emitted[0].resultTokens).toBeUndefined();
    expect(emitted[0].resultTokensBasis).toBeUndefined();
  });
});

describe("subagents", () => {
  it("gives a subagent start and end under the parent session, linked to the spawning call", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [
        toolUse("tu_spawn", "Agent", { subagent_type: "implementer", description: "x", prompt: "y" }),
      ]),
      result(S, at(1), "tu_spawn", { content: "launched" }),
      ...message(S, at(2), "msg_2", usage(1, 0, 0, 1), [text("waiting")]),
    ]);
    const A = { sessionId: "sess-1", agentId: "a1b2" };
    await writeSubagent(
      root,
      DIR,
      "sess-1",
      "a1b2",
      [
        prompt(A, at(1)),
        ...message(A, at(5), "msg_sub", usage(2, 0, 300, 9), [toolUse("tu_sub", "Grep", { pattern: "TODO" })]),
        result(A, at(6), "tu_sub"),
        ...message(A, at(60), "msg_sub2", usage(2, 0, 400, 9), [text("report")]),
      ],
      { agentType: "implementer", toolUseId: "tu_spawn" },
    );

    const read = await readClaudeSession(path);
    const spawn = read.events.find((event) => event.toolUseId === "tu_spawn" && event.kind === "tool-call");
    expect(spawn).toMatchObject({ tool: "Agent", target: "implementer", sessionId: "sess-1" });

    const start = read.events.find((event) => event.kind === "subagent-start");
    const end = read.events.find((event) => event.kind === "subagent-end");
    expect(start).toMatchObject({ sessionId: "a1b2", parentSessionId: "sess-1", ts: at(1), toolUseId: "tu_spawn" });
    expect(end).toMatchObject({ sessionId: "a1b2", parentSessionId: "sess-1", ts: at(60) });

    const inner = read.events.find((event) => event.toolUseId === "tu_sub");
    expect(inner).toMatchObject({ sessionId: "a1b2", parentSessionId: "sess-1", target: "TODO", status: "ok" });
    expect(read.events.find((event) => event.kind === "session-start")).toMatchObject({ sessionId: "sess-1" });
  });

  it("lists each session followed by its subagent files", async () => {
    await writeLines(sessionPath(root, DIR, "sess-1"), [prompt(S, at(0))]);
    await writeSubagent(root, DIR, "sess-1", "a1", [prompt({ sessionId: "sess-1", agentId: "a1" }, at(1))], {});
    await writeLines(sessionPath(root, DIR, "sess-2"), [prompt({ sessionId: "sess-2" }, at(0))]);
    const files = await listTranscriptFiles(join(root, DIR));
    expect(files.map((file) => [file.sessionId, file.parentSessionId])).toEqual([
      ["sess-1", undefined],
      ["a1", "sess-1"],
      ["sess-2", undefined],
    ]);
  });
});

describe("workflow CLI calls", () => {
  it("extracts command and ids before reducing the command to its head", async () => {
    const command = `cd /work/repo && node mcp-server/dist/cli.js claim-task '{"project":"demo","milestone":"m1","taskId":"P1.1"}'`;
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [bash("tu_claim", command)]),
      result(S, at(1), "tu_claim"),
    ]);
    const read = await readClaudeSession(path);
    const claim = calls(read.events)[0];
    expect(claim.workflow).toEqual([{ command: "claim-task", project: "demo", milestone: "m1", task: "P1.1" }]);
    expect(claim.target).toBe("node mcp-server/dist/cli.js claim-task");
    expect(claim.commandHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(read.events)).not.toContain('"taskId"');
  });
});

describe("malformed and partial input", () => {
  it("skips and counts lines that do not parse, ignoring metadata records", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [
      ...metadata("sess-1"),
      "{truncated",
      "[1,2]",
      ...message(S, at(0), "msg_1", usage(1, 0, 0, 1), [bash("tu_1", "ls")]),
      result(S, at(1), "tu_1"),
    ]);
    const read = await readClaudeSession(path);
    expect(read.skipped).toBe(2);
    expect(calls(read.events)).toHaveLength(1);
  });

  it("holds back a final message whose call is still running, and resumes from it", async () => {
    const path = sessionPath(root, DIR, "sess-1");
    await writeLines(path, [
      prompt(S, at(0)),
      ...message(S, at(1), "msg_1", usage(1, 0, 0, 1), [bash("tu_1", "ls")]),
      result(S, at(2), "tu_1"),
      ...message(S, at(3), "msg_2", usage(5, 0, 700, 20), [text("running it"), bash("tu_2", "npm test")]),
    ]);
    const file = { path, sessionId: "sess-1" };
    const first = await readTranscriptFile(file);
    expect(calls(first.events).map((event) => event.toolUseId)).toEqual(["tu_1"]);

    await appendLines(path, [result(S, at(9), "tu_2"), ...message(S, at(10), "msg_3", usage(1, 0, 0, 1), [text("ok")])]);
    const second = await readTranscriptFile(file, { offset: first.resumeOffset });
    expect(second.messagesDeduplicated).toBe(1);
    expect(second.events.find((event) => event.kind === "session-start")).toBeUndefined();
    const resumed = calls(second.events);
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({ toolUseId: "tu_2", durationMs: 6000, status: "ok", contextSize: 705 });
    expect(second.events.find((event) => event.kind === "session-end")?.ts).toBe(at(10));
  });

  it("leaves a half-written last line for the next read", async () => {
    const path = sessionPath(root, DIR, "sess-1");
    await mkdir(join(root, DIR), { recursive: true });
    const whole = JSON.stringify(prompt(S, at(0))) + "\n";
    await writeFile(path, whole + '{"type":"assistant","mess');
    const read = await readTranscriptFile({ path, sessionId: "sess-1" });
    expect(read.skipped).toBe(0);
    expect(read.resumeOffset).toBe(Buffer.byteLength(whole));
  });

  it("stamps the host on every event", async () => {
    const path = await writeLines(sessionPath(root, DIR, "sess-1"), [prompt(S, at(0))]);
    const read = await readClaudeSession(path);
    expect(read.events.map((event) => event.kind)).toEqual(["session-start", "session-end"]);
    expect(read.events.every((event) => event.host === CLAUDE_CODE_HOST)).toBe(true);
  });
});
