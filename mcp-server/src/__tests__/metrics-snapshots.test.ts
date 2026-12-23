import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The config mock the projects-reading test files share: capture's module graph reaches
 * `config.ts` through the validate engine, and `import.meta` cannot load under the test
 * transform. The getter over a mutable root is the core tests' pattern — most tests leave it at
 * /nonexistent (ambient reads must find nothing), and the completion-hook tests point it at their
 * fixture, since completeCore and snapshotOnComplete resolve the ambient config by design.
 */
let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { METRICS_SCHEMA_VERSION, appendSnapshot, readSnapshots } from "../metrics/snapshots";
import { backfillFromRecorded, captureSnapshot, snapshotOnComplete } from "../metrics/capture";
import { AGENT_EVENTS_DIR } from "../metrics/agent-event-store";
import { at, bash, message, prompt, result, sessionPath, text, usage, writeLines } from "./helpers/claude-transcript";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "metrics-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const storePath = (): string => join(home, "assistant", "metrics", "snapshots.jsonl");
const projectsDir = (): string => join(home, "domains", "it", "projects");

describe("the snapshot store", () => {
  it("round-trips a record, stamped", async () => {
    const ok = await appendSnapshot(storePath(), {
      ts: "2026-08-20T09:00:00.000Z",
      trigger: "on-demand",
      tests: { cases: 1341 },
      missing: ["graph"],
    });
    expect(ok).toBe(true);

    const { snapshots, skipped } = await readSnapshots(storePath());
    expect(skipped).toBe(0);
    expect(snapshots).toEqual([
      {
        v: METRICS_SCHEMA_VERSION,
        ts: "2026-08-20T09:00:00.000Z",
        trigger: "on-demand",
        tests: { cases: 1341 },
        missing: ["graph"],
      },
    ]);
  });

  it("skips and counts a malformed line without poisoning the read", async () => {
    await appendSnapshot(storePath(), { ts: "2026-08-20T09:00:00.000Z", trigger: "wrap-up", missing: [] });
    const raw = await readFile(storePath(), "utf-8");
    await writeFile(storePath(), `${raw}not json\n{"ts":"x","trigger":"on-demand"}\n`, "utf-8");

    const { snapshots, skipped } = await readSnapshots(storePath());
    expect(snapshots).toHaveLength(1);
    expect(skipped).toBe(2);
  });
});

describe("capture isolates its sources", () => {
  it("names the unreadable sources and keeps every readable one", async () => {
    // A root with only a questions store and an event log: the graph index, the tests tree, the
    // projects directory (validate, milestones) are all absent and must be named — while
    // questions, activity, routing and the (empty) corpus stand.
    await mkdir(join(home, "assistant", "activity"), { recursive: true });
    await writeFile(
      join(home, "assistant", "activity", "questions.jsonl"),
      `${JSON.stringify({ v: 1, ts: "2026-08-19T18:00:00Z", question: "q one", source: "query-graph", matched: 0, total: 0 })}\n` +
        `${JSON.stringify({ v: 1, ts: "2026-08-19T18:01:00Z", question: "q two", source: "query-graph", matched: 4, total: 40 })}\n` +
        `${JSON.stringify({ v: 1, ts: "2026-08-19T18:02:00Z", question: "q three", source: "wrap-up" })}\n`,
      "utf-8",
    );
    await writeFile(
      join(home, "assistant", "activity", "events.jsonl"),
      `${JSON.stringify({ v: 1, ts: "2026-08-19T10:00:00Z", kind: "task-claimed", project: "demo" })}\n` +
        `${JSON.stringify({ v: 1, ts: "2026-08-19T10:10:00Z", kind: "task-status", project: "demo" })}\n` +
        `${JSON.stringify({ v: 1, ts: "2026-08-19T10:20:00Z", kind: "routed-run", project: "demo" })}\n`,
      "utf-8",
    );

    const record = await captureSnapshot({
      rootDir: home,
      projectsDir: projectsDir(),
      trigger: "on-demand",
      ts: "2026-08-20T09:00:00.000Z",
    });

    // No agent-event store either, so no usage block.
    expect(record.missing.sort()).toEqual(["graph", "milestones", "tests", "usage", "validate"]);
    expect(record.questions).toEqual({ count: 3, matchedRate: 0.5 });
    expect(record.activity?.byProject).toEqual({ demo: expect.any(Number) });
    expect(record.routing).toEqual({ routedRuns: 1, escalations: 0 });
    // An absent corpus reads as empty rather than an error, exactly as the corpus loader documents.
    expect(record.corpus).toMatchObject({ rows: 0, passed: 0, failed: 0 });
  });

  it("captures every section from a root that carries every source", async () => {
    const { openGraphDb, persistGraph, GRAPH_DB_PATH } = await import("../graph/store");
    const { entityId, makeEntity, makeRelation } = await import("../graph/model");

    const indexPath = join(home, GRAPH_DB_PATH);
    await mkdir(join(home, "assistant", "graph"), { recursive: true });
    const db = openGraphDb(indexPath);
    persistGraph(db, {
      entities: [
        makeEntity({ type: "task", name: "demo/20260820-demo#P1.1", source: "plans/p.md" }),
        makeEntity({ type: "fr", name: "demo/demo#FR-001", source: "specs/s.md" }),
      ],
      relations: [
        makeRelation({
          from: entityId("task", "demo/20260820-demo#P1.1"),
          to: entityId("fr", "demo/demo#FR-001"),
          predicate: "implements",
          source: "plans/p.md",
        }),
      ],
      aliases: [{ alias: "P1.1", entityId: entityId("task", "demo/20260820-demo#P1.1"), source: "plans/p.md" }],
    });
    db.close();

    await mkdir(join(home, "mcp-server", "src", "__tests__"), { recursive: true });
    await writeFile(
      join(home, "mcp-server", "src", "__tests__", "sample.test.ts"),
      `it("one", () => {});\n  test.each([1])("two", () => {});\n`,
      "utf-8",
    );

    const demo = join(projectsDir(), "demo");
    await mkdir(join(demo, "state"), { recursive: true });
    await writeFile(join(demo, "project.md"), "# demo\n", "utf-8");
    await writeFile(
      join(demo, "state", "history.yaml"),
      "project: demo\nmilestones:\n  - name: m1\n    started: 2026-08-01\n    completed: 2026-08-02\n    status: done\n    plan: 20260801-m1.md\n    tasks: {}\n",
      "utf-8",
    );

    await mkdir(join(home, AGENT_EVENTS_DIR), { recursive: true });

    const record = await captureSnapshot({
      rootDir: home,
      projectsDir: projectsDir(),
      trigger: "complete",
      ts: "2026-08-20T09:00:00.000Z",
    });

    expect(record.graph).toEqual({ entities: 2, relations: 1, aliases: 1 });
    expect(record.tests).toEqual({ cases: 2 });
    expect(record.validate?.projects).toBe(1);
    expect(record.milestones).toEqual({ total: 1, byProject: { demo: 1 } });
    expect(record.missing).toEqual([]);
  });
});

describe("the engine's own figures", () => {
  async function eventLog(): Promise<void> {
    await mkdir(join(home, "assistant", "activity"), { recursive: true });
    await writeFile(join(home, "assistant", "activity", "events.jsonl"), `${JSON.stringify({ v: 1, ts: "2026-08-19T10:00:00Z", kind: "task-claimed", project: "demo" })}\n`, "utf-8");
  }

  it("counts the test cases of the engine folder's source, not the root's", async () => {
    const engineDir = join(home, "engine", "1.3.0");
    await mkdir(join(engineDir, "mcp-server", "src", "__tests__"), { recursive: true });
    await writeFile(join(engineDir, "mcp-server", "src", "__tests__", "a.test.ts"), `it("one", () => {});\nit("two", () => {});\nit("three", () => {});\n`, "utf-8");
    await mkdir(join(home, "mcp-server", "src", "__tests__"), { recursive: true });
    await writeFile(join(home, "mcp-server", "src", "__tests__", "b.test.ts"), `it("root", () => {});\n`, "utf-8");

    const record = await captureSnapshot({ rootDir: home, engineDir, projectsDir: projectsDir(), trigger: "on-demand", ts: "2026-08-20T09:00:00.000Z" });
    expect(record.tests).toEqual({ cases: 3 });
    expect(record.missing).not.toContain("tests");
  });

  it("takes the suite's figures from the release record of an engine folder that has one and ships no source", async () => {
    const engineDir = join(home, "engine", "1.3.0");
    await mkdir(engineDir, { recursive: true });
    const { makeRecord, writeRecord } = await import("../release/record");
    const details = { version: "1.3.0", commit: "0123456789abcdef", node: "20.0.0", trial: false, suite: { tests: 2500, passed: 2490, skipped: 10 }, scan: { findings: 0 } };
    writeRecord(engineDir, makeRecord(engineDir, details));

    const record = await captureSnapshot({ rootDir: home, engineDir, projectsDir: projectsDir(), trigger: "on-demand", ts: "2026-08-20T09:00:00.000Z" });
    expect(record.tests).toEqual({ cases: 2500 });
    expect(record.missing).not.toContain("tests");
  });

  it("names the tests missing for an engine that ships no source, or cannot be found, and captures every other source", async () => {
    await eventLog();
    const engineDir = join(home, "engine", "1.3.0");
    await mkdir(engineDir, { recursive: true });
    const noSource = await captureSnapshot({ rootDir: home, engineDir, projectsDir: projectsDir(), trigger: "on-demand", ts: "2026-08-20T09:00:00.000Z" });
    const unfound = await captureSnapshot({
      rootDir: home,
      get engineDir(): string {
        throw new Error("Could not find the engine");
      },
      projectsDir: projectsDir(),
      trigger: "on-demand",
      ts: "2026-08-20T09:00:00.000Z",
    });
    for (const record of [noSource, unfound]) {
      expect(record.tests).toBeUndefined();
      expect(record.missing.sort()).toEqual(["graph", "milestones", "tests", "usage", "validate"]);
      expect(record.activity?.byProject).toEqual({ demo: expect.any(Number) });
      expect(record.corpus).toMatchObject({ rows: 0 });
    }
  });
});

describe("the usage block", () => {
  const DIR = "-work-repo";
  const CAPTURE = "2026-10-12T00:00:00.000Z";

  /** A session this week at 100k then 500k context, and one a month earlier at 300k. */
  async function writeTranscripts(root: string): Promise<void> {
    const week = { sessionId: "s-week" };
    const start = "2026-10-10T09:00:00.000Z";
    await writeLines(sessionPath(root, DIR, "s-week"), [
      prompt(week, at(0, start)),
      ...message(week, at(1, start), "m1", usage(1_000, 9_000, 90_000, 500), [bash("t1", "npm test")]),
      result(week, at(2, start), "t1"),
      ...message(week, at(3, start), "m2", usage(1_000, 0, 499_000, 500), [text("done")]),
    ]);
    const old = { sessionId: "s-old" };
    await writeLines(sessionPath(root, DIR, "s-old"), [
      prompt(old, at(0, "2026-09-01T09:00:00.000Z")),
      ...message(old, at(1, "2026-09-01T09:00:00.000Z"), "m3", usage(300_000, 0, 0, 0), [text("hi")]),
    ]);
  }

  it("imports first, then carries the week's figures, cumulative totals and the import time", async () => {
    const transcriptRoot = join(home, "transcripts");
    await writeTranscripts(transcriptRoot);

    const record = await captureSnapshot({
      rootDir: home,
      projectsDir: projectsDir(),
      trigger: "on-demand",
      ts: CAPTURE,
      transcriptRoot,
    });

    expect(record.missing).not.toContain("usage");
    const block = record.usage;
    expect(block?.window).toEqual({ since: "2026-10-05T00:00:00.000Z", until: CAPTURE });
    expect(block?.figures.turns).toBe(2);
    expect(block?.figures.meanContextPerTurn).toEqual({ value: 300_000, basis: "measured" });
    expect(block?.figures.above400kShare).toEqual({ value: 500_000 / 600_000, basis: "measured" });
    expect(block?.figures.firstTurn.median).toBe(100_000);
    expect(block?.totals).toMatchObject({ turns: 3, contextSum: 900_000, above400kContextSum: 500_000, mainTokens: 901_000 });
    expect(block?.import).toEqual({ eventsWritten: expect.any(Number), durationMs: expect.any(Number) });
    expect(block?.import?.eventsWritten).toBeGreaterThan(0);

    // A second capture imports nothing new and its totals stand.
    const again = await captureSnapshot({ rootDir: home, projectsDir: projectsDir(), trigger: "on-demand", ts: CAPTURE, transcriptRoot });
    expect(again.usage?.import?.eventsWritten).toBe(0);
    expect(again.usage?.totals).toEqual(block?.totals);
  });

  it("names usage missing when the store cannot be read, costing no other source", async () => {
    await mkdir(join(home, "assistant", "metrics"), { recursive: true });
    await writeFile(join(home, AGENT_EVENTS_DIR), "not a directory", "utf-8");

    const record = await captureSnapshot({ rootDir: home, projectsDir: projectsDir(), trigger: "on-demand", ts: CAPTURE });
    expect(record.missing).toContain("usage");
    expect(record.usage).toBeUndefined();
    expect(record.questions).toEqual({ count: 0 });
  });

  it("names usage missing when the transcript root cannot be read", async () => {
    await mkdir(join(home, AGENT_EVENTS_DIR), { recursive: true });
    const record = await captureSnapshot({
      rootDir: home,
      projectsDir: projectsDir(),
      trigger: "on-demand",
      ts: CAPTURE,
      transcriptRoot: join(home, "no-transcripts"),
    });
    expect(record.missing).toContain("usage");
    expect(record.usage).toBeUndefined();
  });

  it("still reads a version-1 record, which has no usage block", async () => {
    await mkdir(join(home, "assistant", "metrics"), { recursive: true });
    await writeFile(
      storePath(),
      `${JSON.stringify({ v: 1, ts: "2026-08-20T09:00:00.000Z", trigger: "wrap-up", tests: { cases: 10 }, missing: [] })}\n`,
      "utf-8",
    );
    await appendSnapshot(storePath(), { ts: CAPTURE, trigger: "on-demand", missing: ["usage"] });

    const { snapshots, skipped } = await readSnapshots(storePath());
    expect(skipped).toBe(0);
    expect(snapshots.map((snapshot) => snapshot.v)).toEqual([1, 2]);
    expect(snapshots[0]).toMatchObject({ tests: { cases: 10 } });
    expect(snapshots[0].usage).toBeUndefined();
  });
});

describe("backfill from the recorded past", () => {
  async function recordBaseline(id: string, passed: number, failed: number): Promise<void> {
    const dir = join(home, "assistant", "evals", "baselines");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, `${id}.json`),
      JSON.stringify({
        id,
        date: id,
        status: "recorded",
        run: {
          totals: { rows: passed + failed, properties: passed + failed, passed, failed, errored: 0 },
          cost: { inputBytes: 1, outputBytes: 1000 },
        },
      }),
      "utf-8",
    );
  }

  it("writes one honest record per baseline and skips them all on rerun", async () => {
    await recordBaseline("2026-08-18", 4, 2);
    await recordBaseline("2026-08-18b", 12, 2);

    const demo = join(projectsDir(), "demo");
    await mkdir(join(demo, "state"), { recursive: true });
    await writeFile(join(demo, "project.md"), "# demo\n", "utf-8");
    await writeFile(
      join(demo, "state", "history.yaml"),
      "project: demo\nmilestones:\n" +
        "  - name: early\n    started: 2026-08-01\n    completed: 2026-08-02\n    status: done\n    plan: a.md\n    tasks: {}\n" +
        "  - name: late\n    started: 2026-08-19\n    completed: 2026-08-19\n    status: done\n    plan: b.md\n    tasks: {}\n",
      "utf-8",
    );

    const first = await backfillFromRecorded({ rootDir: home, projectsDir: projectsDir() });
    expect(first).toEqual({ written: 2, skipped: 0 });

    const { snapshots } = await readSnapshots(join(home, "assistant", "metrics", "snapshots.jsonl"));
    expect(snapshots).toHaveLength(2);
    const [a, b] = snapshots;
    expect(a).toMatchObject({
      trigger: "backfill",
      baseline: "2026-08-18",
      ts: "2026-08-18T00:00:00Z",
      corpus: { passed: 4, failed: 2, outputBytes: 1000 },
      // Only the milestone completed by the 18th counts at the 18th.
      milestones: { total: 1, byProject: { demo: 1 } },
    });
    expect(a.missing).toEqual(["questions", "graph", "tests", "validate", "activity", "routing"]);
    expect(a.usage).toBeUndefined();
    expect(b.baseline).toBe("2026-08-18b");

    const second = await backfillFromRecorded({ rootDir: home, projectsDir: projectsDir() });
    expect(second).toEqual({ written: 0, skipped: 2 });
    expect((await readSnapshots(join(home, "assistant", "metrics", "snapshots.jsonl"))).snapshots).toHaveLength(2);
  });
});

describe("the completion hook", () => {
  afterEach(() => {
    TEST_ROOT = "/nonexistent";
  });

  it("never throws and reports false when the ambient root cannot be written", async () => {
    // The mocked config points at /nonexistent: capture yields a mostly-missing record and the
    // append fails — and none of that may reach the caller as anything but `false`.
    await expect(snapshotOnComplete()).resolves.toBe(false);
  });

  async function fixtureMilestone(): Promise<void> {
    const demo = join(projectsDir(), "demo");
    await mkdir(join(demo, "state", "milestones"), { recursive: true });
    await writeFile(join(demo, "project.md"), "# demo\n", "utf-8");
    await writeFile(
      join(demo, "state", "meta.yaml"),
      "version: 2\nlastUpdated: 2026-08-20T00:00:00.000Z\nactiveMilestones: [m1]\n",
      "utf-8",
    );
    await writeFile(
      join(demo, "state", "milestones", "m1.yaml"),
      "milestone: m1\ntasks:\n  P1.1:\n    status: done\nplan: 20260820-m1.md\nstarted: 2026-08-20\n",
      "utf-8",
    );
  }

  it("appends a complete-triggered snapshot when a milestone completes", async () => {
    await fixtureMilestone();
    TEST_ROOT = home;

    const { completeCore } = await import("./helpers/handed-in");
    const result = await completeCore({ project: "demo", milestone: "m1" });
    expect(result.outcome).toBe("completed");

    const { snapshots } = await readSnapshots(storePath());
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].trigger).toBe("complete");
    expect(snapshots[0].milestones).toEqual({ total: 1, byProject: { demo: 1 } });
  });

  it("completes identically when the metrics store cannot be written", async () => {
    await fixtureMilestone();
    // A file where the metrics DIRECTORY should be blocks every append.
    await mkdir(join(home, "assistant"), { recursive: true });
    await writeFile(join(home, "assistant", "metrics"), "occupied", "utf-8");
    TEST_ROOT = home;

    const { completeCore } = await import("./helpers/handed-in");
    const result = await completeCore({ project: "demo", milestone: "m1" });
    expect(result.outcome).toBe("completed");
    expect(result.ledger).toMatchObject({ added: true });
    expect((await readSnapshots(storePath())).snapshots).toEqual([]);
  });
});

describe("the corpus of an install", () => {
  it("counts the engine's rows and a workspace's own, where a single folder counted one", async () => {
    const engineDir = join(home, "engine", "1.0.0");
    const workspaceDir = join(home, "workspaces", "main");
    const rowText = (id: string) => `id: ${id}\nsurface: query-graph\ndescription: A row.\ninput:\n  question: what is it\nproperties:\n  - kind: contains\n    text: anything\n`;
    await mkdir(join(engineDir, "domains", "it", "evals", "rows"), { recursive: true });
    await mkdir(join(workspaceDir, "evals", "rows"), { recursive: true });
    await writeFile(join(engineDir, "domains", "it", "evals", "rows", "shipped.yaml"), rowText("shipped-row"), "utf-8");
    await writeFile(join(workspaceDir, "evals", "rows", "own.yaml"), rowText("own-row"), "utf-8");
    const folder = { name: "main", sphere: "main", boundary: "never-leaves" as const, path: "workspaces/main", dir: workspaceDir, projectsDir: join(workspaceDir, "projects"), personalDir: workspaceDir };
    const instance = { mode: "instance" as const, rootDir: home, default: "main", workspaces: [folder] };
    const record = await captureSnapshot({ rootDir: home, engineDir, instance, projectsDir: projectsDir(), trigger: "on-demand", ts: "2026-08-20T09:00:00.000Z" });
    expect(record.corpus?.rows).toBe(2);
    expect(record.missing).not.toContain("corpus");
  });
});
