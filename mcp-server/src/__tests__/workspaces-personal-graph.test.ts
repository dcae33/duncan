import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import { collectSources, refreshGraph } from "../graph/refresh";
import { openGraphDb } from "../graph/store";
import { workspaceContext } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";

/**
 * The graph over the personal layer: memory and the operator's own decisions from every mounted
 * workspace, each entity carrying its workspace and each source path relative to the root. Legacy
 * mode indexes assistant/memory exactly as before and reads no personal decisions.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-personal-graph-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const memory = (name: string, description: string, body = "Body."): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

async function twoWorkspaces() {
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  const work = join(root, "workspaces", "work");
  const life = join(root, "workspaces", "life");
  await writeFile(join(work, "memory", "feedback_short_answers.md"), memory("feedback-short-answers", "Keep replies short"), "utf-8");
  await writeFile(join(life, "memory", "feedback_quiet_hours.md"), memory("feedback-quiet-hours", "No calls after nine", "See [[feedback-short-answers]]."), "utf-8");
  await writeFile(join(work, "decisions", "2026-11-01-use-one-board.md"), "# Use one board\n\nOne board for the team.\n", "utf-8");
  await writeFile(join(life, "decisions", "2026-11-02-sunday-planning.md"), "# Sunday planning\n\nPlan the week on Sunday.\n", "utf-8");
  await mkdir(join(work, "projects", "acme-portal"), { recursive: true });
  await mkdir(join(life, "projects", "garden"), { recursive: true });
  return workspaceContext(loadInstance(root, "it")).workspaces!;
}

function rows<T>(dbPath: string, sql: string): T[] {
  const db = openGraphDb(dbPath);
  try {
    return db.prepare(sql).all() as unknown as T[];
  } finally {
    db.close();
  }
}

describe("collecting the personal sources in workspace mode", () => {
  it("reads each workspace's memory and decisions with root-relative paths and the workspace", async () => {
    const workspaces = await twoWorkspaces();
    const sources = (await collectSources(root, "it", workspaces)).filter((source) => source.kind === "memory" || source.kind === "personal-decision");
    expect(sources.map((source) => [source.kind, source.path, source.workspace])).toEqual([
      ["memory", "workspaces/work/memory/feedback_short_answers.md", "work"],
      ["personal-decision", "workspaces/work/decisions/2026-11-01-use-one-board.md", "work"],
      ["memory", "workspaces/life/memory/feedback_quiet_hours.md", "life"],
      ["personal-decision", "workspaces/life/decisions/2026-11-02-sunday-planning.md", "life"],
    ]);
  });

  it("leaves out the memory index and the folder keep files", async () => {
    const workspaces = await twoWorkspaces();
    const paths = (await collectSources(root, "it", workspaces)).map((source) => source.path);
    expect(paths.some((path) => path.endsWith("MEMORY.md"))).toBe(false);
    expect(paths.some((path) => path.endsWith(".gitkeep"))).toBe(false);
  });

  it("does not read the legacy assistant/memory once the workspaces are mounted", async () => {
    const workspaces = await twoWorkspaces();
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "old.md"), memory("old", "not mounted"), "utf-8");
    const paths = (await collectSources(root, "it", workspaces)).map((source) => source.path);
    expect(paths.some((path) => path.startsWith("assistant/"))).toBe(false);
  });
});

describe("the graph over two workspaces", () => {
  it("holds memories and personal decisions from both, each with its workspace", async () => {
    const workspaces = await twoWorkspaces();
    const dbPath = join(root, "g.db");
    const report = await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    expect(report.refreshed).toBe(true);
    expect(report.skipped ?? []).toEqual([]);

    const found = rows<{ type: string; name: string; workspace: string | null; source: string }>(
      dbPath,
      "SELECT type, name, workspace, source FROM entities WHERE type IN ('memory', 'decision') ORDER BY type, name",
    );
    expect(found).toEqual([
      { type: "decision", name: "life#2026-11-02-sunday-planning", workspace: "life", source: "workspaces/life/decisions/2026-11-02-sunday-planning.md" },
      { type: "decision", name: "work#2026-11-01-use-one-board", workspace: "work", source: "workspaces/work/decisions/2026-11-01-use-one-board.md" },
      { type: "memory", name: "feedback-quiet-hours", workspace: "life", source: "workspaces/life/memory/feedback_quiet_hours.md" },
      { type: "memory", name: "feedback-short-answers", workspace: "work", source: "workspaces/work/memory/feedback_short_answers.md" },
    ]);
  });

  it("links a memory in one workspace to a memory in another by wikilink", async () => {
    const workspaces = await twoWorkspaces();
    const dbPath = join(root, "g.db");
    await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    const links = rows<{ predicate: string; source: string }>(dbPath, "SELECT predicate, source FROM relations WHERE predicate = 'wikilink'");
    expect(links).toEqual([{ predicate: "wikilink", source: "workspaces/life/memory/feedback_quiet_hours.md" }]);
  });

  it("answers a personal decision by its plain name and by its dated file name", async () => {
    const workspaces = await twoWorkspaces();
    const dbPath = join(root, "g.db");
    await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    const aliases = rows<{ alias: string }>(dbPath, "SELECT alias FROM aliases WHERE alias LIKE '%sunday-planning' ORDER BY alias");
    expect(aliases.map((row) => row.alias)).toEqual(["2026-11-02-sunday-planning", "sunday-planning"]);
    const dated = rows<{ valid_from: string }>(dbPath, "SELECT valid_from FROM entities WHERE name = 'life#2026-11-02-sunday-planning'");
    expect(dated[0].valid_from).toBe("2026-11-02");
  });

  it("counts a memory name used in both workspaces as skipped instead of merging the two", async () => {
    const workspaces = await twoWorkspaces();
    await writeFile(join(root, "workspaces", "life", "memory", "feedback_short_answers.md"), memory("feedback-short-answers", "The life copy"), "utf-8");
    const dbPath = join(root, "g.db");
    const report = await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    expect(report.skipped).toEqual([
      expect.objectContaining({ path: "workspaces/life/memory/feedback_short_answers.md", reason: expect.stringContaining("also in workspace work") }),
    ]);
    const kept = rows<{ workspace: string; description: string }>(dbPath, "SELECT workspace, description FROM entities WHERE name = 'feedback-short-answers'");
    expect(kept).toEqual([{ workspace: "work", description: "Keep replies short" }]);
  });

  it("does not fingerprint-drift when nothing changed, and does when a personal decision does", async () => {
    const workspaces = await twoWorkspaces();
    const dbPath = join(root, "g.db");
    await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    expect((await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces })).refreshed).toBe(false);
    await writeFile(join(root, "workspaces", "work", "decisions", "2026-11-03-more.md"), "# More\n", "utf-8");
    const again = await refreshGraph({ rootDir: root, domain: "it", dbPath, workspaces });
    expect(again.refreshed).toBe(true);
    expect(again.drift.added).toEqual(["workspaces/work/decisions/2026-11-03-more.md"]);
  });
});

describe("the graph in legacy mode", () => {
  it("indexes assistant/memory as before, with no workspace and no personal decisions", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await mkdir(join(root, "assistant", "decisions"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "feedback_short_answers.md"), memory("feedback-short-answers", "Keep replies short"), "utf-8");
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), "- [Short](feedback_short_answers.md) — x\n", "utf-8");
    await writeFile(join(root, "assistant", "decisions", "2026-11-01-a-choice.md"), "# A choice\n", "utf-8");

    const sources = await collectSources(root, "it");
    expect(sources.map((source) => [source.kind, source.path, source.workspace])).toEqual([
      ["memory", "assistant/memory/feedback_short_answers.md", undefined],
    ]);

    const dbPath = join(root, "g.db");
    await refreshGraph({ rootDir: root, domain: "it", dbPath });
    expect(rows(dbPath, "SELECT workspace FROM entities")).toEqual([{ workspace: null }]);
  });
});
