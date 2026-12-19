import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent, type AgentEventWorkflow } from "../metrics/agent-event";
import { attributeEvents } from "../metrics/attribution";
import type { ReportFilters, ReportRow, SectionContext } from "../metrics/report/index";
import { isGateHead, qualitySection, stepsSection } from "../metrics/report/steps";

/**
 * One session over two milestones of alpha. m1 is closed in the ledger with a superseded task; m2 is
 * still open, known only from its milestone state. The activity log holds corrections, a take-over
 * and a task claimed twice; one annotation mark records m1 and another records no milestone.
 */
let root: string;
let seq = 0;

function event(minute: number, extra: Partial<AgentEvent> = {}): AgentEvent {
  seq++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId: "s1",
    ts: new Date(Date.UTC(2026, 9, 1, 9, minute)).toISOString(),
    tool: "Bash",
    toolUseId: `tu_${seq}`,
    messageId: `msg_${seq}`,
    status: "ok",
    ...extra,
  };
}
const flow = (command: string, milestone: string, task: string, status?: string): AgentEventWorkflow => ({
  command,
  project: "alpha",
  milestone,
  task,
  ...(status ? { status } : {}),
});

const EVENTS: AgentEvent[] = [
  event(1, { workflow: [flow("claim-task", "m1", "P1.1")], contextSize: 1000 }),
  event(2, { tool: "Read", target: "/x", contextSize: 3000, messageId: "msg_shared" }),
  event(2, { workflow: [flow("update-status", "m1", "P1.1", "done")], messageId: "msg_shared" }),
  event(3, { workflow: [flow("claim-task", "m1", "P1.2")], contextSize: 5000 }),
  event(4, { target: "npm run check:ci", commandHash: "h1", status: "error" }),
  event(5, { target: "npx jest", commandHash: "h2", status: "ok" }),
  event(6, { target: "git push", commandHash: "h3", status: "error" }),
  event(7, { workflow: [flow("claim-task", "m2", "P1.1")], contextSize: 2000 }),
];

const activity = [
  { v: 1, ts: "2026-10-01T09:00:00Z", kind: "task-claimed", project: "alpha", milestone: "m1", task: "P1.1" },
  { v: 1, ts: "2026-10-01T09:30:00Z", kind: "task-claimed", project: "alpha", milestone: "m1", task: "P1.1" },
  { v: 1, ts: "2026-10-01T09:03:00Z", kind: "task-claimed", project: "alpha", milestone: "m1", task: "P1.2" },
  { v: 1, ts: "2026-10-01T09:10:00Z", kind: "correction", project: "alpha", milestone: "m1" },
  { v: 1, ts: "2026-10-01T09:11:00Z", kind: "correction", project: "alpha", milestone: "m1" },
  { v: 1, ts: "2026-10-01T09:12:00Z", kind: "take-over", project: "alpha", milestone: "m1" },
  { v: 1, ts: "2026-10-01T09:40:00Z", kind: "correction", project: "alpha", milestone: "m2" },
  { v: 1, ts: "2026-11-05T09:00:00Z", kind: "correction", project: "alpha", milestone: "m2" },
];

const LEDGER = `project: alpha
milestones:
  - name: m1
    started: 2026-10-01
    completed: 2026-10-01
    status: done
    outcome: completed
    plan: 20261001-m1.md
    tasks:
      P1.1:
        status: done
        name: one
      P1.2:
        status: superseded
        name: two
        reason: replaced
`;

const M2_STATE = `milestone: m2
tasks:
  P1.1:
    status: in_progress
  P1.2:
    status: superseded
`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "usage-report-steps-"));
  const state = join(root, "domains", "it", "projects", "alpha", "state");
  await mkdir(join(state, "milestones"), { recursive: true });
  await writeFile(join(state, "history.yaml"), LEDGER);
  await writeFile(join(state, "milestones", "m2.yaml"), M2_STATE);
  await mkdir(join(root, "assistant", "activity"), { recursive: true });
  await writeFile(join(root, "assistant", "activity", "events.jsonl"), activity.map((a) => JSON.stringify(a)).join("\n") + "\n");
  await mkdir(join(root, "assistant", "annotations"), { recursive: true });
  await writeFile(join(root, "assistant", "annotations", "a.json"), JSON.stringify({ id: "a", project: "alpha", milestone: "m1", note: "x" }));
  await writeFile(join(root, "assistant", "annotations", "b.json"), JSON.stringify({ id: "b", project: "alpha", note: "y" }));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function contextOf(filters: ReportFilters = {}): SectionContext {
  const window = attributeEvents(EVENTS, { plans: { alpha: { m1: ["P1.1", "P1.2"], m2: ["P1.1", "P1.2"] } } }).events;
  return {
    events: window.filter((e) => filters.milestone === undefined || e.attribution.milestone === filters.milestone),
    window,
    shares: { events: { attributed: 1, unattributed: 0 }, tokens: { attributed: 1, unattributed: 0 } },
    filters,
    rootDir: root,
    projectsDir: join(root, "domains", "it", "projects"),
  };
}

const figures = (rows: ReportRow[], milestone: string) =>
  Object.fromEntries(rows.filter((row) => row.milestone === milestone).map((row) => [row.signal, [row.count, row.source]]));

describe("steps", () => {
  it("states the context size at each workflow call, median and maximum per command", () => {
    const draft = stepsSection(contextOf());
    expect(draft.basis).toBe("measured");
    expect(draft.rows).toEqual([
      { command: "claim-task", calls: 3, median: 2000, max: 5000 },
      // The update-status call was the second call of its message, which carried the size.
      { command: "update-status", calls: 1, median: 3000, max: 3000 },
    ]);
  });
});

describe("quality", () => {
  it("joins activity, ledger, milestone state, gate failures and marks per milestone, naming each source", async () => {
    const draft = await qualitySection(contextOf({ until: "2026-11-01" }));
    expect(figures(draft.rows, "m1")).toEqual({
      corrections: [2, "activity log: correction"],
      "take-overs": [1, "activity log: take-over"],
      "reopened tasks": [1, "activity log: task-claimed more than once"],
      "superseded tasks": [1, "ledger"],
      "superseded milestone": [0, "ledger: outcome"],
      "closed as proven": [1, "ledger"],
      "closed as proven, found wrong later": [0, "state/found-later.yaml"],
      "found wrong later, without a task": [0, "state/found-later.yaml"],
      "gate failures": [1, "agent events: test, build or check command with status error"],
      "annotation marks": [1, "assistant/annotations"],
    });
    expect(figures(draft.rows, "m2")).toEqual({
      corrections: [1, "activity log: correction"],
      "take-overs": [0, "activity log: take-over"],
      "reopened tasks": [0, "activity log: task-claimed more than once"],
      "superseded tasks": [1, "milestone state"],
      "superseded milestone": [null, "not closed: no ledger entry"],
      "closed as proven": [0, "milestone state"],
      "closed as proven, found wrong later": [0, "state/found-later.yaml"],
      "found wrong later, without a task": [0, "state/found-later.yaml"],
      "gate failures": [0, "agent events: test, build or check command with status error"],
      "annotation marks": [null, "assistant/annotations: marks record no milestone"],
    });
    const unmeasured = draft.rows.filter((row) => row.basis === "unmeasured").map((row) => row.signal);
    expect(unmeasured).toEqual(["superseded milestone", "annotation marks"]);
    expect(draft.notes).toContain("annotation marks without a milestone: alpha 1 (not attributable to a milestone)");
  });

  it("covers only the filtered milestone, and ranks milestones within each signal for the cap", async () => {
    const one = await qualitySection(contextOf({ milestone: "m2" }));
    expect(new Set(one.rows.map((row) => row.milestone))).toEqual(new Set(["m2"]));
    // Without the window bound, the November correction counts too.
    expect(figures(one.rows, "m2").corrections).toEqual([2, "activity log: correction"]);

    const both = await qualitySection(contextOf());
    expect(both.groupBy).toEqual(["signal"]);
    expect(both.rows.filter((row) => row.signal === "superseded milestone").map((row) => row.milestone)).toEqual(["m1", "m2"]);
  });

  it("recognizes test, build and check heads as gates", () => {
    for (const head of ["npm test", "npx jest", "npm run check:ci", "npm run build", "npx tsc", "ng lint", "node mcp-server/dist/cli.js validate", "npm run test:e2e", "npm run format:check"]) {
      expect(isGateHead(head)).toBe(true);
    }
    for (const head of ["git push", "npm run", "npm run start", "ls", "node scripts/tester.js"]) {
      expect(isGateHead(head)).toBe(false);
    }
  });
});
