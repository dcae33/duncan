import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** browser-check and browser-install through the real CLI entry, against a stand-in driver; nothing is downloaded. */

const mcpRoot = join(__dirname, "..", "..");
const productRoot = join(mcpRoot, "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let root: string;
let workspaceDir: string;
let cacheFolder: string;

function cli(command: string, input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 90_000,
  });
}
const refused = (command: string, input: unknown) => {
  const result = cli(command, input);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  return JSON.parse(result.stderr).error as string;
};

// The stand-in prints one build in the driver's format and would make its folder only when told to install.
const STAND_IN = `
const fs = require("fs");
const config = JSON.parse(fs.readFileSync(__dirname + "/builds.json", "utf-8"));
if (process.argv.includes("--dry-run")) {
  console.log(config.title + "\\n  Install location:    " + config.folder + "\\n  Download url:        https://example.invalid/x.zip");
} else {
  fs.mkdirSync(config.folder, { recursive: true });
}
`;

async function placeDriver(workspace: string) {
  const dir = join(root, "workspaces", workspace, "node_modules", "playwright-core");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "playwright-core", version: "9.9.9", bin: { "playwright-core": "cli.js" } }));
  await writeFile(join(dir, "cli.js"), STAND_IN);
  await writeFile(join(dir, "builds.json"), JSON.stringify({ title: "Stand-in browser 1.0 (chromium v1000)", folder: cacheFolder }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "browser-capability-command-"));
  cacheFolder = join(root, "cache", "chromium-1000");
  workspaceDir = join(root, "workspaces", "main");
  await mkdir(join(root, "domains"), { recursive: true });
  await mkdir(join(root, "mcp-server"), { recursive: true });
  for (const [name, boundary] of [["main", "never-leaves"], ["home", "may-sync"]]) {
    expect(cli("workspace-init", { name, sphere: name, boundary }).status).toBe(0);
  }
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("browser-check", () => {
  it("says not installed for a workspace without the driver and gives the tools-install line", () => {
    const result = cli("browser-check", { workspace: "home" });
    expect(result.status).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ workspace: "home", driver: { name: "playwright-core", installed: false }, ready: false });
    expect(answer.next[0]).toMatch(/^\.\/duncan tools-install /);
  });

  it("answers for the default workspace with the driver, not ready until its build exists, and writes nothing", async () => {
    await placeDriver("main");
    const before = await readdir(workspaceDir);
    const answer = JSON.parse(cli("browser-check", {}).stdout);
    expect(answer).toMatchObject({ workspace: "main", driver: { installed: true, version: "9.9.9" }, ready: false });
    expect(answer.builds).toEqual([{ name: "Stand-in browser 1.0 (chromium v1000)", location: cacheFolder, present: false }]);
    expect(answer.next[0]).toMatch(/^\.\/duncan browser-install /);
    expect(await readdir(workspaceDir)).toEqual(before);
    expect(existsSync(cacheFolder)).toBe(false);
  });

  it("refuses a field it does not take, a wrong type and an unknown workspace", () => {
    expect(refused("browser-check", { dryRun: true })).toMatch(/unknown field dryRun \(allowed: workspace\)/);
    expect(refused("browser-check", { workspace: 4 })).toMatch(/workspace must be a non-empty string/);
    expect(refused("browser-check", { workspace: "nowhere" })).toMatch(/Unknown workspace "nowhere"/);
  });
});

describe("browser-install", () => {
  it("is a dry run by default and starts no install", async () => {
    await placeDriver("main");
    for (const input of [{}, { dryRun: true }]) {
      const result = cli("browser-install", input);
      expect(result.status).toBe(0);
      const answer = JSON.parse(result.stdout);
      expect(answer).toMatchObject({ status: "dry-run", workspace: "main", driver: { version: "9.9.9" } });
      expect(answer.command.slice(-2)).toEqual(["install", "chromium"]);
      expect(answer.builds[0]).toMatchObject({ location: cacheFolder, present: false });
      expect(existsSync(cacheFolder)).toBe(false);
    }
  });

  it("refuses a workspace without the driver with the tools-install line", () => {
    expect(refused("browser-install", { workspace: "home" })).toMatch(/not installed in workspace "home".*tools-install/s);
  });

  it("refuses a field it does not take, a wrong type and an unknown workspace", () => {
    expect(refused("browser-install", { add: [] })).toMatch(/unknown field add \(allowed: workspace, dryRun\)/);
    expect(refused("browser-install", { dryRun: "yes" })).toMatch(/dryRun must be a boolean/);
    expect(refused("browser-install", { workspace: "nowhere" })).toMatch(/Unknown workspace "nowhere"/);
  });
});

describe("nothing downloads on its own", () => {
  function filesUnder(path: string): string[] {
    if (!existsSync(path)) return [];
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path).flatMap((entry) => (entry === "node_modules" || entry === "dist" ? [] : filesUnder(join(path, entry))));
  }

  it("names neither tools-install nor browser-install in the hooks, scripts, upgrade, migrations or standing night jobs", () => {
    const places = [
      join(productRoot, ".claude", "hooks"),
      join(productRoot, ".claude", "settings.json"),
      join(productRoot, "scripts"),
      join(mcpRoot, "src", "upgrade"),
      join(mcpRoot, "src", "instance-migration"),
      join(mcpRoot, "src", "night", "install.ts"),
    ];
    const files = places.flatMap(filesUnder);
    expect(files.length).toBeGreaterThan(10);
    const naming = files.filter((file) => /tools-install|browser-install/.test(readFileSync(file, "utf-8")));
    expect(naming).toEqual([]);
  });
});
