import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import { openGraphDb } from "../graph/store";
import { initWorkspace } from "../workspaces/init";
import { builtCommand, hasBuiltCommand } from "./helpers/built-command";
import { installHooks } from "./helpers/hook-fixture";

/**
 * The personal layer across two workspaces, end to end through the real CLI and the real hook: a
 * default workspace that never leaves (work) and one that may sync (life), each with a memory index, a
 * profile and a project. A legacy root beside it behaves as it did before workspaces.
 */

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let root: string;

/** The built CLI when there is one, the source through tsx otherwise. */
function cli(command: string, input: unknown = {}) {
  const args = hasBuiltCommand()
    ? [builtCommand(), command, JSON.stringify(input)]
    : ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)];
  return spawnSync("node", args, {
    cwd: tmpdir(),
    encoding: "utf-8",
    // The commands here are the person's own, also where an agent's session runs the tests.
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "", CLAUDE_CODE_CHILD_SESSION: "" },
    timeout: 90_000,
  });
}
function json(command: string, input: unknown = {}) {
  const result = cli(command, input);
  expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return JSON.parse(result.stdout);
}
function text(command: string, input: unknown = {}): string {
  const result = cli(command, input);
  expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return result.stdout;
}

/** The hook as the harness runs it, with the built CLI standing in the fixture root. */
async function runHook(): Promise<string> {
  await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
  await writeFile(join(root, "mcp-server", "dist", "cli.js"), `import(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`, "utf-8");
  // A hook of the rules that holds, the checkout's own, so the start has nothing to say of the rules.
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `bash "${join(__dirname, "..", "..", "..", ".claude", "hooks", "rules-guard.sh")}"` }] }] } }), "utf-8");
  // The hook finds the engine from where it sits, so the fixture root carries its own copy.
  return execFileSync("bash", [join(installHooks(root), "load-memory.sh")], {
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, DUNCAN_ROOT: root },
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-personal-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const memory = (name: string, description: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n${description}.\n`;

const OLD_FACT = (key: string, text: string): string => `- ${text} <!-- source: self-improving-loop; added: 2025-01-01; dedup-key: ${key} -->\n`;

/** work (default, never-leaves) and life (may-sync), each with an index, a profile line and a project. */
async function twoWorkspaceRoot(): Promise<void> {
  await mkdir(join(root, "domains"), { recursive: true });
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  const fixtures = [
    { ws: "work", project: "acme-portal", global: "feedback_short_answers", scoped: "project_acme_portal_notes" },
    { ws: "life", project: "garden", global: "feedback_quiet_hours", scoped: "project_garden_notes" },
  ];
  for (const { ws, project, global, scoped } of fixtures) {
    const dir = join(root, "workspaces", ws);
    await mkdir(join(dir, "projects", project), { recursive: true });
    await writeFile(join(dir, "memory", `${global}.md`), memory(global.replace(/_/g, "-"), `The ${ws} global fact`), "utf-8");
    await writeFile(join(dir, "memory", `${scoped}.md`), memory(scoped.replace(/_/g, "-"), `The ${project} fact`), "utf-8");
    await writeFile(
      join(dir, "memory", "MEMORY.md"),
      `# Memory index\n\n- [Global ${ws}](${global}.md) — the ${ws} global fact\n- [Scoped ${project}](${scoped}.md) — the ${project} fact\n`,
      "utf-8",
    );
    await writeFile(join(dir, "profile.md"), `# Profile\n\n## Self-Improving (auto-added)\n${OLD_FACT(`pref:${ws}-old`, `Old ${ws} habit`)}`, "utf-8");
    await writeFile(join(dir, "decisions", "2026-11-01-keep-it-simple.md"), `# Keep ${ws} simple\n`, "utf-8");
  }
}

const proposal = (type: "memory-fact" | "profile-fact", target: string) => ({
  type,
  target,
  change: "operator prefers short replies",
  evidence: [{ kind: "operator-correction", ref: "session:a#1" }],
  dedupKey: "pref:short-replies",
  confidence: 0.9,
  layer: "personal",
});

describe("the personal layer across two workspaces", () => {
  it("shows both indexes under their headings at session start", async () => {
    await twoWorkspaceRoot();
    const out = await runHook();
    expect(out).toContain("## Memory index: workspace work (boundary: never-leaves)");
    expect(out).toContain("## Memory index: workspace life (boundary: may-sync)");
    expect(out.indexOf("workspace work")).toBeLessThan(out.indexOf("workspace life"));
    const work = out.slice(out.indexOf("workspace work"), out.indexOf("workspace life"));
    const life = out.slice(out.indexOf("workspace life"));
    expect(work).toContain("find it in workspaces/work/memory/MEMORY.md");
    expect(life).toContain("find it in workspaces/life/memory/MEMORY.md");
    expect(work.match(/^- /gm)).toHaveLength(1);
    expect(life.match(/^- /gm)).toHaveLength(1);
    // Titles only, and the project memories wait for the project to be named.
    expect(out).not.toContain(".md)");
  });

  it("recalls each project's memories from the workspace that holds them", async () => {
    await twoWorkspaceRoot();
    const portal = text("recall", { project: "acme-portal" });
    expect(portal).toContain("project_acme_portal_notes.md");
    expect(portal).not.toContain("project_garden_notes.md");
    const garden = text("recall", { project: "garden" });
    expect(garden).toContain("project_garden_notes.md");
    expect(garden).not.toContain("project_acme_portal_notes.md");
    // The global core of both workspaces comes with either.
    for (const out of [portal, garden]) {
      expect(out).toContain("feedback_short_answers.md");
      expect(out).toContain("feedback_quiet_hours.md");
    }
  });

  it("indexes memories and personal decisions of both workspaces in the graph, each with its workspace", async () => {
    await twoWorkspaceRoot();
    const refreshed = json("refresh-graph", {});
    expect(refreshed.refreshed).toBe(true);
    expect(refreshed.skipped).toBe(0);

    const db = openGraphDb(join(root, "assistant", "graph", "graph.db"));
    try {
      const found = db
        .prepare("SELECT type, name, workspace, source FROM entities WHERE type IN ('memory', 'decision') ORDER BY source")
        .all() as unknown as { type: string; name: string; workspace: string | null; source: string }[];
      expect(found.map((row) => [row.type, row.workspace, row.source])).toEqual([
        ["decision", "life", "workspaces/life/decisions/2026-11-01-keep-it-simple.md"],
        ["memory", "life", "workspaces/life/memory/feedback_quiet_hours.md"],
        ["memory", "life", "workspaces/life/memory/project_garden_notes.md"],
        ["decision", "work", "workspaces/work/decisions/2026-11-01-keep-it-simple.md"],
        ["memory", "work", "workspaces/work/memory/feedback_short_answers.md"],
        ["memory", "work", "workspaces/work/memory/project_acme_portal_notes.md"],
      ]);
    } finally {
      db.close();
    }
  });

  it("writes a memory fact scoped to the may-sync project there, and an unscoped one to the default workspace", async () => {
    await twoWorkspaceRoot();
    const scoped = json("apply-proposal", {
      proposal: { ...proposal("memory-fact", "memory/scoped_fact.md"), dedupKey: "pref:scoped" },
      approved: true,
      date: "2026-11-02",
      project: "garden",
    });
    expect(scoped).toMatchObject({ workspace: "life", reason: "project" });
    expect(existsSync(join(root, "workspaces", "life", "memory", "scoped_fact.md"))).toBe(true);
    expect(await readFile(join(root, "workspaces", "life", "memory", "MEMORY.md"), "utf-8")).toContain("pref:scoped");

    const unscoped = json("apply-proposal", {
      proposal: { ...proposal("memory-fact", "memory/unscoped_fact.md"), dedupKey: "pref:unscoped" },
      approved: true,
      date: "2026-11-02",
    });
    expect(unscoped).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    expect(existsSync(join(root, "workspaces", "work", "memory", "unscoped_fact.md"))).toBe(true);
    expect(existsSync(join(root, "workspaces", "life", "memory", "unscoped_fact.md"))).toBe(false);
    expect(existsSync(join(root, "assistant", "memory"))).toBe(false);
  });

  it("appends a profile fact to the workspace's profile, and the stale scan reads every profile", async () => {
    await twoWorkspaceRoot();
    expect(
      json("apply-proposal", { proposal: proposal("profile-fact", "assistant/profile.md"), approved: true, date: "2026-11-02", project: "garden" }),
    ).toMatchObject({ workspace: "life" });
    expect(await readFile(join(root, "workspaces", "life", "profile.md"), "utf-8")).toContain("operator prefers short replies");
    expect(await readFile(join(root, "workspaces", "work", "profile.md"), "utf-8")).not.toContain("short replies");

    const all = json("scan-stale", { date: "2026-11-02" });
    expect(all.candidates.map((candidate: { path: string }) => candidate.path).sort()).toEqual([
      "workspaces/life/profile.md#pref:life-old",
      "workspaces/work/profile.md#pref:work-old",
    ]);

    const onlyLife = json("scan-stale", { date: "2026-11-02", workspace: "life" });
    expect(onlyLife.candidates.map((candidate: { path: string }) => candidate.path)).toEqual(["workspaces/life/profile.md#pref:life-old"]);

    const unknown = cli("scan-stale", { date: "2026-11-02", workspace: "nowhere" });
    expect(unknown.status).not.toBe(0);
    expect(JSON.parse(unknown.stderr).error).toContain('Unknown workspace "nowhere"');
  });

  it("archives a stale profile line next to the profile it came from", async () => {
    await twoWorkspaceRoot();
    const candidate = json("scan-stale", { date: "2026-11-02", workspace: "life" }).candidates[0];
    json("apply-proposal", {
      proposal: {
        type: "decay",
        target: candidate.path,
        change: "no longer true",
        evidence: [{ kind: "scan-stale", ref: candidate.path }],
        dedupKey: "decay:life-old",
        confidence: 0.8,
        layer: "personal",
      },
      approved: true,
      date: "2026-11-02",
    });
    expect(await readFile(join(root, "workspaces", "life", "profile.md"), "utf-8")).not.toContain("Old life habit");
    expect(await readFile(join(root, "workspaces", "life", "_archive", "profile-lines.md"), "utf-8")).toContain("Old life habit");
    expect(await readFile(join(root, "workspaces", "work", "profile.md"), "utf-8")).toContain("Old work habit");
  });
});

describe("a legacy root", () => {
  async function legacyRoot(): Promise<void> {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await mkdir(join(root, "domains", "it", "projects", "garden"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "feedback_quiet_hours.md"), memory("feedback-quiet-hours", "No calls after nine"), "utf-8");
    await writeFile(join(root, "assistant", "memory", "project_garden_notes.md"), memory("project-garden-notes", "The garden fact"), "utf-8");
    await writeFile(
      join(root, "assistant", "memory", "MEMORY.md"),
      "- [Quiet](feedback_quiet_hours.md) — no calls after nine\n- [Garden](project_garden_notes.md) — the garden fact\n",
      "utf-8",
    );
    await writeFile(join(root, "assistant", "profile.md"), `# Profile\n\n## Self-Improving (auto-added)\n${OLD_FACT("pref:old", "Old habit")}`, "utf-8");
  }

  it("prints the old memory header from the hook and from recall", async () => {
    await legacyRoot();
    const header = "## Operator memory index — assistant/memory/MEMORY.md\nRepo-owned, LLM-neutral. Read individual files under assistant/memory/ on demand.\n";
    expect(await runHook()).toBe(
      `## Operator memory index — assistant/memory/MEMORY.md\nTitles only. When one bears on the task, find it in assistant/memory/MEMORY.md and read its file.\n\n- Quiet\n\n_Project-scoped memories load on demand:_ \`node mcp-server/dist/cli.js recall '{"project":"<name>"}'\`\n`,
    );
    expect(text("recall", { project: "garden" })).toBe(`${header}\n- [Quiet](feedback_quiet_hours.md) — no calls after nine\n- [Garden](project_garden_notes.md) — the garden fact\n`);
  });

  it("indexes assistant/memory with no workspace attribute", async () => {
    await legacyRoot();
    json("refresh-graph", {});
    const db = openGraphDb(join(root, "assistant", "graph", "graph.db"));
    try {
      const found = db.prepare("SELECT source, workspace FROM entities WHERE type = 'memory' ORDER BY source").all() as unknown as { source: string; workspace: string | null }[];
      expect(found).toEqual([
        { source: "assistant/memory/feedback_quiet_hours.md", workspace: null },
        { source: "assistant/memory/project_garden_notes.md", workspace: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("writes facts under assistant/ and scans assistant/profile.md, as before", async () => {
    await legacyRoot();
    const applied = json("apply-proposal", { proposal: proposal("memory-fact", "memory/new_fact.md"), approved: true, date: "2026-11-02", project: "garden" });
    expect(applied).toEqual({ written: [join(root, "assistant", "memory", "new_fact.md"), join(root, "assistant", "memory", "MEMORY.md")] });
    expect(json("apply-proposal", { proposal: proposal("profile-fact", "assistant/profile.md"), approved: true, date: "2026-11-02" })).toEqual({
      written: [join(root, "assistant", "profile.md")],
    });
    expect(json("scan-stale", { date: "2026-11-02" }).candidates.map((candidate: { path: string }) => candidate.path)).toEqual(["assistant/profile.md#pref:old"]);
  });
});
