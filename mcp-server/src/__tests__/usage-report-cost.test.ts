import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendAgentEvents } from "../metrics/agent-event-store";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent, type AgentEventWorkflow } from "../metrics/agent-event";
import { attributeEvents } from "../metrics/attribution";
import { costSection, imagesSection, phaseOf, subagentsSection } from "../metrics/report/cost";
import { type ReportRow, type SectionContext, buildUsageReport, renderUsageReportText } from "../metrics/report/index";

/**
 * One milestone, alpha/m1, over two phases. The main session claims P1.1, reads, closes it, answers
 * once with no task open, claims P2.1 and spawns a subagent that reads two screenshots and runs a
 * command under the inherited task. Another session in the same window has no project at all.
 */
let seq = 0;
function event(sessionId: string, second: number, input: number, extra: Partial<AgentEvent> = {}): AgentEvent {
  seq++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId,
    ts: new Date(Date.UTC(2026, 9, 1, 9, 0, second)).toISOString(),
    cwd: "/work",
    tool: "Read",
    toolUseId: `tu_${seq}`,
    tokens: { input, cacheRead: 0, cacheCreation: 0, output: 0 },
    ...extra,
  };
}
const call = (command: string, task: string, status?: string): Partial<AgentEvent> => ({
  tool: "Bash",
  workflow: [{ command, project: "alpha", milestone: "m1", task, ...(status ? { status } : {}) } as AgentEventWorkflow],
});
const message = (id: string): Partial<AgentEvent> => ({ kind: "message", tool: undefined, toolUseId: undefined, messageId: id });

const EVENTS: AgentEvent[] = [
  event("main", 1, 10, { ...call("claim-task", "P1.1"), tokens: { input: 10, cacheRead: 80, cacheCreation: 5, output: 5 } }),
  event("main", 2, 50, { target: "/work/codebases/alpha/a.ts" }),
  event("main", 3, 10, call("update-status", "P1.1", "done")),
  event("main", 4, 30, message("m-idle")),
  event("main", 5, 20, call("claim-task", "P2.1")),
  event("main", 6, 40, { tool: "Agent", target: "implementer" }),
  event("sub", 7, 20000, {
    parentSessionId: "main",
    tool: "Read",
    target: "/work/shot.png",
    images: { count: 2, estimatedTokens: 3200, basis: "fixed" },
  }),
  event("sub", 8, 300, { parentSessionId: "main", tool: "Bash", target: "npm test" }),
  event("main", 9, 60, message("m-end")),
  event("other", 10, 1000, { cwd: "/tmp" }),
];

function contextOf(): SectionContext {
  const window = attributeEvents(EVENTS, { plans: { alpha: { m1: ["P1.1", "P1.2", "P2.1"] } }, projects: ["alpha"] }).events;
  const total = window.reduce((sum, e) => sum + (e.tokens ? e.tokens.input + e.tokens.cacheRead + e.tokens.cacheCreation + e.tokens.output : 0), 0);
  return {
    events: window.filter((e) => e.attribution.milestone === "m1"),
    window,
    shares: { events: { attributed: 0.9, unattributed: 0.1 }, tokens: { attributed: 1 - 1000 / total, unattributed: 1000 / total } },
    filters: { milestone: "m1" },
    rootDir: "/work",
    projectsDir: "/work/domains/it/projects",
  };
}

const list = (rows: ReportRow[], by: string) =>
  Object.fromEntries(rows.filter((row) => row.by === by).map((row) => [row.key, row.total]));

describe("cost", () => {
  const draft = costSection(contextOf());

  it("breaks the milestone down by task, with the stretch between tasks as its own row", () => {
    expect(list(draft.rows, "task")).toEqual({ "P2.1": 20420, "P1.1": 160, "(no task open)": 30 });
    expect(list(draft.rows, "milestone")).toEqual({ m1: 20610 });
  });

  it("breaks it down by phase, and every breakdown sums to the total", () => {
    expect(list(draft.rows, "phase")).toEqual({ "2": 20420, "1": 160, "(no task open)": 30 });
    const total = draft.rows.find((row) => row.by === "total");
    expect(total).toMatchObject({ input: 20520, cacheRead: 80, cacheCreation: 5, output: 5, total: 20610 });
    for (const by of ["project", "milestone", "task", "phase"]) {
      const sum = Object.values(list(draft.rows, by)).reduce((a, b) => (a as number) + (b as number), 0);
      expect(sum).toBe(20610);
    }
    const p1 = draft.rows.find((row) => row.by === "task" && row.key === "P1.1");
    expect(p1?.share).toBeCloseTo(160 / 20610);
  });

  it("counts the messages that made workflow calls per command", () => {
    expect(list(draft.rows, "command")).toEqual({ "claim-task": 120, "update-status": 10 });
  });

  it("always states the unattributed share, which a project filter would otherwise hide", () => {
    expect(draft.basis).toBe("measured");
    expect(draft.rows[0].windowUnattributedShare).toBeCloseTo(1000 / 21610);
    expect(draft.notes[0]).toBe("unattributed: 4.6% of the window's tokens have no project");
  });

  it("lists tokens by basis per project, summing to the project rows, with the carried share in one note", () => {
    const named = (command: string, project: string): Partial<AgentEvent> => ({
      tool: "Bash",
      workflow: [{ command, project } as AgentEventWorkflow],
    });
    const events = [
      event("k", 1, 1),
      event("k", 2, 2, named("create-plan", "alpha")),
      event("k", 3, 4),
      event("k", 4, 8, { target: "/work/codebases/beta/a.ts" }),
      event("main", 5, 16, call("claim-task", "P1.1")),
      event("sub", 6, 32, { parentSessionId: "main" }),
      event("h", 7, 64, { tool: "Bash", workflow: [{ command: "resume", project: "alpha", milestone: "m1", handoff: "h-aaaaaa" }] }),
      event("none", 8, 128),
    ];
    const activity = [
      { v: 1 as const, ts: "2026-10-01T08:00:00.000Z", kind: "session-handoff", project: "alpha", milestone: "m1", task: "P1.1", meta: { handoffId: "h-aaaaaa" } },
    ];
    const window = attributeEvents(events, { plans: { alpha: { m1: ["P1.1"] } }, projects: ["alpha", "beta"], activity }).events;
    const drafted = costSection({ ...contextOf(), events: window, window, shares: { events: { attributed: 0, unattributed: 0 }, tokens: { attributed: 0, unattributed: 0 } } });
    const byBasis = Object.fromEntries(
      drafted.rows.filter((row) => row.by === "basis").map((row) => [`${row.project}:${row.key}`, row.total]),
    );
    expect(byBasis).toEqual({
      "alpha:opening": 1,
      "alpha:kept": 6,
      "beta:path": 8,
      "alpha:claim": 16,
      "alpha:inherited": 32,
      "alpha:handoff": 64,
      "(unattributed):unattributed": 128,
    });
    for (const row of drafted.rows.filter((r) => r.by === "project")) {
      const sum = drafted.rows
        .filter((r) => r.by === "basis" && r.project === row.project)
        .reduce((all, r) => all + (r.total as number), 0);
      expect(sum).toBe(row.total);
    }
    expect(drafted.notes[1]).toBe(
      "carried: 2.7% of the window's tokens rest on a kept or opening project, not a claim, handoff or path",
    );
  });

  it("reads the phase from a task id", () => {
    expect(phaseOf("P2.3")).toBe("2");
    expect(phaseOf("T10.1")).toBe("10");
    expect(phaseOf("setup")).toBeUndefined();
  });
});

describe("images", () => {
  it("counts images and their estimated tokens per milestone, with their share of input", () => {
    const draft = imagesSection(contextOf());
    expect(draft.basis).toBe("estimated");
    expect(draft.rows).toEqual([
      { list: "total", images: 2, imageTokens: 3200, inputShare: 3200 / 20605 },
      { list: "milestones", project: "alpha", milestone: "m1", images: 2, imageTokens: 3200, inputShare: 3200 / 20605 },
    ]);
  });
});

describe("subagents", () => {
  it("states subagent tokens per parent token, with the subagent's tokens under its inherited milestone", () => {
    const draft = subagentsSection(contextOf());
    const parent = 10 + 80 + 5 + 5 + 50 + 10 + 30 + 20 + 40 + 60;
    expect(draft.rows).toEqual([
      { list: "total", subagents: 1, subagentTokens: 20300, parentTokens: parent, multiplier: 20300 / parent },
      { list: "milestones", project: "alpha", milestone: "m1", subagents: 1, subagentTokens: 20300, parentTokens: parent, multiplier: 20300 / parent },
    ]);
    const sub = contextOf().events.filter((e) => e.sessionId === "sub");
    expect(sub.map((e) => [e.attribution.task, e.attribution.basis])).toEqual([
      ["P2.1", "inherited"],
      ["P2.1", "inherited"],
    ]);
  });
});

describe("cost by basis in a report", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "usage-report-basis-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("carries the basis rows in both formats", async () => {
    await appendAgentEvents(join(root, "store"), [
      event("k", 1, 5),
      event("k", 2, 7, { tool: "Bash", workflow: [{ command: "create-plan", project: "alpha" }] }),
      event("k", 3, 9),
    ]);
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir: join(root, "store"),
      sections: ["cost"],
      noImport: true,
      sources: { projects: ["alpha"] },
    });
    const rows = report.sections.cost?.rows.filter((row) => row.by === "basis") ?? [];
    expect(rows.map((row) => [row.project, row.key, row.total])).toEqual([
      ["alpha", "kept", 16],
      ["alpha", "opening", 5],
    ]);
    expect(renderUsageReportText(report)).toMatch(/by=basis[\s\S]*kept/);
  });
});
