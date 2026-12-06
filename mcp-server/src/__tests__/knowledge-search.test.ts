// search -> page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_SEARCH_BUDGET, searchKnowledge } from "../knowledge/search";
import { rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout";
import {
  PROJECT,
  STACK_PAGE,
  makeKnowledgeFixture,
  rolesPage,
  runCli,
  writeKnowledgeBase,
  type KnowledgeFixture,
  type PageSpec,
} from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;
let roots: KnowledgeRoots;

beforeEach(async () => {
  fx = await makeKnowledgeFixture();
  roots = rootsFromProjectsDir(fx.projectsDir);
});
afterEach(async () => {
  await fx.cleanup();
});

const ROLES_PAGE = `domains/it/projects/${PROJECT}/knowledge/roles.md`;

describe("knowledge-search", () => {
  it("finds the page first from a question phrased only with its alias, with its pointer and date", async () => {
    const result = await searchKnowledge(roots, { query: "who counts as an org admin?", project: PROJECT });
    expect(result.projects).toEqual([PROJECT]);
    expect(result.hits[0]).toMatchObject({
      project: PROJECT,
      topic: "roles",
      title: "Roles and permissions",
      page: ROLES_PAGE,
      verified: "2026-10-01",
    });
    expect(result.hits[0].lines.length).toBeGreaterThan(0);
    expect(result.truncated).toBe(false);
  });

  it("matches a camelCase alias however the question cases it", async () => {
    const result = await searchKnowledge(roots, { query: "what does ORGROLE do", project: PROJECT });
    expect(result.hits[0].topic).toBe("roles");
  });

  it("returns the Common confusions bullet a question names words from", async () => {
    const result = await searchKnowledge(roots, { query: "is the member value dormant in the interface?", project: PROJECT });
    expect(result.hits[0].topic).toBe("roles");
    expect(result.hits[0].lines[0]).toEqual({
      section: "Common confusions",
      text: "The member value orgRole is dormant: nothing in the interface sets it.",
    });
  });

  it("folds accents and plurals", async () => {
    const result = await searchKnowledge(roots, { query: "Rôles?", project: PROJECT });
    expect(result.hits[0].topic).toBe("roles");
  });

  it("ranks an alias phrase above shared words, and marks an unstamped page unverified", async () => {
    const result = await searchKnowledge(roots, { query: "deployment of the organisation API", project: PROJECT });
    expect(result.hits.map((hit) => hit.topic)).toEqual(["stack", "roles"]);
    expect(result.hits[0].verified).toBe("unverified");
  });

  it("stays within the default budget for a long query over many pages, keeping the page pointer", async () => {
    const statement = (topic: string, n: number): string =>
      `The ${topic} organisation administrator member record approval role permission statement number ${n} is long enough to cost budget.`;
    const pages: PageSpec[] = Array.from({ length: 12 }, (_, at) => ({
      topic: `topic-${at}`,
      title: `Organisation topic ${at}`,
      currentTruth: [1, 2, 3, 4].map((n) => statement(`topic-${at}`, n)),
      commonConfusions: [statement(`confusion-${at}`, 5)],
    }));
    await writeKnowledgeBase(fx.projectsDir, PROJECT, pages);
    const query = "organisation administrator member record approval role permission statement long budget ".repeat(4);
    const result = await searchKnowledge(roots, { query, limit: 10 });
    expect(JSON.stringify(result.hits).length).toBeLessThanOrEqual(DEFAULT_SEARCH_BUDGET);
    expect(result.truncated).toBe(true);
    expect(result.hits.length).toBeGreaterThan(0);
    for (const hit of result.hits) expect(hit.page).toMatch(/^domains\/it\/projects\/demo\/knowledge\/[a-z0-9-]+\.md$/);
  });

  it("sets truncated under a small budget, dropping lines before hits and keeping the top hit", async () => {
    const result = await searchKnowledge(roots, { query: "org admin roles and the deployment", project: PROJECT, budget: 50 });
    expect(result.truncated).toBe(true);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0].lines).toEqual([]);
    expect(result.hits[0].page).toBe(ROLES_PAGE);
  });

  it("ranks by a Where in code symbol without returning that bullet as a line", async () => {
    await writeKnowledgeBase(fx.projectsDir, PROJECT, [
      rolesPage("abc1234"),
      {
        topic: "exports",
        title: "Exports",
        currentTruth: ["A nightly job writes the ledger export."],
        whereInCode: ["demo/demo-api src/ledger/export.ts reconcileLedger"],
      },
    ]);
    const result = await searchKnowledge(roots, { query: "who calls reconcileLedger?", project: PROJECT });
    expect(result.hits.map((hit) => hit.topic)).toEqual(["exports"]);
    expect(result.hits[0].lines).toEqual([{ section: "Current truth", text: "A nightly job writes the ledger export." }]);
    for (const line of result.hits[0].lines) expect(line.text).not.toContain("reconcileLedger");
  });

  it("holds the whole printed result to the budget, query and projects included", async () => {
    const query = `org admin roles deployment ${"padding words for a long question ".repeat(8)}`;
    const full = await searchKnowledge(roots, { query, project: PROJECT, budget: 100_000 });
    expect(JSON.stringify(full.hits).length).toBeLessThan(900);
    for (const budget of [600, 750, 900]) {
      const result = await searchKnowledge(roots, { query, project: PROJECT, budget });
      expect(JSON.stringify(result).length).toBeLessThanOrEqual(budget);
      expect(result.truncated).toBe(true);
      expect(result.hits[0].page).toBe(ROLES_PAGE);
    }
  });

  it("searches nothing for an unknown project, a traversal string included", async () => {
    for (const project of ["nope", "../../../etc", "demo/../demo", ".hidden"]) {
      expect(await searchKnowledge(roots, { query: "roles", project })).toEqual({ query: "roles", projects: [], hits: [], truncated: false });
    }
  });

  it("returns empty hits for a project without knowledge/", async () => {
    await mkdir(join(fx.projectsDir, "plain"), { recursive: true });
    expect(await searchKnowledge(roots, { query: "roles", project: "plain" })).toEqual({
      query: "roles",
      projects: ["plain"],
      hits: [],
      truncated: false,
    });
  });

  it("searches every project with knowledge/ when none is named, in stable order", async () => {
    await writeKnowledgeBase(fx.projectsDir, "another", [
      rolesPage("abc1234", { sources: {}, verified: {} }),
      { ...STACK_PAGE, aliases: [] },
    ]);
    const result = await searchKnowledge(roots, { query: "org admin roles" });
    expect(result.projects).toEqual(["another", PROJECT]);
    expect(result.hits.map((hit) => `${hit.project}/${hit.topic}`)).toEqual(["another/roles", `${PROJECT}/roles`]);
  });

  it("prints identical bytes for the same query over the same tree", async () => {
    const first = JSON.stringify(await searchKnowledge(roots, { query: "org admin roles deployment" }));
    const second = JSON.stringify(await searchKnowledge(roots, { query: "org admin roles deployment" }));
    expect(second).toBe(first);
  });

  it("refuses an empty query and an unusable limit or budget", async () => {
    await expect(searchKnowledge(roots, { query: "  " })).rejects.toThrow("Missing required: query");
    await expect(searchKnowledge(roots, { query: "roles", limit: 0 })).rejects.toThrow("Invalid limit");
    await expect(searchKnowledge(roots, { query: "roles", budget: 2.5 })).rejects.toThrow("Invalid budget");
  });
});

describe("knowledge-search in the CLI", () => {
  it("prints compact JSON within the budget and exits 0, also for a project without knowledge/", async () => {
    const found = runCli(fx.root, "knowledge-search", { query: "org admin", project: PROJECT });
    expect(found.status).toBe(0);
    expect(found.stdout.trim().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(found.stdout);
    expect(parsed.hits[0].page).toBe(ROLES_PAGE);
    expect(found.stdout.trim().length).toBeLessThanOrEqual(DEFAULT_SEARCH_BUDGET);

    await mkdir(join(fx.projectsDir, "plain"), { recursive: true });
    const empty = runCli(fx.root, "knowledge-search", { query: "roles", project: "plain" });
    expect(empty.status).toBe(0);
    expect(JSON.parse(empty.stdout).hits).toEqual([]);
  });

  it("appears in help and in dispatch, loaded lazily", () => {
    const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}knowledge-search .*requires: query; optional project/m);
    expect(cli).toContain('"knowledge-search": cmdKnowledgeSearch,');
  });
});
