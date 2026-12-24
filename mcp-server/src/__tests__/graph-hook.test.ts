import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHooks } from "./helpers/hook-fixture";
import { entityId, makeEntity, makeRelation, type KnowledgeGraph } from "../graph/model";
import { GRAPH_DB_PATH, openGraphDb, persistGraph } from "../graph/store";
import { DatabaseSync } from "node:sqlite";
import { queryGraph, renderFacts } from "../graph/query";
import {
  HOOK_CONTEXT_LIMIT,
  HOOK_EVENT,
  HOOK_SEEDS_SHOWN,
  HOOK_TOP_K,
  emptyOutput,
  runHook,
} from "../graph/hook";

const ids = {
  spec: entityId("spec", "ai-integrations/knowledge-graph"),
  fr: entityId("fr", "ai-integrations/knowledge-graph#FR-003"),
  task: entityId("task", "ai-integrations/20260818-knowledge-graph#P1.1"),
};

const GRAPH: KnowledgeGraph = {
  entities: [
    makeEntity({ type: "spec", name: "ai-integrations/knowledge-graph", source: "specs/knowledge-graph.md" }),
    makeEntity({
      type: "fr",
      name: "ai-integrations/knowledge-graph#FR-003",
      source: "specs/knowledge-graph.md",
      description: "Every fact carries its validity interval",
    }),
    makeEntity({
      type: "task",
      name: "ai-integrations/20260818-knowledge-graph#P1.1",
      source: "plans/20260818-knowledge-graph.md",
    }),
  ],
  relations: [
    makeRelation({ from: ids.spec, to: ids.fr, predicate: "declares", source: "specs/knowledge-graph.md" }),
    makeRelation({ from: ids.task, to: ids.fr, predicate: "implements", source: "plans/p.md" }),
  ],
  aliases: [
    { alias: "FR-003", entityId: ids.fr, source: "specs/knowledge-graph.md" },
    { alias: "P1.1", entityId: ids.task, source: "plans/20260818-knowledge-graph.md" },
  ],
};

/** Exactly what the harness writes to the hook's stdin. */
function harnessInput(prompt: string): string {
  return JSON.stringify({
    session_id: "5f2b1c",
    transcript_path: "/home/operator/.claude/projects/x/5f2b1c.jsonl",
    cwd: "/home/operator/proj/ai-integrations",
    hook_event_name: HOOK_EVENT,
    prompt,
  });
}

function injected(output: string): string {
  return JSON.parse(output).hookSpecificOutput.additionalContext;
}

let root: string;
let dbPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "graph-hook-"));
  dbPath = join(root, GRAPH_DB_PATH);
  const db = openGraphDb(dbPath);
  persistGraph(db, GRAPH);
  db.close();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("injecting facts", () => {
  it("answers a prompt naming known entities, with the count line first", () => {
    const output = runHook(harnessInput("what does FR-003 require, and what implements it?"), { rootDir: root });
    const context = injected(output);

    expect(context.split("\n")[0]).toBe(
      'Knowledge graph: 2 of 2 facts for "what does FR-003 require, and what implements it?"',
    );
    expect(context).toContain(
      "- task ai-integrations/20260818-knowledge-graph#P1.1 implements fr ai-integrations/knowledge-graph#FR-003",
    );
    expect(context).toContain("(specs/knowledge-graph.md)");
  });

  it("emits the shape the harness consumes", () => {
    const parsed = JSON.parse(runHook(harnessInput("about FR-003"), { rootDir: root }));
    expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(typeof parsed.hookSpecificOutput.additionalContext).toBe("string");
  });

  it("finds the index at the canonical path under the supplied root", () => {
    expect(injected(runHook(harnessInput("about FR-003"), { rootDir: root }))).not.toBe("");
    expect(injected(runHook(harnessInput("about FR-003"), { dbPath }))).not.toBe("");
  });

  it("caps what it injects lower than the query command does", () => {
    expect(HOOK_TOP_K).toBe(10);
    const output = runHook(harnessInput("about FR-003 and P1.1"), { rootDir: root, topK: 1 });
    expect(injected(output).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(1);
  });

  it("injects nothing for a prompt that names nothing", () => {
    expect(runHook(harnessInput("how do I make coffee"), { rootDir: root })).toBe(emptyOutput());
  });

  it("injects nothing when a seed matched but connects to nothing", () => {
    const isolated = openGraphDb(join(root, "isolated.db"));
    persistGraph(isolated, { entities: [GRAPH.entities[2]], relations: [], aliases: [GRAPH.aliases[1]] });
    isolated.close();

    expect(runHook(harnessInput("about P1.1"), { dbPath: join(root, "isolated.db") })).toBe(emptyOutput());
  });
});

describe("it degrades to silence, never to a failure", () => {
  const cases: [string, string][] = [
    ["stdin that is not JSON", "this is not json at all"],
    ["stdin that is empty", ""],
    ["stdin that is whitespace", "   "],
    ["stdin that is a JSON array", "[1, 2, 3]"],
    ["stdin that is JSON null", "null"],
    ["a payload with no prompt", JSON.stringify({ hook_event_name: HOOK_EVENT })],
    ["a payload whose prompt is not a string", JSON.stringify({ prompt: { text: "about FR-003" } })],
    ["a payload whose prompt is empty", JSON.stringify({ prompt: "   " })],
  ];

  it.each(cases)("emits valid empty output for %s", (_name, input) => {
    expect(runHook(input, { rootDir: root })).toBe(emptyOutput());
  });

  it("emits valid empty output when there is no index at all", async () => {
    const bare = await mkdtemp(join(tmpdir(), "graph-hook-bare-"));
    expect(runHook(harnessInput("about FR-003"), { rootDir: bare })).toBe(emptyOutput());
    // And leaves the machine exactly as it found it: no database, no directory.
    expect(existsSync(join(bare, GRAPH_DB_PATH))).toBe(false);
    expect(existsSync(join(bare, "assistant", "graph"))).toBe(false);
    await rm(bare, { recursive: true, force: true });
  });

  it("emits valid empty output for a deliberately corrupted database", () => {
    const corrupted = join(root, "corrupted.db");
    writeFileSync(corrupted, "SQLite format 3 then bytes that are not a database at all", "utf-8");
    expect(runHook(harnessInput("about FR-003"), { dbPath: corrupted })).toBe(emptyOutput());
  });

  it("emits valid empty output for a database whose schema is not this one", () => {
    const foreign = join(root, "foreign.db");
    const db = openGraphDb(foreign);
    db.exec("DROP TABLE entities");
    db.close();
    expect(runHook(harnessInput("about FR-003"), { dbPath: foreign })).toBe(emptyOutput());
  });

  it("emits valid empty output when the index path is a directory", () => {
    expect(runHook(harnessInput("about FR-003"), { dbPath: root })).toBe(emptyOutput());
  });

  it("always emits parseable JSON carrying the event name", () => {
    for (const [, input] of cases) {
      const parsed = JSON.parse(runHook(input, { rootDir: root }));
      expect(parsed.hookSpecificOutput.hookEventName).toBe(HOOK_EVENT);
    }
  });
});

describe("byte stability", () => {
  it("emits identical bytes for identical prompts", () => {
    const input = harnessInput("what does FR-003 require?");
    expect(runHook(input, { rootDir: root })).toBe(runHook(input, { rootDir: root }));
  });

  it("does not vary with anything but the prompt and the graph", () => {
    const first = runHook(harnessInput("what does FR-003 require?"), { rootDir: root });
    const second = runHook(
      JSON.stringify({
        session_id: "a-different-session",
        transcript_path: "/somewhere/else.jsonl",
        cwd: "/elsewhere",
        hook_event_name: HOOK_EVENT,
        prompt: "what does FR-003 require?",
      }),
      { rootDir: root },
    );
    expect(second).toBe(first);
  });

  it("carries no timestamp, elapsed time or other per-turn text", () => {
    const context = injected(runHook(harnessInput("about FR-003"), { rootDir: root }));
    expect(context).not.toMatch(/\d{2}:\d{2}:\d{2}|elapsed/);
  });
});

describe("the entry script", () => {
  const entry = join(__dirname, "..", "..", "dist-hooks", "recall-graph.mjs");

  it("reads stdin and writes valid empty output at exit zero, built or not", () => {
    // Driven exactly as the harness drives it: a JSON payload on stdin, JSON on stdout. This passes
    // whether or not dist/ has been built, which is the point: an unbuilt clone must not break a
    // prompt either.
    const output = execFileSync("node", [entry], {
      input: harnessInput("a prompt naming nothing in this machine's index"),
      encoding: "utf-8",
      cwd: tmpdir(),
    });
    expect(JSON.parse(output).hookSpecificOutput.hookEventName).toBe(HOOK_EVENT);
  });

  it("survives stdin that is not JSON at all", () => {
    const output = execFileSync("node", [entry], { input: "not json", encoding: "utf-8", cwd: tmpdir() });
    expect(JSON.parse(output).hookSpecificOutput.additionalContext).toBe("");
  });

  it("is a thin wrapper over the tested module, with its own last-resort empty output", () => {
    const source = readFileSync(entry, "utf-8");
    expect(source).toContain('await import("../dist/find/message.js")');
    expect(source).toContain("process.exit(0)");
    expect(source).toContain("CLAUDE_PROJECT_DIR");
    // No query, render or store logic here: the wrapper decides nothing.
    expect(source).not.toMatch(/queryGraph|renderFacts|DatabaseSync|scoredPassages/);
  });
});

// ---------------------------------------------------------------------------
// The shipped template
// ---------------------------------------------------------------------------

describe("the template wiring", () => {
  const repoRoot = join(__dirname, "..", "..", "..");
  const wrapper = join(repoRoot, ".claude", "hooks", "recall-graph.sh");
  const settingsPath = join(repoRoot, ".claude", "settings.json");

  function settings(): Record<string, any> {
    return JSON.parse(readFileSync(settingsPath, "utf-8"));
  }

  it("registers the hook under UserPromptSubmit, alongside the SessionStart one", () => {
    const hooks = settings().hooks;
    expect(Object.keys(hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
    expect(hooks.SessionStart[0].hooks[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/load-memory.sh"');
    expect(hooks.UserPromptSubmit[0].hooks[0]).toEqual({
      type: "command",
      command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/recall-graph.sh"',
      // 15 s: under a loaded machine (parallel builds) the query ran past 5 s and the harness
      // discarded its output.
      timeout: 15,
    });
  });

  it("ships a shell wrapper that is valid bash and calls the built entry", () => {
    execFileSync("bash", ["-n", wrapper]);
    const source = readFileSync(wrapper, "utf-8");
    expect(source).toContain("mcp-server/dist-hooks/recall-graph.mjs");
    expect(source).toContain("CLAUDE_PROJECT_DIR");
  });

  it("passes a prompt through untouched on an install that has never derived a graph", async () => {
    const graphless = await mkdtemp(join(tmpdir(), "graph-hook-graphless-"));
    const output = execFileSync("bash", [join(installHooks(graphless), "recall-graph.sh")], {
      input: harnessInput("what does FR-003 require?"),
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: graphless },
    });
    expect(output).toBe("");
    await rm(graphless, { recursive: true, force: true });
  });

  it("runs end to end from the shell entry, emitting output the harness can read", () => {
    const output = execFileSync("bash", [wrapper], {
      input: harnessInput("a prompt naming nothing this index knows"),
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: repoRoot },
    });
    expect(JSON.parse(output).hookSpecificOutput.hookEventName).toBe(HOOK_EVENT);
  });
});

// ---------------------------------------------------------------------------
// The injection budget
// ---------------------------------------------------------------------------

describe("bounding what a prompt pays for", () => {
  /**
   * The shape that prompted the bound, at the size it was measured at: an FR id names one entity per
   * spec, so a question mentioning `FR-003` seeds a hundred-odd nodes across the corpus and the seeds
   * line alone rendered at 6,590 bytes against the real index.
   */
  const AMBIGUOUS_SEEDS = 105;

  function ambiguousGraph(): KnowledgeGraph {
    const entities = [];
    const relations = [];
    const aliases = [];

    for (let index = 0; index < AMBIGUOUS_SEEDS; index++) {
      const project = `project-${String(index).padStart(3, "0")}`;
      const specName = `${project}/some-reasonably-named-spec`;
      const frName = `${specName}#FR-003`;
      const source = `domains/it/projects/${project}/specs/some-reasonably-named-spec.md`;

      entities.push(makeEntity({ type: "spec", name: specName, source }));
      entities.push(makeEntity({ type: "fr", name: frName, source }));
      relations.push(
        makeRelation({
          from: entityId("spec", specName),
          to: entityId("fr", frName),
          predicate: "declares",
          source,
        }),
      );
      aliases.push({ alias: "FR-003", entityId: entityId("fr", frName), source });
    }

    return { entities, relations, aliases };
  }

  let ambiguous: string;

  beforeEach(() => {
    ambiguous = join(root, "ambiguous.db");
    const db = openGraphDb(ambiguous);
    persistGraph(db, ambiguousGraph());
    db.close();
  });

  it("keeps the stress case under the documented ceiling", () => {
    const context = injected(runHook(harnessInput("what does FR-003 require?"), { dbPath: ambiguous }));
    expect(Buffer.byteLength(context, "utf-8")).toBeLessThanOrEqual(HOOK_CONTEXT_LIMIT);
  });

  it("bounds it well below what an unbounded render would have injected", () => {
    const db = new DatabaseSync(ambiguous, { readOnly: true });
    // Explicitly unbounded: the renderer bounds the seeds line by default now, and what this
    // measures is the render the bound replaced.
    const unbounded = renderFacts(queryGraph(db, "what does FR-003 require?", { topK: HOOK_TOP_K }), {
      seedsShown: Infinity,
    });
    db.close();

    const context = injected(runHook(harnessInput("what does FR-003 require?"), { dbPath: ambiguous }));
    expect(Buffer.byteLength(unbounded, "utf-8")).toBeGreaterThan(HOOK_CONTEXT_LIMIT * 2);
    expect(Buffer.byteLength(context, "utf-8")).toBeLessThan(Buffer.byteLength(unbounded, "utf-8") / 2);
  });

  it("keeps the facts whole: the seeds line pays for the bound, not the answer", () => {
    const context = injected(runHook(harnessInput("what does FR-003 require?"), { dbPath: ambiguous }));
    expect(context.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(HOOK_TOP_K);
    expect(context).not.toContain("withheld to fit the injection budget");
  });

  it("names a handful of seeds and then says how many more matched", () => {
    const context = injected(runHook(harnessInput("what does FR-003 require?"), { dbPath: ambiguous }));
    const seedLine = context.split("\n").find((line) => line.startsWith("Seeds: "))!;

    expect(HOOK_SEEDS_SHOWN).toBe(3);
    expect(seedLine.match(/\(matched "FR-003"\)/g)).toHaveLength(HOOK_SEEDS_SHOWN);
    expect(seedLine.endsWith(`, and ${AMBIGUOUS_SEEDS - HOOK_SEEDS_SHOWN} more matched`)).toBe(true);
  });

  it("stays byte-identical for identical prompts on the stress case", () => {
    const input = harnessInput("what does FR-003 require?");
    expect(runHook(input, { dbPath: ambiguous })).toBe(runHook(input, { dbPath: ambiguous }));
  });
});

describe("when the facts themselves are what does not fit", () => {
  /** Long names and long paths, so each rendered fact costs enough that ten of them blow the budget. */
  const LONG = "a-deliberately-long-artifact-name-of-the-kind-a-real-repo-produces".repeat(3);

  let heavy: string;

  beforeEach(() => {
    heavy = join(root, "heavy.db");
    const source = `domains/it/projects/${LONG}/plans/${LONG}.md`;
    const entities = [makeEntity({ type: "plan", name: "budget-hub", source })];
    const relations = [];

    for (let index = 0; index < 10; index++) {
      const name = `${LONG}#P${index}.1`;
      entities.push(makeEntity({ type: "task", name, source }));
      relations.push(
        makeRelation({
          from: entityId("plan", "budget-hub"),
          to: entityId("task", name),
          predicate: "contains",
          source,
        }),
      );
    }

    const db = openGraphDb(heavy);
    persistGraph(db, {
      entities,
      relations,
      aliases: [{ alias: "budget-hub", entityId: entityId("plan", "budget-hub"), source }],
    });
    db.close();
  });

  it("drops the lowest-ranked facts until it fits, and says how many it dropped", () => {
    const context = injected(runHook(harnessInput("tell me about budget-hub"), { dbPath: heavy }));
    const factLines = context.split("\n").filter((line) => line.startsWith("- "));

    expect(Buffer.byteLength(context, "utf-8")).toBeLessThanOrEqual(HOOK_CONTEXT_LIMIT);
    expect(factLines.length).toBeGreaterThan(0);
    expect(factLines.length).toBeLessThan(HOOK_TOP_K);
    expect(context.split("\n").pop()).toBe(
      `${HOOK_TOP_K - factLines.length} further ranked facts withheld to fit the injection budget.`,
    );
  });

  it("keeps the count line honest about how much was left, so it never reads as complete", () => {
    const context = injected(runHook(harnessInput("tell me about budget-hub"), { dbPath: heavy }));
    const factLines = context.split("\n").filter((line) => line.startsWith("- "));
    expect(context.split("\n")[0]).toBe(
      `Knowledge graph: ${factLines.length} of 10 facts for "tell me about budget-hub"`,
    );
  });

  it("injects nothing at all when not even one fact fits", () => {
    // A prompt long enough that echoing it back would blow the budget on its own.
    const enormous = `tell me about budget-hub ${"and a great deal more besides ".repeat(200)}`;
    expect(runHook(harnessInput(enormous), { dbPath: heavy })).toBe(emptyOutput());
  });
});

describe("the bound leaves ordinary answers exactly as they were", () => {
  it("injects byte-for-byte what the shared renderer produces when nothing needs bounding", () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rendered = renderFacts(queryGraph(db, "what does FR-003 require?", { topK: HOOK_TOP_K }));
    db.close();

    expect(injected(runHook(harnessInput("what does FR-003 require?"), { rootDir: root }))).toBe(rendered);
  });

  it("leaves no-match, no-index and malformed input untouched", async () => {
    const bare = await mkdtemp(join(tmpdir(), "graph-hook-bound-"));
    expect(runHook(harnessInput("how do I make coffee"), { rootDir: root })).toBe(emptyOutput());
    expect(runHook(harnessInput("about FR-003"), { rootDir: bare })).toBe(emptyOutput());
    expect(runHook("not json", { rootDir: root })).toBe(emptyOutput());
    await rm(bare, { recursive: true, force: true });
  });
});
