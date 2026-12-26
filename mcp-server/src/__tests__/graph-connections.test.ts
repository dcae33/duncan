// derive -> knowledge/page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { entityId } from "../graph/model";
import { queryGraph, renderFacts } from "../graph/query";
import { FINGERPRINT_KEY, collectSources, refreshGraph } from "../graph/refresh";
import { openGraphDb, readGraph, readMeta, writeMeta } from "../graph/store";
import { contentHash } from "../utils/hash";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { makeWorkspacesFixture, runCli, writeKnowledgeBase, type PageSpec, type WorkspacesFixture } from "./helpers/knowledge-fixture";

/** The connected projects of a knowledge page as a relation of the graph. Fictional content only. */

let fixture: WorkspacesFixture;

const page = (connects: unknown, topic = "billing"): PageSpec => ({
  topic,
  title: topic,
  sources: { "demo/demo-api": ["src/a.ts"] },
  verified: { "demo/demo-api": { date: "2026-10-01", commit: "abc1234def" } },
  currentTruth: ["Invoices are written once a month."],
  connects,
});
const link = (project: string, how = "Zanzibar wording.") => ({ project, how });
const write = (projectsDir: string, project: string, connects: unknown) => writeKnowledgeBase(projectsDir, project, [page(connects)]);

const workspaces = () => workspaceContext(loadInstance(fixture.root, "it"));
const refresh = () => refreshGraph({ rootDir: fixture.root, domain: "it", ...workspaces() });

async function stored() {
  const report = await refresh();
  const db = openGraphDb(report.index);
  try {
    return { report, graph: readGraph(db), answer: renderFacts(queryGraph(db, "how does acme-portal/billing connect to acme-ledger")) };
  } finally {
    db.close();
  }
}

/** Each connects relation as "project/topic -> project". */
async function connected(): Promise<string[]> {
  const { graph } = await stored();
  const named = new Map(graph.entities.map((entity) => [entity.id, entity.name]));
  return graph.relations.filter(({ predicate }) => predicate === "connects").map(({ from, to }) => `${named.get(from)} -> ${named.get(to)}`).sort();
}

const setKind = (name: string, boundary: string) =>
  writeFile(join(fixture.root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");

beforeEach(async () => {
  fixture = await makeWorkspacesFixture({ work: ["acme-portal", "acme-ledger"], life: ["garden", "kitchen"] });
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("the relation from a topic to a connected project", () => {
  it("goes to a project that is there, dated as the page is, without the words", async () => {
    await write(fixture.work, "acme-portal", [link("acme-ledger")]);
    const { graph, answer } = await stored();
    const relations = graph.relations.filter(({ predicate }) => predicate === "connects");
    expect(relations).toEqual([
      {
        from: entityId("topic", "acme-portal/billing"),
        to: entityId("project", "acme-ledger"),
        predicate: "connects",
        source: "workspaces/work/projects/acme-portal/knowledge/billing.md",
        validFrom: "2026-10-01",
      },
    ]);
    expect(answer).toContain("connects");
    expect(answer).toContain("acme-ledger");
    expect(JSON.stringify(graph)).not.toContain("Zanzibar");
  });

  it("makes no project of a name that no folder has", async () => {
    await write(fixture.work, "acme-portal", [link("nowhere"), link("Acme-Ledger"), link("constructor"), link("__proto__"), link("../acme-ledger")]);
    const { graph } = await stored();
    expect(await connected()).toEqual([]);
    expect(graph.entities.filter(({ type }) => type === "project").map(({ name }) => name).sort()).toEqual(["acme-ledger", "acme-portal", "garden", "kitchen"]);
  });

  it("is left out where a page that may be synced names a project that never leaves", async () => {
    await write(fixture.life, "garden", [link("acme-ledger"), link("kitchen")]);
    await write(fixture.work, "acme-portal", [link("garden")]);
    expect(await connected()).toEqual(["acme-portal/billing -> garden", "garden/billing -> kitchen"]);
  });

  it("is kept back by the command too, which knows the kinds of the workspaces", async () => {
    await write(fixture.life, "garden", [link("acme-ledger"), link("kitchen")]);
    expect(runCli(fixture.root, "refresh-graph", {}).status).toBe(0);
    const printed = runCli(fixture.root, "query-graph", { question: "what does garden/billing connect" }).stdout;
    expect(printed).toContain("connects project kitchen");
    expect(printed).not.toContain("connects project acme-ledger");
  });

  it("is made anew when a workspace's kind changes, and the report names the file that moved", async () => {
    await write(fixture.life, "garden", [link("acme-ledger")]);
    await setKind("work", "may-sync");
    expect(await connected()).toEqual(["garden/billing -> acme-ledger"]);
    expect((await refresh()).refreshed).toBe(false);

    await setKind("work", "never-leaves");
    const { report } = await stored();
    expect(report.refreshed).toBe(true);
    expect(report.drift).toMatchObject({ added: [], removed: [], changed: ["workspaces/work/workspace.yaml"] });
    expect(await connected()).toEqual([]);
  });

  it("is there after the next refresh of an index that was built without it", async () => {
    const projectsDir = join(fixture.root, "domains", "it", "projects");
    await mkdir(join(projectsDir, "other"), { recursive: true });
    await writeFile(join(projectsDir, "other", "project.md"), "# other\n", "utf-8");
    await writeKnowledgeBase(projectsDir, "demo", [page([link("other")]), page(undefined, "plain")]);
    const plain = async () => refreshGraph({ rootDir: fixture.root, domain: "it" });
    const report = await plain();

    // What an index built before the field was read holds: the hash of each file's content alone.
    const before = Object.fromEntries((await collectSources(fixture.root, "it")).map(({ path, content }) => [path, contentHash(content)]));
    const db = openGraphDb(report.index);
    try {
      const now = JSON.parse(readMeta(db, FINGERPRINT_KEY)!) as Record<string, string>;
      const moved = Object.keys(now).filter((path) => now[path] !== before[path]);
      expect(moved).toEqual(["domains/it/projects/demo/knowledge/billing.md"]);
      expect(Object.keys(now)).toEqual(Object.keys(before));
      writeMeta(db, FINGERPRINT_KEY, JSON.stringify(before));
    } finally {
      db.close();
    }
    expect((await plain()).drift.changed).toEqual(["domains/it/projects/demo/knowledge/billing.md"]);
  });
});
