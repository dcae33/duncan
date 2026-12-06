import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { entityId, makeEntity, makeRelation, type KnowledgeGraph } from "../graph/model";
import { GRAPH_DB_PATH, openGraphDb, persistGraph } from "../graph/store";
import { COST_BASIS, defaultSurfaces, runEvals, type Surface, type SurfaceRegistry } from "../evals/run";
import type { EvalRow } from "../evals/rows";

const ids = {
  project: entityId("project", "ai-integrations"),
  fr: entityId("fr", "ai-integrations/knowledge-graph#FR-003"),
  plan: entityId("plan", "ai-integrations/20260818-knowledge-graph"),
  task: entityId("task", "ai-integrations/20260818-knowledge-graph#P1.1"),
};

/** The same chain the graph's own tests use: project → plan → task → FR. */
const GRAPH: KnowledgeGraph = {
  entities: [
    makeEntity({ type: "project", name: "ai-integrations", source: "project.md" }),
    makeEntity({ type: "fr", name: "ai-integrations/knowledge-graph#FR-003", source: "specs/s.md" }),
    makeEntity({ type: "plan", name: "ai-integrations/20260818-knowledge-graph", source: "plans/p.md" }),
    makeEntity({ type: "task", name: "ai-integrations/20260818-knowledge-graph#P1.1", source: "plans/p.md" }),
  ],
  relations: [
    makeRelation({ from: ids.project, to: ids.plan, predicate: "contains", source: "plans/p.md" }),
    makeRelation({ from: ids.plan, to: ids.task, predicate: "contains", source: "plans/p.md" }),
    makeRelation({ from: ids.task, to: ids.fr, predicate: "implements", source: "plans/p.md" }),
  ],
  aliases: [{ alias: "P1.1", entityId: ids.task, source: "plans/p.md" }],
};

function row(overrides: Partial<EvalRow> = {}): EvalRow {
  return {
    id: "implements-reaches-the-fr",
    surface: "query-graph",
    description: "P1.1's implements edge must reach the FR.",
    input: { question: "what does P1.1 implement?" },
    properties: [{ kind: "contains", text: "FR-003" }],
    ...overrides,
  } as EvalRow;
}

/** A surface that answers with whatever it was handed, for the checks that are not about retrieval. */
function stubSurface(answer: string | (() => never), name = "query-graph"): SurfaceRegistry {
  const surface: Surface = {
    name,
    version: "test",
    async run() {
      return typeof answer === "string" ? answer : answer();
    },
  };
  return new Map([[name, surface]]);
}

describe("running rows against real command outputs", () => {
  let root: string;
  let surfaces: SurfaceRegistry;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-run-"));
    const indexPath = join(root, GRAPH_DB_PATH);
    await mkdir(dirname(indexPath), { recursive: true });
    const db = openGraphDb(indexPath);
    persistGraph(db, GRAPH);
    db.close();
    surfaces = defaultSurfaces({ rootDir: root, version: "1.0.0" });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("answers a row from the real query-graph path and gives a per-property verdict", async () => {
    const record = await runEvals(
      [
        row({
          properties: [
            { kind: "contains", text: "FR-003" },
            { kind: "contains", text: "implements" },
            { kind: "order", first: "Seeds:", then: "implements fr" },
          ],
        }),
      ],
      surfaces,
      { date: "2026-08-18" },
    );

    expect(record.rows[0].verdicts.map((verdict) => verdict.passed)).toEqual([true, true, true]);
    expect(record.rows[0].passed).toBe(true);
    expect(record.totals).toEqual({ rows: 1, properties: 3, passed: 3, failed: 0, errored: 0 });
  });

  it("names the property and shows the offending region when the real answer misses it", async () => {
    const record = await runEvals(
      [row({ properties: [{ kind: "contains", text: "FR-999" }] })],
      surfaces,
      { date: "2026-08-18" },
    );

    const verdict = record.rows[0].verdicts[0];
    expect(verdict.id).toBe("contains:FR-999");
    expect(verdict.passed).toBe(false);
    expect(verdict.detail).toContain('missing "FR-999"');
    // The region, not the answer: the excerpt is bounded well below the rendered output's length.
    expect(verdict.detail!.length).toBeLessThan(300);
  });

  it("passes a refusal row against the surface's own no-match line", async () => {
    const record = await runEvals(
      [
        row({
          id: "honest-no-match",
          input: { question: "what does the sales pipeline do?" },
          properties: [
            { kind: "refusal", signal: "no facts for", absent: ["FR-003", "implements"] },
          ],
        }),
      ],
      surfaces,
      { date: "2026-08-18" },
    );

    expect(record.rows[0].passed).toBe(true);
  });

  it("stamps the surface version that answered", async () => {
    const record = await runEvals([row()], surfaces, { date: "2026-08-18" });
    expect(record.surfaces).toEqual({ "query-graph": "1.0.0" });
    expect(record.date).toBe("2026-08-18");
  });

  it("reproduces itself exactly, so a candidate differences cleanly against a baseline", async () => {
    const first = await runEvals([row()], surfaces, { date: "2026-08-18" });
    const second = await runEvals([row()], surfaces, { date: "2026-08-18" });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

describe("the folders a row's log or fixture is looked up in", () => {
  it("hands each row's own list to its surface, and none when the run gives no lists", async () => {
    const seen: Array<readonly string[] | undefined> = [];
    const surface: Surface = {
      name: "query-graph",
      async run(_input, context) {
        seen.push(context?.evalsDirs);
        return "basis";
      },
    };
    const registry: SurfaceRegistry = new Map([["query-graph", surface]]);
    const rows = [row({ id: "own-row" }), row({ id: "shipped-row" })];
    await runEvals(rows, registry, { date: "2026-11-17", evalsDirsOf: (id) => (id === "own-row" ? ["/ws/evals", "/engine/evals"] : ["/engine/evals"]) });
    await runEvals([rows[0]], registry, { date: "2026-11-17" });
    expect(seen).toEqual([["/ws/evals", "/engine/evals"], ["/engine/evals"], undefined]);
  });
});

describe("cost", () => {
  it("records bytes in and out with the basis stated, never as a token count", async () => {
    const answer = "Knowledge graph: 1 of 1 facts";
    const rows = [row()];
    const record = await runEvals(rows, stubSurface(answer), { date: "2026-08-18" });

    expect(record.cost.outputBytes).toBe(Buffer.byteLength(answer, "utf-8"));
    expect(record.cost.inputBytes).toBe(Buffer.byteLength(JSON.stringify(rows[0].input), "utf-8"));
    expect(record.cost.basis).toBe(COST_BASIS);
    expect(record.cost.basis).toContain("not tokenised");
    expect(record.rows[0].cost.outputBytes).toBe(record.cost.outputBytes);
  });

  it("counts multi-byte output in bytes rather than characters", async () => {
    const record = await runEvals([row()], stubSurface("… … …"), { date: "2026-08-18" });
    expect(record.cost.outputBytes).toBeGreaterThan("… … …".length);
  });
});

describe("a surface that never answered", () => {
  it("fails every property with the reason rather than reporting a row that ran", async () => {
    const record = await runEvals(
      [row({ properties: [{ kind: "contains", text: "FR-003" }, { kind: "contains", text: "FR-004" }] })],
      new Map(),
      { date: "2026-08-18" },
    );

    expect(record.rows[0].error).toContain('no surface named "query-graph" is registered');
    expect(record.rows[0].verdicts).toHaveLength(2);
    expect(record.rows[0].verdicts.every((verdict) => !verdict.passed)).toBe(true);
    expect(record.rows[0].verdicts[0].detail).toContain("surface did not answer");
    expect(record.totals).toEqual({ rows: 1, properties: 2, passed: 0, failed: 2, errored: 1 });
  });

  it("carries the surface's own words when it throws", async () => {
    const throwing = stubSurface(() => {
      throw new Error("no knowledge-graph index at /tmp/x (run refresh-graph)");
    });
    const record = await runEvals([row()], throwing, { date: "2026-08-18" });

    expect(record.rows[0].error).toContain("run refresh-graph");
    expect(record.rows[0].verdicts[0].detail).toContain("run refresh-graph");
    expect(record.totals.errored).toBe(1);
  });

  it("keeps the run going: one dead surface does not hide the other rows' verdicts", async () => {
    const record = await runEvals(
      [row({ id: "dead", surface: "not-registered" }), row({ id: "live" })],
      stubSurface("FR-003 is implemented"),
      { date: "2026-08-18" },
    );

    expect(record.rows.map((result) => result.rowId)).toEqual(["dead", "live"]);
    expect(record.rows[1].passed).toBe(true);
  });
});

describe("the command", () => {
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("is dispatched, documented in the help, and parity holds", () => {
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map(
      (match) => match[1],
    );
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    expect(dispatched).toContain("eval-run");
    expect(documented).toContain("eval-run");
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("refuses an empty corpus with the authoring contract rather than reporting a green run", () => {
    const handler = source.slice(
      source.indexOf("async function cmdEvalRun"),
      source.indexOf("async function cmdEvalBaseline"),
    );
    expect(handler).toContain("No eval rows at");
    expect(handler).toContain("invalidRows");
  });
});

describe("no model in the path", () => {
  it("calls nothing that could reach one, anywhere under src/evals", () => {
    const dir = join(__dirname, "..", "evals");
    const sources = readdirSync(dir)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(join(dir, name), "utf-8"));

    expect(sources.length).toBeGreaterThan(0);
    for (const text of sources) {
      // Comments say "model" on purpose (they explain the ban), so the scan is for calls.
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      for (const forbidden of ["fetch(", "https://", "node:http", "anthropic", "openai", "child_process"]) {
        expect(code).not.toContain(forbidden);
      }
    }
  });
});
