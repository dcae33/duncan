import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InstanceError,
  LEGACY_WORKSPACE_NAME,
  loadInstance,
  parseInstanceFile,
  parseWorkspaceFile,
  serializeInstanceFile,
} from "../workspaces/instance";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-instance-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const INSTANCE = [
  "version: 1",
  "default: work",
  "workspaces:",
  "  - name: work",
  "    path: workspaces/work",
  "  - name: life",
  "    path: workspaces/life",
  "",
].join("\n");

async function workspace(path: string, yaml: string | null): Promise<void> {
  await mkdir(join(root, path), { recursive: true });
  if (yaml !== null) await writeFile(join(root, path, "workspace.yaml"), yaml, "utf-8");
}

async function twoWorkspaces(): Promise<void> {
  await workspace("workspaces/work", "name: work\nsphere: work\nboundary: never-leaves\ndescription: Everything for the day job\n");
  await workspace("workspaces/life", "name: life\nsphere: life\nboundary: may-sync\n");
  await writeFile(join(root, "instance.yaml"), INSTANCE, "utf-8");
}

function issuesOf(action: () => unknown): string[] {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(InstanceError);
    return (error as InstanceError).issues;
  }
  throw new Error("expected an InstanceError");
}

describe("loadInstance", () => {
  it("loads a valid two-workspace instance in order, with the default and each workspace's folders", async () => {
    await twoWorkspaces();
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("instance");
    expect(instance.default).toBe("work");
    expect(instance.workspaces.map((ws) => ws.name)).toEqual(["work", "life"]);
    const [work, life] = instance.workspaces;
    expect(work).toMatchObject({ sphere: "work", boundary: "never-leaves", description: "Everything for the day job", path: "workspaces/work" });
    expect(work.dir).toBe(join(root, "workspaces", "work"));
    expect(work.projectsDir).toBe(join(root, "workspaces", "work", "projects"));
    expect(work.personalDir).toBe(work.dir);
    expect(life).toMatchObject({ sphere: "life", boundary: "may-sync" });
    expect(life.description).toBeUndefined();
  });

  it("keeps the engine block when the file has one", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), `${INSTANCE}engine:\n  version: 1.2.0\n  migrations: [m-one, m-two]\n`, "utf-8");
    expect(loadInstance(root, "it").engine).toEqual({ version: "1.2.0", migrations: ["m-one", "m-two"] });
  });

  it("is legacy mode when there is no instance.yaml: one workspace named main at today's paths", () => {
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("legacy");
    expect(instance.default).toBe(LEGACY_WORKSPACE_NAME);
    expect(instance.workspaces).toHaveLength(1);
    expect(instance.workspaces[0]).toMatchObject({
      name: "main",
      boundary: "never-leaves",
      dir: root,
      projectsDir: join(root, "domains", "it", "projects"),
      personalDir: join(root, "assistant"),
    });
    expect(loadInstance(root, "hr").workspaces[0].projectsDir).toBe(join(root, "domains", "hr", "projects"));
  });

  it("refuses an unknown field in instance.yaml by name", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), `${INSTANCE}colour: blue\n`, "utf-8");
    const issues = issuesOf(() => loadInstance(root, "it"));
    expect(issues).toEqual(['instance.yaml: unknown field "colour"']);
  });

  it("refuses an unknown field inside a workspace entry, naming where it is", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), INSTANCE.replace("    path: workspaces/life", "    path: workspaces/life\n    mount: ro"), "utf-8");
    expect(issuesOf(() => loadInstance(root, "it"))).toEqual(['instance.yaml: workspaces.1: unknown field "mount"']);
  });

  it("refuses a workspace entry with no path, naming the field", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), INSTANCE.replace("    path: workspaces/life\n", ""), "utf-8");
    expect(issuesOf(() => loadInstance(root, "it"))).toEqual(["instance.yaml: workspaces.1.path: is required"]);
  });

  it("refuses a duplicate workspace name", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), INSTANCE.replace("name: life", "name: work"), "utf-8");
    const issues = issuesOf(() => loadInstance(root, "it"));
    expect(issues).toContain('instance.yaml: workspaces.1.name: workspace "work" is listed twice');
  });

  it("refuses a default that names no listed workspace", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "instance.yaml"), INSTANCE.replace("default: work", "default: play"), "utf-8");
    const issues = issuesOf(() => loadInstance(root, "it"));
    expect(issues).toEqual(['instance.yaml: default: "play" names no listed workspace (listed: work, life)']);
  });

  it("refuses a missing default, a wrong version, an empty list and a name that is not kebab-case", () => {
    expect(issuesOf(() => parseInstanceFile("version: 1\nworkspaces:\n  - name: a\n    path: a\n"))).toEqual(["instance.yaml: default: is required"]);
    expect(issuesOf(() => parseInstanceFile("version: 2\ndefault: a\nworkspaces:\n  - name: a\n    path: a\n"))[0]).toMatch(/^instance\.yaml: version: /);
    expect(issuesOf(() => parseInstanceFile("version: 1\ndefault: a\nworkspaces: []\n"))[0]).toMatch(/^instance\.yaml: workspaces: must list at least one/);
    expect(issuesOf(() => parseInstanceFile("version: 1\ndefault: Work\nworkspaces:\n  - name: Work\n    path: w\n"))[0]).toMatch(/^instance\.yaml: default: must be kebab-case/);
  });

  it("refuses a path that is absolute, leaves the root or repeats another workspace's", () => {
    const base = (path: string, second = "b") => `version: 1\ndefault: a\nworkspaces:\n  - name: a\n    path: ${path}\n  - name: b\n    path: ${second}\n`;
    expect(issuesOf(() => parseInstanceFile(base("/etc/a")))[0]).toMatch(/workspaces\.0\.path: "\/etc\/a" must be relative/);
    expect(issuesOf(() => parseInstanceFile(base("../a")))[0]).toMatch(/workspaces\.0\.path: "\.\.\/a" must be a folder inside the root/);
    expect(issuesOf(() => parseInstanceFile(base("x", "x")))[0]).toMatch(/workspaces\.1\.path: "x" is already used/);
  });

  it("names the workspace and the path when its folder is missing", async () => {
    await twoWorkspaces();
    await rm(join(root, "workspaces", "life"), { recursive: true, force: true });
    expect(issuesOf(() => loadInstance(root, "it"))).toEqual([
      'instance.yaml: workspaces.1.path: "workspaces/life" (workspace "life") is not a folder under the root',
    ]);
  });

  it("names the workspace when its folder has no workspace.yaml", async () => {
    await twoWorkspaces();
    await rm(join(root, "workspaces", "life", "workspace.yaml"));
    expect(issuesOf(() => loadInstance(root, "it"))).toEqual([
      'instance.yaml: workspaces.1.path: "workspaces/life" (workspace "life") has no workspace.yaml',
    ]);
  });

  it("refuses a workspace.yaml whose name differs from the instance entry", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "workspaces", "life", "workspace.yaml"), "name: leisure\nsphere: life\nboundary: may-sync\n", "utf-8");
    expect(issuesOf(() => loadInstance(root, "it"))).toEqual([
      'workspaces/life/workspace.yaml: name: "leisure" must equal the instance.yaml entry "life"',
    ]);
  });

  it("refuses a bad boundary and an unknown field in workspace.yaml, with the file named", async () => {
    await twoWorkspaces();
    await writeFile(join(root, "workspaces", "life", "workspace.yaml"), "name: life\nsphere: life\nboundary: sometimes\nowner: me\n", "utf-8");
    const issues = issuesOf(() => loadInstance(root, "it"));
    expect(issues).toHaveLength(2);
    expect(issues.join("\n")).toMatch(/workspaces\/life\/workspace\.yaml: boundary: must be one of: never-leaves, may-sync/);
    expect(issues.join("\n")).toMatch(/workspaces\/life\/workspace\.yaml: unknown field "owner"/);
  });

  it("refuses YAML that does not parse, naming the file", async () => {
    await writeFile(join(root, "instance.yaml"), "version: [1\n", "utf-8");
    expect(issuesOf(() => loadInstance(root, "it"))[0]).toMatch(/^instance\.yaml: not valid YAML/);
  });

  it("reports every workspace at fault in one error", async () => {
    await twoWorkspaces();
    await rm(join(root, "workspaces", "work", "workspace.yaml"));
    await rm(join(root, "workspaces", "life"), { recursive: true, force: true });
    expect(issuesOf(() => loadInstance(root, "it"))).toHaveLength(2);
  });
});

describe("the file formats", () => {
  it("round-trips an instance file through its serialized text", () => {
    const file = parseInstanceFile(INSTANCE);
    expect(parseInstanceFile(serializeInstanceFile(file))).toEqual(file);
  });

  it("refuses a multi-line description", () => {
    expect(issuesOf(() => parseWorkspaceFile('name: a\nsphere: x\nboundary: may-sync\ndescription: "one\\ntwo"\n'))[0]).toMatch(/description: must be a single line/);
  });
});
