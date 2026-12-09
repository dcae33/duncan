import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** tools-install through the real CLI entry; only dry runs and refusals, so no package manager is started. */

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
const refused = (input: unknown) => {
  const result = cli("tools-install", input);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  return JSON.parse(result.stderr).error as string;
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tool-packages-command-"));
  await mkdir(join(root, "domains"), { recursive: true });
  await mkdir(join(root, "mcp-server"), { recursive: true });
  for (const [name, boundary] of [["main", "never-leaves"], ["home", "may-sync"]]) {
    const created = cli("workspace-init", { name, sphere: name, boundary });
    expect(created.status).toBe(0);
  }
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("tools-install", () => {
  it("answers a dry run for the default workspace and writes nothing", async () => {
    const result = cli("tools-install", {});
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ status: "dry-run", workspace: "main", adding: [], ignore: "would-create", command: ["npm", "install", "--no-audit", "--no-fund"] });
    expect(answer.packageFile.exists).toBe(false);
    expect(answer.lockFile).toEqual({ path: join(root, "workspaces", "main", "package-lock.json"), exists: false });
    expect(await readdir(join(root, "workspaces", "main"))).not.toContain("package.json");
    expect(await readdir(join(root, "workspaces", "main"))).not.toContain("node_modules");
  });

  it("answers a dry run for a named workspace with packages to add, also when dryRun is true", () => {
    const result = cli("tools-install", { workspace: "home", add: ["sample-kit@^1.0.0"], dryRun: true });
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ status: "dry-run", workspace: "home", adding: ["sample-kit@^1.0.0"] });
    expect(answer.command).toEqual(["npm", "install", "--save", "sample-kit@^1.0.0", "--no-audit", "--no-fund"]);
    expect(answer.cwd).toBe(join(root, "workspaces", "home"));
  });

  it("refuses a field it does not take", () => {
    expect(refused({ workspaces: "main" })).toMatch(/unknown field workspaces \(allowed: workspace, add, dryRun\)/);
  });

  it.each([
    [{ workspace: 3 }, /workspace must be a non-empty string/],
    [{ add: "sample-kit" }, /add must be an array of strings/],
    [{ add: [1] }, /add must be an array of strings/],
    [{ dryRun: "no" }, /dryRun must be a boolean/],
  ])("refuses a wrong type %j", (input, message) => {
    expect(refused(input)).toMatch(message);
  });

  it("refuses an unknown workspace", () => {
    expect(refused({ workspace: "nowhere" })).toMatch(/Unknown workspace "nowhere"/);
  });

  it("refuses a package name that is an option, even when applied, before anything runs", async () => {
    expect(refused({ add: ["--global"], dryRun: false })).toMatch(/Refused package name/);
    expect(await readdir(join(root, "workspaces", "main"))).not.toContain("package.json");
  });
});
