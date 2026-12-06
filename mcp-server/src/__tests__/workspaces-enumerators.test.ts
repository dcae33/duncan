import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openGraphDb } from "../graph/store";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";

/**
 * Every subsystem that lists projects or builds a project path on its own, over a root with two
 * workspaces (work holds acme-portal, life holds garden) and over a legacy root that holds the same
 * two projects under domains/it/projects. Workspace mode must see both projects with their
 * workspace; legacy mode must give today's results with no workspace anywhere.
 */

let TEST_ROOT: string;
let INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    const instance = INSTANCE;
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: instance
        ? instance.workspaces.find((workspace) => workspace.name === instance.default)!.projectsDir
        : join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      ...(instance ? { instance, workspaces: instance.workspaces } : {}),
    };
  },
}));

import { effortMonth } from "../activity/effort-month";
import { runReadOnly } from "../commands/read-only";
import { buildDashboardModel, loadKnowledgeIndexView, loadKnowledgeSearchView } from "../dashboard/model";
import { startServer, type ServeHandle } from "../dashboard/server";
import { renderDashboard } from "../dashboard/templates";
import { createProjectWatcher } from "../dashboard/watch";
import { scanDeclaredDesignSystem } from "../design/scan";
import { refreshGraph, collectSources } from "../graph/refresh";
import { buildHousekeepingReport, renderHousekeepingText } from "../housekeeping/index";
import { searchKnowledge } from "../knowledge/search";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { projectAliases, resolveProject } from "../annotate/projects";
import { todosPath } from "../annotate/store";
import { cardFilePath } from "../posture/cards";
import { attributeEvents, loadAttributionSources } from "../metrics/attribution";
import { backfillFromRecorded, captureSnapshot } from "../metrics/capture";
import { METRICS_PATH, readSnapshots } from "../metrics/snapshots";
import type { AgentEvent } from "../metrics/agent-event";
import { projectPath, projectsDirFor, projectWorkspace } from "../utils/files";
import { readOrInitLedger } from "../utils/history";
import { workspaceContext } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { ProjectConflictError, listProjects } from "../workspaces/resolve";
import { renderIndex, renderPage } from "./helpers/knowledge-fixture";

const PROJECTS = [
  { name: "acme-portal", workspace: "work" },
  { name: "garden", workspace: "life" },
];

const SPEC = `# Main

**Status**: active

## Objective
A fixture spec.

## Success Criteria
- **SC-001**: It works
  Observed by: npm test

## Functional Requirements

### FR-001: First
It does the first thing.
**Acceptance**: npm test
`;

const plan = (name: string): string =>
  `# first\n\n## Overview\nA fixture plan for ${name}.\n\n## Done When\n- \`npm test\` passes (meets: SC-001)\n\n## Spec\nspecs/main.md\n\n---\n\n## Phase 1: Work\n\n- task: P1.1\n  name: Do it\n  files: [a.ts]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Do it.\n  verify: npm test\n  done: Done.\n`;

/** One project's files, written the way the workflow commands leave them. */
async function writeProject(projectsDir: string, name: string): Promise<void> {
  const dir = join(projectsDir, name);
  await mkdir(join(dir, "specs"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await mkdir(join(dir, "decisions"), { recursive: true });
  await mkdir(join(dir, "knowledge"), { recursive: true });
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${name}\n\nThe ${name} project.\n`, "utf-8");
  await writeFile(join(dir, "specs", "main.md"), SPEC, "utf-8");
  await writeFile(join(dir, "plans", "20261102-first.md"), plan(name), "utf-8");
  await writeFile(join(dir, "decisions", "2026-11-02-use-it.md"), `# Use it\n\nWe use it. See specs/main.md.\n`, "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: 2026-11-02T00:00:00.000Z\nactiveMilestones: [first]\n", "utf-8");
  await writeFile(
    join(dir, "state", "milestones", "first.yaml"),
    "milestone: first\ntasks:\n  P1.1:\n    status: in_progress\nplan: 20261102-first.md\nstarted: 2026-11-02\n",
    "utf-8",
  );
  await writeFile(
    join(dir, "state", "history.yaml"),
    `project: ${name}\nmilestones:\n  - name: shipped\n    started: 2026-11-01\n    completed: 2026-11-02\n    status: done\n    plan: 20261101-shipped.md\n    outcome: completed\n    tasks: {}\n`,
    "utf-8",
  );
  await writeFile(
    join(dir, "knowledge", "INDEX.md"),
    renderIndex(name, [{ topic: "tides", title: `${name} tides`, answer: "How the moon pulls." }]),
    "utf-8",
  );
  await writeFile(
    join(dir, "knowledge", "tides.md"),
    renderPage({ topic: "tides", title: `${name} tides`, aliases: ["moon pull"], currentTruth: [`The ${name} tides follow the moon.`], changes: ["2026-11-02 Page written."] }),
    "utf-8",
  );
}

async function buildWorkspaceRoot(): Promise<void> {
  await mkdir(join(TEST_ROOT, "domains"), { recursive: true });
  await initWorkspace(TEST_ROOT, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(TEST_ROOT, { name: "life", sphere: "life", boundary: "may-sync" });
  INSTANCE = loadInstance(TEST_ROOT, "it");
  for (const { name, workspace } of PROJECTS) await writeProject(join(TEST_ROOT, "workspaces", workspace, "projects"), name);
}

async function buildLegacyRoot(): Promise<void> {
  INSTANCE = undefined;
  for (const { name } of PROJECTS) await writeProject(join(TEST_ROOT, "domains", "it", "projects"), name);
}

const workspaceFolders = () => workspaceContext(INSTANCE).workspaces!;
const defaultProjectsDir = () => INSTANCE!.workspaces[0].projectsDir;
const legacyProjectsDir = () => join(TEST_ROOT, "domains", "it", "projects");
const repoContext = () =>
  INSTANCE
    ? { rootDir: TEST_ROOT, projectsDir: defaultProjectsDir(), ...workspaceContext(INSTANCE) }
    : { rootDir: TEST_ROOT, projectsDir: legacyProjectsDir() };

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "workspaces-enumerators-"));
  INSTANCE = undefined;
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("two workspaces: every enumerating subsystem sees both projects", () => {
  beforeEach(async () => {
    await buildWorkspaceRoot();
  });

  it("dashboard model, rendered pages and the live server list both projects with their workspace", async () => {
    const model = await buildDashboardModel();
    expect(model.projects.map((project) => [project.slug, project.workspace])).toEqual([
      ["acme-portal", "work"],
      ["garden", "life"],
    ]);
    expect(model.totals.projects).toBe(2);
    expect((await buildDashboardModel("garden")).projects[0]).toMatchObject({ slug: "garden", workspace: "life", active: [{ name: "first" }] });

    const pages = renderDashboard(model);
    expect(pages["index.html"]).toContain("acme-portal");
    expect(pages["index.html"]).toContain("garden");
    expect(pages["garden.html"]).toContain("Workspace: life");

    const handle: ServeHandle = await startServer(0);
    try {
      const base = `http://127.0.0.1:${handle.port}`;
      const index = await (await fetch(`${base}/`)).text();
      expect(index).toContain("garden.html");
      expect(index).toContain("acme-portal.html");
      const page = await fetch(`${base}/garden.html`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("The garden project.");
    } finally {
      await handle.close();
    }
  });

  it("the knowledge views open a project in either workspace", async () => {
    const view = await loadKnowledgeIndexView("garden");
    expect(view).toMatchObject({ project: "garden", exists: true });
    expect(view?.knowledgeDir).toBe("workspaces/life/projects/garden/knowledge");
    const search = await loadKnowledgeSearchView("garden", "tides");
    expect(search?.hits.map((hit) => hit.project)).toEqual(["garden"]);
  });

  it("the live watcher watches every workspace's projects folder", async () => {
    const seen = new Set<string>();
    const watcher = createProjectWatcher(
      workspaceFolders().map((workspace) => workspace.projectsDir),
      (slug) => seen.add(slug),
      { debounceMs: 20 },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await writeFile(join(TEST_ROOT, "workspaces", "work", "projects", "acme-portal", "todos.md"), "a\n", "utf-8");
      await writeFile(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "todos.md"), "b\n", "utf-8");
      const deadline = Date.now() + 5000;
      while (seen.size < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      watcher.close();
    }
    expect([...seen].sort()).toEqual(["acme-portal", "garden"]);
  });

  it("graph refresh reads both workspaces into one graph, root-relative, workspace on each project", async () => {
    const sources = await collectSources(TEST_ROOT, "it", workspaceFolders());
    const projectSources = sources.filter((source) => source.kind === "project");
    expect(projectSources.map((source) => [source.path, source.project, source.workspace])).toEqual([
      ["workspaces/work/projects/acme-portal/project.md", "acme-portal", "work"],
      ["workspaces/life/projects/garden/project.md", "garden", "life"],
    ]);
    for (const kind of ["spec", "plan", "decision", "milestone", "ledger"] as const) {
      expect(sources.filter((source) => source.kind === kind && source.project === "garden").length).toBeGreaterThan(0);
    }
    expect(sources.every((source) => !source.path.startsWith("domains/it/projects"))).toBe(true);

    const dbPath = join(TEST_ROOT, "assistant", "graph", "graph.db");
    const report = await refreshGraph({ rootDir: TEST_ROOT, domain: "it", dbPath, workspaces: workspaceFolders() });
    expect(report.refreshed).toBe(true);
    const db = openGraphDb(dbPath);
    try {
      const rows = db.prepare("SELECT name, workspace, source FROM entities WHERE type = 'project' ORDER BY name").all() as unknown as {
        name: string;
        workspace: string | null;
        source: string;
      }[];
      expect(rows.map((row) => [row.name, row.workspace])).toEqual([
        ["acme-portal", "work"],
        ["garden", "life"],
      ]);
      expect(rows[1].source).toBe("workspaces/life/projects/garden/project.md");
      const plans = db.prepare("SELECT name FROM entities WHERE type = 'plan' ORDER BY name").all() as unknown as { name: string }[];
      expect(plans.map((row) => row.name)).toEqual(expect.arrayContaining(["acme-portal/20261102-first", "garden/20261102-first"]));
    } finally {
      db.close();
    }
    // A second refresh over an unchanged tree is a no-op, as in legacy mode.
    expect((await refreshGraph({ rootDir: TEST_ROOT, domain: "it", dbPath, workspaces: workspaceFolders() })).refreshed).toBe(false);
  });

  it("graph refresh refuses a project name two workspaces hold", async () => {
    await writeProject(join(TEST_ROOT, "workspaces", "life", "projects"), "acme-portal");
    await expect(refreshGraph({ rootDir: TEST_ROOT, domain: "it", dbPath: join(TEST_ROOT, "g.db"), workspaces: workspaceFolders() })).rejects.toThrow(ProjectConflictError);
  });

  it("metrics capture and backfill count both workspaces' projects, keyed by project name", async () => {
    const record = await captureSnapshot({
      rootDir: TEST_ROOT,
      projectsDir: defaultProjectsDir(),
      workspaces: workspaceFolders(),
      trigger: "on-demand",
      ts: "2026-11-02T12:00:00.000Z",
    });
    expect(record.validate).toMatchObject({ projects: 2 });
    expect(record.milestones).toEqual({ total: 2, byProject: { "acme-portal": 1, garden: 1 } });
    expect(record.missing).not.toContain("validate");
    expect(record.missing).not.toContain("milestones");

    const baselines = join(TEST_ROOT, "assistant", "evals", "baselines");
    await mkdir(baselines, { recursive: true });
    await writeFile(
      join(baselines, "2026-11-02.json"),
      JSON.stringify({ id: "2026-11-02", run: { totals: { rows: 1, properties: 1, passed: 1, failed: 0 }, cost: { outputBytes: 1 } } }),
      "utf-8",
    );
    expect(await backfillFromRecorded({ rootDir: TEST_ROOT, projectsDir: defaultProjectsDir(), workspaces: workspaceFolders() })).toEqual({ written: 1, skipped: 0 });
    const { snapshots } = await readSnapshots(join(TEST_ROOT, METRICS_PATH));
    expect(snapshots[0].milestones).toEqual({ total: 2, byProject: { "acme-portal": 1, garden: 1 } });
  });

  it("metrics name a project two workspaces hold as a missing source instead of merging it", async () => {
    await writeProject(join(TEST_ROOT, "workspaces", "life", "projects"), "acme-portal");
    const record = await captureSnapshot({
      rootDir: TEST_ROOT,
      projectsDir: defaultProjectsDir(),
      workspaces: workspaceFolders(),
      trigger: "on-demand",
      ts: "2026-11-02T12:00:00.000Z",
    });
    expect(record.missing).toEqual(expect.arrayContaining(["validate", "milestones"]));
    expect(record.validate).toBeUndefined();
  });

  it("attribution reads every workspace's plans and matches a path under any workspace by project name", async () => {
    const sources = await loadAttributionSources(TEST_ROOT, defaultProjectsDir(), workspaceFolders());
    expect(sources.projects).toEqual(["acme-portal", "garden"]);
    expect(sources.plans).toEqual({ "acme-portal": { first: ["P1.1"] }, garden: { first: ["P1.1"] } });
    expect(sources.projectFolders).toEqual(["workspaces/work/projects", "workspaces/life/projects"]);

    const event = (target: string, sessionId = "s"): AgentEvent => ({
      v: 1,
      kind: "tool-call",
      host: "h",
      sessionId,
      ts: "2026-11-02T09:00:00.000Z",
      tool: "Read",
      toolUseId: `t_${target}`,
      status: "ok",
      target,
    });
    const attributed = attributeEvents(
      [
        event(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "specs", "main.md")),
        event(join(TEST_ROOT, "workspaces", "work", "projects", "acme-portal", "project.md")),
        // Recorded before garden moved into a workspace: still matched by name.
        event(join(TEST_ROOT, "domains", "it", "projects", "garden", "project.md")),
        // The host's own projects folder is not a project folder of ours.
        // A session of its own: in the first one, the project already named would be kept.
        event("/home/someone/.claude/projects/garden/session.jsonl", "other"),
      ],
      sources,
    ).events.map((entry) => entry.attribution.project);
    expect(attributed).toEqual(["garden", "acme-portal", "garden", undefined]);
  });

  it("validate and milestones cover both workspaces, naming the workspace", async () => {
    expect(await runReadOnly("validate", repoContext(), { project: "garden" })).toMatchObject({ project: "garden", workspace: "life" });
    expect(await runReadOnly("validate", repoContext(), { project: "acme-portal" })).toMatchObject({ project: "acme-portal", workspace: "work" });
    const listing = (await runReadOnly("milestones", repoContext(), { all: true })) as { projects: { project: string; workspace: string; active: string[] }[] };
    expect(listing.projects.map((entry) => [entry.project, entry.workspace, entry.active])).toEqual([
      ["acme-portal", "work", ["first"]],
      ["garden", "life", ["first"]],
    ]);
  });

  it("housekeeping resolves a project in either workspace and names its workspace", async () => {
    for (const { name, workspace } of PROJECTS) {
      const report = await buildHousekeepingReport(
        { project: name },
        { rootDir: TEST_ROOT, projectsDir: projectsDirFor(name), codebasesDir: join(TEST_ROOT, "codebases"), workspace, now: new Date("2026-11-02T12:00:00Z"), procRoot: join(TEST_ROOT, "no-proc") },
      );
      expect(report).toMatchObject({ project: name, workspace });
      expect(renderHousekeepingText(report, join(TEST_ROOT, "codebases"))).toContain(`Housekeeping for ${name} (workspace ${workspace}),`);
    }
    await expect(
      buildHousekeepingReport({ project: "nowhere" }, { rootDir: TEST_ROOT, projectsDir: projectsDirFor("nowhere"), codebasesDir: join(TEST_ROOT, "codebases"), now: new Date(), procRoot: join(TEST_ROOT, "no-proc") }),
    ).rejects.toThrow(/Unknown project: nowhere/);
  });

  it("annotations accept a project from either workspace and file its marks in that workspace", async () => {
    const aliases = await projectAliases(workspaceFolders().map((workspace) => workspace.projectsDir));
    expect(aliases).toEqual(["acme-portal", "garden"]);
    const dirs = workspaceFolders().map((workspace) => workspace.projectsDir);
    expect(await resolveProject(dirs, "garden")).toBe("garden");
    await expect(resolveProject(dirs, "nowhere")).rejects.toThrow(/This repo has: acme-portal, garden/);
    expect(todosPath(projectsDirFor("garden"), "garden")).toBe(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "todos.md"));
    expect(todosPath(projectsDirFor("acme-portal"), "acme-portal")).toBe(join(TEST_ROOT, "workspaces", "work", "projects", "acme-portal", "todos.md"));
  });

  it("the monthly effort split counts both workspaces' projects, tagged", async () => {
    const additions = PROJECTS.map(({ name }) => ({ project: name, hours: 8, reason: "meeting" }));
    const report = await effortMonth({ rootDir: TEST_ROOT, projectsDir: defaultProjectsDir(), workspaces: workspaceFolders(), month: "2026-11", additions });
    expect(report.projects.map((entry) => [entry.project, entry.workspace]).sort()).toEqual([
      ["acme-portal", "work"],
      ["garden", "life"],
    ]);
    // The ledger and active milestones come from each project's own workspace.
    for (const entry of report.projects) {
      expect(entry.shipped.map((shipped) => shipped.milestone)).toEqual(["shipped"]);
      expect(entry.active).toEqual(["first"]);
    }
    expect(report.projects.reduce((sum, entry) => sum + entry.days, 0)).toBe(report.workingDays);
  });

  it("knowledge search with no project covers every workspace and tags each hit", async () => {
    const roots = { ...rootsFromProjectsDir(defaultProjectsDir(), TEST_ROOT), workspaces: workspaceFolders() };
    const everywhere = await searchKnowledge(roots, { query: "tides moon", limit: 5, budget: 5000 });
    expect(everywhere.projects).toEqual(["acme-portal", "garden"]);
    expect(everywhere.hits.map((hit) => [hit.project, hit.workspace]).sort()).toEqual([
      ["acme-portal", "work"],
      ["garden", "life"],
    ]);
    expect(everywhere.hits.find((hit) => hit.project === "garden")?.page).toBe("workspaces/life/projects/garden/knowledge/tides.md");

    // A named project is searched in its own workspace only.
    const one = await searchKnowledge({ ...roots, projectsDir: projectsDirFor("garden") }, { query: "tides", project: "garden", budget: 5000 });
    expect(one.hits.map((hit) => [hit.project, hit.workspace])).toEqual([["garden", "life"]]);
  });

  it("knowledge search refuses a project name two workspaces hold", async () => {
    await writeProject(join(TEST_ROOT, "workspaces", "life", "projects"), "acme-portal");
    const roots = { ...rootsFromProjectsDir(defaultProjectsDir(), TEST_ROOT), workspaces: workspaceFolders() };
    await expect(searchKnowledge(roots, { query: "tides" })).rejects.toThrow(ProjectConflictError);
  });

  it("decision-card inboxes and the design scan resolve through the project's workspace", async () => {
    expect(cardFilePath(projectsDirFor("garden"), "garden", "first")).toBe(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "state", "cards", "first.yaml"));
    // The scan reads the project's own project.md; a project in the second workspace is found, and with no
    // design system declared there is nothing to check.
    await expect(scanDeclaredDesignSystem("garden", [{ path: "a.css", content: "a { color: #fff; }" }])).resolves.toEqual({ findings: [] });
  });

  it("the history ledger and project paths resolve in either workspace", async () => {
    expect((await readOrInitLedger("garden")).milestones.map((entry) => entry.name)).toEqual(["shipped"]);
    expect(projectPath("garden", "project.md")).toBe(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "project.md"));
    expect(projectWorkspace("garden")?.workspace).toBe("life");
    expect(listProjects(INSTANCE!).map((ref) => [ref.project, ref.workspace])).toEqual([
      ["acme-portal", "work"],
      ["garden", "life"],
    ]);
  });
});

describe("a legacy root: today's results, no workspace anywhere", () => {
  beforeEach(async () => {
    await buildLegacyRoot();
  });

  it("dashboard model and pages carry no workspace", async () => {
    const model = await buildDashboardModel();
    expect(model.projects.map((project) => project.slug)).toEqual(["acme-portal", "garden"]);
    expect(model.projects.every((project) => !("workspace" in project))).toBe(true);
    const pages = renderDashboard(model);
    expect(pages["garden.html"]).not.toContain("Workspace:");
  });

  it("graph sources keep the legacy paths and carry no workspace", async () => {
    const sources = await collectSources(TEST_ROOT, "it");
    expect(sources.filter((source) => source.kind === "project").map((source) => source.path)).toEqual([
      "domains/it/projects/acme-portal/project.md",
      "domains/it/projects/garden/project.md",
    ]);
    expect(sources.every((source) => !("workspace" in source))).toBe(true);

    const dbPath = join(TEST_ROOT, "assistant", "graph", "graph.db");
    await refreshGraph({ rootDir: TEST_ROOT, domain: "it", dbPath });
    const db = openGraphDb(dbPath);
    try {
      const rows = db.prepare("SELECT workspace FROM entities WHERE type = 'project'").all() as unknown as { workspace: string | null }[];
      expect(rows.every((row) => row.workspace === null)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("metrics, attribution, validate, milestones, effort and knowledge answer as before", async () => {
    const record = await captureSnapshot({ rootDir: TEST_ROOT, projectsDir: legacyProjectsDir(), trigger: "on-demand", ts: "2026-11-02T12:00:00.000Z" });
    expect(record.validate).toMatchObject({ projects: 2 });
    expect(record.milestones).toEqual({ total: 2, byProject: { "acme-portal": 1, garden: 1 } });

    const sources = await loadAttributionSources(TEST_ROOT, legacyProjectsDir());
    expect(sources.projects).toEqual(["acme-portal", "garden"]);
    expect("projectFolders" in sources).toBe(false);

    const validated = (await runReadOnly("validate", repoContext(), { project: "garden" })) as Record<string, unknown>;
    expect(Object.keys(validated)).toEqual(["project", "violations", "exempted", "summary"]);
    const listing = (await runReadOnly("milestones", repoContext(), { all: true })) as { projects: Record<string, unknown>[] };
    expect(listing.projects.every((entry) => !("workspace" in entry))).toBe(true);

    const month = await effortMonth({ rootDir: TEST_ROOT, projectsDir: legacyProjectsDir(), month: "2026-11", additions: [{ project: "garden", hours: 8, reason: "x" }] });
    expect(month.projects.every((entry) => !("workspace" in entry))).toBe(true);

    const search = await searchKnowledge(rootsFromProjectsDir(legacyProjectsDir()), { query: "tides", limit: 5, budget: 5000 });
    expect(search.projects).toEqual(["acme-portal", "garden"]);
    expect(search.hits.every((hit) => !("workspace" in hit))).toBe(true);
  });

  it("housekeeping carries no workspace", async () => {
    const report = await buildHousekeepingReport(
      { project: "garden" },
      { rootDir: TEST_ROOT, projectsDir: legacyProjectsDir(), codebasesDir: join(TEST_ROOT, "codebases"), now: new Date("2026-11-02T12:00:00Z"), procRoot: join(TEST_ROOT, "no-proc") },
    );
    expect("workspace" in report).toBe(false);
    expect(renderHousekeepingText(report, join(TEST_ROOT, "codebases"))).toMatch(/^Housekeeping for garden, /);
    expect(await readFile(join(legacyProjectsDir(), "garden", "project.md"), "utf-8")).toContain("garden");
  });
});
