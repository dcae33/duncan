import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The claim the packages of workspace tools rest on: a tool finds a package at the workspace's top by its name alone. */

let workspaceDir: string;

const sharedTool = join("tools", "show-kit.cjs");
const projectTool = join("projects", "billing", "tools", "show-kit.cjs");

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "workspace-tool-lookup-"));
  const kit = join(workspaceDir, "node_modules", "sample-kit");
  await mkdir(kit, { recursive: true });
  await writeFile(join(kit, "package.json"), JSON.stringify({ name: "sample-kit", version: "1.2.3", main: "index.js" }));
  await writeFile(join(kit, "index.js"), 'module.exports = { greet: () => "hello from sample-kit", version: "1.2.3" };\n');
  for (const tool of [sharedTool, projectTool]) {
    await mkdir(join(workspaceDir, tool, ".."), { recursive: true });
    await writeFile(join(workspaceDir, tool), 'const kit = require("sample-kit");\nconsole.log(JSON.stringify({ greeting: kit.greet(), version: kit.version }));\n');
  }
});
afterEach(async () => {
  await rm(workspaceDir, { recursive: true, force: true });
});

function run(tool: string) {
  return spawnSync("node", [join(workspaceDir, tool)], { cwd: tmpdir(), encoding: "utf-8", env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" } });
}

describe("a workspace tool loading a package by name", () => {
  it.each([
    ["a shared tool", sharedTool],
    ["a tool of one project", projectTool],
  ])("%s finds the package at the top of the workspace", (_label, tool) => {
    const result = run(tool);
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toEqual({ greeting: "hello from sample-kit", version: "1.2.3" });
  });

  it("holds no engine path, no version and no absolute path in either tool", async () => {
    for (const tool of [sharedTool, projectTool]) {
      const text = await readFile(join(workspaceDir, tool), "utf-8");
      expect(text).not.toMatch(/engine|mcp-server|createRequire|node_modules/);
      expect(text).not.toMatch(/sample-kit@|\d+\.\d+\.\d+/);
      expect(text).not.toContain(workspaceDir);
      expect(text).not.toMatch(/["'`]\//);
    }
  });
});
