import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Pillars } from "../../benchmark/pillars";
import type { Configuration } from "../../benchmark/schema";

/**
 * Fixture repositories for the benchmark tests, built in a temp directory per test: a harness with
 * hooks, settings, memory, a knowledge page, playbooks with wrappers and a benchmark playbook, and a
 * codebase with a few files. Fictional content only.
 */

export const GIT_ENV = {
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@localhost",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@localhost",
};

export function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, env: { ...process.env, ...GIT_ENV }, encoding: "utf-8" });
}

const hookCommand = (name: string): string => `bash "\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/${name}"`;

export const HARNESS_SETTINGS = {
  env: { SOMETHING: "1" },
  permissions: { allow: ["Read(../**)", "Edit(../shared/**)", "Bash(ls:*)"] },
  hooks: {
    SessionStart: [
      { hooks: [{ type: "command", command: hookCommand("load-memory.sh") }, { type: "command", command: hookCommand("refresh-graph.sh") }] },
    ],
    UserPromptSubmit: [{ hooks: [{ type: "command", command: hookCommand("recall-graph.sh") }] }],
    PostToolUse: [{ hooks: [{ type: "command", command: hookCommand("context-budget.sh") }] }],
  },
};

/** What the fixture build writes to dist/cli.js: a marker line, and a skills-map command whose output a test can read. */
export const FIXTURE_CLI = [
  "// built",
  "const fs = require('fs');",
  "const path = require('path');",
  "if (process.argv[2] === 'skills-map') {",
  "  const dir = path.join(process.env.DUNCAN_ROOT || process.cwd(), 'domains/it/playbooks');",
  "  const lines = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {",
  "    const tier = /^model-tier: (.*)$/m.exec(fs.readFileSync(path.join(dir, entry.name, 'SKILL.md'), 'utf-8'));",
  "    return entry.name + ': ' + (tier ? tier[1] : 'frontier (default)');",
  "  });",
  "  fs.writeFileSync(path.join(dir, 'SKILLS.md'), lines.join('\\n') + '\\n');",
  "}",
  "",
].join("\n");

/** A trivial build that writes mcp-server/dist/cli.js and, when BUILD_LOG is set, one line to that file. */
export const BUILD_SCRIPT = "node build.js";

const BUILD_FILE = [
  "const fs = require('fs');",
  "fs.mkdirSync('dist', { recursive: true });",
  `fs.writeFileSync('dist/cli.js', ${JSON.stringify(FIXTURE_CLI)});`,
  "if (process.env.BUILD_LOG) fs.appendFileSync(process.env.BUILD_LOG, 'built\\n');",
  "",
].join("\n");

export const HARNESS_FILES: Record<string, string> = {
  "CLAUDE.md": "# fixture harness\n",
  ".gitignore": "codebases/\n",
  ".claude/settings.json": `${JSON.stringify(HARNESS_SETTINGS, null, 2)}\n`,
  ".claude/hooks/load-memory.sh": "#!/usr/bin/env bash\n",
  ".claude/hooks/refresh-graph.sh": "#!/usr/bin/env bash\n",
  ".claude/hooks/recall-graph.sh": "#!/usr/bin/env bash\n",
  ".claude/hooks/context-budget.sh": "#!/usr/bin/env bash\n",
  "assistant/memory/MEMORY.md": "- a fact\n",
  "assistant/graph/note.txt": "derived\n",
  "domains/it/projects/demo/knowledge/roles.md": "# roles\n",
  "domains/it/projects/demo/state/notes/m1.md": "# notes\n",
  "domains/it/projects/demo/plans/plan.md": "# plan\n",
  "domains/it/projects/demo/research/question-set.md": "expected answers\n",
  "domains/it/benchmarks/answers.md": "expected answers and earlier runs' answers\n",
  "domains/it/playbooks/steward/SKILL.md": "---\nname: steward\nmodel-tier: standard\n---\nsteward\n",
  "domains/it/playbooks/report/SKILL.md": "---\nname: report\nmodel-tier: light\n---\nreport\n",
  "domains/it/playbooks/benchmark/SKILL.md": "benchmark\n",
  ".claude/skills/steward/SKILL.md": "wrapper\n",
  ".claude/skills/report/SKILL.md": "wrapper\n",
  ".claude/skills/benchmark/SKILL.md": "wrapper\n",
  ".gemini/commands/steward.toml": "wrapper\n",
  ".gemini/commands/benchmark.toml": "wrapper\n",
  ".cursor/commands/steward.md": "wrapper\n",
  ".cursor/commands/benchmark.md": "wrapper\n",
  "README.md": "fixture\n",
  "mcp-server/build.js": BUILD_FILE,
  "mcp-server/package.json": `${JSON.stringify({ scripts: { build: BUILD_SCRIPT } })}\n`,
};

export const SHOP_FILES: Record<string, string> = {
  "src/config.json": '{"port": 8080}\n',
  "src/server.ts": "export const port = 8080;\n",
  "README.md": "shop\n",
};

/** The pillars as the shipped file declares them, restated so the tests do not depend on that file. */
export const FIXTURE_PILLARS: Pillars = {
  knowledge: {
    title: "knowledge",
    hooks: [],
    stripLines: [],
    paths: [
      "domains/it/projects/*/knowledge/",
      "domains/it/playbooks/steward/",
      ".claude/skills/steward/",
      ".gemini/commands/steward.toml",
      ".cursor/commands/steward.md",
    ],
  },
  memory: { title: "memory", hooks: ["load-memory.sh"], stripLines: [], paths: ["assistant/memory/"] },
  "graph-recall": {
    title: "graph recall",
    hooks: ["recall-graph.sh", "refresh-graph.sh"],
    stripLines: [],
    paths: ["assistant/graph/"],
  },
  playbooks: {
    title: "playbooks",
    hooks: [],
    stripLines: [],
    paths: ["domains/it/playbooks/", ".claude/skills/", ".gemini/commands/", ".cursor/commands/"],
  },
  "working-notes": { title: "working notes", hooks: [], stripLines: [], paths: ["domains/it/projects/*/state/notes/"] },
  "model-routing": {
    title: "model routing",
    hooks: [],
    paths: [],
    stripLines: [{ paths: ["domains/it/playbooks/*/SKILL.md"], pattern: "model-tier:.*" }],
  },
};

export function configurationOf(name: string, off: Configuration["off"] = [], extra: Partial<Configuration> = {}): Configuration {
  return { name, description: `${name} configuration`, off, guardUsd: 2, ...extra };
}

async function writeTree(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

export interface BenchmarkFixture {
  base: string;
  harnessDir: string;
  codebasesDir: string;
  shopDir: string;
  runsRoot: string;
  harnessCommit: string;
  shopCommit: string;
  repositoryFor: (repo: string) => string;
  cleanup: () => Promise<void>;
}

export async function makeBenchmarkFixture(): Promise<BenchmarkFixture> {
  const base = await mkdtemp(join(tmpdir(), "benchmark-fixture-"));
  const harnessDir = join(base, "harness");
  const codebasesDir = join(harnessDir, "codebases");
  const shopDir = join(codebasesDir, "shop");

  await writeTree(harnessDir, HARNESS_FILES);
  git(harnessDir, ["init", "-q", "-b", "main"]);
  git(harnessDir, ["add", "-A"]);
  git(harnessDir, ["commit", "-q", "-m", "harness"]);

  await writeTree(shopDir, SHOP_FILES);
  git(shopDir, ["init", "-q", "-b", "main"]);
  git(shopDir, ["add", "-A"]);
  git(shopDir, ["commit", "-q", "-m", "shop"]);

  return {
    base,
    harnessDir,
    codebasesDir,
    shopDir,
    runsRoot: join(base, "runs"),
    harnessCommit: git(harnessDir, ["rev-parse", "HEAD"]).trim(),
    shopCommit: git(shopDir, ["rev-parse", "HEAD"]).trim(),
    repositoryFor: (repo) => (repo === "harness" ? harnessDir : join(codebasesDir, repo)),
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}
