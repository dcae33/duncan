import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { initWorkspace } from "../workspaces/init";
import { readEngineState } from "../upgrade/state";
import { freshEngineState, upgrade } from "../upgrade/run";
import { MIGRATIONS } from "../upgrade/migrations/index";
import type { Migration } from "../upgrade/registry";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upgrade-fresh-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

describe("freshEngineState", () => {
  it("records the version and every registered migration up to it", () => {
    expect(freshEngineState("1.0.0")).toEqual({ version: "1.0.0", migrations: ["001-legacy-to-main"] });
    expect(freshEngineState("1.0.0", MIGRATIONS)).toEqual(freshEngineState("1.0.0"));
  });

  it("leaves out a migration a later version introduces", () => {
    const later = { id: "002-later", version: "1.1.0" } as Migration;
    expect(freshEngineState("1.0.0", [...MIGRATIONS, later]).migrations).toEqual(["001-legacy-to-main"]);
    expect(freshEngineState("1.1.0", [...MIGRATIONS, later]).migrations).toEqual(["001-legacy-to-main", "002-later"]);
  });
});

describe("workspace-init records the engine state when it creates instance.yaml", () => {
  it("writes the engine block, and upgrade then reads current with nothing pending", async () => {
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" }, { engine: freshEngineState("1.0.0") });
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-legacy-to-main"] });
    const text = await readFile(join(root, "instance.yaml"), "utf-8");
    expect(text.indexOf("workspaces:")).toBeLessThan(text.indexOf("engine:"));

    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0" });
    expect(report).toMatchObject({ status: "current", recordedVersion: "1.0.0", pending: [], skipped: ["001-legacy-to-main"] });
  });

  it("writes no engine block when the caller passes none", async () => {
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    expect(await readFile(join(root, "instance.yaml"), "utf-8")).not.toContain("engine:");
  });

  it("leaves the engine block of an existing instance.yaml untouched", async () => {
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" }, { engine: { version: "1.0.0", migrations: ["001-legacy-to-main"] } });
    await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" }, { engine: { version: "9.9.9", migrations: ["999-other"] } });
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-legacy-to-main"] });
  });

  it("leaves a block-less existing instance.yaml block-less", async () => {
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" }, { engine: freshEngineState("1.0.0") });
    expect(await readFile(join(root, "instance.yaml"), "utf-8")).not.toContain("engine:");
  });

  it("records nothing when legacy projects still wait to be moved, so upgrade can migrate them", async () => {
    await put("domains/it/projects/garden/project.md", "# Garden\n");
    const result = await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" }, { engine: freshEngineState("1.0.0") });
    expect(result.warnings).toHaveLength(1);
    expect(await readFile(join(root, "instance.yaml"), "utf-8")).not.toContain("engine:");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0" });
    expect(report.status).toBe("pending");
    expect(report.pending.map((item) => item.id)).toEqual(["001-legacy-to-main"]);
  });
});

describe("workspace-init then upgrade through the real CLI", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

  function cli(command: string, input: unknown) {
    return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
      timeout: 90_000,
    });
  }

  it("a fresh install is current at the engine version of this tree", async () => {
    await put("CLAUDE.md", "# fixture\n");
    // A single-root tree carries the engine, which its mcp-server folder marks.
    await mkdir(join(root, "mcp-server"));
    const created = cli("workspace-init", { name: "main", sphere: "main", boundary: "never-leaves" });
    expect(created.status).toBe(0);
    const { version } = JSON.parse(await readFile(join(mcpRoot, "package.json"), "utf-8")) as { version: string };
    expect(readEngineState(root)).toEqual({ version, migrations: MIGRATIONS.map((migration) => migration.id) });

    const dry = cli("upgrade", {});
    expect(dry.status).toBe(0);
    expect(JSON.parse(dry.stdout)).toMatchObject({ status: "current", engineVersion: version, recordedVersion: version, pending: [] });
  });
});
