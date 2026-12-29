jest.mock("../config.js", () => ({ config: {} }));

import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deriveGraph } from "../graph/derive";
import { collectSources } from "../graph/refresh";
import { queryGraph, renderFacts } from "../graph/query";
import { openGraphDb, persistGraph } from "../graph/store";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { initWorkspace } from "../workspaces/init";
import { git } from "./helpers/knowledge-fixture";
import { renderPage } from "./helpers/knowledge-fixture";

/** The graph of an invented bakery whose pages are moved from its workspace into its repository. */

const PROJECT = "bakery-shop";
const OWN = `workspaces/work/projects/${PROJECT}`;
const SHARED = "codebases/bakery/shop-api/docs/project";

let root: string;

const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const move = (from: string, to: string): void => {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  renameSync(join(root, from), join(root, to));
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "graph-shared-"));
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  put(`${OWN}/project.md`, "# bakery-shop\n\n## Vision\n\nBread before eight.\n");
  put(`${OWN}/decisions/2026-03-04-counter.md`, "# Money at the counter\n\nNobody pays on the web.\n");
  put(`${OWN}/knowledge/INDEX.md`, "# Shop\n\n## Topics\n\n- [Payment](payment.md) - Only at the counter.\n- [Stock](stock.md) - Counted each night.\n");
  put(`${OWN}/knowledge/payment.md`, renderPage({ topic: "payment", title: "How people pay", sources: { "bakery/shop-api": ["src/pay.ts"] }, currentTruth: ["Orders are paid at the counter."], why: ["[Money at the counter](../decisions/2026-03-04-counter.md)"] }));
  put(`${OWN}/knowledge/stock.md`, renderPage({ topic: "stock", title: "Stock", currentTruth: ["The shelves are counted each night."], why: ["[Money at the counter](../decisions/2026-03-04-counter.md)"] }));
  mkdirSync(join(root, "codebases/bakery/shop-api"), { recursive: true });
  git(join(root, "codebases/bakery/shop-api"), ["init", "-q", "-b", "main"]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sources = async () => collectSources(root, "it", workspaceContext(loadInstance(root, "it")).workspaces);
/** The topics and what they reach, without the files they were read from. */
const topics = async () => {
  const graph = deriveGraph(await sources());
  const entities = graph.entities.filter(({ type }) => type === "topic").map(({ name, title, description }) => ({ name, title, description }));
  const relations = graph.relations.filter(({ predicate }) => predicate === "describes" || predicate === "cites").map(({ from, to, predicate }) => `${from} ${predicate} ${to}`);
  return { entities: entities.sort((a, b) => a.name.localeCompare(b.name)), relations: relations.sort() };
};
const carry = (): void => {
  move(`${OWN}/knowledge/payment.md`, `${SHARED}/knowledge/payment.md`);
  move(`${OWN}/decisions/2026-03-04-counter.md`, `${SHARED}/decisions/2026-03-04-counter.md`);
  put(`${SHARED}/knowledge/INDEX.md`, "# shop-api\n\n## Topics\n\n- [Payment](payment.md) - Only at the counter.\n");
  put(`${OWN}/knowledge/INDEX.md`, "# Shop\n\n## Topics\n\n- [Stock](stock.md) - Counted each night.\n");
  put(`${OWN}/project.md`, "# bakery-shop\n\n**Shared pages**: bakery/shop-api\n\n## Vision\n\nBread before eight.\n");
};

it("has the same topics and links after the pages were carried over, the own page's link to a carried decision too", async () => {
  const before = await topics();
  expect(before.relations.filter((relation) => relation.includes(" cites "))).toHaveLength(2);
  carry();
  expect(await topics()).toEqual(before);
});

it("reads the shared files from the repository, and one of a name both places hold once", async () => {
  carry();
  put(`${OWN}/knowledge/payment.md`, renderPage({ topic: "payment", title: "Passed over", currentTruth: ["Old."] }));
  put(`${OWN}/decisions/2026-03-04-counter.md`, "# Passed over\n");
  const paths = (await sources()).map(({ path }) => path);
  expect(paths).toContain(`${SHARED}/knowledge/payment.md`);
  expect(paths).toContain(`${SHARED}/decisions/2026-03-04-counter.md`);
  expect(paths).not.toContain(`${OWN}/knowledge/payment.md`);
  expect(paths).not.toContain(`${OWN}/decisions/2026-03-04-counter.md`);
});

it("leaves the pages and decisions of a project out when its line is at fault", async () => {
  put(`${OWN}/project.md`, "# bakery-shop\n\n**Shared pages**: ../out\n");
  const kinds = (await sources()).filter((source) => source.project === PROJECT).map(({ kind }) => kind);
  expect(kinds).toEqual(["project"]);
});

describe("the one-line answer of a topic", () => {
  const said = "whether its code has moved on is not looked at here";
  const answerTo = async (question: string): Promise<string> => {
    const graph = deriveGraph(await sources());
    const db = openGraphDb(join(root, "graph.db"));
    try {
      persistGraph(db, graph);
      return renderFacts(queryGraph(db, question));
    } finally {
      db.close();
    }
  };

  it("says for a shared page that its code is not looked at, and which command tells it", async () => {
    carry();
    const line = (await answerTo("how does bakery-shop/payment work?")).split("\n")[0];
    expect(line).toContain("Only at the counter.");
    expect(line).toContain(`${said}; node mcp-server/dist/cli.js knowledge-drift '{"project":"${PROJECT}"}' tells it`);
    expect(await answerTo("how does bakery-shop/stock work?")).not.toContain(said);
  });

  it("is the same to the byte for a project without the line", async () => {
    const [first] = (await answerTo("how does bakery-shop/payment work?")).split("\n");
    expect(first).toBe(`How people pay: Only at the counter. (${OWN}/knowledge/payment.md, unverified)`);
  });
});
