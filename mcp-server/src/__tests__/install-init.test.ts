import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint, makeInstallFixture, treeRoot, version, type InstallFixture } from "./helpers/install-fixture";

/**
 * install-init on a temporary folder that holds a copy of the engine, started from the command inside
 * the engine folder with no root override, as an unpacked archive would be.
 */

let fixture: InstallFixture;
const folders: string[] = [];

/** A folder holding a copy of the engine in engine/{version}/, with the markers an archive carries. */
async function folderWithEngine(): Promise<{ root: string; engineDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "install-init-"));
  folders.push(root);
  const engineDir = join(root, "engine", version);
  await cp(fixture.engineDir, engineDir, { recursive: true, verbatimSymlinks: true });
  await writeFile(join(engineDir, "CLAUDE.md"), "# Engine\n", "utf-8");
  await cp(join(treeRoot, "engine-manifest.yaml"), join(engineDir, "engine-manifest.yaml"));
  return { root, engineDir };
}

function inside(engineDir: string, command: string, input: unknown = {}) {
  return spawnSync("node", [join(engineDir, "mcp-server", "dist", "cli.js"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: fixture.environment(),
    timeout: 90_000,
  });
}

function succeeded(engineDir: string, command: string, input: unknown = {}) {
  const result = inside(engineDir, command, input);
  expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return JSON.parse(result.stdout);
}

beforeAll(async () => {
  fixture = await makeInstallFixture("install-init-source-");
  await fixture.addBuiltCommand();
});
afterAll(async () => {
  await fixture.cleanup();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe("install-init", () => {
  let root: string;
  let engineDir: string;
  let before: string[];
  let result: any;

  beforeAll(async () => {
    ({ root, engineDir } = await folderWithEngine());
    before = fingerprint(engineDir);
    result = succeeded(engineDir, "install-init", { name: "main", boundary: "never-leaves" });
  }, 120_000);

  it("makes the install and prints the git command without running it", () => {
    expect(result).toMatchObject({ root, engineDir, version, workspace: "main", kept: [], gitInit: `git -C ${root} init` });
    expect(existsSync(join(root, ".git"))).toBe(false);
  });

  it("records the engine version and every shipped migration in instance.yaml", () => {
    const text = readFileSync(join(root, "instance.yaml"), "utf-8");
    expect(text).toContain("default: main");
    expect(text).toContain(`version: ${version}`);
    expect(text).toContain("001-legacy-to-main");
    expect(readFileSync(join(root, "workspaces", "main", "workspace.yaml"), "utf-8")).toContain("boundary: never-leaves");
  });

  it("writes config.json, the empty folders, the incomplete setup state and a .gitignore that fits an install", () => {
    expect(JSON.parse(readFileSync(join(root, "config.json"), "utf-8"))).toEqual({ domain: "it", rootDir: null });
    expect(existsSync(join(root, "assistant", "memory", ".gitkeep"))).toBe(true);
    expect(existsSync(join(root, "domains", "it", "projects"))).toBe(false);
    expect(readFileSync(join(root, ".ai", "setup-state.yaml"), "utf-8")).toContain("completed: false");
    const ignore = readFileSync(join(root, ".gitignore"), "utf-8").split("\n");
    for (const line of ["/engine/", "/CLAUDE.md", "/AGENTS.md", "/.claude/settings.json", "/.claude/skills/", "/.ai/scratch/", "/workspaces/", "/codebases/*"]) expect(ignore).toContain(line);
    for (const line of ["/instance.yaml", "/config.json", "/assistant/night-shift/"]) expect(ignore).not.toContain(line);
  });

  it("ignores the pages of what changed, beside the dashboard's line", () => {
    const rules = readFileSync(join(root, ".gitignore"), "utf-8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toContain("/assistant/what-changed/");
    expect(rules).toContain("/assistant/dashboard/");
  });

  it("ignores the count of what the model sessions spent, beside the pages of what changed", () => {
    const rules = readFileSync(join(root, ".gitignore"), "utf-8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toContain("/assistant/models/");
    expect(rules).toContain("/assistant/what-changed/");
  });

  it("ignores what passed the tests of each project, beside the count of what the model sessions spent", () => {
    const rules = readFileSync(join(root, ".gitignore"), "utf-8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toContain("/assistant/tests/");
    expect(rules.indexOf("/assistant/tests/")).toBe(rules.indexOf("/assistant/models/") + 1);
    expect(readFileSync(join(__dirname, "..", "..", "..", ".gitignore"), "utf-8").split("\n")).toContain("/assistant/tests/");
  });

  it("ignores the dated night records and no rule covers the standing jobs file, the readme or the example", () => {
    const rules = readFileSync(join(root, ".gitignore"), "utf-8").split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toContain("/assistant/night-shift/nights/");
    expect(rules).toContain("/assistant/metrics/snapshots.jsonl");
    const coversFolderFiles = rules.filter((rule) => !rule.startsWith("!") && /^\/?assistant\/night-shift\/(\*|[^/]*(standing|README|example|\*)[^/]*)?$/.test(rule));
    expect(coversFolderFiles).toEqual([]);
  });

  it("writes the host files of every host into the root, naming the engine folder", () => {
    for (const file of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"]) {
      expect(readFileSync(join(root, file), "utf-8")).toContain(`engine/${version}/`);
    }
    expect(readFileSync(join(root, ".claude", "settings.json"), "utf-8")).toContain(`engine/${version}/.claude/hooks/`);
    expect(existsSync(join(root, "duncan"))).toBe(true);
    for (const home of [".claude/skills", ".gemini/commands", ".cursor/commands"]) expect(existsSync(join(root, home))).toBe(true);
  });

  it("is an install the engine's own command works in, and routes a workflow command to the first-run skill", () => {
    expect(succeeded(engineDir, "workspaces").engine).toEqual({ dir: engineDir, version, layout: "own-folder" });
    const gated = inside(engineDir, "init", { name: "garden", vision: "v", stack: "s" });
    expect(gated.status).toBe(1);
    expect(JSON.parse(gated.stderr).error).toContain("/start-here");
  }, 120_000);

  it("leaves the engine folder with the same files and content", () => {
    expect(fingerprint(engineDir)).toEqual(before);
  });

  it("refuses a second run and names the instance file", () => {
    const again = inside(engineDir, "install-init", { name: "other", boundary: "may-sync" });
    expect(again.status).toBe(1);
    expect(JSON.parse(again.stderr).error).toContain("instance.yaml");
    expect(fingerprint(engineDir)).toEqual(before);
  });
});

describe("install-init with an ignore file already at the root", () => {
  it("keeps it byte for byte and names it among the kept files", async () => {
    const { root, engineDir } = await folderWithEngine();
    const own = "# Jane Roe's own list\nscratch/\n";
    await writeFile(join(root, ".gitignore"), own, "utf-8");
    const answer = succeeded(engineDir, "install-init", { name: "main", boundary: "never-leaves" });
    expect(answer.kept).toContain(".gitignore");
    expect(readFileSync(join(root, ".gitignore"), "utf-8")).toBe(own);
  }, 120_000);
});

describe("install-init refusals", () => {
  it("refuses a root that holds an mcp-server folder and writes nothing", async () => {
    const { root, engineDir } = await folderWithEngine();
    await mkdir(join(root, "mcp-server"));
    const result = inside(engineDir, "install-init", { name: "main", boundary: "never-leaves" });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain("mcp-server");
    expect(existsSync(join(root, "instance.yaml"))).toBe(false);
  }, 120_000);

  it("refuses a command that does not sit in engine/{version}/", () => {
    const result = fixture.runRaw("install-init", { name: "main", boundary: "never-leaves" });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain(`engine/${version}/`);
    expect(existsSync(join(treeRoot, "instance.yaml"))).toBe(false);
  }, 120_000);

  it("refuses an input without a name or a boundary", async () => {
    const { engineDir } = await folderWithEngine();
    expect(inside(engineDir, "install-init", { name: "main" }).status).toBe(1);
  }, 120_000);
});
