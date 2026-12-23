import {
  AGENT_EVENT_FIELDS,
  AGENT_EVENT_KINDS,
  AGENT_EVENT_SCHEMA_VERSION,
  type AgentEvent,
  dedupKeyOf,
  isAgentEvent,
  validateAgentEvent,
  workflowCallsOf,
} from "../metrics/agent-event";
import { DATA_POINTS, REVIEW_AFTER_DAYS, reviewDateOf } from "../metrics/data-points";
import { REPORT_SECTIONS } from "../metrics/report/index";
import { commandTarget } from "../utils/command-target";

const toolCall: AgentEvent = {
  v: AGENT_EVENT_SCHEMA_VERSION,
  kind: "tool-call",
  host: "test-host",
  sessionId: "s1",
  ts: "2026-10-13T09:00:00.000Z",
  cwd: "/work",
  tool: "Read",
  target: "/work/README.md",
  tokens: { input: 3, cacheRead: 1000, cacheCreation: 50, output: 20 },
  contextSize: 1053,
  images: { count: 1, estimatedTokens: 1600, basis: "fixed" },
  resultTokens: 1850,
  resultTokensBasis: "estimated",
  durationMs: 12,
  status: "ok",
  messageId: "msg_1",
  toolUseId: "tu_1",
};

describe("validateAgentEvent", () => {
  it("accepts a complete tool call and each boundary kind", () => {
    expect(validateAgentEvent(toolCall)).toBeNull();
    for (const kind of ["session-start", "session-end", "subagent-start", "subagent-end"] as const) {
      expect(
        validateAgentEvent({ v: 1, kind, host: "h", sessionId: "s", parentSessionId: "p", ts: toolCall.ts }),
      ).toBeNull();
    }
    expect(validateAgentEvent({ v: 1, kind: "message", host: "h", sessionId: "s", ts: toolCall.ts, messageId: "m" })).toBeNull();
    expect(isAgentEvent(toolCall)).toBe(true);
  });

  it.each([
    ["v", { v: "1" }],
    ["kind", { kind: "tool-result" }],
    ["host", { host: "" }],
    ["sessionId", { sessionId: undefined }],
    ["ts", { ts: "yesterday" }],
    ["tool", { tool: undefined }],
    ["toolUseId", { toolUseId: undefined }],
    ["status", { status: "failed" }],
    ["durationMs", { durationMs: -1 }],
    ["contextSize", { contextSize: "big" }],
    ["resultTokens", { resultTokens: -5 }],
    ["resultTokens", { resultTokens: "1200" }],
    ["resultTokensBasis", { resultTokensBasis: "measured" }],
    ["target", { target: 7 }],
    ["tokens.cacheRead", { tokens: { input: 1, cacheCreation: 0, output: 1 } }],
    ["images.basis", { images: { count: 1, estimatedTokens: 10, basis: "guess" } }],
    ["workflow.0.command", { workflow: [{ project: "x" }] }],
    ["workflow.1.task", { workflow: [{ command: "claim-task" }, { command: "update-status", task: 3 }] }],
    ["workflow.0.handoff", { workflow: [{ command: "resume", handoff: true }] }],
    ["workflow", { workflow: { command: "claim-task" } }],
    ["workflow", { workflow: [] }],
  ])("rejects a malformed %s, naming it", (field, change) => {
    const problem = validateAgentEvent({ ...toolCall, ...change });
    expect(problem?.field).toBe(field);
    expect(isAgentEvent({ ...toolCall, ...change })).toBe(false);
  });

  it("requires the message id on a message, and refuses what is not an object", () => {
    expect(validateAgentEvent({ v: 1, kind: "message", host: "h", sessionId: "s", ts: toolCall.ts })?.field).toBe(
      "messageId",
    );
    expect(validateAgentEvent(null)?.field).toBe("(record)");
    expect(validateAgentEvent([toolCall])?.field).toBe("(record)");
  });

  it("leaves fields it does not know alone, so a newer writer's lines still read", () => {
    expect(validateAgentEvent({ ...toolCall, laterField: { any: "shape" } })).toBeNull();
  });
});

describe("the data-point registry", () => {
  it("has an entry for every record field, so no field arrives without a date", () => {
    const registered = new Set(DATA_POINTS.map((point) => point.name));
    expect(AGENT_EVENT_FIELDS.filter((field) => !registered.has(field))).toEqual([]);
    expect(AGENT_EVENT_FIELDS).toContain("toolUseId");
  });

  it("has an entry for every event kind, the message kind included", () => {
    const registered = new Set(DATA_POINTS.map((point) => point.name));
    expect(AGENT_EVENT_KINDS.filter((kind) => !registered.has(`kind:${kind}`))).toEqual([]);
    expect(registered.has("kind:message")).toBe(true);
  });

  it("dates every capture entry from its own introduction, reviewed sixty days on", () => {
    expect(REVIEW_AFTER_DAYS).toBe(60);
    expect(reviewDateOf("2026-10-13")).toBe("2026-12-12");
    const laterFields: Record<string, string> = {
      resultTokens: "2026-10-14",
      resultTokensBasis: "2026-10-14",
      "workflow.handoff": "2026-10-16",
    };
    const capture = DATA_POINTS.filter((point) => !/^(section|snapshot):/.test(point.name));
    for (const point of capture) {
      expect(point.introduced).toBe(laterFields[point.name] ?? "2026-10-13");
      expect(point.review).toBe(reviewDateOf(point.introduced));
      expect(point.owner).toBe("capture");
    }
    expect(new Set(DATA_POINTS.map((point) => point.name)).size).toBe(DATA_POINTS.length);
  });

  it("registers the workflow call's handoff id with schema version 4", () => {
    expect(AGENT_EVENT_SCHEMA_VERSION).toBe(4);
    expect(DATA_POINTS.find((point) => point.name === "workflow.handoff")).toMatchObject({
      introduced: "2026-10-16",
      review: "2026-12-15",
      owner: "capture",
    });
  });

  it("has an entry for every report section, owned by it, and for the snapshot's usage block", () => {
    const byName = new Map(DATA_POINTS.map((point) => [point.name, point]));
    const later = ["context", "review"];
    for (const section of REPORT_SECTIONS) {
      const point = byName.get(`section:${section}`);
      const introduced = section === "hours" ? "2026-11-16" : later.includes(section) ? "2026-10-15" : "2026-10-14";
      expect(point).toMatchObject({ owner: section, introduced });
      expect(point?.review).toBe(reviewDateOf(point?.introduced as string));
    }
    expect(byName.get("snapshot:usage")).toMatchObject({ owner: "snapshot-metrics", introduced: "2026-10-15", review: "2026-12-14" });
  });
});

describe("commandTarget", () => {
  const secret = "s3cr3t-TOKEN-value";

  it.each([
    ["git status --short", "git status"],
    ["cd /work/repo && git log --oneline -3", "git log"],
    ["cd /work/repo\nnode mcp-server/dist/cli.js validate '{}'", "node mcp-server/dist/cli.js validate"],
    ["cd /work/repo", "cd"],
    [`node mcp-server/dist/cli.js claim-task '{"project":"x","taskId":"P1.1"}'`, "node mcp-server/dist/cli.js claim-task"],
    ["cd codebases/x/mcp-server && npx jest agent-event-schema", "npx jest agent-event-schema"],
    ["npm run build", "npm run build"],
    ["python3 - <<'EOF'", "python3"],
    [`curl -H "Authorization: Bearer ${secret}" https://api.example.test`, "curl"],
    [`API_KEY=${secret} ./deploy.sh`, "./deploy.sh"],
    [`export TOKEN=${secret}`, "export"],
  ])("reduces %s to its head", (command, head) => {
    expect(commandTarget(command).head).toBe(head);
  });

  it("never returns the full text, and hashes it stably", () => {
    const command = `shop-login --password '${secret}' && curl -u admin:${secret} https://host`;
    const result = commandTarget(command);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(commandTarget(command).hash).toBe(result.hash);
    expect(commandTarget(`${command} `).hash).not.toBe(result.hash);
  });
});

describe("workflowCallsOf", () => {
  it("reads the command and the ids a workflow CLI call carries", () => {
    expect(
      workflowCallsOf(
        `cd /root && node mcp-server/dist/cli.js claim-task '{"project":"demo","milestone":"m1","taskId":"P1.2"}'`,
      ),
    ).toEqual([{ command: "claim-task", project: "demo", milestone: "m1", task: "P1.2" }]);
    expect(
      workflowCallsOf(`node dist/cli.js update-status '{"project":"demo","milestone":"m1","taskId":"P1.2","status":"done"}'`),
    ).toEqual([{ command: "update-status", project: "demo", milestone: "m1", task: "P1.2", status: "done" }]);
  });

  it("reads every call a chained command makes, each with its own argument", () => {
    const command =
      `node mcp-server/dist/cli.js update-status '{"project":"demo","milestone":"m1","taskId":"P1.1","status":"done"}' >/dev/null` +
      ` && node mcp-server/dist/cli.js claim-task '{"project":"demo","milestone":"m1","taskId":"P1.2"}' | jq .task` +
      `; node mcp-server/dist/cli.js milestones '{}'`;
    expect(workflowCallsOf(command)).toEqual([
      { command: "update-status", project: "demo", milestone: "m1", task: "P1.1", status: "done" },
      { command: "claim-task", project: "demo", milestone: "m1", task: "P1.2" },
      { command: "milestones" },
    ]);
  });

  it("keeps the command name when the argument is not inline JSON, and ignores other programs", () => {
    expect(workflowCallsOf(`node mcp-server/dist/cli.js complete "$(cat args.json)"`)).toEqual([{ command: "complete" }]);
    expect(workflowCallsOf("node scripts/build.js claim-task")).toEqual([]);
    expect(workflowCallsOf("git status")).toEqual([]);
  });
});

describe("dedupKeyOf", () => {
  it("keys calls by tool-use id, starts once per session, and ends by time", () => {
    expect(dedupKeyOf(toolCall)).toBe(dedupKeyOf({ ...toolCall, durationMs: 99 }));
    const start: AgentEvent = { v: 1, kind: "session-start", host: "h", sessionId: "s1", ts: toolCall.ts };
    expect(dedupKeyOf(start)).toBe(dedupKeyOf({ ...start, ts: "2026-10-13T10:00:00.000Z" }));
    const end: AgentEvent = { ...start, kind: "session-end" };
    expect(dedupKeyOf(end)).not.toBe(dedupKeyOf({ ...end, ts: "2026-10-13T10:00:00.000Z" }));
  });
});
