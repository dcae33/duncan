import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The four workspace commands through the real CLI entry: wiring, output and exit codes. */

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let root: string;

function cli(command: string, input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 90_000,
  });
}
const ok = (command: string, input: unknown) => {
  const result = cli(command, input);
  expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return JSON.parse(result.stdout);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-cli-"));
  await mkdir(join(root, "domains"), { recursive: true });
  // A single-root tree carries the engine, which its mcp-server folder marks.
  await mkdir(join(root, "mcp-server"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the workspace commands", () => {
  it(
    "create two workspaces, resolve a project, list both, and gate the may-sync one",
    () => {
      const created = ok("workspace-init", { name: "work", sphere: "work", boundary: "never-leaves" });
      expect(created).toMatchObject({ default: "work", instanceCreated: true, gitInit: "git -C workspaces/work init" });
      ok("workspace-init", { name: "life", sphere: "life", boundary: "may-sync", description: "Home and health" });

      expect(ok("init", { name: "acme-portal", vision: "v", stack: "s" })).toMatchObject({ workspace: "work" });
      expect(ok("init", { name: "garden", vision: "v", stack: "s", workspace: "life" })).toMatchObject({ workspace: "life" });
      expect(ok("where", { project: "garden" })).toMatchObject({ workspace: "life", boundary: "may-sync", path: "workspaces/life/projects/garden" });

      const report = ok("workspaces", {});
      expect(report.mode).toBe("instance");
      expect(report.workspaces.map((ws: { name: string; projects: number }) => [ws.name, ws.projects])).toEqual([["work", 1], ["life", 1]]);
      expect(report.workspaces[1].description).toBe("Home and health");

      const milestones = ok("milestones", { all: true });
      expect(milestones.projects.map((entry: { project: string; workspace: string }) => [entry.project, entry.workspace])).toEqual([
        ["acme-portal", "work"],
        ["garden", "life"],
      ]);

      // Clean: exit 0.
      expect(ok("boundary-check", { workspace: "life" })).toMatchObject({ ok: true, findings: [] });

      // A leaked project name: exit 1, the finding on stderr, the matched text nowhere.
      return writeFile(join(root, "workspaces", "life", "tasks.md"), "# Tasks\n\nCall about Acme-Portal.\n", "utf-8").then(() => {
        const leaked = cli("boundary-check", { workspace: "life" });
        expect(leaked.status).toBe(1);
        const error = JSON.parse(leaked.stderr);
        expect(error.details.findings).toEqual([{ file: "tasks.md", line: 3, pattern: "project:acme-portal", kind: "project-name" }]);
        expect(leaked.stderr).not.toContain("Acme-Portal");
        const text = cli("boundary-check", { workspace: "life", format: "text" });
        expect(text.status).toBe(1);
        expect(text.stdout).toContain("tasks.md:3  project:acme-portal");

        // Refusals exit 1 with the reason.
        const never = cli("boundary-check", { workspace: "work" });
        expect(never.status).toBe(1);
        expect(JSON.parse(never.stderr).error).toMatch(/never-leaves: the boundary check is for workspaces that may leave the machine/);
        expect(JSON.parse(cli("where", { project: "nowhere" }).stderr).error).toBe('Project "nowhere" not found. The nearest names: garden, acme-portal');
        expect(JSON.parse(cli("workspace-init", { name: "life", sphere: "x", boundary: "may-sync" }).stderr).error).toMatch(/already listed/);
        expect(JSON.parse(cli("where", { project: "garden", extra: 1 }).stderr).error).toMatch(/unknown field extra/);
      });
    },
    240_000,
  );

  it("print the field errors of an invalid instance.yaml", async () => {
    await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n", "utf-8");
    const result = cli("workspaces", {});
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toBe("instance.yaml: workspaces.0.path: is required");
  }, 90_000);

  it("report the root as the engine folder in a single-root tree", () => {
    ok("workspace-init", { name: "work", sphere: "work", boundary: "never-leaves" });
    const report = ok("workspaces", {});
    expect(report.engine).toMatchObject({ dir: root, layout: "root" });
    expect(typeof report.engine.version).toBe("string");
    expect(report.engine.release).toBeUndefined();
    expect(ok("engine-verify", {})).toMatchObject({ engineDir: root, compared: false });
  }, 90_000);

  it("report the version's folder in an install with the engine in a folder of its own", async () => {
    await rm(join(root, "mcp-server"), { recursive: true });
    await mkdir(join(root, "workspaces", "main"), { recursive: true });
    await writeFile(join(root, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n", "utf-8");
    await writeFile(
      join(root, "instance.yaml"),
      "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.3.0\n",
      "utf-8",
    );
    await mkdir(join(root, "engine", "1.3.0"), { recursive: true });
    const report = ok("workspaces", {});
    expect(report.engine).toEqual({ dir: join(root, "engine", "1.3.0"), version: "1.3.0", layout: "own-folder" });
    expect(report.workspaces.map((ws: { name: string }) => ws.name)).toEqual(["main"]);
  }, 90_000);

  it("run in legacy mode on a root with no instance.yaml", () => {
    expect(ok("workspaces", {})).toMatchObject({ mode: "legacy", default: "main" });
    expect(ok("init", { name: "old-one", vision: "v", stack: "s" })).toEqual({ project: "old-one", path: join(root, "domains", "it", "projects", "old-one") });
    expect(ok("where", { project: "old-one" })).toMatchObject({ workspace: "main", path: "domains/it/projects/old-one" });
  }, 120_000);
});
