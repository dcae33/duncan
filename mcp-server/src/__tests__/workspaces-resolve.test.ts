import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";
import {
  ProjectConflictError,
  UnknownWorkspaceError,
  defaultWorkspace,
  findConflicts,
  findProject,
  isProjectName,
  listProjects,
  mountedWorkspaces,
  projectsDirForNew,
  projectsDirOf,
  projectsDirs,
} from "../workspaces/resolve";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-resolve-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function twoWorkspaces(): Promise<LoadedInstance> {
  for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
    await mkdir(join(root, "workspaces", name, "projects"), { recursive: true });
    await writeFile(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
  }
  await writeFile(
    join(root, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
  return loadInstance(root, "it");
}

const project = (workspace: string, name: string) => mkdir(join(root, "workspaces", workspace, "projects", name), { recursive: true });

describe("in workspace mode", () => {
  it("lists the mounted workspaces with their folders, boundary and which one is the default", async () => {
    const instance = await twoWorkspaces();
    expect(mountedWorkspaces(instance).map((ws) => [ws.name, ws.boundary, ws.isDefault])).toEqual([
      ["work", "never-leaves", true],
      ["life", "may-sync", false],
    ]);
    expect(defaultWorkspace(instance).name).toBe("work");
    expect(projectsDirs(instance)).toEqual([join(root, "workspaces", "work", "projects"), join(root, "workspaces", "life", "projects")]);
  });

  it("finds a project in whichever workspace holds it", async () => {
    const instance = await twoWorkspaces();
    await project("work", "alpha");
    await project("life", "garden");
    expect(findProject(instance, "alpha")).toMatchObject({
      workspace: "work",
      boundary: "never-leaves",
      projectsDir: join(root, "workspaces", "work", "projects"),
      dir: join(root, "workspaces", "work", "projects", "alpha"),
    });
    expect(findProject(instance, "garden")).toMatchObject({ workspace: "life", boundary: "may-sync" });
    expect(findProject(instance, "missing")).toBeNull();
  });

  it("does not look for names that could leave the projects folder", async () => {
    const instance = await twoWorkspaces();
    await project("work", "alpha");
    for (const name of ["", ".", "..", ".hidden", "a/b", "..\\x"]) {
      expect(isProjectName(name)).toBe(false);
      expect(findProject(instance, name)).toBeNull();
    }
  });

  it("lists every project across workspaces with its workspace, files and hidden folders left out", async () => {
    const instance = await twoWorkspaces();
    await project("work", "beta");
    await project("work", "alpha");
    await project("life", "garden");
    await project("life", ".git");
    await writeFile(join(root, "workspaces", "life", "projects", "README.md"), "x", "utf-8");
    expect(listProjects(instance).map((ref) => `${ref.workspace}/${ref.project}`)).toEqual(["work/alpha", "work/beta", "life/garden"]);
  });

  it("follows a symlinked project folder", async () => {
    const instance = await twoWorkspaces();
    await mkdir(join(root, "elsewhere", "linked"), { recursive: true });
    await symlink(join(root, "elsewhere", "linked"), join(root, "workspaces", "life", "projects", "linked"), "dir");
    expect(findProject(instance, "linked")).toMatchObject({ workspace: "life" });
    expect(listProjects(instance).map((ref) => ref.project)).toEqual(["linked"]);
  });

  it("reports a name present in two workspaces as a conflict naming both, and never picks one", async () => {
    const instance = await twoWorkspaces();
    await project("work", "shared");
    await project("life", "shared");
    await project("life", "solo");
    expect(findConflicts(instance)).toEqual([{ project: "shared", workspaces: ["work", "life"] }]);
    expect(() => findProject(instance, "shared")).toThrow(ProjectConflictError);
    expect(() => findProject(instance, "shared")).toThrow(/"shared" exists in more than one workspace \(work, life\)/);
    expect(() => projectsDirOf(instance, "shared")).toThrow(ProjectConflictError);
    expect(findProject(instance, "solo")).toMatchObject({ workspace: "life" });
  });

  it("gives the default workspace's projects folder for a new project, or a named workspace's", async () => {
    const instance = await twoWorkspaces();
    expect(projectsDirForNew(instance)).toBe(join(root, "workspaces", "work", "projects"));
    expect(projectsDirForNew(instance, "life")).toBe(join(root, "workspaces", "life", "projects"));
    expect(() => projectsDirForNew(instance, "play")).toThrow(UnknownWorkspaceError);
    expect(() => projectsDirForNew(instance, "play")).toThrow(/Unknown workspace "play" \(mounted: work, life\)/);
  });

  it("builds a project's path base from its holder, and from the default for a project that does not exist yet", async () => {
    const instance = await twoWorkspaces();
    await project("life", "garden");
    expect(projectsDirOf(instance, "garden")).toBe(join(root, "workspaces", "life", "projects"));
    expect(projectsDirOf(instance, "brand-new")).toBe(join(root, "workspaces", "work", "projects"));
  });
});

describe("in legacy mode", () => {
  it("has the one main workspace, whose projects folder is today's", async () => {
    const instance = loadInstance(root, "it");
    const legacy = join(root, "domains", "it", "projects");
    await mkdir(join(legacy, "old-project"), { recursive: true });
    expect(mountedWorkspaces(instance)).toHaveLength(1);
    expect(mountedWorkspaces(instance)[0]).toMatchObject({ name: "main", isDefault: true, projectsDir: legacy });
    expect(projectsDirOf(instance, "old-project")).toBe(legacy);
    expect(projectsDirOf(instance, "not-there")).toBe(legacy);
    expect(projectsDirForNew(instance)).toBe(legacy);
    expect(findProject(instance, "old-project")).toMatchObject({ workspace: "main", dir: join(legacy, "old-project") });
    expect(findProject(instance, "not-there")).toBeNull();
    expect(listProjects(instance).map((ref) => `${ref.workspace}/${ref.project}`)).toEqual(["main/old-project"]);
    expect(findConflicts(instance)).toEqual([]);
  });

  it("lists nothing when the projects folder does not exist", () => {
    expect(listProjects(loadInstance(root, "it"))).toEqual([]);
  });

  it("accepts only the workspace main by name", () => {
    const instance = loadInstance(root, "it");
    expect(projectsDirForNew(instance, "main")).toBe(join(root, "domains", "it", "projects"));
    expect(() => projectsDirForNew(instance, "work")).toThrow(UnknownWorkspaceError);
  });
});
