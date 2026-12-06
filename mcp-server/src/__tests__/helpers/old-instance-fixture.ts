import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { makeRecord, writeRecord } from "../../release/record";
import type { ArchiveInstall } from "./archive-fixture";
import { treeRoot } from "./install-fixture";

/**
 * An old instance, with the engine at its root, in a temporary folder, and beside it an empty new
 * folder whose engine folder holds a release and its record. The old root holds one file of every
 * kind the migration tells apart, two workspaces of different boundaries and files that git ignores.
 * The engine folder is a small one made here unless the test hands over an unpacked archive.
 */

export const OLD_VERSION = "1.0.0";
export const OWN_ENTRIES = Array.from({ length: 16 }, (_, index) => `Bash(own${String(index).padStart(2, "0")}:*)`);
export const LEARNED_SECTION = "## Learned Conventions\n\n- Rule one of the fixture.\n- Rule two of the fixture.\n";
export const OTHER_SECTION = "## Floating panels vs stacking contexts (fixture)\n\nA second learned section with its own text.\n";
export const OLD_COMMAND = "node mcp-server/dist/cli.js";

export interface OldInstanceFixture {
  base: string;
  oldRoot: string;
  newRoot: string;
  engineDir: string;
  /** Write a file under the old root, creating its folders. */
  put: (path: string, text: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

const LIGHT_ENGINE: Record<string, string> = {
  "README.md": "Engine front page.\n",
  ".claude/hooks/load-memory.sh": "#!/bin/sh\necho memory\n",
  ".claude/hooks/turn-marker.sh": "#!/bin/sh\necho turn\n",
  "domains/it/conventions.md": "# IT Domain Conventions\n\nShared standards.\n",
  "domains/it/playbooks/wrap-up/SKILL.md": "---\nname: wrap-up\ndescription: Wrap up\n---\nWrap up.\n",
  "mcp-server/package.json": `${JSON.stringify({ name: "fixture-engine", version: OLD_VERSION })}\n`,
};

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf-8");
}

async function lightEngine(engineDir: string): Promise<void> {
  for (const [path, text] of Object.entries(LIGHT_ENGINE)) await write(join(engineDir, path), text);
  await cp(join(treeRoot, "engine-manifest.yaml"), join(engineDir, "engine-manifest.yaml"));
  for (const name of ["config.json", "gitignore", "settings.json"]) await cp(join(treeRoot, "mcp-server", "templates", "product", name), join(engineDir, "mcp-server", "templates", "product", name));
  writeRecord(engineDir, makeRecord(engineDir, { version: OLD_VERSION, commit: "fixture", node: "20.0.0", trial: true, suite: { tests: 1, passed: 1, skipped: 0 }, scan: { findings: 0 } }));
}

/** The old root's files, as paths with their text; the engine's own files are copied from the engine folder after. */
async function fillOldRoot(oldRoot: string, engineDir: string, put: (path: string, text: string) => Promise<void>): Promise<void> {
  await cp(join(engineDir, "engine-manifest.yaml"), join(oldRoot, "engine-manifest.yaml"));
  await put("instance.yaml", stringify({ version: 1, default: "work", workspaces: [{ name: "work", path: "workspaces/work" }, { name: "pub", path: "workspaces/pub" }], engine: { version: "0.9.0", migrations: [] } }));
  await put("workspaces/work/workspace.yaml", stringify({ name: "work", sphere: "work", boundary: "never-leaves" }));
  await put("workspaces/pub/workspace.yaml", stringify({ name: "pub", sphere: "public", boundary: "may-sync" }));
  await put("workspaces/work/projects/shop/project.md", "# Shop\n");
  await put("workspaces/work/memory/MEMORY.md", `- [Shop note](note.md) and ${OLD_COMMAND} sync-history\n`);
  await put("workspaces/work/memory/note.md", `Run ${OLD_COMMAND} recall shop. The tool sits at domains/it/tools/convert.mjs.\n`);
  await put("workspaces/work/decisions/d1.md", `Decision text names ${OLD_COMMAND} too.\n`);
  await put("workspaces/work/.gitignore", "ignored.txt\n");
  await put("workspaces/work/ignored.txt", "git ignores this file\n");
  await put("workspaces/work/.git/HEAD", "ref: refs/heads/main\n");
  await put("workspaces/work/secret.md", "Only for the never-leaves workspace.\n");
  await put("workspaces/pub/projects/site/project.md", "# Site\n");
  await put("workspaces/pub/.git/HEAD", "ref: refs/heads/trunk\n");
  await put("workspaces/work/personas/tester.md", "# Tester\n");
  await put("workspaces/work/evals/rows/own-row.yaml", "id: own-row\n");
  await put("codebases/shop/index.js", "console.log('shop');\n");
  await put("codebases/shop/.gitignore", "dist/\n");
  await put("codebases/shop/dist/out.js", "ignored build output\n");
  await put("codebases/shop/run.sh", "#!/bin/sh\n");
  await chmod(join(oldRoot, "codebases/shop/run.sh"), 0o755);
  await symlink("index.js", join(oldRoot, "codebases/shop/main.js"));
  await put("assistant/activity/events.jsonl", "{}\n");
  await put("assistant/night-shift/README.md", "Engine readme.\n");
  await put(".ai/scratch/note.txt", "scratch\n");
  await put(".claude/projects/-fixture/memory.md", "host memory\n");
  await put(".git/HEAD", "ref: refs/heads/main\n");
  await put("mcp-server/dist/cli.js", "// built\n");
  await put("mcp-server/node_modules/pkg/index.js", "// package\n");
  await put("mcp-server/src/index.ts", "export {};\n");
  await put("mcp-server/tsconfig.json", "{}\n");

  // Engine files: one equal to the release, one changed.
  await cp(join(engineDir, "README.md"), join(oldRoot, "README.md"));
  await cp(join(engineDir, ".claude/hooks/load-memory.sh"), join(oldRoot, ".claude/hooks/load-memory.sh"));
  await put(".claude/hooks/turn-marker.sh", "#!/bin/sh\necho turn changed here\n");

  // What the engine ships of the layered kinds, as an old root on the same release holds it.
  for (const shipped of ["domains/it/playbooks", "domains/it/personas", "domains/it/evals/rows"]) {
    if (existsSync(join(engineDir, shipped))) await cp(join(engineDir, shipped), join(oldRoot, shipped), { recursive: true });
  }

  // Generated files.
  await put("CLAUDE.md", "generated init file\n");
  await put(".gitignore", "old ignore list\n");
  await put(".claude/skills/wrap-up/SKILL.md", "generated wrapper\n");
  await put("domains/it/playbooks/SKILLS.md", "derived index\n");

  // Carried files.
  const base = await readFile(join(engineDir, "domains/it/conventions.md"), "utf-8");
  await put("domains/it/conventions.md", `${base.trimEnd()}\n\n${LEARNED_SECTION}\n${OTHER_SECTION}`);
  await put("mcp-server/config.json", `${JSON.stringify({ domain: "it", rootDir: "/old/place", contextSoftCap: 500000 }, null, 2)}\n`);
  const template = JSON.parse(await readFile(join(engineDir, "mcp-server/templates/product/settings.json"), "utf-8")) as { permissions: { allow: string[] } };
  template.permissions.allow.push(...OWN_ENTRIES);
  await put(".claude/settings.json", `${JSON.stringify(template, null, 2)}\n`);
  await put(".claude/settings.local.json", `${JSON.stringify({ permissions: { allow: ["Bash(already:*)", "Bash(another:*)"] } }, null, 2)}\n`);
  await put("assistant/night-shift/standing.yaml", `# Standing jobs.\njobs:\n  # The suite.\n  - id: tests\n    command: [node, mcp-server/dist/cli.js, heavy-run, '{"command":["npm","test"],"cwd":"mcp-server"}']\n    cwd: .\n  # Drift.\n  - id: validate\n    command: [node, mcp-server/dist/cli.js, validate, '{"project":"shop"}']\n    cwd: .\n`);

  // Instance files inside the engine tree.
  await put("domains/it/design-systems/acme/tokens.json", "{}\n");
  await put("domains/it/playbooks/stage-test-guide/SKILL.md", "---\nname: stage-test-guide\ndescription: Own skill\n---\nOwn.\n");
  await put("domains/it/templates/deck.md", "deck template\n");
  await put("domains/it/tools/convert.mjs", "// tool\n");
  await put("docs/guides/creating-a-feature-map.md", "guide\n");
  await put("domains/it/benchmarks/tasks/task-one.yaml", "id: task-one\n");
  await put("domains/it/benchmarks/plans/round-1.json", "{}\n");
  await put("domains/it/benchmarks/runs/round-1/run.json", "{}\n");
  await put("domains/it/benchmarks/checks/task-one.json", "{}\n");
  await put("domains/it/benchmarks/configs/calibration-one.yaml", "id: calibration-one\n");
  await put("domains/it/.personal/launch-registry.yaml", "entries: []\n");
  await put(".ai/deny-list.yaml", "patterns: []\n");
  await put("CLAUDE.local.md", "@AGENTS.md\n");
  await put(".claude/agents/mine.md", "own agent\n");
  await put(".claude/settings.local.json.pre-fixture.bak", "{}\n");
  await put("memory.tmp", "tmp\n");
  await put(".claude/scheduled_tasks.lock", "{}\n");
}

/** With an unpacked archive the new folder and its engine are the archive's; the old root is made beside them. */
export async function makeOldInstance(options: { archive?: ArchiveInstall } = {}): Promise<OldInstanceFixture> {
  const base = options.archive?.base ?? (await mkdtemp(join(tmpdir(), "duncan-old-instance-")));
  const oldRoot = join(base, "old");
  const newRoot = options.archive?.root ?? join(base, "new");
  const put = (path: string, text: string): Promise<void> => write(join(oldRoot, path), text);
  const engineDir = options.archive?.engineDir ?? join(newRoot, "engine", OLD_VERSION);
  if (options.archive === undefined) await lightEngine(engineDir);
  await mkdir(oldRoot, { recursive: true });
  await fillOldRoot(oldRoot, engineDir, put);
  return { base, oldRoot, newRoot, engineDir, put, cleanup: () => rm(base, { recursive: true, force: true }) };
}

/** Make a workspace of the old root a link to a folder outside it, as one mounted from elsewhere. */
export async function mountOutside(fixture: OldInstanceFixture, workspace: string): Promise<string> {
  const outside = join(fixture.base, "elsewhere", workspace);
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "workspace.yaml"), stringify({ name: workspace, sphere: "far", boundary: "never-leaves" }));
  await rm(join(fixture.oldRoot, "workspaces", workspace), { recursive: true, force: true });
  await symlink(outside, join(fixture.oldRoot, "workspaces", workspace));
  return outside;
}
