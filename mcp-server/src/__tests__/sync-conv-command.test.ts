import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { builtCommand } from "./helpers/built-command";

let TEST_ROOT: string;

jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { registerSyncConventionsTool } from "../tools/sync-conventions";

const PROJECT = "billing";

async function writeProject(withCodebase: boolean): Promise<void> {
  const projectDir = join(TEST_ROOT, "domains", "it", "projects", PROJECT);
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, "project.md"), "# Billing\n\n## Conventions\n- Names are descriptive\n\n## Stack\nNode\n", "utf-8");
  if (!withCodebase) return;
  const codebase = join(TEST_ROOT, "codebases", PROJECT);
  await mkdir(join(codebase, "api"), { recursive: true });
  await mkdir(join(codebase, "web"), { recursive: true });
  await mkdir(join(codebase, "docs"), { recursive: true });
  await writeFile(join(codebase, "package.json"), JSON.stringify({ dependencies: { zod: "^3.0.0" }, scripts: { test: "jest" } }), "utf-8");
  await writeFile(join(codebase, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }), "utf-8");
  await writeFile(join(codebase, ".prettierrc"), "{}", "utf-8");
  await writeFile(join(codebase, "api", "package.json"), JSON.stringify({ devDependencies: { jest: "^29.0.0" } }), "utf-8");
  await writeFile(join(codebase, "api", "nest-cli.json"), "{}", "utf-8");
  await writeFile(join(codebase, "web", "angular.json"), "{}", "utf-8");
}

async function snapshot(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path] = await readFile(path, "utf-8");
  }
  return files;
}

async function askTool(project: string): Promise<Record<string, any>> {
  let handler: ((input: { project: string }) => Promise<{ content: { text: string }[] }>) | undefined;
  const server = {
    tool: (_name: string, _description: string, _schema: unknown, callback: typeof handler) => {
      handler = callback;
    },
  } as unknown as McpServer;
  registerSyncConventionsTool(server);
  const reply = await handler!({ project });
  return JSON.parse(reply.content[0].text);
}

function askCommand(data: Record<string, unknown>) {
  return spawnSync("node", [builtCommand(), "sync-conv", JSON.stringify(data)], {
    cwd: tmpdir(),
    env: { ...process.env, DUNCAN_ROOT: TEST_ROOT, NODE_OPTIONS: "" },
    encoding: "utf-8",
    timeout: 60_000,
  });
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "sync-conv-command-"));
  await mkdir(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("sync-conv gives the answer of the tool sync_conventions", () => {
  it("holds every field and value for a project with a codebase", async () => {
    await writeProject(true);

    const tool = await askTool(PROJECT);
    const command = askCommand({ project: PROJECT });

    expect(command.status).toBe(0);
    const answer = JSON.parse(command.stdout);
    expect(answer).toEqual(tool);
    expect(answer.currentConventions).toContain("Names are descriptive");
    expect(answer.codebaseFingerprint.folderStructure).toEqual(["api", "docs", "web"]);
    expect(answer.codebaseFingerprint.root.configs).toEqual([".prettierrc"]);
    expect(Object.keys(answer.codebaseFingerprint.subprojects).sort()).toEqual(["api", "web"]);
  });

  it("writes nothing", async () => {
    await writeProject(true);
    const before = await snapshot(TEST_ROOT);

    expect(askCommand({ project: PROJECT }).status).toBe(0);

    expect(await snapshot(TEST_ROOT)).toEqual(before);
  });

  it("refuses a missing project field, a project that does not exist and a project with no codebase", async () => {
    await writeProject(false);

    const noField = askCommand({});
    const noProject = askCommand({ project: "unknown-project" });
    const noCodebase = askCommand({ project: PROJECT });

    expect(noField.status).toBe(1);
    expect(JSON.parse(noField.stderr).error).toBe("Missing required: project");
    for (const [refused, name] of [[noProject, "unknown-project"], [noCodebase, PROJECT]] as const) {
      const tool = await askTool(name);
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      const refusal = JSON.parse(refused.stderr);
      expect(refusal.error).toBe(tool.error.message);
      expect(refusal.details.code).toBe("NOT_FOUND");
      expect(refusal.details.suggestion).toBe(tool.error.suggestion);
    }
    expect(JSON.parse(noCodebase.stderr).error).toContain("Codebase directory not found");
  });

  it("suggests no next step that does not exist", async () => {
    await writeProject(false);

    const refusal = JSON.parse(askCommand({ project: "unknown-project" }).stderr);

    expect(refusal.details.suggestion).not.toMatch(/list_projects|init_project/);
    expect(refusal.error).not.toMatch(/MCP/);
  });
});
