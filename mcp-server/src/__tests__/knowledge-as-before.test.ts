import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { PROJECT, STACK_PAGE, makeKnowledgeFixture, rolesPage, writeKnowledgeBase, writeKnowledgeFile, type KnowledgeFixture } from "./helpers/knowledge-fixture";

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
