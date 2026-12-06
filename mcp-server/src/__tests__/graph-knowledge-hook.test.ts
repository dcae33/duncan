// derive -> knowledge/page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deriveGraph, type GraphSource } from "../graph/derive";
import { HOOK_CONTEXT_LIMIT, HOOK_EVENT, emptyOutput, runHook } from "../graph/hook";
import { TOPIC_ANSWER_SHOWN, TOPIC_LINES_SHOWN, queryGraph, renderFacts } from "../graph/query";
import { GRAPH_DB_PATH, openGraphDb, persistGraph, readGraph } from "../graph/store";
import { PROJECT, REPO_KEY, renderIndex, renderPage, rolesPage, type PageSpec } from "./helpers/knowledge-fixture";

/**
 * A matched topic leads query-graph and the prompt hook with its one-line answer, inside the hook's
 * existing byte bound. Fictional content only.
 */

const BASE = `domains/it/projects/${PROJECT}`;
const ROLES_PATH = `${BASE}/knowledge/roles.md`;
const ROLES_ANSWER = "One effective administrator role per organisation.";
const ROLES_LINE = `Roles and permissions: ${ROLES_ANSWER} (${ROLES_PATH}, verified 2026-10-01)`;

const STACK: PageSpec = {
  topic: "stack",
  title: "Stack and environments",
  aliases: ["deployment"],
  currentTruth: ["The API runs on Node and stores documents in a document database."],
};

const BILLING: PageSpec = {
  topic: "billing",
  title: "Billing",
  aliases: ["invoices"],
  currentTruth: ["Invoices are issued monthly."],
};

function source(path: string, kind: GraphSource["kind"], content: string): GraphSource {
  return { path, kind, content, project: PROJECT };
}

/** A project with a spec, two decisions (one cited by the roles page) and the given pages. */
function sources(pages: PageSpec[], options: { knowledge?: boolean; answers?: Record<string, string> } = {}): GraphSource[] {
  const list: GraphSource[] = [
    source(`${BASE}/project.md`, "project", "# Demo\n\nA demo project.\n"),
    source(`${BASE}/specs/access.md`, "spec", "# access\n\n### FR-001: Roles are checked\nText.\n"),
    source(`${BASE}/decisions/2026-09-01-single-role.md`, "decision", "# One administrator role\n\nText.\n"),
    source(`${BASE}/decisions/2026-09-05-other-choice.md`, "decision", "# Another choice\n\nText.\n"),
  ];
  if (options.knowledge === false) return list;
  list.push(
    source(
      `${BASE}/knowledge/INDEX.md`,
      "knowledge-index",
      renderIndex(
        PROJECT,
        pages.map((page) => ({
          topic: page.topic,
          title: page.title,
          answer: options.answers?.[page.topic] ?? (page.topic === "roles" ? ROLES_ANSWER : `About ${page.title.toLowerCase()}.`),
        })),
      ),
    ),
  );
  for (const page of pages) list.push(source(`${BASE}/knowledge/${page.topic}.md`, "knowledge-page", renderPage(page)));
  return list;
}

let root: string;

/** Derive and persist a graph under a fresh root; returns the root the hook reads. */
async function indexOf(list: GraphSource[]): Promise<string> {
  const at = await mkdtemp(join(tmpdir(), "graph-knowledge-hook-"));
  const db = openGraphDb(join(at, GRAPH_DB_PATH));
  persistGraph(db, deriveGraph(list));
  db.close();
  return at;
}

function harnessInput(prompt: string): string {
  return JSON.stringify({ session_id: "s", hook_event_name: HOOK_EVENT, prompt });
}

function injected(at: string, prompt: string): string {
  return JSON.parse(runHook(harnessInput(prompt), { rootDir: at })).hookSpecificOutput.additionalContext;
}

function command(at: string, question: string): string {
  const db = new DatabaseSync(join(at, GRAPH_DB_PATH), { readOnly: true });
  try {
    return renderFacts(queryGraph(db, question));
  } finally {
    db.close();
  }
}

const cleanups: string[] = [];
beforeEach(async () => {
  root = await indexOf(sources([rolesPage("abc1234def"), STACK]));
  cleanups.push(root);
});
afterEach(async () => {
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("query-graph with a matched topic", () => {
  it("leads with the topic's line when the question uses only an alias", () => {
    const output = command(root, "who counts as the org admin?");
    expect(output.split("\n")[0]).toBe(ROLES_LINE);
    expect(output).toContain(`Seeds: topic ${PROJECT}/roles (matched "org admin")`);
  });

  it("ranks the topic ahead of the other seeds", () => {
    const db = new DatabaseSync(join(root, GRAPH_DB_PATH), { readOnly: true });
    try {
      const answer = queryGraph(db, "does the org admin follow single-role and access?");
      expect(answer.seeds[0]).toMatchObject({ type: "topic", name: `${PROJECT}/roles` });
      expect(answer.seeds.map((seed) => seed.type)).toEqual(["topic", "decision", "spec"]);
      expect(answer.topics?.map((topic) => topic.name)).toEqual([`${PROJECT}/roles`]);
    } finally {
      db.close();
    }
  });

  it("shows two matched topics, the longer match first, and leaves the third out", async () => {
    const three = await indexOf(sources([rolesPage("abc1234def"), STACK, BILLING]));
    cleanups.push(three);
    const output = command(three, "org admin, stack and environments, billing invoices");
    const lines = output.split("\n");
    expect(TOPIC_LINES_SHOWN).toBe(2);
    expect(lines[0]).toBe(`Stack and environments: About stack and environments. (${BASE}/knowledge/stack.md, unverified)`);
    expect(lines[1]).toBe(ROLES_LINE);
    expect(lines[2]).toBe("");
    expect(output).not.toContain("Billing: ");
  });
});

describe("the hook with a matched topic", () => {
  it("leads with the same line as query-graph", () => {
    const context = injected(root, "who counts as the org admin?");
    expect(context.split("\n")[0]).toBe(ROLES_LINE);
    expect(context.split("\n")[0]).toBe(command(root, "who counts as the org admin?").split("\n")[0]);
  });

  it("injects a matched topic that connects to nothing", () => {
    const context = injected(root, "how do stack and environments work here?");
    expect(context.split("\n")[0]).toBe(`Stack and environments: About stack and environments. (${BASE}/knowledge/stack.md, unverified)`);
    expect(context.endsWith("No facts connect to what the question named.")).toBe(true);
  });

  it("stays within the bound when many facts match, withholding the lowest-ranked facts", async () => {
    const paths = Array.from({ length: 80 }, (_, at) => `src/${"a-rather-long-directory-name/".repeat(8)}module-number-${String(at).padStart(3, "0")}.ts`);
    const wide = await indexOf(
      sources([rolesPage("abc1234def", { sources: { [REPO_KEY]: paths }, verified: { [REPO_KEY]: { date: "2026-10-01", commit: "abc1234def" } } })]),
    );
    cleanups.push(wide);
    const context = injected(wide, "who counts as the org admin?");
    expect(context.split("\n")[0]).toBe(ROLES_LINE);
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(HOOK_CONTEXT_LIMIT);
    expect(context).toMatch(/\d+ further ranked facts withheld to fit the injection budget\.$/);
  });

  it("cuts a long answer and still injects facts when the prompt also names a decision", async () => {
    const essay = "The administrator role is described at length. ".repeat(64);
    expect(Buffer.byteLength(essay, "utf8")).toBeGreaterThan(3000);
    const long = await indexOf(sources([rolesPage("abc1234def")], { answers: { roles: essay } }));
    cleanups.push(long);
    const context = injected(long, "does the org admin follow single-role?");
    const first = context.split("\n")[0];
    expect(first.startsWith(`Roles and permissions: ${essay.slice(0, TOPIC_ANSWER_SHOWN).trimEnd()}… (`)).toBe(true);
    expect(first).toContain(`(${ROLES_PATH}, verified 2026-10-01)`);
    expect(context).toContain("\n- ");
    expect(context).toContain(`decision ${PROJECT}/2026-09-01-single-role`);
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(HOOK_CONTEXT_LIMIT);
    expect(context).toBe(injected(long, "does the org admin follow single-role?"));
  });

  it("drops to one topic line when two and the header alone exceed the bound", async () => {
    const essay = "A long account of this topic. ".repeat(20);
    const both = await indexOf(sources([rolesPage("abc1234def"), STACK], { answers: { roles: essay, stack: essay } }));
    cleanups.push(both);
    const prompt = `org admin and stack and environments ${"z".repeat(2200)}`;
    const db = new DatabaseSync(join(both, GRAPH_DB_PATH), { readOnly: true });
    try {
      const bare = renderFacts({ ...queryGraph(db, prompt), facts: [] });
      expect(Buffer.byteLength(bare, "utf8")).toBeGreaterThan(HOOK_CONTEXT_LIMIT);
    } finally {
      db.close();
    }
    const context = injected(both, prompt);
    expect(context).toContain(`topic ${PROJECT}/roles (matched "org admin")`);
    const lines = context.split("\n");
    expect(lines[0].startsWith("Stack and environments: ")).toBe(true);
    expect(lines[1]).toBe("");
    expect(context).not.toContain("Roles and permissions: ");
    expect(Buffer.byteLength(context, "utf8")).toBeLessThanOrEqual(HOOK_CONTEXT_LIMIT);
    expect(command(both, prompt).split("\n")[1].startsWith("Roles and permissions: ")).toBe(true);
  });

  it("gives identical bytes for identical questions", () => {
    const input = harnessInput("who counts as the org admin?");
    expect(runHook(input, { rootDir: root })).toBe(runHook(input, { rootDir: root }));
  });
});

describe("the hook's topic gate", () => {
  /** An shop-like project whose roles topic answers to the common word "roles". */
  async function shopIndex(): Promise<string> {
    const base = "domains/it/projects/shop";
    const shop = (path: string, kind: GraphSource["kind"], content: string): GraphSource => ({ path, kind, content, project: "shop" });
    const page: PageSpec = { topic: "roles", title: "Roles and permissions", aliases: ["access roles"], currentTruth: ["An organisation has one administrator."] };
    const at = await indexOf([
      shop(`${base}/project.md`, "project", "# SHOP\n\nA registry.\n"),
      shop(`${base}/knowledge/INDEX.md`, "knowledge-index", renderIndex("shop", [{ topic: "roles", title: page.title, answer: "One administrator per organisation." }])),
      shop(`${base}/knowledge/roles.md`, "knowledge-page", renderPage(page)),
      ...sources([], { knowledge: false }),
    ]);
    cleanups.push(at);
    return at;
  }
  const SHOP_LINE = "Roles and permissions: One administrator per organisation. (domains/it/projects/shop/knowledge/roles.md, unverified)";

  it("injects nothing for a single-word alias in a prompt about something else", async () => {
    const at = await shopIndex();
    expect(runHook(harnessInput("add a roles column to the dashboard table"), { rootDir: at })).toBe(emptyOutput());
    const context = injected(at, "should the roles column follow other-choice?");
    expect(context).not.toContain("Roles and permissions");
    expect(context).not.toContain("topic shop/roles");
    expect(context).toMatch(/^Knowledge graph: /);
  });

  it("injects the topic when the prompt names its project, its full title or a multi-word alias", async () => {
    const at = await shopIndex();
    for (const prompt of ["which roles does shop have?", "how do roles and permissions work?", "who holds the access roles?"]) {
      expect(injected(at, prompt).split("\n")[0]).toBe(SHOP_LINE);
    }
  });

  it("gates query-graph the same way", async () => {
    const at = await shopIndex();
    const output = command(at, "add a roles column to the dashboard table");
    expect(output).not.toContain("Roles and permissions");
    expect(output).not.toContain("topic shop/roles");
  });
});

describe("a lone generic word", () => {
  /** An shop-like project whose stack topic answers to common words, as the real page does. */
  async function stackIndex(): Promise<string> {
    const base = "domains/it/projects/shop";
    const shop = (path: string, kind: GraphSource["kind"], content: string): GraphSource => ({ path, kind, content, project: "shop" });
    const page: PageSpec = {
      topic: "stack-and-architecture",
      title: "Stack and architecture",
      aliases: ["pipeline", "local", "deploy", "release branch"],
      currentTruth: ["Deployed by a pipeline to a cluster."],
    };
    const at = await indexOf([
      shop(`${base}/project.md`, "project", "# SHOP\n\nA registry.\n"),
      shop(
        `${base}/knowledge/INDEX.md`,
        "knowledge-index",
        renderIndex("shop", [{ topic: page.topic, title: page.title, answer: "Two repositories deployed by a pipeline." }]),
      ),
      shop(`${base}/knowledge/${page.topic}.md`, "knowledge-page", renderPage(page)),
      { path: "domains/it/projects/blog/project.md", kind: "project", content: "# BLOG\n\nA gateway.\n", project: "blog" },
    ]);
    cleanups.push(at);
    return at;
  }
  const STACK_LINE =
    "Stack and architecture: Two repositories deployed by a pipeline. (domains/it/projects/shop/knowledge/stack-and-architecture.md, unverified)";

  it("seeds nothing in a question that names nothing else, so query-graph answers no facts", async () => {
    const at = await stackIndex();
    const db = new DatabaseSync(join(at, GRAPH_DB_PATH), { readOnly: true });
    try {
      const answer = queryGraph(db, "how does the zorblax quuxification pipeline work?");
      expect(answer.matched).toBe(false);
      expect(renderFacts(answer)).toContain("no facts for");
    } finally {
      db.close();
    }
    expect(runHook(harnessInput("how does the zorblax quuxification pipeline work?"), { rootDir: at })).toBe(emptyOutput());
  });

  it("does not seed its topic when the prompt also names the topic's project", async () => {
    const at = await stackIndex();
    const prompt = "is the shop dev server still running on local?";
    expect(runHook(harnessInput(prompt), { rootDir: at })).not.toContain("Stack and architecture");
    const db = new DatabaseSync(join(at, GRAPH_DB_PATH), { readOnly: true });
    try {
      expect(queryGraph(db, prompt).seeds.map((seed) => `${seed.type} ${seed.name}`)).toEqual(["project shop"]);
    } finally {
      db.close();
    }
  });

  it("does not seed another project's topic from one-word matches in a prompt that names a project", async () => {
    const at = await stackIndex();
    const db = new DatabaseSync(join(at, GRAPH_DB_PATH), { readOnly: true });
    try {
      expect(queryGraph(db, "does the blog pipeline deploy on a push?").seeds.map((seed) => `${seed.type} ${seed.name}`)).toEqual(["project blog"]);
      expect(queryGraph(db, "does the shop pipeline deploy on a push?").topics?.map((topic) => topic.name)).toEqual(["shop/stack-and-architecture"]);
    } finally {
      db.close();
    }
  });

  it("still seeds its topic by an alias phrase, by the title, or by two of its words together", async () => {
    const at = await stackIndex();
    for (const prompt of ["when does the release branch go out?", "explain the stack and architecture", "does the pipeline deploy on a push?"]) {
      expect(injected(at, prompt).split("\n")[0]).toBe(STACK_LINE);
      expect(command(at, prompt).split("\n")[0]).toBe(STACK_LINE);
    }
  });
});

describe("a question that matches no topic", () => {
  it("renders byte for byte as it does on a graph with no knowledge base", async () => {
    const without = await indexOf(sources([], { knowledge: false }));
    cleanups.push(without);
    const question = "what was decided in other-choice?";
    expect(command(root, question)).toBe(command(without, question));
    expect(runHook(harnessInput(question), { rootDir: root })).toBe(runHook(harnessInput(question), { rootDir: without }));
    expect(command(root, question)).toMatch(/^Knowledge graph: /);
  });
});

describe("an index built before topics", () => {
  /** The entities table as it was before the title column, holding a topic only a newer deriver could have written. */
  async function legacyIndex(): Promise<string> {
    const old = await mkdtemp(join(tmpdir(), "graph-knowledge-old-"));
    cleanups.push(old);
    const dbPath = join(old, GRAPH_DB_PATH);
    const seed = openGraphDb(dbPath);
    seed.close();
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      DROP TABLE entities;
      CREATE TABLE entities (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
        source TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, closed_by TEXT);
      INSERT INTO entities VALUES ('t', 'topic', 'demo/roles', '${ROLES_ANSWER}', '${ROLES_PATH}', '2026-10-01', NULL, NULL);
      INSERT INTO entities VALUES ('d', 'decision', 'demo/2026-09-01-single-role', 'One role', 'decisions/x.md', 'unknown', NULL, NULL);
      INSERT INTO relations VALUES ('t', 'd', 'cites', '${ROLES_PATH}', 'unknown', NULL, NULL);
      INSERT INTO aliases VALUES ('org admin', 't', '${ROLES_PATH}');
    `);
    legacy.close();
    return old;
  }

  const columns = (dbPath: string): string[] => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return (db.prepare("PRAGMA table_info(entities)").all() as unknown as { name: string }[]).map((column) => column.name);
    } finally {
      db.close();
    }
  };

  const LEGACY_LINE = `${PROJECT}/roles: ${ROLES_ANSWER} (${ROLES_PATH}, verified 2026-10-01)`;

  it("is read by the hook and by query-graph, which fall back to the qualified name and leave the schema alone", async () => {
    const old = await legacyIndex();
    const dbPath = join(old, GRAPH_DB_PATH);

    expect(injected(old, "who counts as the org admin?").split("\n")[0]).toBe(LEGACY_LINE);

    // query-graph's own path: openGraphDb, then the shared renderer.
    const db = openGraphDb(dbPath);
    try {
      expect(renderFacts(queryGraph(db, "who counts as the org admin?")).split("\n")[0]).toBe(LEGACY_LINE);
      expect(readGraph(db).entities.find((entity) => entity.type === "topic")?.title).toBeUndefined();
    } finally {
      db.close();
    }
    expect(columns(dbPath)).not.toContain("title");
  });

  it("gains the title column on the next write, and the topic line then leads with the title", async () => {
    const old = await legacyIndex();
    const dbPath = join(old, GRAPH_DB_PATH);
    const db = openGraphDb(dbPath);
    try {
      persistGraph(db, deriveGraph(sources([rolesPage("abc1234def")])));
    } finally {
      db.close();
    }
    expect(columns(dbPath)).toContain("title");
    expect(injected(old, "who counts as the org admin?").split("\n")[0]).toBe(ROLES_LINE);
  });

  it("takes a duplicate-column error from a writer that raced it as the column already added", async () => {
    const old = await legacyIndex();
    const dbPath = join(old, GRAPH_DB_PATH);
    const db = openGraphDb(dbPath);
    const racer = openGraphDb(dbPath);
    try {
      persistGraph(racer, deriveGraph(sources([rolesPage("abc1234def")])));
      // This connection's first schema check answers as it would have before the racer committed.
      let checked = false;
      const lagging = new Proxy(db, {
        get(target, key) {
          if (key === "prepare") {
            return (sql: string) => {
              const statement = target.prepare(sql);
              if (checked || !sql.startsWith("PRAGMA table_info")) return statement;
              checked = true;
              return { all: () => (statement.all() as unknown as { name: string }[]).filter((column) => column.name !== "title") };
            };
          }
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      expect(() => persistGraph(lagging, deriveGraph(sources([rolesPage("abc1234def")])))).not.toThrow();
      expect(checked).toBe(true);
    } finally {
      racer.close();
      db.close();
    }
    expect(columns(dbPath).filter((column) => column === "title")).toEqual(["title"]);
    expect(injected(old, "who counts as the org admin?").split("\n")[0]).toBe(ROLES_LINE);
  });
});
