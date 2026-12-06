import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";

let TEST_ROOT: string;
let INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: INSTANCE ? INSTANCE.workspaces.find((ws) => ws.name === INSTANCE!.default)!.projectsDir : join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      ...(INSTANCE ? { instance: INSTANCE, workspaces: INSTANCE.workspaces } : {}),
    };
  },
}));

import { codebasePath, projectPath, projectsDirFor, resolvePlanRef, resolveSpecRef } from "../utils/files";
import { ProjectConflictError } from "../workspaces/resolve";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { loadProjectModel, runDetect } from "../validation/invariants";

async function twoWorkspaces(): Promise<void> {
  for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
    await mkdir(join(TEST_ROOT, "workspaces", name, "projects"), { recursive: true });
    await writeFile(join(TEST_ROOT, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
  }
  await writeFile(
    join(TEST_ROOT, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
  INSTANCE = loadInstance(TEST_ROOT, "it");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "workspaces-paths-"));
  INSTANCE = undefined;
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("projectPath and codebasePath in workspace mode", () => {
  it("resolve a project through the workspace that holds it", async () => {
    await twoWorkspaces();
    await mkdir(join(TEST_ROOT, "workspaces", "life", "projects", "garden"), { recursive: true });
    await mkdir(join(TEST_ROOT, "workspaces", "work", "projects", "alpha"), { recursive: true });
    expect(projectPath("garden", "specs", "x.md")).toBe(join(TEST_ROOT, "workspaces", "life", "projects", "garden", "specs", "x.md"));
    expect(projectPath("alpha")).toBe(join(TEST_ROOT, "workspaces", "work", "projects", "alpha"));
    expect(projectsDirFor("garden")).toBe(join(TEST_ROOT, "workspaces", "life", "projects"));
  });

  it("fall back to the default workspace for a project that does not exist yet", async () => {
    await twoWorkspaces();
    expect(projectPath("brand-new", "project.md")).toBe(join(TEST_ROOT, "workspaces", "work", "projects", "brand-new", "project.md"));
  });

  it("refuse a project that exists in two workspaces", async () => {
    await twoWorkspaces();
    await mkdir(join(TEST_ROOT, "workspaces", "life", "projects", "twin"), { recursive: true });
    await mkdir(join(TEST_ROOT, "workspaces", "work", "projects", "twin"), { recursive: true });
    expect(() => projectPath("twin", "project.md")).toThrow(ProjectConflictError);
  });

  it("leave codebases at the root", async () => {
    await twoWorkspaces();
    expect(codebasePath("garden", "src")).toBe(join(TEST_ROOT, "codebases", "garden", "src"));
  });

  it("find plans and specs inside the project's own workspace", async () => {
    await twoWorkspaces();
    const dir = join(TEST_ROOT, "workspaces", "life", "projects", "garden");
    await mkdir(join(dir, "plans"), { recursive: true });
    await writeFile(join(dir, "plans", "20260101-spring.md"), "# spring\n", "utf-8");
    expect(await resolvePlanRef("garden", "spring")).toBe("20260101-spring.md");
    expect(resolveSpecRef("garden", "specs/beds.md").path).toBe(join(dir, "specs", "beds.md"));
  });
});

describe("projectPath in legacy mode", () => {
  it("is config.projectsDir joined with the project, with or without an instance on the config", async () => {
    expect(projectPath("demo", "project.md")).toBe(join(TEST_ROOT, "domains", "it", "projects", "demo", "project.md"));
    INSTANCE = loadInstance(TEST_ROOT, "it");
    expect(INSTANCE.mode).toBe("legacy");
    expect(projectPath("demo", "project.md")).toBe(join(TEST_ROOT, "domains", "it", "projects", "demo", "project.md"));
  });
});

describe("knowledge roots", () => {
  it("derive the root three levels up for the legacy projects folder when none is passed", () => {
    const roots = rootsFromProjectsDir(join(TEST_ROOT, "domains", "it", "projects"));
    expect(roots.rootDir).toBe(TEST_ROOT);
    expect(roots.codebasesDir).toBe(join(TEST_ROOT, "codebases"));
  });

  it("take the root as given for a projects folder inside a workspace", () => {
    // A workspace path of any depth: the legacy three-levels-up guess only fits the default one.
    const projectsDir = join(TEST_ROOT, "spheres", "personal", "life", "projects");
    const roots = rootsFromProjectsDir(projectsDir, TEST_ROOT);
    expect(roots).toEqual({ rootDir: TEST_ROOT, projectsDir, codebasesDir: join(TEST_ROOT, "codebases") });
    // Without it the legacy derivation lands somewhere else, which is why the root is passed.
    expect(rootsFromProjectsDir(projectsDir).rootDir).not.toBe(TEST_ROOT);
  });
});

describe("the drift detector for a project in a non-default workspace", () => {
  it("loads the project's model from its workspace and checks its knowledge against the root's codebases", async () => {
    await twoWorkspaces();
    const dir = join(TEST_ROOT, "workspaces", "life", "projects", "garden");
    await mkdir(join(dir, "specs"), { recursive: true });
    await mkdir(join(dir, "plans"), { recursive: true });
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await writeFile(join(dir, "project.md"), "# garden\n", "utf-8");
    const model = await loadProjectModel("garden");
    expect(model.loadErrors).toEqual([]);
    const result = await runDetect("garden");
    expect(result.violations.filter((v) => v.rule.startsWith("knowledge-"))).toEqual([]);
  });
});
