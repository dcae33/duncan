import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActivityEvent, ACTIVITY_SCHEMA_VERSION } from "../activity/store";
import { entityId } from "../graph/model";
import { TRACE_SURFACE, defaultSurfaces, renderTrace, runEvals, type Surface, type SurfaceRegistry } from "../evals/run";
import { loadRows, rowsHome } from "../evals/rows";
import type { EvalRow } from "../evals/rows";
import {
  CLAIM_BEFORE_STATUS,
  anchorIds,
  belongsTo,
  checkTraceProperty,
  evaluateTrace,
  readTrace,
  traceFor,
  tracePropertyId,
  type TraceProperty,
} from "../evals/trace";
import { EVALS_HOME } from "../workspaces/evals-dirs";

const PROJECT = "ai-integrations";

function event(partial: Partial<ActivityEvent> & Pick<ActivityEvent, "ts" | "kind">): ActivityEvent {
  return { v: ACTIVITY_SCHEMA_VERSION, project: PROJECT, ...partial } as ActivityEvent;
}

/** A task that was claimed, worked and closed — the protocol followed. */
const CLEAN: ActivityEvent[] = [
  event({ ts: "2026-08-18T09:00:00.000Z", kind: "task-claimed", milestone: "clean-run", task: "P1.1" }),
  event({
    ts: "2026-08-18T09:30:00.000Z",
    kind: "task-status",
    milestone: "clean-run",
    task: "P1.1",
    meta: { status: "in_progress" },
  }),
  event({
    ts: "2026-08-18T10:00:00.000Z",
    kind: "task-status",
    milestone: "clean-run",
    task: "P1.1",
    meta: { status: "done" },
  }),
];

/**
 * The demonstration the milestone exists for: the same work, closed without ever being claimed. The
 * answer it produced is indistinguishable from the clean run's; the trace is not.
 */
const UNCLAIMED: ActivityEvent[] = [
  event({
    ts: "2026-08-18T09:30:00.000Z",
    kind: "task-status",
    milestone: "looks-fine",
    task: "P1.1",
    meta: { status: "done" },
  }),
];

describe("anchors resolve through computed identity", () => {
  it("resolves a task to the id the graph itself holds when the plan is named", () => {
    const ids = anchorIds({
      project: PROJECT,
      milestone: "workflow-evals",
      task: "P1.1",
      plan: "20260818-workflow-evals",
    });
    expect(ids.task).toBe(entityId("task", "ai-integrations/20260818-workflow-evals#P1.1"));
    expect(ids.milestone).toBe(entityId("milestone", "ai-integrations/workflow-evals"));
    expect(ids.project).toBe(entityId("project", "ai-integrations"));
  });

  it("matches spellings a string comparison would miss, because identity folds them", () => {
    const written = event({
      ts: "2026-08-18T09:00:00.000Z",
      kind: "task-claimed",
      milestone: "Workflow_Evals",
      task: "p1.1",
    });
    expect(written.milestone).not.toBe("workflow-evals");
    expect(belongsTo(written, { project: PROJECT, milestone: "workflow-evals", task: "P1.1" })).toBe(true);
  });

  it("does not match a different milestone, however similarly it reads", () => {
    expect(belongsTo(CLEAN[0], { project: PROJECT, milestone: "clean-runs" })).toBe(false);
    expect(belongsTo(CLEAN[0], { project: "other-project", milestone: "clean-run" })).toBe(false);
  });

  it("collects a milestone's task events when the anchor leaves the task open", () => {
    expect(traceFor(CLEAN, { project: PROJECT, milestone: "clean-run" })).toHaveLength(3);
    expect(traceFor(CLEAN, { project: PROJECT, milestone: "clean-run", task: "P1.2" })).toHaveLength(0);
  });

  it("orders by timestamp and breaks ties by the order the log holds", () => {
    const same = "2026-08-18T09:00:00.000Z";
    const trace = traceFor(
      [
        event({ ts: same, kind: "task-claimed", milestone: "m", task: "P1.1" }),
        event({ ts: same, kind: "task-status", milestone: "m", task: "P1.1", meta: { status: "done" } }),
      ],
      { project: PROJECT, milestone: "m" },
    );
    expect(trace.map((entry) => entry.kind)).toEqual(["task-claimed", "task-status"]);
  });
});

describe("trajectory properties", () => {
  it("passes an ordering the trace honoured", () => {
    expect(checkTraceProperty(CLAIM_BEFORE_STATUS, CLEAN).passed).toBe(true);
  });

  it("fails an ordering on every occurrence, not just the first", () => {
    const trace = [
      ...CLEAN,
      event({
        ts: "2026-08-18T11:00:00.000Z",
        kind: "task-status",
        milestone: "clean-run",
        task: "P1.2",
        meta: { status: "done" },
      }),
    ];
    const verdict = checkTraceProperty(CLAIM_BEFORE_STATUS, trace);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain("task-status at 2026-08-18T11:00:00.000Z");
    expect(verdict.detail).toContain("no task-claimed before it");
  });

  it("selects on a meta field, so a property can name one status rather than all of them", () => {
    const doneOnly: TraceProperty = {
      kind: "precedes",
      first: { kind: "task-claimed" },
      then: { kind: "task-status", meta: { status: "done" } },
    };
    expect(tracePropertyId(doneOnly)).toBe("precedes:task-claimed > task-status[status=done]");
    expect(checkTraceProperty(doneOnly, UNCLAIMED).passed).toBe(false);
    expect(checkTraceProperty(doneOnly, [UNCLAIMED[0], ...CLEAN].slice(1)).passed).toBe(true);
  });

  it("asserts presence, and names the count when the event never appears", () => {
    const filed: TraceProperty = { kind: "present", event: { kind: "plan-drift" } };
    expect(checkTraceProperty(filed, CLEAN).passed).toBe(false);
    expect(checkTraceProperty(filed, CLEAN).detail).toContain("no plan-drift in 3 event(s)");
  });

  it("asserts drift was filed when the plan was deviated from", () => {
    const deviated = event({
      ts: "2026-08-18T09:45:00.000Z",
      kind: "steer",
      milestone: "clean-run",
      task: "P1.1",
    });
    const obligation: TraceProperty = {
      kind: "present",
      event: { kind: "plan-drift" },
      whenever: { kind: "steer" },
    };

    const unfiled = [...CLEAN, deviated].sort((left, right) => (left.ts < right.ts ? -1 : 1));
    const verdict = checkTraceProperty(obligation, unfiled);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain("steer at 2026-08-18T09:45:00.000Z");
    expect(verdict.detail).toContain("no plan-drift at or after it");

    const filed = [
      ...unfiled,
      event({
        ts: "2026-08-18T09:50:00.000Z",
        kind: "plan-drift",
        milestone: "clean-run",
        task: "P1.1",
        meta: { deviation: "scope corrected" },
      }),
    ];
    expect(checkTraceProperty(obligation, filed).passed).toBe(true);
  });

  it("asserts absence, citing the event that should not be there", () => {
    const noCorrections: TraceProperty = { kind: "absent", event: { kind: "correction" } };
    expect(checkTraceProperty(noCorrections, CLEAN).passed).toBe(true);

    const corrected = [
      ...CLEAN,
      event({ ts: "2026-08-18T12:00:00.000Z", kind: "correction", milestone: "clean-run", task: "P1.1" }),
    ];
    const verdict = checkTraceProperty(noCorrections, corrected);
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain("correction at 2026-08-18T12:00:00.000Z");
  });
});

describe("evaluated cold from the recorded log", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-trace-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads a trace back out of events.jsonl with nothing re-run", async () => {
    const path = join(root, "events.jsonl");
    await writeFile(path, `${[...CLEAN, ...UNCLAIMED].map((entry) => JSON.stringify(entry)).join("\n")}\n`);

    const trace = await readTrace(path, { project: PROJECT, milestone: "clean-run", task: "P1.1" });
    expect(trace.map((entry) => entry.kind)).toEqual(["task-claimed", "task-status", "task-status"]);
    expect(checkTraceProperty(CLAIM_BEFORE_STATUS, trace).passed).toBe(true);
  });

  it("tolerates a malformed line rather than losing the whole trace", async () => {
    const path = join(root, "events.jsonl");
    await writeFile(path, `not json\n${CLEAN.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    expect(await readTrace(path, { project: PROJECT, milestone: "clean-run" })).toHaveLength(3);
  });

  it("treats a log that was never written as an empty trace", async () => {
    expect(await readTrace(join(root, "nothing.jsonl"), { project: PROJECT })).toEqual([]);
  });
});

describe("the demonstration: right answer, violated protocol", () => {
  /** The row the work was supposed to satisfy — and does. */
  const ROW: EvalRow = {
    id: "the-answer-looks-right",
    surface: "stub",
    description: "The facts the answer must carry.",
    input: { question: "what did P1.1 do?" },
    properties: [
      { kind: "contains", text: "FR-001" },
      { kind: "order", first: "FR-001", then: "plans/p.md" },
    ],
  };

  const ANSWER = "P1.1 implements FR-001, declared in plans/p.md";

  function surfaces(): SurfaceRegistry {
    const surface: Surface = { name: "stub", version: "1.0.0", async run() { return ANSWER; } };
    return new Map([["stub", surface]]);
  }

  it("passes every output property while the trace shows the work was never claimed", async () => {
    const output = await runEvals([ROW], surfaces(), { date: "2026-08-18" });
    expect(output.rows[0].passed).toBe(true);
    expect(output.totals).toEqual({ rows: 1, properties: 2, passed: 2, failed: 0, errored: 0 });

    const trajectory = evaluateTrace(UNCLAIMED, { project: PROJECT, milestone: "looks-fine", task: "P1.1" }, [
      CLAIM_BEFORE_STATUS,
    ]);
    expect(trajectory.passed).toBe(false);
    expect(trajectory.events).toBe(1);
    expect(trajectory.verdicts[0].detail).toContain("no task-claimed before it");
    expect(trajectory.ids.task).toBe(entityId("task", "ai-integrations/looks-fine#P1.1"));
  });

  it("passes both for the run that did claim, so the trace check is not simply always red", async () => {
    const output = await runEvals([ROW], surfaces(), { date: "2026-08-18" });
    const trajectory = evaluateTrace(CLEAN, { project: PROJECT, milestone: "clean-run", task: "P1.1" }, [
      CLAIM_BEFORE_STATUS,
    ]);
    expect(output.rows[0].passed).toBe(true);
    expect(trajectory.passed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The surface
// ---------------------------------------------------------------------------

/**
 * The evaluator was a library with a proven demonstration and no way into the corpus. A surface is
 * what makes a trajectory property a row anyone can write: the anchor and the recorded log go in, the
 * verdicts come back as text, and the row schema's own `contains` and `order` do the asserting.
 */
describe("the trace surface", () => {
  let root: string;
  let tracesDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "trace-surface-"));
    tracesDir = join(root, EVALS_HOME, "traces");
    await mkdir(tracesDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function fixture(name: string, events: ActivityEvent[]): Promise<string> {
    await writeFile(join(tracesDir, name), `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    return `traces/${name}`;
  }

  function surface(): Surface {
    return defaultSurfaces({ rootDir: root, version: "1.0.0" }).get(TRACE_SURFACE)!;
  }

  it("is registered beside the surfaces that were already there", () => {
    const registry = defaultSurfaces({ rootDir: root, version: "1.0.0" });
    expect([...registry.keys()].sort()).toEqual(["cli-command", "query-graph", "trace"]);
    expect(registry.get(TRACE_SURFACE)!.version).toBe("1.0.0");
  });

  it("renders the verdicts the existing property kinds can assert over", async () => {
    const log = await fixture("unclaimed.jsonl", UNCLAIMED);
    const output = await surface().run({ project: PROJECT, milestone: "looks-fine", task: "P1.1", log });

    expect(output.split("\n")[0]).toBe(
      `Trace: ai-integrations/looks-fine#P1.1 — 1 event(s) from ${log}`,
    );
    expect(output).toContain("[fail] precedes:task-claimed > task-status");
    expect(output).toContain("with no task-claimed before it");
    expect(output).toContain("Trajectory: 0 of 1 properties held");
  });

  it("goes green on the run that did claim, so the check is not simply always red", async () => {
    const log = await fixture("clean.jsonl", CLEAN);
    const output = await surface().run({ project: PROJECT, milestone: "clean-run", task: "P1.1", log });

    expect(output).toContain("[pass] precedes:task-claimed > task-status");
    expect(output).toContain("Trajectory: 1 of 1 properties held");
    expect(output).not.toContain("[fail]");
  });

  it("anchors: a log holding both runs answers for the one the row names", async () => {
    const log = await fixture("both.jsonl", [...CLEAN, ...UNCLAIMED]);

    const clean = await surface().run({ project: PROJECT, milestone: "clean-run", log });
    const unclaimed = await surface().run({ project: PROJECT, milestone: "looks-fine", log });

    expect(clean).toContain("3 event(s)");
    expect(clean).toContain("[pass]");
    expect(unclaimed).toContain("1 event(s)");
    expect(unclaimed).toContain("[fail]");
  });

  it("reads its inputs and writes nothing, including the log it was pointed at", async () => {
    const log = await fixture("unclaimed.jsonl", UNCLAIMED);
    const path = join(tracesDir, "unclaimed.jsonl");
    const before = await readFile(path, "utf-8");

    await surface().run({ project: PROJECT, milestone: "looks-fine", task: "P1.1", log });
    await surface().run({ project: PROJECT, milestone: "looks-fine", task: "P1.1", log });

    expect(await readFile(path, "utf-8")).toBe(before);
    expect(await readdir(tracesDir)).toEqual(["unclaimed.jsonl"]);
  });

  it("refuses a log outside the corpus home, whatever a row writes in the field", async () => {
    for (const log of ["../../../../etc/passwd", "/etc/passwd", "traces/../../../secrets.jsonl"]) {
      await expect(
        surface().run({ project: PROJECT, milestone: "looks-fine", log }),
      ).rejects.toThrow("must sit under domains/it/evals");
    }
  });

  it("reads a log from the row's own layer first and the engine's after, and refuses a climb out of both", async () => {
    const engineEvals = join(root, "engine", "evals");
    const ownEvals = join(root, "workspaces", "main", "evals");
    await mkdir(join(engineEvals, "traces"), { recursive: true });
    await mkdir(join(ownEvals, "traces"), { recursive: true });
    const lines = (events: ActivityEvent[]) => `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
    await writeFile(join(engineEvals, "traces", "shipped.jsonl"), lines(CLEAN));
    await writeFile(join(ownEvals, "traces", "own.jsonl"), lines(UNCLAIMED));
    const context = { evalsDirs: [ownEvals, engineEvals] };

    const own = await surface().run({ project: PROJECT, milestone: "looks-fine", log: "traces/own.jsonl" }, context);
    const shipped = await surface().run({ project: PROJECT, milestone: "clean-run", log: "traces/shipped.jsonl" }, context);
    expect(own).toContain("[fail]");
    expect(shipped).toContain("[pass]");
    await expect(surface().run({ project: PROJECT, log: "../../../secrets.jsonl" }, context)).rejects.toThrow(
      "must sit under workspaces/main/evals, engine/evals",
    );
  });

  it("refuses a row that names no log or no project, rather than answering emptily", async () => {
    await expect(surface().run({ project: PROJECT })).rejects.toThrow('needs a "log" string');
    await expect(surface().run({ log: "traces/unclaimed.jsonl" })).rejects.toThrow('needs a "project" string');
  });

  it("treats a log that was never recorded as an empty trace, which fails nothing and claims nothing", async () => {
    const output = await surface().run({ project: PROJECT, milestone: "looks-fine", log: "traces/absent.jsonl" });
    expect(output).toContain("0 event(s)");
    expect(output).toContain("Trajectory: 1 of 1 properties held");
  });

  it("renders a result the same way twice, so a delta never moves on formatting", () => {
    const result = evaluateTrace(UNCLAIMED, { project: PROJECT, milestone: "looks-fine", task: "P1.1" }, [
      CLAIM_BEFORE_STATUS,
    ]);
    expect(renderTrace(result, "traces/x.jsonl")).toBe(renderTrace(result, "traces/x.jsonl"));
  });
});

/**
 * The demonstration is now a corpus citizen: the class it stands for — output green, trajectory red —
 * is guarded by the baseline from here on rather than by a test nobody re-runs against the product.
 */
describe("the demonstration as a shipped row", () => {
  const REPO_ROOT = join(__dirname, "..", "..", "..");
  const ROW_ID = "trace-unclaimed-status-caught";

  it("runs through eval-run against its committed fixture and passes", async () => {
    const { rows, errors } = await loadRows(rowsHome(REPO_ROOT));
    expect(errors).toEqual([]);

    const row = rows.find((candidate) => candidate.id === ROW_ID);
    expect(row).toBeDefined();
    expect(row!.surface).toBe(TRACE_SURFACE);

    const record = await runEvals([row!], defaultSurfaces({ rootDir: REPO_ROOT }), { date: "2026-08-18" });
    expect(record.rows[0].error).toBeUndefined();
    expect(record.rows[0].verdicts.filter((verdict) => !verdict.passed)).toEqual([]);
    expect(record.rows[0].passed).toBe(true);
  });

  it("ships the fixture beside the rows, holding the recorded run and nothing else", async () => {
    const path = join(REPO_ROOT, EVALS_HOME, "traces", "unclaimed-task.jsonl");
    const lines = (await readFile(path, "utf-8")).trim().split("\n");

    expect(lines).toHaveLength(1);
    const recorded = JSON.parse(lines[0]);
    expect(recorded.kind).toBe("task-status");
    expect(recorded.meta.status).toBe("done");
    expect(recorded.milestone).toBe("looks-fine");
  });

  it("leaves every other row where it was", async () => {
    const { rows } = await loadRows(rowsHome(REPO_ROOT));
    const others = rows.filter((row) => row.id !== ROW_ID);
    expect(others.length).toBeGreaterThan(10);
    expect(others.every((row) => row.surface !== TRACE_SURFACE)).toBe(true);
  });
});
