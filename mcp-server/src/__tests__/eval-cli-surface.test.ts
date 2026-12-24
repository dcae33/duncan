import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * A config pointing at a root that holds nothing.
 *
 * The detect engine's module graph reaches `config.ts`, which uses `import.meta` and cannot load
 * under the test transform — the reason the cores take a `RepoContext` in the first place. Mocking it
 * is what lets the graph load; pointing it somewhere empty is what makes the mock prove something:
 * a core that read the ambient config instead of the context it was handed would find no project at
 * all, so the fixture's findings below can only have come from the supplied root.
 */
jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import { CLI_COMMAND_SURFACE, defaultSurfaces, runEvals } from "../evals/run";
import {
  READ_ONLY_COMMANDS,
  READ_ONLY_COMMAND_NAMES,
  detectReport,
  runReadOnly,
  type ReadOnlyCommand,
} from "../commands/read-only";
import { runDetect } from "../validation/invariants";
import { TELEMETRY_DB_PATH, openTelemetryDb, queryEvents } from "../self-improving/telemetry";
import { VIOLATION_EVENT, recordViolation } from "../self-improving/metrics";
import { checkRow, parseRow, type EvalRow } from "../evals/rows";
import { makeInstallFixture } from "./helpers/install-fixture";

/**
 * The generic read-only-CLI surface: any allowlisted command's real output becomes assertable from a
 * row, and nothing else is reachable from one.
 *
 * The allowlist is tested against the real map rather than a stub wherever the point is the guard —
 * a refusal proved only against a fixture allowlist proves nothing about what a row in this repo can
 * actually run.
 */

/** A repo context rooted where no personal store exists, so every core answers from an empty substrate. */
const REPO = { rootDir: process.cwd() };

function row(overrides: Partial<EvalRow> = {}): EvalRow {
  return {
    id: "demo-row",
    surface: CLI_COMMAND_SURFACE,
    description: "A row.",
    input: { command: "activity", project: "demo" },
    properties: [{ kind: "contains", text: "basis" }],
    ...overrides,
  } as EvalRow;
}

/** A registry holding only the generic surface, so a run measures dispatch and nothing else. */
function surfaces(version?: string) {
  const registry = defaultSurfaces({ rootDir: process.cwd(), ...(version ? { version } : {}) });
  return new Map([[CLI_COMMAND_SURFACE, registry.get(CLI_COMMAND_SURFACE)!]]);
}

describe("the allowlist", () => {
  it("holds only commands that read, and names itself sorted so a refusal shows the whole set", () => {
    expect(READ_ONLY_COMMAND_NAMES).toEqual(["activity", "find", "milestones", "recall", "review-plan", "timeline", "validate"]);
    expect([...READ_ONLY_COMMANDS.keys()].sort()).toEqual(READ_ONLY_COMMAND_NAMES);
  });

  it("refuses a write command by name, with the allowlist named", async () => {
    await expect(runReadOnly("complete", REPO, { project: "demo", milestone: "m" })).rejects.toThrow(
      `"complete" is not an allowlisted read-only command (allowlist: ${READ_ONLY_COMMAND_NAMES.join(", ")})`,
    );
  });

  it("refuses every write command the CLI dispatches, not just the one this test names", async () => {
    for (const command of ["create-spec", "create-plan", "claim-task", "update-status", "complete", "init", "retire"]) {
      await expect(runReadOnly(command, REPO, {})).rejects.toThrow("is not an allowlisted read-only command");
    }
  });

  it("cannot be widened by an argument: the command name is looked up, never assembled", async () => {
    // A row phrased to smuggle a second command through an argument reaches no core at all — the
    // lookup fails on the whole string, and nothing parses it into parts that could each be run.
    await expect(runReadOnly("activity; complete", REPO, { project: "demo" })).rejects.toThrow(
      "is not an allowlisted read-only command",
    );
  });
});

describe("the surface", () => {
  it("refuses a row naming a write command at the surface, before any argument is read", async () => {
    const record = await runEvals(
      [row({ id: "write-row", input: { command: "complete", project: "demo", milestone: "m" } })],
      surfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].passed).toBe(false);
    expect(record.rows[0].error).toContain('"complete" is not an allowlisted read-only command');
    expect(record.rows[0].error).toContain("allowlist: activity, find, milestones, recall, review-plan, timeline, validate");
    expect(record.totals.errored).toBe(1);
  });

  it("refuses a row with no command at all, naming the allowlist rather than guessing one", async () => {
    const record = await runEvals(
      [row({ id: "no-command", input: { project: "demo" } })],
      surfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].error).toContain('row input needs a "command" string');
    expect(record.rows[0].error).toContain("allowlist: activity, find, milestones, recall, review-plan, timeline, validate");
  });

  it("runs an allowlisted command and asserts over its real output", async () => {
    const record = await runEvals(
      [
        row({
          id: "activity-basis",
          input: { command: "activity", project: "no-such-project-in-any-repo" },
          properties: [
            { kind: "contains", text: '"events": 0' },
            { kind: "contains", text: "idleGapMinutes" },
            { kind: "contains", text: "Invisible work" },
          ],
        }),
      ],
      surfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].verdicts.filter((verdict) => !verdict.passed)).toEqual([]);
    expect(record.rows[0].passed).toBe(true);
    // Real output, not a stub: the cost is the bytes the command actually printed.
    expect(record.rows[0].cost.outputBytes).toBeGreaterThan(100);
  });

  it("hands the row's remaining input to the command as its arguments", async () => {
    const record = await runEvals(
      [
        row({
          id: "activity-scoped",
          input: { command: "activity", project: "demo", milestone: "model-routing", idleGapMinutes: 42 },
          properties: [
            { kind: "contains", text: '"milestone": "model-routing"' },
            { kind: "contains", text: '"idleGapMinutes": 42' },
          ],
        }),
      ],
      surfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].verdicts.filter((verdict) => !verdict.passed)).toEqual([]);
  });

  it("carries a command's own refusal through as the row's error rather than an empty answer", async () => {
    const record = await runEvals(
      [row({ id: "no-project", input: { command: "activity" } })],
      surfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].error).toBe("Missing required: project");
    expect(record.rows[0].verdicts.every((verdict) => !verdict.passed)).toBe(true);
  });

  it("renders a text command as text and a JSON command as the CLI's own two-space JSON", async () => {
    const surface = defaultSurfaces({ rootDir: process.cwd() }).get(CLI_COMMAND_SURFACE)!;

    const text = await surface.run({ command: "recall" });
    expect(text).toContain("## Operator memory index");
    expect(text.startsWith("{")).toBe(false);

    const json = await surface.run({ command: "activity", project: "demo" });
    expect(json.startsWith("{\n  ")).toBe(true);
    expect(JSON.parse(json).project).toBe("demo");
  });

  it("dispatches by name, so a new allowlisted command needs no new surface", async () => {
    const stub: ReadOnlyCommand = { name: "invented", async run(_repo, args) { return `ran with ${args.flag}`; } };
    const answer = await runReadOnly("invented", REPO, { flag: "x" }, new Map([[stub.name, stub]]));
    expect(answer).toBe("ran with x");
  });
});

describe("the registry", () => {
  it("registers the generic surface beside the others, whose rows are untouched", async () => {
    const registry = defaultSurfaces({ rootDir: process.cwd(), version: "1.0.0" });
    expect([...registry.keys()].sort()).toEqual(["cli-command", "query-graph", "trace"]);
    expect(registry.get("query-graph")!.version).toBe("1.0.0");
    expect(registry.get(CLI_COMMAND_SURFACE)!.version).toBe("1.0.0");
  });

  it("leaves a row naming an unregistered surface reported as before", async () => {
    const record = await runEvals([row({ surface: "invented-surface" })], surfaces(), { date: "2026-08-18" });
    expect(record.rows[0].error).toContain('no surface named "invented-surface" is registered');
  });
});

describe("no process is spawned", () => {
  it("reaches the commands by import, so the no-model scan over src/evals still holds", () => {
    const source = readFileSync(join(__dirname, "..", "evals", "run.ts"), "utf-8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toContain("child_process");
    expect(code).toContain('await import("../commands/read-only.js")');
  });

  it("keeps the cores free of a process spawn too — the allowlist would mean nothing otherwise", () => {
    const source = readFileSync(join(__dirname, "..", "commands", "read-only.ts"), "utf-8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of ["child_process", "execSync", "spawn("]) {
      expect(code).not.toContain(forbidden);
    }
  });
});

// ---------------------------------------------------------------------------
// validate: the reading half, on the allowlist
// ---------------------------------------------------------------------------

/**
 * validate joins the allowlist through a path that writes nothing.
 *
 * The engine always read; the command always recorded. An eval sweep calling the command would have
 * appended a violation event per finding per run, and `loop-metrics` ranks recurring violations — so
 * the corpus would have been quietly voting in the metric it is supposed to be independent of. What
 * follows is the negative, proved rather than asserted: the same detection that produces findings
 * leaves the telemetry store with nothing in it, however many times the corpus sweeps.
 */
describe("validate as a read-only surface", () => {
  const PROJECT = "validate-fixture";

  const PLAN = `# A plan

## Tasks

- task: P1.1
  name: A task
  files: [src/a.ts]
  owner: backend
  parallel: false
  implements: [FR-001]
  action: Do the thing.
  verify: make sure it works
  done: It works.
`;

  let root: string;
  let projectsDir: string;

  const dir = (...parts: string[]) => join(projectsDir, PROJECT, ...parts);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-validate-"));
    projectsDir = join(root, "domains", "it", "projects");
    await mkdir(dir("state", "milestones"), { recursive: true });
    await mkdir(dir("plans"), { recursive: true });
    await mkdir(dir("specs"), { recursive: true });
    await writeFile(dir("project.md"), `# ${PROJECT}\n`, "utf8");
    await writeFile(dir("state", "meta.yaml"), "version: 2\nactiveSpecs: []\nactiveMilestones: [live-ms]\n", "utf8");
    await writeFile(dir("plans", "20260601-live.md"), PLAN, "utf8");
    await writeFile(
      dir("state", "milestones", "live-ms.yaml"),
      "milestone: live-ms\nplan: 20260601-live.md\ntasks:\n  P1.1:\n    status: pending\n",
      "utf8",
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** The registry as `eval-run` builds it: rooted at the fixture, projects dir and all. */
  function fixtureSurfaces() {
    const registry = defaultSurfaces({ rootDir: root, projectsDir });
    return new Map([[CLI_COMMAND_SURFACE, registry.get(CLI_COMMAND_SURFACE)!]]);
  }

  const validateRow = (overrides: Partial<EvalRow> = {}): EvalRow =>
    row({
      id: "validate-findings",
      input: { command: "validate", project: PROJECT },
      properties: [{ kind: "contains", text: "20260601-live.md" }],
      ...overrides,
    });

  it("runs the detect engine and reports the findings the command reports", async () => {
    const record = await runEvals(
      [
        validateRow({
          properties: [
            { kind: "contains", text: "plan-spec-ref-missing" },
            { kind: "contains", text: "plans/20260601-live.md" },
            { kind: "contains", text: '"count": 2' },
          ],
        }),
      ],
      fixtureSurfaces(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].verdicts.filter((verdict) => !verdict.passed)).toEqual([]);
    expect(record.rows[0].passed).toBe(true);
    expect(record.rows[0].error).toBeUndefined();
  });

  it("answers from the root it was handed — the ambient config holds no such project", async () => {
    const { config } = await import("../config.js");
    expect(config.projectsDir).toBe(join("/nonexistent", "domains", "it", "projects"));

    const answer = (await runReadOnly("validate", { rootDir: root, projectsDir }, { project: PROJECT })) as any;
    expect(answer.summary.count).toBe(2);
  });

  it("refuses without a projects directory rather than falling back to a detected one", async () => {
    await expect(runReadOnly("validate", { rootDir: root }, { project: PROJECT })).rejects.toThrow(
      "needs the projects directory in its repo context",
    );
  });

  it("refuses a project the supplied root does not have, in the command's own words", async () => {
    await expect(
      runReadOnly("validate", { rootDir: root, projectsDir }, { project: "no-such-project" }),
    ).rejects.toThrow('Project "no-such-project" not found');
  });

  it("adds nothing to the violation telemetry, however often the corpus sweeps", async () => {
    // The store is created first, empty, so the negative is about a run that had somewhere to write
    // rather than about a missing file.
    const dbPath = join(root, TELEMETRY_DB_PATH);
    await mkdir(dirname(dbPath), { recursive: true });
    openTelemetryDb(dbPath).close();
    expect(existsSync(dbPath)).toBe(true);

    for (let sweep = 0; sweep < 3; sweep++) {
      const record = await runEvals([validateRow()], fixtureSurfaces(), { date: "2026-08-18" });
      // The sweep really did detect: a negative proved over a run that found nothing proves nothing.
      expect(record.rows[0].passed).toBe(true);
    }

    const db = openTelemetryDb(dbPath);
    expect(queryEvents(db, { event: VIOLATION_EVENT })).toEqual([]);
    expect(queryEvents(db, {})).toEqual([]);
    db.close();
  });

  it("leaves the command recording exactly as before — the loop's signal is real and stays", async () => {
    const result = await runDetect(PROJECT, { projectsDir });
    expect(result.violations.length).toBe(2);

    // What cmdValidate hands the recorder, through the real store.
    const db = openTelemetryDb(":memory:");
    for (const violation of result.violations) {
      recordViolation(db, {
        rule: violation.rule,
        target: violation.artifact,
        project: PROJECT,
        timestamp: "2026-08-18T00:00:00Z",
      });
    }
    expect(queryEvents(db, { event: VIOLATION_EVENT })).toHaveLength(result.violations.length);
    db.close();

    // And the command still does it: the write lives in the CLI, beside the detection it follows.
    const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const handler = cli.slice(cli.indexOf("async function cmdValidate"), cli.indexOf("async function cmdQualityGate"));
    expect(handler).toContain("await recordViolationsBestEffort(");
    // Every violation but the machine-dependent knowledge-repository-missing, which says what is cloned here.
    expect(handler).toContain('.filter((violation) => violation.rule !== "knowledge-repository-missing")');
    expect(handler).toContain("detectReport(project, result, includeArchived === true)");
  });

  it("reports through the same payload the command prints, from one builder", async () => {
    const result = await runDetect(PROJECT, { projectsDir });
    const answer = await runReadOnly("validate", { rootDir: root, projectsDir }, { project: PROJECT });

    expect(answer).toEqual(detectReport(PROJECT, result, false));
    expect(Object.keys(answer as object)).toEqual([
      "project",
      "violations",
      "exempted",
      "summary",
    ]);
  });

  it("carries includeArchived through, so the inspection aid is not eval-only or eval-less", async () => {
    const answer = await runReadOnly(
      "validate",
      { rootDir: root, projectsDir },
      { project: PROJECT, includeArchived: true },
    );
    const result = await runDetect(PROJECT, { projectsDir });
    expect(answer).toEqual(detectReport(PROJECT, result, true));
  });
});

// ---------------------------------------------------------------------------
// The questions store stays out of eval sweeps
// ---------------------------------------------------------------------------

/**
 * The query-graph CLI command logs each question it answers. The sweep must not feed that log:
 * a corpus that writes its own synthetic questions into the store the corpus is supposed to be
 * steered by would be voting in its own electorate — the validate precedent above, one store over.
 * The eval surface reaches the library directly and the read-only allowlist never carried
 * query-graph; both negatives are proved here rather than trusted.
 */
describe("the questions store and the eval surfaces", () => {
  const QUESTIONS_QUESTION = "what does P1.1 implement?";

  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-questions-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("answers rows through the library and leaves no questions store behind", async () => {
    const { GRAPH_DB_PATH, openGraphDb, persistGraph } = await import("../graph/store");
    const { entityId, makeEntity, makeRelation } = await import("../graph/model");
    const { QUESTIONS_PATH } = await import("../activity/questions");

    const indexPath = join(root, GRAPH_DB_PATH);
    await mkdir(dirname(indexPath), { recursive: true });
    const db = openGraphDb(indexPath);
    persistGraph(db, {
      entities: [
        makeEntity({ type: "task", name: "demo/20260819-demo#P1.1", source: "plans/p.md" }),
        makeEntity({ type: "fr", name: "demo/demo#FR-001", source: "specs/s.md" }),
      ],
      relations: [
        makeRelation({
          from: entityId("task", "demo/20260819-demo#P1.1"),
          to: entityId("fr", "demo/demo#FR-001"),
          predicate: "implements",
          source: "plans/p.md",
        }),
      ],
      aliases: [{ alias: "P1.1", entityId: entityId("task", "demo/20260819-demo#P1.1"), source: "plans/p.md" }],
    });
    db.close();

    const surface = defaultSurfaces({ rootDir: root }).get("query-graph")!;
    for (let sweep = 0; sweep < 3; sweep++) {
      const output = await surface.run({ question: QUESTIONS_QUESTION });
      // The negative only counts over a run that really answered.
      expect(output).toContain("implements");
    }

    expect(existsSync(join(root, QUESTIONS_PATH))).toBe(false);
  });

  it("cannot reach the command layer through the read-only allowlist either", async () => {
    await expect(
      runReadOnly("query-graph", { rootDir: root, projectsDir: join(root, "domains", "it", "projects") }, {
        question: QUESTIONS_QUESTION,
      }),
    ).rejects.toThrow("not an allowlisted read-only command");
  });
});

// ---------------------------------------------------------------------------
// milestones: the project-state lookup, on the allowlist
// ---------------------------------------------------------------------------

/**
 * The operator's project-state question shape ("what work do we have planned/pending/in progress on
 * project X?") reads from the milestones classification, so a corpus row needs the command — and the
 * core must answer from the root it is handed, like every other member.
 */
describe("milestones as a read-only surface", () => {
  const PROJECT = "milestones-fixture";

  let root: string;
  let projectsDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-milestones-"));
    projectsDir = join(root, "domains", "it", "projects");
    const dir = join(projectsDir, PROJECT);
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await writeFile(join(dir, "project.md"), "# milestones-fixture\n", "utf-8");
    await writeFile(
      join(dir, "state", "meta.yaml"),
      "version: 2\nlastUpdated: 2026-08-19T00:00:00.000Z\nactiveMilestones: []\n",
      "utf-8",
    );
    await writeFile(
      join(dir, "state", "milestones", "m1.yaml"),
      "milestone: m1\ntasks:\n  P1.1:\n    status: pending\nplan: 20260819-m1.md\nstarted: 2026-08-19\n",
      "utf-8",
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("classifies from the supplied root, all four buckets present", async () => {
    const result = (await runReadOnly("milestones", { rootDir: root, projectsDir }, { project: PROJECT })) as Record<
      string,
      unknown
    >;
    expect(result.project).toBe(PROJECT);
    // A milestone with a state file, open tasks and no meta activation is in-flight work.
    expect(result.active).toEqual(["m1"]);
    expect(result.completed).toEqual([]);
    expect(result.readyToComplete).toEqual([]);
    expect(result.plannedNotStarted).toEqual([]);
  });

  it("refuses a project the supplied root does not have, in the command's own words", async () => {
    await expect(
      runReadOnly("milestones", { rootDir: root, projectsDir }, { project: "no-such-project" }),
    ).rejects.toThrow('Project "no-such-project" not found');
  });
});

// ---------------------------------------------------------------------------
// The waiting clock on the activity surface
// ---------------------------------------------------------------------------

/**
 * waiting-clock's surface contract: waiting and attended appear beside the existing figures, the
 * markers never enter windows or project figures, and a log without markers reports zero waiting
 * with attended equal to active.
 */
describe("activity's waiting and attended sections", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-waiting-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeLog(lines: object[]): Promise<void> {
    await mkdir(join(root, "assistant", "activity"), { recursive: true });
    await writeFile(
      join(root, "assistant", "activity", "events.jsonl"),
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
      "utf-8",
    );
  }

  const repoContext = () => ({ rootDir: root, projectsDir: join(root, "domains", "it", "projects") });

  it("reports the quiet wait inside a window and takes it out of attended", async () => {
    await writeLog([
      { v: 1, ts: "2026-08-20T10:00:00.000Z", kind: "task-claimed", project: "demo" },
      { v: 1, ts: "2026-08-20T10:05:00.000Z", kind: "turn-end", project: "-", ref: "s1" },
      { v: 1, ts: "2026-08-20T10:09:00.000Z", kind: "turn-start", project: "-", ref: "s1" },
      { v: 1, ts: "2026-08-20T10:10:00.000Z", kind: "task-status", project: "demo" },
    ]);

    const result = (await runReadOnly("activity", repoContext(), { project: "demo" })) as any;
    expect(result.basis.windows).toBe(1);
    expect(result.active.totalMs).toBe(600_000);
    expect(result.waiting).toMatchObject({
      markers: 2,
      intervals: 1,
      totalMs: 240_000,
      withinWindowsMs: 240_000,
    });
    expect(result.attended).toEqual({ totalMs: 360_000, totalHours: 0.1 });
    // Markers never surface as a project.
    expect(Object.keys(result.active.byProject)).toEqual(["demo"]);
  });

  it("reports zero waiting and attended equal to active when no markers exist", async () => {
    await writeLog([
      { v: 1, ts: "2026-08-20T10:00:00.000Z", kind: "task-claimed", project: "demo" },
      { v: 1, ts: "2026-08-20T10:10:00.000Z", kind: "task-status", project: "demo" },
    ]);

    const result = (await runReadOnly("activity", repoContext(), { project: "demo" })) as any;
    expect(result.waiting).toMatchObject({ markers: 0, intervals: 0, totalMs: 0, withinWindowsMs: 0 });
    expect(result.attended.totalMs).toBe(result.active.totalMs);
  });

  it("leaves the timeline indifferent to markers in the log", async () => {
    const base = [
      { v: 1, ts: "2026-08-20T10:00:00.000Z", kind: "task-claimed", project: "demo", milestone: "m1", task: "P1.1" },
      { v: 1, ts: "2026-08-20T10:10:00.000Z", kind: "task-status", project: "demo", milestone: "m1", task: "P1.1", meta: { status: "done" } },
    ];
    await writeLog(base);
    const bare = JSON.stringify(await runReadOnly("timeline", repoContext(), { project: "demo" }));

    await writeLog([
      base[0],
      { v: 1, ts: "2026-08-20T10:05:00.000Z", kind: "turn-end", project: "-", ref: "s1" },
      { v: 1, ts: "2026-08-20T10:06:00.000Z", kind: "turn-start", project: "-", ref: "s1" },
      base[1],
    ]);
    expect(JSON.stringify(await runReadOnly("timeline", repoContext(), { project: "demo" }))).toBe(bare);
  });
});

describe("eval-run and eval-mine on an install", () => {
  it("runs the engine's rows and a workspace's own, and names the workspace's rows folder for adoption", async () => {
    const fixture = await makeInstallFixture("eval-install-", [{ name: "main" }, { name: "second" }]);
    try {
      const rowsFolder = join(fixture.root, "workspaces", "main", "evals", "rows");
      await mkdir(rowsFolder, { recursive: true });
      await writeFile(
        join(rowsFolder, "own-row.yaml"),
        "id: own-row\nsurface: cli-command\ndescription: A row of the install.\ninput:\n  command: activity\n  project: demo\nproperties:\n  - kind: contains\n    text: basis\n",
      );
      const shipped = join(fixture.engineDir, "domains", "it", "evals", "rows");
      const run = fixture.run("eval-run", { rows: ["own-row"] });
      expect(run.totals.rows).toBe(1);
      expect(run.invalidRows).toEqual([]);
      expect(fixture.run("eval-run", {}).totals.rows).toBeGreaterThan(1);
      expect(existsSync(shipped)).toBe(true);
      expect(fixture.run("eval-mine", {}).adoption).toContain("workspaces/main/evals/rows");
    } finally {
      await fixture.cleanup();
    }
  }, 180_000);
});

describe("the recall row of the shipped corpus", () => {
  const rowFile = join(__dirname, "..", "..", "..", "domains", "it", "evals", "rows", "catchup-recall-project-scoped.yaml");
  const shipped = (): EvalRow => parseRow(readFileSync(rowFile, "utf-8"), rowFile).row!;
  const failed = (answer: string) => checkRow(shipped(), answer).filter((verdict) => !verdict.passed);
  const recallAnswer = (rootDir: string) => defaultSurfaces({ rootDir }).get(CLI_COMMAND_SURFACE)!.run({ command: "recall", project: "billing" });
  const INDEX = "- [Billing rounding](project_billing_rounding.md) billing: round half up\n- [Short answers](feedback_short_answers.md) keep replies short\n";

  let base: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "eval-recall-row-"));
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  it("holds for recall in an instance with two workspaces, naming each workspace and its memory folder", async () => {
    const fixture = await makeInstallFixture("eval-recall-row-instance-", [{ name: "main" }, { name: "home", boundary: "may-sync" }]);
    try {
      for (const name of ["main", "home"]) await writeFile(join(fixture.root, "workspaces", name, "memory", "MEMORY.md"), INDEX);
      // The instance is read from the root by the real entry, which the mocked config of this file cannot do in process.
      const answer = fixture.runRaw("recall", { project: "billing" }).stdout;
      expect(answer).toContain("## Memory index: workspace main (boundary: never-leaves)");
      expect(answer).toContain("## Memory index: workspace home (boundary: may-sync)");
      expect(answer).toContain("workspaces/home/memory/");
      expect(failed(answer)).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("holds for recall in a root with no instance file", async () => {
    await mkdir(join(base, "assistant", "memory"), { recursive: true });
    await writeFile(join(base, "assistant", "memory", "MEMORY.md"), INDEX);
    const answer = await recallAnswer(base);
    expect(answer).toContain("## Operator memory index");
    expect(failed(answer)).toEqual([]);
  });

  it("fails when the header is missing, in both layouts and with a title that says memory index further down", () => {
    const sentence = "Repo-owned, LLM-neutral. Read individual files under workspaces/main/memory/ on demand.";
    expect(failed(`${sentence}\n\n- [Billing rounding](project_billing_rounding.md)`)).not.toEqual([]);
    expect(failed(`${sentence}\n\n- [Where the memory index lives](project_index.md)`)).not.toEqual([]);
    expect(failed("Repo-owned, LLM-neutral. Read individual files under assistant/memory/ on demand.\n")).not.toEqual([]);
    expect(failed("")).not.toEqual([]);
  });
});

describe("the memory index row of the shipped corpus", () => {
  const rowFile = join(__dirname, "..", "..", "..", "domains", "it", "evals", "rows", "catchup-recall-index-cited.yaml");
  const shipped = (): EvalRow => parseRow(readFileSync(rowFile, "utf-8"), rowFile).row!;
  const failed = (answer: string) => checkRow(shipped(), answer).filter((verdict) => !verdict.passed);
  const INDEX = "- [Short answers](feedback_short_answers.md) keep replies short\n";

  let base: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "eval-index-row-"));
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  it("holds for recall in an instance with two workspaces", async () => {
    const fixture = await makeInstallFixture("eval-index-row-instance-", [{ name: "main" }, { name: "home", boundary: "may-sync" }]);
    try {
      for (const name of ["main", "home"]) await writeFile(join(fixture.root, "workspaces", name, "memory", "MEMORY.md"), INDEX);
      const answer = fixture.runRaw("recall", {}).stdout;
      expect(answer).toContain("Read individual files under workspaces/home/memory/ on demand.");
      expect(failed(answer)).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("holds for recall in a root with no instance file", async () => {
    await mkdir(join(base, "assistant", "memory"), { recursive: true });
    await writeFile(join(base, "assistant", "memory", "MEMORY.md"), INDEX);
    const answer = await defaultSurfaces({ rootDir: base }).get(CLI_COMMAND_SURFACE)!.run({ command: "recall" });
    expect(answer).toContain("Read individual files under assistant/memory/ on demand.");
    expect(failed(answer)).toEqual([]);
  });

  it("fails when the sentence that says how the index is read is missing", () => {
    expect(failed("## Memory index: workspace main (boundary: never-leaves)\n\n- [Short answers](feedback_short_answers.md)")).not.toEqual([]);
    expect(failed("## Operator memory index — assistant/memory/MEMORY.md\n")).not.toEqual([]);
    expect(failed("")).not.toEqual([]);
  });
});

describe("the whole shipped corpus in an install with workspaces", () => {
  const spec = (name: string) => ({
    project: "duncan",
    name,
    objective: "Say what the spec requires.",
    successCriteria: [{ id: "SC-001", outcome: "It is stated", observedBy: "npm test" }],
    actors: [{ name: "Operator", description: "Reads it." }],
    requirements: [1, 2, 3, 4].map((number) => ({ id: `FR-00${number}`, name: `Statement ${number}`, description: "The statement exists.", acceptance: "npm test" })),
    constraints: ["None."],
    interfaces: { provides: "a statement", consumes: "nothing" },
  });

  // The graph rows and the project row ask about a project named duncan with this history: a spec per FR-004 asker, one task that implements it, a milestone that was reverted and one that stands.
  async function seedProject(fixture: Awaited<ReturnType<typeof makeInstallFixture>>): Promise<void> {
    fixture.run("init", { name: "duncan", vision: "Keep context.", stack: "node" });
    for (const name of ["milestone-outcomes", "fixtures-and-mount-contract", ...Array.from({ length: 8 }, (_, index) => `ambiguous-${index}`)]) fixture.run("create-spec", spec(name));
    fixture.run("create-plan", {
      project: "duncan",
      name: "milestone-outcomes",
      specRef: "milestone-outcomes",
      overview: "State the outcomes.",
      doneWhen: [{ outcome: "npm test passes", meets: ["SC-001"], command: "npm test" }],
      phases: [
        {
          name: "State",
          tasks: [1, 2, 3, 4].map((number) => ({ task: `P1.${number}`, name: `State ${number}`, files: ["a"], owner: "lead", implements: ["FR-004"], action: "State it.", verify: "npm test", done: "Stated." })),
        },
      ],
    });
    const state = join(fixture.root, "workspaces", "main", "projects", "duncan", "state");
    await mkdir(state, { recursive: true });
    await writeFile(
      join(state, "history.yaml"),
      [
        "project: duncan",
        "milestones:",
        "  - name: fixtures-and-mount-contract",
        "    plan: fixtures-and-mount-contract",
        "    outcome: completed",
        "    started: 2026-08-05",
        "    completed: 2026-08-09",
        "    revertedOn: 2026-08-14",
        "    revertedReason: Superseded by the run-the-target-app architecture",
        "  - name: annotation-proxy",
        "    outcome: completed",
        "    started: 2026-08-01",
        "    completed: 2026-08-04",
        "",
      ].join("\n"),
    );
    fixture.run("refresh-graph", {});
  }

  it("has no failed check, no errored check and no invalid row", async () => {
    const fixture = await makeInstallFixture("eval-corpus-install-", [{ name: "main" }, { name: "home", boundary: "may-sync" }]);
    try {
      await fixture.addBuiltCommand();
      for (const name of ["main", "home"]) await writeFile(join(fixture.root, "workspaces", name, "memory", "MEMORY.md"), "- [Short answers](feedback_short_answers.md) keep replies short\n");
      await seedProject(fixture);
      const result = fixture.runBuiltRaw(fixture.engineDir, "eval-run");
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
      const answer = JSON.parse(result.stdout);
      const problems = answer.rows.filter((row: any) => !row.passed || row.error !== undefined).map((row: any) => ({ row: row.rowId, error: row.error, failed: row.verdicts.filter((verdict: any) => !verdict.passed).map((verdict: any) => verdict.id) }));
      expect(answer.invalidRows).toEqual([]);
      expect(problems).toEqual([]);
      expect(answer.totals).toMatchObject({ failed: 0, errored: 0 });
    } finally {
      await fixture.cleanup();
    }
  }, 300_000);
});
