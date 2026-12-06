import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";
import {
  allPersonalLocations,
  memoryScopeOf,
  personalLocations,
  personalLocationsOf,
  projectSlugs,
  rootRelative,
  writeTarget,
} from "../workspaces/personal";
import { UnknownWorkspaceError } from "../workspaces/resolve";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-personal-paths-"));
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

describe("personal file locations", () => {
  it("puts each workspace's personal files in its own folder", async () => {
    const instance = await twoWorkspaces();
    const life = personalLocationsOf(instance, "life");
    const dir = join(root, "workspaces", "life");
    expect(life).toEqual({
      workspace: "life",
      boundary: "may-sync",
      dir,
      memoryDir: join(dir, "memory"),
      memoryIndex: join(dir, "memory", "MEMORY.md"),
      profile: join(dir, "profile.md"),
      decisionsDir: join(dir, "decisions"),
      goals: join(dir, "growth", "goals.md"),
      tasks: join(dir, "tasks.md"),
      inboxDir: join(dir, "inbox"),
      journalDir: join(dir, "journal"),
      reportsDir: join(dir, "reports"),
    });
  });

  it("lists every mounted workspace in instance order for reading", async () => {
    const instance = await twoWorkspaces();
    expect(allPersonalLocations(instance).map((entry) => [entry.workspace, entry.boundary])).toEqual([
      ["work", "never-leaves"],
      ["life", "may-sync"],
    ]);
  });

  it("refuses a workspace the instance does not list", async () => {
    const instance = await twoWorkspaces();
    expect(() => personalLocationsOf(instance, "nowhere")).toThrow(UnknownWorkspaceError);
  });

  it("keeps every name under assistant/ in legacy mode", () => {
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("legacy");
    const [only] = allPersonalLocations(instance);
    const base = join(root, "assistant");
    expect(only).toMatchObject({ workspace: "main", boundary: "never-leaves", dir: base });
    expect(only.memoryDir).toBe(join(base, "memory"));
    expect(only.memoryIndex).toBe(join(base, "memory", "MEMORY.md"));
    expect(only.profile).toBe(join(base, "profile.md"));
    expect(only.decisionsDir).toBe(join(base, "decisions"));
    expect(only.goals).toBe(join(base, "growth", "goals.md"));
    expect(only.tasks).toBe(join(base, "tasks.md"));
    expect(only.inboxDir).toBe(join(base, "inbox"));
    expect(only.journalDir).toBe(join(base, "journal"));
    expect(only.reportsDir).toBe(join(base, "reports"));
  });

  it("points at no operational path", async () => {
    const instance = await twoWorkspaces();
    for (const entry of [...allPersonalLocations(instance), personalLocations(loadInstance(root, "it").workspaces[0])]) {
      for (const path of Object.values(entry).filter((value) => value.startsWith(root))) {
        expect(path).not.toMatch(/(activity|metrics|annotations|graph|night-shift|self-improving|evals|dashboard)/);
      }
    }
  });

  it("writes root-relative paths with forward slashes", async () => {
    const instance = await twoWorkspaces();
    expect(rootRelative(instance, personalLocationsOf(instance, "life").memoryIndex)).toBe("workspaces/life/memory/MEMORY.md");
  });
});

describe("the write target", () => {
  it("is the workspace of the project the fact is scoped to when that project resolves", async () => {
    const instance = await twoWorkspaces();
    await project("work", "acme-portal");
    await project("life", "garden");
    expect(writeTarget(instance, { project: "garden" })).toMatchObject({ reason: "project", project: "garden", locations: { workspace: "life" } });
    expect(writeTarget(instance, { project: "acme-portal" })).toMatchObject({ reason: "project", locations: { workspace: "work" } });
  });

  it("is the default workspace for a fact scoped to nothing", async () => {
    const instance = await twoWorkspaces();
    expect(writeTarget(instance)).toMatchObject({ reason: "default-unscoped", locations: { workspace: "work", boundary: "never-leaves" } });
    expect(writeTarget(instance, {})).toMatchObject({ reason: "default-unscoped" });
    expect(writeTarget(instance, { project: "" })).toMatchObject({ reason: "default-unscoped" });
  });

  it("falls back to the default workspace for a project no workspace holds", async () => {
    const instance = await twoWorkspaces();
    expect(writeTarget(instance, { project: "ghost" })).toMatchObject({ reason: "default-unresolved", project: "ghost", locations: { workspace: "work" } });
  });

  it("falls back to the default workspace when two workspaces hold the project name", async () => {
    const instance = await twoWorkspaces();
    await project("work", "shared");
    await project("life", "shared");
    expect(writeTarget(instance, { project: "shared" })).toMatchObject({ reason: "default-conflict", locations: { workspace: "work" } });
  });

  it("never fails open to a workspace that may sync, whatever the project name looks like", async () => {
    const instance = await twoWorkspaces();
    for (const name of ["../life", "life", "workspaces/life", ".hidden"]) {
      expect(writeTarget(instance, { project: name }).locations.workspace).toBe("work");
    }
  });

  it("honours a workspace the caller names, ahead of the project", async () => {
    const instance = await twoWorkspaces();
    await project("work", "acme-portal");
    expect(writeTarget(instance, { workspace: "life", project: "acme-portal" })).toMatchObject({ reason: "workspace", locations: { workspace: "life" } });
    expect(() => writeTarget(instance, { workspace: "nowhere" })).toThrow(UnknownWorkspaceError);
  });

  it("is main in legacy mode", () => {
    const instance = loadInstance(root, "it");
    expect(writeTarget(instance).locations.memoryDir).toBe(join(root, "assistant", "memory"));
    expect(writeTarget(instance, { project: "anything" }).locations.profile).toBe(join(root, "assistant", "profile.md"));
  });
});

describe("memory file scope", () => {
  it("lists each project name once and scopes a memory file name the way recall does", async () => {
    const instance = await twoWorkspaces();
    await project("work", "acme-portal");
    await project("life", "garden");
    expect(projectSlugs(instance)).toEqual(["acme-portal", "garden"]);
    expect(memoryScopeOf(instance, "feedback_garden_watering.md")).toBe("garden");
    expect(memoryScopeOf(instance, "feedback_acme_portal_copy.md")).toBe("acme-portal");
    expect(memoryScopeOf(instance, "feedback_short_answers.md")).toBeUndefined();
  });
});
