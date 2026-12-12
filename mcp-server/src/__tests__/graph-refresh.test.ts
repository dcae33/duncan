import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The refresh walks a supplied root, so nothing here needs the real repo — only a stub for config. */
jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import {
  FINGERPRINT_KEY,
  collectSources,
  detectSourceDrift,
  fingerprintSources,
  parseFingerprint,
  refreshGraph,
} from "../graph/refresh";
import { openGraphDb, graphCounts, readMeta } from "../graph/store";

const SPEC = `# knowledge-graph

## Functional Requirements

### FR-001: The graph is derived from structured fields
A build pass walks the projects tree.
`;

const PLAN = `# knowledge-graph

## Spec
specs/knowledge-graph.md

## Phase 1: Derive

- task: P1.1
  name: The graph model
  files: [src/graph/model.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Define the closed sets.
  verify: npx jest graph-model
  done: Types compile.
`;

const LEDGER = `project: demo
milestones:
  - name: milestone-outcomes
    started: '2026-08-17'
    completed: '2026-08-18'
    status: done
    outcome: completed
    plan: plans/20260817-milestone-outcomes.md
`;

const MEMORY = `---
name: feedback-demo
description: A demo memory.
---

Body with a link to [[feedback-other]].
`;

let root: string;

async function write(relative: string, content: string): Promise<void> {
  const path = join(root, relative);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content, "utf-8");
}

async function buildTree(): Promise<void> {
  await write("domains/it/projects/demo/project.md", "# Demo\n\n## Vision\nA demo project.\n");
  await write("domains/it/projects/demo/specs/knowledge-graph.md", SPEC);
  await write("domains/it/projects/demo/plans/20260818-knowledge-graph.md", PLAN);
  await write("domains/it/projects/demo/state/history.yaml", LEDGER);
  await write(
    "domains/it/projects/demo/state/milestones/knowledge-graph.yaml",
    "milestone: knowledge-graph\nplan: plans/20260818-knowledge-graph.md\ntasks:\n  P1.1:\n    status: done\n",
  );
  await write(
    "domains/it/projects/demo/decisions/2026-08-11-a-choice.md",
    "# A choice\n\n**Project**: demo\n\nAbout `knowledge-graph` and `specs/knowledge-graph.md`.\n",
  );
  await write("assistant/memory/feedback_demo.md", MEMORY);
  await write("assistant/memory/MEMORY.md", "- [Demo](feedback_demo.md) — the index, not a fact\n");
  await write("domains/it/conventions.md", "# IT Domain Conventions\n\n## Code Comments\n\nWhy, not what.\n");
}

function dbPath(): string {
  return join(root, "assistant", "graph", "graph.db");
}

async function refresh(options: { dryRun?: boolean; force?: boolean } = {}) {
  return refreshGraph({ rootDir: root, domain: "it", dbPath: dbPath(), ...options });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "graph-refresh-"));
  await buildTree();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("classifying the tree", () => {
  it("reads every source kind from where it sits, repo-relative and sorted", async () => {
    const sources = await collectSources(root, "it");
    expect(sources.map((source) => `${source.kind} ${source.path}`)).toEqual([
      "project domains/it/projects/demo/project.md",
      "spec domains/it/projects/demo/specs/knowledge-graph.md",
      "plan domains/it/projects/demo/plans/20260818-knowledge-graph.md",
      "decision domains/it/projects/demo/decisions/2026-08-11-a-choice.md",
      "milestone domains/it/projects/demo/state/milestones/knowledge-graph.yaml",
      "ledger domains/it/projects/demo/state/history.yaml",
      "memory assistant/memory/feedback_demo.md",
      "conventions domains/it/conventions.md",
    ]);
  });

  it("attributes project-scoped sources to their project and leaves global ones unowned", async () => {
    const sources = await collectSources(root, "it");
    expect(sources.find((source) => source.kind === "spec")?.project).toBe("demo");
    expect(sources.find((source) => source.kind === "memory")?.project).toBeUndefined();
  });

  it("leaves the memory index out — it is a table of contents, not a fact", async () => {
    const sources = await collectSources(root, "it");
    expect(sources.map((source) => source.path)).not.toContain("assistant/memory/MEMORY.md");
  });

  it("enumerates identically on two runs", async () => {
    expect(await collectSources(root, "it")).toEqual(await collectSources(root, "it"));
  });
});

describe("drift detection", () => {
  const before = { "a.md": "111", "b.md": "222" };

  it("reports nothing when nothing moved", () => {
    expect(detectSourceDrift(before, { ...before })).toEqual({
      drifted: false,
      added: [],
      removed: [],
      changed: [],
    });
  });

  it("names an edited source", () => {
    const drift = detectSourceDrift(before, { "a.md": "999", "b.md": "222" });
    expect(drift).toMatchObject({ drifted: true, changed: ["a.md"], reason: "1 edited" });
  });

  it("names an added source", () => {
    const drift = detectSourceDrift(before, { ...before, "c.md": "333" });
    expect(drift).toMatchObject({ drifted: true, added: ["c.md"], reason: "1 added" });
  });

  it("names a deleted source", () => {
    const drift = detectSourceDrift(before, { "a.md": "111" });
    expect(drift).toMatchObject({ drifted: true, removed: ["b.md"], reason: "1 removed" });
  });

  it("names a rename as both halves, because that is what it is", () => {
    const drift = detectSourceDrift(before, { "a.md": "111", "renamed.md": "222" });
    expect(drift).toMatchObject({ drifted: true, added: ["renamed.md"], removed: ["b.md"] });
    expect(drift.reason).toBe("1 added, 1 removed");
  });

  it("treats an index that was never stamped as everything added", () => {
    expect(detectSourceDrift(null, before)).toMatchObject({ drifted: true, added: ["a.md", "b.md"] });
  });

  it("treats a stamp that will not parse as absent, so the projection rebuilds", () => {
    expect(parseFingerprint("not json")).toBeNull();
    expect(parseFingerprint(null)).toBeNull();
    expect(parseFingerprint('{"a.md":"111"}')).toEqual({ "a.md": "111" });
  });

  it("fingerprints sources in path order, by content", async () => {
    const fingerprint = fingerprintSources(await collectSources(root, "it"));
    expect(Object.keys(fingerprint)[0]).toBe("assistant/memory/feedback_demo.md");
    expect(Object.values(fingerprint).every((hash) => /^[0-9a-f]{12}$/.test(hash))).toBe(true);
  });
});

describe("refreshing the index", () => {
  it("builds the index on first run and stamps the sources it read", async () => {
    const report = await refresh();

    expect(report.refreshed).toBe(true);
    expect(report.sources).toBe(8);
    expect(report.drift.drifted).toBe(true);
    expect(report.counts!.entities).toBeGreaterThan(0);
    expect(report.counts!.relations).toBeGreaterThan(0);

    const db = openGraphDb(dbPath());
    expect(parseFingerprint(readMeta(db, FINGERPRINT_KEY))).toEqual(
      fingerprintSources(await collectSources(root, "it")),
    );
    db.close();
  });

  it("reports already current on an unchanged tree, without rewriting", async () => {
    await refresh();

    // A row the deriver never produces: it survives only if nothing was rewritten.
    const db = openGraphDb(dbPath());
    db.prepare(
      "INSERT INTO entities (id, type, name, source, valid_from) VALUES (?, ?, ?, ?, ?)",
    ).run("sentinel", "project", "sentinel", "nowhere", "unknown");
    db.close();

    const report = await refresh();
    expect(report).toMatchObject({ refreshed: false, reason: "already current" });
    expect(report.drift.drifted).toBe(false);

    const after = openGraphDb(dbPath());
    expect(
      after.prepare("SELECT COUNT(*) AS n FROM entities WHERE id = 'sentinel'").get(),
    ).toEqual({ n: 1 });
    after.close();
  });

  it("drifts and rebuilds when a source is edited, naming the file", async () => {
    await refresh();
    await write("domains/it/projects/demo/specs/knowledge-graph.md", `${SPEC}\n### FR-002: A second\nMore.\n`);

    const report = await refresh();
    expect(report.refreshed).toBe(true);
    expect(report.drift.changed).toEqual(["domains/it/projects/demo/specs/knowledge-graph.md"]);
  });

  it("drifts when a source is added", async () => {
    await refresh();
    await write("domains/it/projects/demo/specs/second.md", "# second\n\n### FR-001: Something\nText.\n");

    const report = await refresh();
    expect(report.drift.added).toEqual(["domains/it/projects/demo/specs/second.md"]);
  });

  it("drifts when a source is deleted", async () => {
    await refresh();
    await rm(join(root, "domains/it/projects/demo/decisions/2026-08-11-a-choice.md"));

    const report = await refresh();
    expect(report.drift.removed).toEqual(["domains/it/projects/demo/decisions/2026-08-11-a-choice.md"]);
  });

  it("drifts when a source is renamed, naming both halves", async () => {
    await refresh();
    const old = "domains/it/projects/demo/specs/knowledge-graph.md";
    await write("domains/it/projects/demo/specs/renamed.md", await readFile(join(root, old), "utf-8"));
    await rm(join(root, old));

    const report = await refresh();
    expect(report.drift.added).toEqual(["domains/it/projects/demo/specs/renamed.md"]);
    expect(report.drift.removed).toEqual([old]);
  });

  it("writes nothing on a dry run", async () => {
    const report = await refresh({ dryRun: true });
    expect(report).toMatchObject({ refreshed: false, reason: "dry run" });

    const db = openGraphDb(dbPath());
    expect(graphCounts(db)).toEqual({ entities: 0, relations: 0, aliases: 0 });
    expect(readMeta(db, FINGERPRINT_KEY)).toBeNull();
    db.close();
  });

  it("rebuilds on request even when nothing drifted", async () => {
    await refresh();
    expect((await refresh({ force: true })).refreshed).toBe(true);
  });

  it("reproduces the identical index after the file is deleted", async () => {
    await refresh();
    const first = openGraphDb(dbPath());
    const before = JSON.stringify(first.prepare("SELECT * FROM entities").all());
    first.close();

    await rm(dbPath());

    await refresh();
    const second = openGraphDb(dbPath());
    expect(JSON.stringify(second.prepare("SELECT * FROM entities").all())).toBe(before);
    second.close();
  });

  it("returns the skipped sources rather than dropping them", async () => {
    await write("domains/it/projects/demo/state/history.yaml", "milestones:\n  - name: [unclosed\n");
    const report = await refresh();
    expect(report.skipped!.map((skip) => skip.path)).toContain(
      "domains/it/projects/demo/state/history.yaml",
    );
  });
});

describe("the command is reachable", () => {
  function cliSource(): string {
    return readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
  }

  it("dispatches refresh-graph and documents it in the help", () => {
    const source = cliSource();
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map(
      (match) => match[1],
    );
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    expect(dispatched).toContain("refresh-graph");
    expect(documented).toContain("refresh-graph");
  });
});

// ---------------------------------------------------------------------------
// Session-start freshness
// ---------------------------------------------------------------------------

/**
 * Freshness by mechanism rather than by protocol memory.
 *
 * The index is derived, so it is only as current as the last time someone rebuilt it — and "someone
 * remembers to" is the failure mode the whole knowledge-graph milestone exists to remove elsewhere.
 * A SessionStart entry closes it: the session starts current, or starts exactly as it would have.
 * What is tested here is the second half, because it is the half that must never cost anything: the
 * failure paths, all of which are silent, and the graphless install, which is left untouched.
 */
describe("the session-start refresh", () => {
  const repoRoot = join(__dirname, "..", "..", "..");
  const wrapper = join(repoRoot, ".claude", "hooks", "refresh-graph.sh");
  const settingsPath = join(repoRoot, ".claude", "settings.json");

  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "graph-refresh-hook-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Run the wrapper against a root, returning what it printed. It must never exit non-zero. */
  function runWrapper(env: NodeJS.ProcessEnv = {}): string {
    return execFileSync("bash", [wrapper], {
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
    });
  }

  /** A built CLI that would be loud and broken if it were ever reached. */
  async function stubCli(body: string): Promise<void> {
    await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
    await writeFile(join(root, "mcp-server", "dist", "cli.js"), body, "utf-8");
  }

  async function stubIndex(): Promise<void> {
    await mkdir(join(root, "assistant", "graph"), { recursive: true });
    await writeFile(join(root, "assistant", "graph", "graph.db"), "not really a database", "utf-8");
  }

  it("registers at SessionStart beside the memory hook, leaving the other events alone", () => {
    const hooks = JSON.parse(readFileSync(settingsPath, "utf-8")).hooks;

    expect(Object.keys(hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
    expect(hooks.SessionStart[0].hooks[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/load-memory.sh"');
    expect(hooks.SessionStart[0].hooks[1]).toEqual({
      type: "command",
      command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/refresh-graph.sh"',
      timeout: 10,
    });
    expect(hooks.UserPromptSubmit[0].hooks[0].command).toBe('BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/recall-graph.sh"');
  });

  it("ships a shell wrapper that is valid bash and calls the built command", () => {
    execFileSync("bash", ["-n", wrapper]);
    const source = readFileSync(wrapper, "utf-8");

    expect(source).toContain("mcp-server/dist/cli.js");
    expect(source).toContain("refresh-graph");
    expect(source).toContain("CLAUDE_PROJECT_DIR");
    // The cheap path is the point: the command is called with no arguments at all, so an unchanged
    // tree compares fingerprints and returns rather than rebuilding.
    expect(source).toContain("refresh-graph '{}'");
    // No derivation, query or store logic here — the wrapper decides nothing.
    expect(source).not.toMatch(/deriveGraph|persistGraph|DatabaseSync/);
  });

  it("leaves an install that never derived a graph exactly as it was", async () => {
    await stubCli("throw new Error('the wrapper reached a CLI it should not have');");

    expect(runWrapper()).toBe("");
    expect(existsSync(join(root, "assistant"))).toBe(false);
  });

  it("does nothing when the CLI has not been built, index or no index", async () => {
    await stubIndex();
    expect(runWrapper()).toBe("");
    expect(readFileSync(join(root, "assistant", "graph", "graph.db"), "utf-8")).toBe("not really a database");
  });

  it("is silent when the refresh fails, and the session starts anyway", async () => {
    await stubIndex();
    await stubCli("console.log('noise'); console.error('and a stack trace'); process.exit(1);");

    expect(runWrapper()).toBe("");
  });

  it("is silent when the refresh succeeds, because SessionStart output is injected context", async () => {
    await stubIndex();
    await stubCli("console.log(JSON.stringify({ refreshed: true, reason: 'already current' }));");

    expect(runWrapper()).toBe("");
  });

  it("is silent when node itself is not there", async () => {
    await stubIndex();
    await stubCli("console.log('unreachable');");

    // bash by absolute path, because the point of this case is a PATH that resolves nothing —
    // including, otherwise, the shell the harness would have used to run the wrapper.
    const output = execFileSync("/bin/bash", [wrapper], {
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, PATH: "/nonexistent" },
    });
    expect(output).toBe("");
  });
});
