import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInstance } from "../workspaces/instance";
import { WorkspaceInitError, initWorkspace } from "../workspaces/init";
import { parseMemoryPointers } from "../recall";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-init-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("initWorkspace", () => {
  it("creates the skeleton, workspace.yaml and a new instance.yaml with this workspace as default", async () => {
    const result = await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves", description: "The day job" });
    expect(result).toMatchObject({ name: "work", path: "workspaces/work", default: "work", instanceCreated: true, warnings: [] });
    const dir = join(root, "workspaces", "work");
    expect(result.dir).toBe(dir);

    for (const file of ["workspace.yaml", "profile.md", "tasks.md", "areas/README.md", "memory/MEMORY.md", "growth/goals.md", "inbox/README.md"]) {
      expect(await exists(join(dir, file))).toBe(true);
    }
    for (const folder of ["projects", "areas", "memory", "decisions", "growth", "inbox", "journal", "reports"]) {
      expect((await stat(join(dir, folder))).isDirectory()).toBe(true);
    }
    // Empty folders carry a .gitkeep so a repository keeps them.
    for (const folder of ["projects", "decisions", "journal", "reports"]) {
      expect(await readdir(join(dir, folder))).toEqual([".gitkeep"]);
    }

    // The files say what they hold.
    expect(await readFile(join(dir, "areas", "README.md"), "utf-8")).toMatch(/areas\/\{name\}\.md/);
    expect(await readFile(join(dir, "profile.md"), "utf-8")).toMatch(/^# Profile\n\n## Identity\n/);
    expect(parseMemoryPointers(await readFile(join(dir, "memory", "MEMORY.md"), "utf-8"))).toEqual([]);

    // And the engine can load what was written.
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("instance");
    expect(instance.default).toBe("work");
    expect(instance.workspaces[0]).toMatchObject({ name: "work", sphere: "work", boundary: "never-leaves", description: "The day job", path: "workspaces/work" });
  });

  it("adds a second workspace to the existing instance.yaml and keeps the default", async () => {
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    const second = await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync", path: "spheres/life" });
    expect(second).toMatchObject({ path: "spheres/life", default: "work", instanceCreated: false });
    const instance = loadInstance(root, "it");
    expect(instance.workspaces.map((ws) => [ws.name, ws.boundary, ws.path])).toEqual([
      ["work", "never-leaves", "workspaces/work"],
      ["life", "may-sync", "spheres/life"],
    ]);
    expect(instance.default).toBe("work");
  });

  it("prints the git init command for the operator and runs nothing", async () => {
    const result = await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
    expect(result.gitInit).toBe("git -C workspaces/life init");
    expect(await exists(join(root, "workspaces", "life", ".git"))).toBe(false);
    const spaced = await initWorkspace(root, { name: "play", sphere: "play", boundary: "may-sync", path: "my spheres/play" });
    expect(spaced.gitInit).toBe('git -C "my spheres/play" init');
  });

  it("refuses a name that is already listed, and changes nothing", async () => {
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    const before = await readFile(join(root, "instance.yaml"), "utf-8");
    await expect(initWorkspace(root, { name: "work", sphere: "other", boundary: "may-sync", path: "elsewhere/work" })).rejects.toThrow(
      'Workspace "work" is already listed in instance.yaml',
    );
    expect(await readFile(join(root, "instance.yaml"), "utf-8")).toBe(before);
    expect(await exists(join(root, "elsewhere"))).toBe(false);
  });

  it("refuses a folder that already holds files, and one that is another workspace's", async () => {
    await mkdir(join(root, "workspaces", "life"), { recursive: true });
    await writeFile(join(root, "workspaces", "life", "notes.txt"), "keep me", "utf-8");
    await expect(initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" })).rejects.toThrow(/path: "workspaces\/life" is not empty/);
    expect(await exists(join(root, "instance.yaml"))).toBe(false);
    expect(await readFile(join(root, "workspaces", "life", "notes.txt"), "utf-8")).toBe("keep me");

    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    await expect(initWorkspace(root, { name: "other", sphere: "x", boundary: "may-sync", path: "workspaces/work/" })).rejects.toThrow(
      /already the folder of workspace "work"/,
    );
  });

  it("accepts an existing empty folder", async () => {
    await mkdir(join(root, "workspaces", "life"), { recursive: true });
    await expect(initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" })).resolves.toMatchObject({ name: "life" });
  });

  it("refuses a path that is absolute or leaves the root, and one that is a file", async () => {
    await expect(initWorkspace(root, { name: "a", sphere: "x", boundary: "may-sync", path: "/etc/a" })).rejects.toThrow(/path: "\/etc\/a" must be a folder relative to the root/);
    await expect(initWorkspace(root, { name: "a", sphere: "x", boundary: "may-sync", path: "../a" })).rejects.toThrow(/path: "\.\.\/a" must be a folder inside the root/);
    await writeFile(join(root, "afile"), "x", "utf-8");
    await expect(initWorkspace(root, { name: "a", sphere: "x", boundary: "may-sync", path: "afile" })).rejects.toThrow(/exists and is not a folder/);
  });

  it("refuses values workspace.yaml would refuse, naming the field", async () => {
    await expect(initWorkspace(root, { name: "Bad Name", sphere: "x", boundary: "may-sync" })).rejects.toThrow(/name: must be kebab-case/);
    await expect(initWorkspace(root, { name: "a", sphere: "x", boundary: "sometimes" as never })).rejects.toThrow(/boundary: must be one of: never-leaves, may-sync/);
    await expect(initWorkspace(root, { name: "a", sphere: "x", boundary: "may-sync", description: "one\ntwo" })).rejects.toThrow(/description: must be a single line/);
    await expect(initWorkspace(root, { name: "a", sphere: "", boundary: "may-sync" })).rejects.toThrow(/sphere/);
    expect(await exists(join(root, "instance.yaml"))).toBe(false);
  });

  it("refuses to add to an instance.yaml that is invalid", async () => {
    await writeFile(join(root, "instance.yaml"), "version: 1\ncolour: blue\n", "utf-8");
    const failure = initWorkspace(root, { name: "a", sphere: "x", boundary: "may-sync" });
    await expect(failure).rejects.toBeInstanceOf(WorkspaceInitError);
    await expect(failure).rejects.toThrow(/unknown field "colour"/);
  });

  it("warns when a new instance.yaml leaves legacy projects in no workspace", async () => {
    await mkdir(join(root, "domains", "it", "projects", "old-one"), { recursive: true });
    await mkdir(join(root, "domains", "it", "projects", "old-two"), { recursive: true });
    const result = await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/2 project\(s\) under domains\/it\/projects are in no workspace.*old-one, old-two/);
    // Adding the next workspace does not repeat it.
    expect((await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" })).warnings).toEqual([]);
  });
});
