import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LoadedInstance } from "../workspaces/instance";

let TEST_ROOT: string;
let TEST_PROJECTS: string;
let TEST_INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: TEST_PROJECTS,
      codebasesDir: join(TEST_ROOT, "codebases"),
      instance: TEST_INSTANCE,
    };
  },
}));

import { handleRequest } from "../dashboard/server";
import { queryGraph, renderFacts } from "../graph/query";
import { refreshGraph } from "../graph/refresh";
import { openGraphDb, readGraph } from "../graph/store";
import { listKnowledgeProjects, listPageTopics, pageFile, rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout";
import { parsePage } from "../knowledge/page";
import { searchKnowledge } from "../knowledge/search";
import { runDetect } from "../validation/invariants";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { commitFiles, git, PROJECT, STACK_PAGE, makeKnowledgeFixture, rolesPage, writeKnowledgeBase, writeKnowledgeFile, type KnowledgeFixture } from "./helpers/knowledge-fixture";

/**
 * A knowledge base whose pages name no connected project reads, searches, validates, derives and
 * shows as recorded, answer for answer, in an install with workspaces and in one without.
 */

const RECORDED = join(__dirname, "fixtures", "knowledge-as-before.json");

const BROKEN = [
  "---",
  "topic: elsewhere",
  "title: Broken page",
  "aliases: not-a-list",
  "sources:",
  "  demo/demo-api: [../outside]",
  "verified: {}",
  "extra: kept",
  "---",
  "",
  "# Broken page",
  "",
  "## Current truth",
  "",
  "- The broken page still states one thing about roles.",
  "",
].join("\n");

const QUERIES = [
  "who counts as an org admin?",
  "what does ORGROLE do",
  "is the member value dormant in the interface?",
  "document database node deployment",
  "roles",
  "where is ROLE_TABLE",
  "nothing that any page says zzz",
];

let fixture: KnowledgeFixture;
let workspaceRoot: string;

async function writeProject(projectsDir: string, slug: string): Promise<void> {
  const dir = join(projectsDir, slug);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "decisions"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project.\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
  await writeFile(join(dir, "decisions", "2026-09-01-single-role.md"), "# One administrator role\n\nText.\n", "utf-8");
}

beforeAll(async () => {
  fixture = await makeKnowledgeFixture({ git: true });
  await writeProject(fixture.projectsDir, PROJECT);
  await writeProject(fixture.projectsDir, "garden");
  await writeKnowledgeBase(fixture.projectsDir, "garden", [STACK_PAGE]);
  await writeKnowledgeFile(fixture.projectsDir, "garden", "broken.md", BROKEN);

  workspaceRoot = await mkdtemp(join(tmpdir(), "as-before-"));
  const names: [string, string, string][] = [["work", "never-leaves", PROJECT], ["life", "may-sync", "garden"]];
  for (const [name, boundary, project] of names) {
    const dir = join(workspaceRoot, "workspaces", name);
    await mkdir(join(dir, "projects"), { recursive: true });
    await writeFile(join(dir, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
    await writeProject(join(dir, "projects"), project);
  }
  await writeFile(
    join(workspaceRoot, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
  const stamp = "abc1234def";
  await writeKnowledgeBase(join(workspaceRoot, "workspaces", "work", "projects"), PROJECT, [rolesPage(stamp), STACK_PAGE]);
  await writeKnowledgeBase(join(workspaceRoot, "workspaces", "life", "projects"), "garden", [rolesPage(stamp, { sources: {}, verified: {} })]);
  await writeKnowledgeFile(join(workspaceRoot, "workspaces", "life", "projects"), "garden", "broken.md", BROKEN);
});
afterAll(async () => {
  await fixture.cleanup();
  await rm(workspaceRoot, { recursive: true, force: true });
});

async function get(path: string): Promise<{ status: number; body: string }> {
  const captured = { status: 0, body: "" };
  const res = {
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(body: string) {
      captured.body = body;
    },
  } as unknown as ServerResponse;
  await handleRequest({ url: path, method: "GET" } as IncomingMessage, res);
  return captured;
}

/** Every answer the knowledge base gives under the root the config now points at. */
async function answers(roots: () => KnowledgeRoots, projects: [string, string][]): Promise<Record<string, unknown>> {
  const pages: Record<string, unknown> = {};
  const validate: Record<string, unknown> = {};
  const shown: Record<string, unknown> = {};
  const search: Record<string, unknown> = {};

  for (const [project, projectsDir] of projects) {
    expect(await listKnowledgeProjects(projectsDir)).toContain(project);
    for (const topic of await listPageTopics(projectsDir, project)) {
      pages[`${project}/${topic}`] = parsePage(readFileSync(pageFile(projectsDir, project, topic), "utf-8"), topic);
      shown[`${project}/${topic}`] = await get(`/knowledge/${project}/${topic}`);
    }
    shown[`${project} search`] = await get(`/knowledge/${project}?q=roles`);
    validate[project] = (await runDetect(project)).violations.filter(({ rule }) => rule.startsWith("knowledge-"));
    for (const query of QUERIES) {
      search[`${project}: ${query}`] = await searchKnowledge({ ...roots(), projectsDir }, { query, project });
    }
  }
  for (const query of QUERIES) {
    for (const budget of [1500, 500, 100]) search[`all ${budget}: ${query}`] = await searchKnowledge(roots(), { query, budget });
  }

  const report = await refreshGraph({ rootDir: TEST_ROOT, domain: "it", ...workspaceContext(TEST_INSTANCE) });
  const db = openGraphDb(report.index);
  try {
    const graph = {
      sources: report.sources,
      counts: report.counts,
      skipped: report.skipped,
      stored: readGraph(db),
      asked: ["roles", "what does demo contain", "stack of garden"].map((question) => renderFacts(queryGraph(db, question))),
    };
    return { pages, validate, shown, search, graph };
  } finally {
    db.close();
  }
}

/** The temporary root written as one fixed word, which is all that differs from run to run. */
const stable = (value: unknown): unknown => JSON.parse(JSON.stringify(value).split(TEST_ROOT).join("<root>"));

/** Each console page from the knowledge base's own part on, so that the look around it is free to change. */
function knowledgeOnly(value: unknown): unknown {
  const { shown, ...rest } = value as { shown: Record<string, { status: number; body: string }> };
  const cut = ([name, { status, body }]: [string, { status: number; body: string }]) => {
    const from = body.indexOf('<div class="knowledge">');
    if (from === -1) throw new Error(`${name} has no knowledge part`);
    return [name, { status, body: body.slice(from) }];
  };
  return { ...rest, shown: Object.fromEntries(Object.entries(shown).map(cut)) };
}

describe("a knowledge base written without connections", () => {
  // Compared as text, so that the order of fields counts too.
  const compare = (mode: string, value: unknown): void => {
    const recorded = JSON.parse(readFileSync(RECORDED, "utf-8")) as Record<string, unknown>;
    expect(JSON.stringify(knowledgeOnly(value), null, 1)).toEqual(JSON.stringify(knowledgeOnly(recorded[mode]), null, 1));
  };

  it("answers as recorded in an install without workspaces", async () => {
    TEST_ROOT = fixture.root;
    TEST_PROJECTS = fixture.projectsDir;
    TEST_INSTANCE = undefined;
    const value = await answers(() => rootsFromProjectsDir(fixture.projectsDir), [[PROJECT, fixture.projectsDir], ["garden", fixture.projectsDir]]);
    compare("plain", stable(value));
  });

  it("answers as recorded in an install with a workspace of each kind", async () => {
    TEST_ROOT = workspaceRoot;
    TEST_INSTANCE = loadInstance(workspaceRoot, "it");
    TEST_PROJECTS = TEST_INSTANCE.workspaces[0].projectsDir;
    const [work, life] = TEST_INSTANCE.workspaces;
    const value = await answers(
      () => ({ rootDir: workspaceRoot, projectsDir: work.projectsDir, codebasesDir: join(workspaceRoot, "codebases"), ...workspaceContext(TEST_INSTANCE) }),
      [[PROJECT, work.projectsDir], ["garden", life.projectsDir]],
    );
    compare("workspaces", stable(value));
  });
});

/**
 * What the built command answers to an install with no line for shared pages, recorded from the engine
 * before there was such a line. Its repository holds a docs/project/ of its own, and its project.md
 * speaks of shared pages in passing; neither switches anything on.
 * RECORD_WITHOUT_LINE=1 writes the record again, which is only right on an engine without the feature.
 */
describe("an install without the line for shared pages, through the built command", () => {
  const RECORD = join(__dirname, "fixtures", "knowledge-without-line.json");
  const SHOP = "bakery-shop";
  const REPOSITORY = "bakery/shop-api";
  let install: InstallFixture;

  beforeAll(async () => {
    install = await makeInstallFixture("knowledge-without-line-");
    await install.addBuiltCommand();
  }, 60_000);
  afterAll(() => install.cleanup());

  it("gives what was recorded", async () => {
    const project = join(install.root, "workspaces", "main", "projects", SHOP);
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(project, path)), { recursive: true });
      writeFileSync(join(project, path), text, "utf-8");
    };
    put("project.md", "# bakery-shop\n\n## Vision\n\nBread before eight. We may want Shared pages: some day.\n");
    put("decisions/2026-03-04-counter.md", "# Money at the counter\n\n**Date**: 2026-03-04\n\nNobody pays on the web.\n");
    put("state/meta.yaml", "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
    put("plans/20260101-m1.md", `# m1\n\n## Phase 1: P\n\n- task: P1.1\n  name: t\n  files: [codebases/${REPOSITORY}/src/slots.ts]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: true\n  done: ok\n\n---\n`);

    const repository = join(install.root, "codebases", REPOSITORY);
    mkdirSync(repository, { recursive: true });
    git(repository, ["init", "-q", "-b", "main"]);
    await commitFiles(repository, { "src/slots.ts": "export const SLOT_MINUTES = 10;\n", "src/ovens/start.ts": "export const start = 'by hand';\n", "docs/project/knowledge/unread.md": "Not a page of this install.\n" }, "First");

    const answers: Record<string, unknown> = {};
    const run = (name: string, command: string, input: unknown): any => {
      const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, command, input);
      const text = status === 0 ? stdout : stderr;
      let answer: any = text;
      try {
        answer = JSON.parse(text);
      } catch {
        // Kept as text.
      }
      answers[name] = { status, answer };
      return answer;
    };
    const keep = (name: string, { name: saved, mark }: any): void => void run(name, "keep", { name: saved, mark, approved: true });

    run("scaffold", "knowledge-scaffold", { project: SHOP, topics: ["ovens"] });
    keep(
      "keep new",
      run("propose new", "knowledge-propose", {
        project: SHOP,
        pages: [
          { topic: "pickup-slots", answer: "Ten minutes each.", facts: [{ says: "A pickup slot lasts ten minutes.", source: `${REPOSITORY}:src/slots.ts SLOT_MINUTES` }] },
          { topic: "payment", title: "How people pay", answer: "Only at the counter.", facts: [{ says: "Orders are paid at the counter.", source: "decisions/2026-03-04-counter.md" }] },
        ],
      }),
    );
    await commitFiles(repository, { "src/slots.ts": "export const SLOT_MINUTES = 15;\n" }, "Longer slots");
    run("drift", "knowledge-drift", { project: SHOP });
    keep("keep changed", run("propose changed", "knowledge-propose", { project: SHOP, pages: [{ topic: "pickup-slots", facts: [{ says: "A pickup slot lasts fifteen minutes.", source: `${REPOSITORY}:src/slots.ts`, replaces: `A pickup slot lasts ten minutes. (${REPOSITORY} src/slots.ts SLOT_MINUTES)` }] }] }));
    run("topics lacking", "knowledge-propose", { project: SHOP });
    run("refused source", "knowledge-propose", { project: SHOP, pages: [{ topic: "wrong", answer: "x", facts: [{ says: "x.", source: "decisions/none.md" }] }] });
    run("search", "knowledge-search", { project: SHOP, query: "how long is a pickup slot?" });
    run("search all", "knowledge-search", { query: "who takes money at the counter?" });
    run("find", "find", { question: "how long does a pickup slot last?" });
    run("find decision", "find", { question: "may somebody pay on the web?", project: SHOP });
    run("phase closed", "update-status", { project: SHOP, milestone: "m1", taskId: "P1.1", status: "done" });
    put("knowledge/broken.md", "---\ntopic: other\n---\n\n<<<<<<< mine\n[gone](../decisions/none.md)\n");
    run("validate", "validate", { project: SHOP });
    run("refresh graph", "refresh-graph", {});
    run("query graph", "query-graph", { question: "pickup slots" });

    const today = new Date().toISOString().slice(0, 10);
    const stable = JSON.stringify(answers, null, 1)
      .split(install.root)
      .join("<root>")
      .split(today)
      .join("<today>")
      .split(today.replaceAll("-", ""))
      .join("<today>")
      .replace(/engine\/\d+\.\d+\.\d+\//g, "engine/<version>/")
      .replace(/\b[0-9a-f]{32}\b/g, "<mark>")
      .replace(/\d{4}-\d{2}-\d{2}T[0-9:.]+Z/g, "<time>")
      .replace(/("?[A-Za-z]*(?:Ms|durationMs|elapsed)\\?"?: )\d+/g, "$1<ms>");
    if (process.env.RECORD_WITHOUT_LINE) writeFileSync(RECORD, `${stable}\n`, "utf-8");
    expect(`${stable}\n`).toEqual(readFileSync(RECORD, "utf-8"));
  }, 90_000);
});
