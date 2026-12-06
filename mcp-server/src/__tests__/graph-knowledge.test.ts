// derive -> knowledge/page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deriveGraph } from "../graph/derive";
import { entityId, UNDATED } from "../graph/model";
import { collectSources, refreshGraph } from "../graph/refresh";
import { openGraphDb, readGraph } from "../graph/store";
import { PROJECT, REPO_KEY, renderPage, rolesPage, writeKnowledgeBase, writeKnowledgeFile, type PageSpec } from "./helpers/knowledge-fixture";

/**
 * Knowledge topics in the graph: a fixture tree with a spec, a decision and a two-page knowledge
 * base, collected and derived the way refresh-graph does it. Fictional content only.
 */

const WEB_KEY = "demo/demo-web";
const KNOWLEDGE = `domains/it/projects/${PROJECT}/knowledge`;

const ROLES: PageSpec = rolesPage("abc1234def", {
  sources: { [REPO_KEY]: ["src/roles.ts", "src/auth/"], [WEB_KEY]: ["src/admin-card.tsx"] },
  verified: {
    [REPO_KEY]: { date: "2026-10-01", commit: "abc1234def" },
    [WEB_KEY]: { date: "2026-09-15", commit: "fed4321cba" },
  },
  why: [
    "[Single role decision](../decisions/2026-09-01-single-role.md)",
    "[The access spec](../specs/access.md#roles)",
    "[A decision nobody wrote](../decisions/2026-09-02-missing.md)",
  ],
});

const STACK: PageSpec = {
  topic: "stack",
  title: "Stack and environments",
  aliases: ["deployment"],
  sources: { [REPO_KEY]: ["src/roles.ts"] },
  verified: { [REPO_KEY]: { date: "2026-10-03", commit: "abc1234def" } },
  currentTruth: ["The API runs on Node and stores documents in a document database."],
  changes: ["2026-10-03 Page written."],
};

let root: string;

async function write(relative: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content, "utf-8");
}

async function buildTree(): Promise<void> {
  await write(`domains/it/projects/${PROJECT}/project.md`, "# Demo\n\nA demo project.\n");
  await write(`domains/it/projects/${PROJECT}/specs/access.md`, "# access\n\n### FR-001: Roles are checked\nText.\n");
  await write(`domains/it/projects/${PROJECT}/decisions/2026-09-01-single-role.md`, "# One administrator role\n\nText.\n");
}

async function addKnowledge(): Promise<void> {
  // The index gives roles its answer and leaves stack without one, so stack falls back to its first statement.
  await writeKnowledgeBase(join(root, "domains", "it", "projects"), PROJECT, [ROLES, STACK], {
    roles: "One effective administrator role per organisation.",
  });
  await writeKnowledgeFile(
    join(root, "domains", "it", "projects"),
    PROJECT,
    "INDEX.md",
    [
      "# demo",
      "",
      "## Topics",
      "",
      "- [Roles and permissions](roles.md) - One effective administrator role per organisation.",
      "- [Stack and environments](stack.md)",
      "",
    ].join("\n"),
  );
  await writeKnowledgeFile(join(root, "domains", "it", "projects"), PROJECT, "_template.md", renderPage({ topic: "_template", title: "Template" }));
}

const derive = async () => deriveGraph(await collectSources(root, "it"));
const topicId = (topic: string) => entityId("topic", `${PROJECT}/${topic}`);
const codepathId = (repository: string, path: string) => entityId("codepath", `${repository}:${path}`);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "graph-knowledge-"));
  await buildTree();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("collecting knowledge sources", () => {
  it("reads the index and every page as their own kinds, sorted, and leaves underscore files out", async () => {
    await addKnowledge();
    const sources = await collectSources(root, "it");
    expect(sources.filter((source) => source.kind.startsWith("knowledge")).map((source) => `${source.kind} ${source.path}`)).toEqual([
      `knowledge-index ${KNOWLEDGE}/INDEX.md`,
      `knowledge-page ${KNOWLEDGE}/roles.md`,
      `knowledge-page ${KNOWLEDGE}/stack.md`,
    ]);
    expect(sources.find((source) => source.kind === "knowledge-page")?.project).toBe(PROJECT);
  });
});

describe("topic entities", () => {
  it("derives one topic per page, described by its index answer or its first statement, titled, and dated by its oldest stamp", async () => {
    await addKnowledge();
    const graph = await derive();
    const topics = graph.entities.filter((entity) => entity.type === "topic");
    expect(topics).toEqual([
      {
        id: topicId("roles"),
        type: "topic",
        name: `${PROJECT}/roles`,
        description: "One effective administrator role per organisation.",
        title: "Roles and permissions",
        source: `${KNOWLEDGE}/roles.md`,
        validFrom: "2026-09-15",
      },
      {
        id: topicId("stack"),
        type: "topic",
        name: `${PROJECT}/stack`,
        description: "The API runs on Node and stores documents in a document database.",
        title: "Stack and environments",
        source: `${KNOWLEDGE}/stack.md`,
        validFrom: "2026-10-03",
      },
    ]);
  });

  it("dates an unstamped page with the undated placeholder", async () => {
    await addKnowledge();
    await writeKnowledgeFile(join(root, "domains", "it", "projects"), PROJECT, "stack.md", renderPage({ ...STACK, sources: {}, verified: {} }));
    const stack = (await derive()).entities.find((entity) => entity.id === topicId("stack"));
    expect(stack?.validFrom).toBe(UNDATED);
  });

  it("aliases the topic name, the title and every frontmatter alias to the topic", async () => {
    await addKnowledge();
    const graph = await derive();
    const aliases = graph.aliases.filter((alias) => alias.entityId === topicId("roles")).map((alias) => alias.alias);
    expect(aliases.sort()).toEqual(["org admin", "orgRole", "Roles and permissions", "roles"].sort());
  });
});

describe("topic relations", () => {
  it("links each source path through one codepath node, shared by every page that lists it", async () => {
    await addKnowledge();
    const graph = await derive();
    const codepaths = graph.entities.filter((entity) => entity.type === "codepath").map((entity) => entity.name);
    expect(codepaths).toEqual([`${REPO_KEY}:src/auth/`, `${REPO_KEY}:src/roles.ts`, `${WEB_KEY}:src/admin-card.tsx`]);

    const describing = graph.relations
      .filter((relation) => relation.predicate === "describes" && relation.to === codepathId(REPO_KEY, "src/roles.ts"))
      .map((relation) => [relation.from, relation.validFrom]);
    expect(describing).toEqual([
      [topicId("roles"), "2026-10-01"],
      [topicId("stack"), "2026-10-03"],
    ]);
    expect(graph.relations.filter((relation) => relation.predicate === "describes")).toHaveLength(4);
  });

  it("keeps codepaths that differ in case or in the repository/path split apart, and folds only a trailing slash", async () => {
    await addKnowledge();
    await writeKnowledgeFile(
      join(root, "domains", "it", "projects"),
      PROJECT,
      "stack.md",
      renderPage({
        ...STACK,
        sources: { [REPO_KEY]: ["src/Roles.ts", "src/auth"], "demo/demo": ["api-src/roles.ts"], "demo/demo-api-src": ["roles.ts"] },
        verified: {},
      }),
    );
    const graph = await derive();
    expect(codepathId(REPO_KEY, "src/Roles.ts")).not.toBe(codepathId(REPO_KEY, "src/roles.ts"));
    expect(codepathId("demo/demo", "api-src/roles.ts")).not.toBe(codepathId(REPO_KEY, "src/roles.ts"));
    expect(codepathId(REPO_KEY, "src/auth")).toBe(codepathId(REPO_KEY, "src/auth/"));
    expect(graph.entities.filter((entity) => entity.type === "codepath").map((entity) => entity.name)).toEqual([
      "demo/demo-api-src:roles.ts",
      `${REPO_KEY}:src/Roles.ts`,
      `${REPO_KEY}:src/auth/`,
      `${REPO_KEY}:src/roles.ts`,
      `${WEB_KEY}:src/admin-card.tsx`,
      "demo/demo:api-src/roles.ts",
    ]);
    const stackDescribes = graph.relations.filter((relation) => relation.predicate === "describes" && relation.from === topicId("stack"));
    expect(stackDescribes.map((relation) => relation.to).sort()).toEqual(
      [
        codepathId(REPO_KEY, "src/Roles.ts"),
        codepathId(REPO_KEY, "src/auth/"),
        codepathId("demo/demo", "api-src/roles.ts"),
        codepathId("demo/demo-api-src", "roles.ts"),
      ].sort(),
    );
  });

  it("cites the decision and spec a Why link resolves to, and skips a link to a missing file by name", async () => {
    await addKnowledge();
    const graph = await derive();
    const cites = graph.relations.filter((relation) => relation.predicate === "cites");
    expect(cites.map((relation) => [relation.from, relation.to])).toEqual([
      [topicId("roles"), entityId("decision", `${PROJECT}/2026-09-01-single-role`)],
      [topicId("roles"), entityId("spec", `${PROJECT}/access`)],
    ]);
    expect(graph.skipped).toContainEqual({
      path: `${KNOWLEDGE}/roles.md`,
      reason: 'Why link "A decision nobody wrote" (../decisions/2026-09-02-missing.md) resolves to decisions/2026-09-02-missing.md, which the project does not have',
    });
  });

  it("records a relative Why link outside the project's specs and decisions as a skip, not a silent drop", async () => {
    await addKnowledge();
    await writeKnowledgeFile(
      join(root, "domains", "it", "projects"),
      PROJECT,
      "stack.md",
      renderPage({ ...STACK, why: ["[The summary](../summary.md)"] }),
    );
    expect((await derive()).skipped).toContainEqual({
      path: `${KNOWLEDGE}/stack.md`,
      reason: 'Why link "The summary" (../summary.md) points at no spec or decision in the project',
    });
  });

  it("neither cites nor skips a web link", async () => {
    await addKnowledge();
    await writeKnowledgeFile(
      join(root, "domains", "it", "projects"),
      PROJECT,
      "stack.md",
      renderPage({
        ...STACK,
        why: ["[Vendor docs](https://example.com/docs)", "[Old docs](http://example.com)", "[Ask](mailto:ops@example.com)", "[Mirror](//example.com/docs)"],
      }),
    );
    const graph = await derive();
    expect(graph.skipped.filter((skip) => skip.path === `${KNOWLEDGE}/stack.md`)).toEqual([]);
    expect(graph.relations.filter((relation) => relation.predicate === "cites" && relation.from === topicId("stack"))).toEqual([]);
  });

  it("cites only the file a spec or decision was read from: a node another file named, or a wrong-case link, is a skip", async () => {
    await addKnowledge();
    // The plan's spec pointer makes a spec node with no spec file behind it.
    await write(`domains/it/projects/${PROJECT}/plans/20261001-ghosts.md`, "# ghosts\n\n## Spec\nspecs/ghost.md\n");
    await writeKnowledgeFile(
      join(root, "domains", "it", "projects"),
      PROJECT,
      "stack.md",
      renderPage({ ...STACK, why: ["[Ghost spec](../specs/ghost.md)", "[Shouting](../decisions/2026-09-01-Single-Role.md)"] }),
    );
    const graph = await derive();
    expect(graph.entities.some((entity) => entity.id === entityId("spec", `${PROJECT}/ghost`))).toBe(true);
    expect(graph.relations.filter((relation) => relation.predicate === "cites" && relation.from === topicId("stack"))).toEqual([]);
    expect(graph.skipped).toEqual(
      expect.arrayContaining([
        {
          path: `${KNOWLEDGE}/stack.md`,
          reason: 'Why link "Ghost spec" (../specs/ghost.md) resolves to specs/ghost.md, which the project does not have',
        },
        {
          path: `${KNOWLEDGE}/stack.md`,
          reason: 'Why link "Shouting" (../decisions/2026-09-01-Single-Role.md) resolves to decisions/2026-09-01-Single-Role.md, which the project does not have',
        },
      ]),
    );
  });

  it("counts a page whose frontmatter will not parse as a skip and derives its neighbours", async () => {
    await addKnowledge();
    await writeKnowledgeFile(join(root, "domains", "it", "projects"), PROJECT, "broken.md", "---\ntopic: [unclosed\n---\n\n## Current truth\n");
    const graph = await derive();
    expect(graph.skipped.filter((skip) => skip.path === `${KNOWLEDGE}/broken.md`)).toEqual([
      { path: `${KNOWLEDGE}/broken.md`, reason: expect.stringMatching(/^knowledge page not derived: The frontmatter does not parse as YAML/) },
    ]);
    expect(graph.entities.filter((entity) => entity.type === "topic").map((entity) => entity.name)).toEqual([`${PROJECT}/roles`, `${PROJECT}/stack`]);
  });
});

describe("determinism and the tree without knowledge", () => {
  it("derives the same graph twice", async () => {
    await addKnowledge();
    expect(await derive()).toEqual(await derive());
  });

  it("derives exactly what it did before knowledge support for a tree with no knowledge directory", async () => {
    // The derivation of this tree by the deriver as it was before topics existed, captured from it.
    const BASE = `domains/it/projects/${PROJECT}`;
    const project = entityId("project", PROJECT);
    const spec = entityId("spec", `${PROJECT}/access`);
    const fr = entityId("fr", `${PROJECT}/access#FR-001`);
    const decision = entityId("decision", `${PROJECT}/2026-09-01-single-role`);
    expect(await derive()).toEqual({
      entities: [
        { id: decision, type: "decision", name: `${PROJECT}/2026-09-01-single-role`, description: "One administrator role", source: `${BASE}/decisions/2026-09-01-single-role.md`, validFrom: "2026-09-01" },
        { id: fr, type: "fr", name: `${PROJECT}/access#FR-001`, description: "Roles are checked", source: `${BASE}/specs/access.md`, validFrom: UNDATED },
        { id: project, type: "project", name: PROJECT, description: "Demo", source: `${BASE}/project.md`, validFrom: UNDATED },
        { id: spec, type: "spec", name: `${PROJECT}/access`, description: "access", source: `${BASE}/specs/access.md`, validFrom: UNDATED },
      ],
      relations: [
        { from: project, to: decision, predicate: "contains", source: `${BASE}/decisions/2026-09-01-single-role.md`, validFrom: UNDATED },
        { from: project, to: spec, predicate: "declares", source: `${BASE}/specs/access.md`, validFrom: UNDATED },
        { from: spec, to: fr, predicate: "declares", source: `${BASE}/specs/access.md`, validFrom: UNDATED },
      ],
      aliases: [
        { alias: "2026-09-01-single-role", entityId: decision, source: `${BASE}/decisions/2026-09-01-single-role.md` },
        { alias: "access", entityId: spec, source: `${BASE}/specs/access.md` },
        { alias: "FR-001", entityId: fr, source: `${BASE}/specs/access.md` },
        { alias: "single-role", entityId: decision, source: `${BASE}/decisions/2026-09-01-single-role.md` },
      ],
      skipped: [],
    });
  });

  it("refreshes to identical stored graphs on two forced runs, and reports a page edit as drift", async () => {
    await addKnowledge();
    const dbPath = join(root, "assistant", "graph", "graph.db");
    const stored = () => {
      const db = openGraphDb(dbPath);
      try {
        return readGraph(db);
      } finally {
        db.close();
      }
    };
    await refreshGraph({ rootDir: root, domain: "it", dbPath, force: true });
    const first = stored();
    await refreshGraph({ rootDir: root, domain: "it", dbPath, force: true });
    expect(stored()).toEqual(first);
    expect(first.entities.filter((entity) => entity.type === "topic")).toHaveLength(2);

    await writeKnowledgeFile(join(root, "domains", "it", "projects"), PROJECT, "stack.md", renderPage({ ...STACK, aliases: ["hosting"] }));
    const report = await refreshGraph({ rootDir: root, domain: "it", dbPath });
    expect(report.refreshed).toBe(true);
    expect(report.drift.changed).toEqual([`${KNOWLEDGE}/stack.md`]);
  });
});
