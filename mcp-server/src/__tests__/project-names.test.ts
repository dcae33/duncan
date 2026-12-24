import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

jest.mock("../config.js", () => ({
  config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases" },
}));

import { runReadOnly } from "../commands/read-only";
import { whereReport, withProjectName, workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { initWorkspace } from "../workspaces/init";
import { findProject } from "../workspaces/resolve";

/** A project is found however its name is written: capitals, and a space, a dash or an underscore between its words. */

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let root: string;

const projectDir = (workspace: string, project: string): string => join(root, "workspaces", workspace, "projects", project);

async function makeProject(workspace: string, project: string): Promise<void> {
  await mkdir(join(projectDir(workspace, project), "plans"), { recursive: true });
  await writeFile(join(projectDir(workspace, project), "project.md"), `# ${project}\n`, "utf-8");
}

const instance = () => loadInstance(root, "it");
const repo = () => ({ rootDir: root, projectsDir: instance().workspaces[0].projectsDir, ...workspaceContext(instance()) });

function cli(command: string, input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 90_000,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "project-names-"));
  await mkdir(join(root, "mcp-server"), { recursive: true });
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  await makeProject("work", "acme-portal");
  await makeProject("life", "garden_beds");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const WAYS = ["acme-portal", "ACME-Portal", "acme portal", "Acme_Portal", " acme  portal "];

describe("a project's name", () => {
  it.each(WAYS)("is found written as %j", (asked) => {
    expect(findProject(instance(), asked)).toMatchObject({ project: "acme-portal", workspace: "work" });
    expect(whereReport(instance(), asked)).toMatchObject({ project: "acme-portal", path: "workspaces/work/projects/acme-portal" });
    expect(withProjectName(instance(), "claim-task", { project: asked, taskId: "P1.1" })).toEqual({ project: "acme-portal", taskId: "P1.1" });
  });

  it("is given as its folder is called, also where the folder has the underscore", () => {
    expect(findProject(instance(), "Garden Beds")?.project).toBe("garden_beds");
  });

  it("takes the exact name before one that only folds to it", async () => {
    await makeProject("life", "acme_portal");
    expect(findProject(instance(), "acme_portal")).toMatchObject({ project: "acme_portal", workspace: "life" });
    expect(findProject(instance(), "acme-portal")).toMatchObject({ project: "acme-portal", workspace: "work" });
  });

  it("is refused with both names where two fold to it", async () => {
    await makeProject("life", "acme_portal");
    const both = /"acme portal" could be "acme-portal" or "acme_portal"/;
    expect(() => findProject(instance(), "acme portal")).toThrow(both);
    expect(() => whereReport(instance(), "acme portal")).toThrow(both);
    expect(() => withProjectName(instance(), "claim-task", { project: "acme portal" })).toThrow(both);
    await expect(runReadOnly("recall", repo(), { project: "acme portal" })).rejects.toThrow(both);
  });

  it("is answered with the nearest names when no project has it", async () => {
    const near = /Project "acme-prtal" not found\. The nearest names: acme-portal, garden_beds/;
    expect(() => whereReport(instance(), "acme-prtal")).toThrow(near);
    expect(() => withProjectName(instance(), "claim-task", { project: "acme-prtal" })).toThrow(near);
    expect(await runReadOnly("recall", repo(), { project: "acme-prtal" })).toMatch(near);
    await expect(runReadOnly("milestones", repo(), { project: "acme-prtal" })).rejects.toThrow(near);
  });

  it("is left alone by a command that can answer without the project", () => {
    expect(withProjectName(instance(), "log-activity", { project: "long gone" })).toEqual({ project: "long gone" });
    expect(withProjectName(instance(), "workspaces", {})).toEqual({});
  });
});

describe("recall and the other read-only answers", () => {
  it.each(WAYS)("gives the project's own memories asked for as %j", async (asked) => {
    await writeFile(join(root, "workspaces", "work", "memory", "MEMORY.md"), "# Memory index\n\n- [Portal labels](note_acme_portal_labels.md) — plain labels\n", "utf-8");
    expect(await runReadOnly("recall", repo(), { project: asked })).toContain("note_acme_portal_labels.md");
    expect(await runReadOnly("milestones", repo(), { project: asked })).toMatchObject({ project: "acme-portal", workspace: "work" });
  });
});

describe("a root with no workspaces", () => {
  it("finds the project the same way", async () => {
    const legacy = await mkdtemp(join(tmpdir(), "project-names-legacy-"));
    try {
      await mkdir(join(legacy, "domains", "it", "projects", "acme-portal"), { recursive: true });
      expect(findProject(loadInstance(legacy, "it"), "Acme Portal")?.project).toBe("acme-portal");
    } finally {
      await rm(legacy, { recursive: true, force: true });
    }
  });
});

describe("the command line", () => {
  it("claims a task under the folder's own name and makes no second folder", async () => {
    const plan = ["# first", "", "## Phase 1: Start", "", "- task: P1.1", "  name: Begin", "  files: [a.ts]", "  owner: backend", "  parallel: false", "  blockedBy: []", "  action: Do it", "  verify: true", "  done: It is done", ""].join("\n");
    await writeFile(join(projectDir("work", "acme-portal"), "plans", "20270101-first.md"), plan, "utf-8");
    const claimed = cli("claim-task", { project: "Acme Portal", milestone: "first", taskId: "P1.1" });
    expect({ status: claimed.status, stderr: claimed.stderr }).toEqual({ status: 0, stderr: "" });
    expect(JSON.parse(claimed.stdout).project).toBe("acme-portal");
    expect(existsSync(projectDir("work", "Acme Portal"))).toBe(false);
    expect(await readFile(join(projectDir("work", "acme-portal"), "state", "milestones", "first.yaml"), "utf-8")).toContain("in_progress");

    const unknown = cli("claim-task", { project: "acme-prtal", milestone: "first", taskId: "P1.1" });
    expect(unknown.status).toBe(1);
    expect(JSON.parse(unknown.stderr).error).toContain("The nearest names: acme-portal");
    expect(existsSync(projectDir("work", "acme-prtal"))).toBe(false);
  }, 90_000);
});
