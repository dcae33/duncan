import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { loadInstance } from "../workspaces/instance";
import { moveProject } from "../workspaces/move-project";
import { WorkspaceRefusal, mountWorkspace, unmountWorkspace } from "../workspaces/mount";
import { listProjects } from "../workspaces/resolve";
import { reconcileWrappers } from "../self-improving/skill-wrappers";
import { resolveNamedItems } from "../workspaces/layers";
import { fingerprint, makeInstallFixture } from "./helpers/install-fixture";

/**
 * Taking a workspace out of an instance and bringing it back, and moving a project between workspaces:
 * a temporary instance of two workspaces, the second holding a skill and two projects.
 */

let root: string;
let engineDir: string;
const options = () => ({ domain: "it", engineDir });

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

const workspaceYaml = (name: string, boundary = "never-leaves") => `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`;

async function makeWorkspace(name: string, boundary?: string): Promise<void> {
  await put(`workspaces/${name}/workspace.yaml`, workspaceYaml(name, boundary));
  await put(`workspaces/${name}/memory/MEMORY.md`, "# Memory index\n");
  await put(`workspaces/${name}/projects/.gitkeep`, "");
}

async function project(workspace: string, name: string): Promise<void> {
  await put(`workspaces/${workspace}/projects/${name}/project.md`, `# ${name}\n`);
  await put(`workspaces/${workspace}/projects/${name}/state/meta.yaml`, "version: 1\nactiveMilestones: []\n");
}

const instanceText = () => readFile(join(root, "instance.yaml"), "utf-8");
const instance = () => loadInstance(root, "it");
const projectList = () => listProjects(instance()).map((ref) => `${ref.workspace}/${ref.project}`);

async function syncWrappers(): Promise<{ written: string[]; removed: string[] }> {
  return reconcileWrappers(root, engineDir, resolveNamedItems(instance(), engineDir, "skills"));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-move-mount-"));
  engineDir = join(root, "engine", "1.0.1");
  await put("engine/1.0.1/domains/it/playbooks/catchup/SKILL.md", "---\nname: catchup\ndescription: Get caught up\n---\n# catchup\n");
  await makeWorkspace("main");
  await makeWorkspace("home", "may-sync");
  await project("main", "billing");
  await project("home", "orders-api");
  await project("home", "kitchen");
  await put("workspaces/home/skills/garden/SKILL.md", "---\nname: garden\ndescription: Plan the garden\n---\n# garden\n");
  await put("instance.yaml", "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n  - name: home\n    path: workspaces/home\nengine:\n  version: 1.0.1\n  migrations:\n    - 001-legacy-to-main\n");
  await syncWrappers();
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(WorkspaceRefusal);
    return (error as WorkspaceRefusal).refusal;
  }
  throw new Error("expected a refusal");
}

describe("workspace-unmount", () => {
  it("takes the entry out, leaves the folder byte for byte, and removes the three wrappers of its skill", async () => {
    const folderBefore = fingerprint(join(root, "workspaces", "home"));
    const result = await unmountWorkspace(root, { name: "home" }, options());
    expect(result).toMatchObject({ name: "home", path: "workspaces/home", default: "main", projects: 2 });
    expect(result.removedWrappers).toEqual([".claude/skills/garden/SKILL.md", ".cursor/commands/garden.md", ".gemini/commands/garden.toml"].sort());
    expect(fingerprint(join(root, "workspaces", "home"))).toEqual(folderBefore);
    expect(instance().workspaces.map((workspace) => workspace.name)).toEqual(["main"]);
    expect(projectList()).toEqual(["main/billing"]);
    expect(await instanceText()).toBe("version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.0.1\n  migrations:\n    - 001-legacy-to-main\n");
  });

  it("lists a mention of a file under the folder with its line, and counts one in a plan without listing it", async () => {
    await put("workspaces/main/memory/note.md", "# Note\n\nSee workspaces/home/memory/MEMORY.md for the index.\n");
    await put("workspaces/main/projects/billing/plans/20261201-plan.md", "Read workspaces/home/projects/kitchen/project.md first.\n");
    await put("CLAUDE.md", "Skills sit in workspaces/home/skills/garden/SKILL.md.\n");
    const result = await unmountWorkspace(root, { name: "home" }, options());
    expect(result.stale).toEqual([
      { file: "CLAUDE.md", mentions: [{ line: 1, mention: "workspaces/home/skills/garden/SKILL.md" }] },
      { file: "workspaces/main/memory/note.md", mentions: [{ line: 3, mention: "workspaces/home/memory/MEMORY.md" }] },
    ]);
    expect(result.records).toEqual([{ folder: "workspaces/main/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(await readFile(join(root, "workspaces/main/memory/note.md"), "utf-8")).toContain("workspaces/home/memory/MEMORY.md");
  });

  it("refuses the default without a new default, and unmounts it when another mounted workspace is named", async () => {
    const before = await instanceText();
    expect(await refusal(unmountWorkspace(root, { name: "main" }, options()))).toBe("default workspace without a new default");
    expect(await instanceText()).toBe(before);
    const result = await unmountWorkspace(root, { name: "main", default: "home" }, options());
    expect(result).toMatchObject({ name: "main", default: "home" });
    expect(instance()).toMatchObject({ default: "home" });
  });

  it("refuses by name and leaves instance.yaml byte for byte", async () => {
    const before = await instanceText();
    expect(await refusal(unmountWorkspace(root, { name: "elsewhere" }, options()))).toBe("unknown workspace");
    expect(await refusal(unmountWorkspace(root, { name: "home", default: "elsewhere" }, options()))).toBe("new default not mounted");
    expect(await refusal(unmountWorkspace(root, { name: "main", default: "main" }, options()))).toBe("new default not mounted");
    expect(await instanceText()).toBe(before);
    await unmountWorkspace(root, { name: "home" }, options());
    const single = await instanceText();
    expect(await refusal(unmountWorkspace(root, { name: "main" }, options()))).toBe("last mounted workspace");
    expect(await instanceText()).toBe(single);
  });
});

describe("workspace-mount", () => {
  it("brings an unmounted workspace back with the listing and the wrappers it had", async () => {
    const listing = projectList();
    const wrappers = (await syncWrappers()).written;
    await unmountWorkspace(root, { name: "home" }, options());
    expect(projectList()).not.toEqual(listing);
    const result = await mountWorkspace(root, { path: "workspaces/home" }, options());
    expect(result).toMatchObject({ name: "home", path: "workspaces/home", boundary: "may-sync", default: "main", projects: 2 });
    expect(result.writtenWrappers).toEqual([".claude/skills/garden/SKILL.md", ".cursor/commands/garden.md", ".gemini/commands/garden.toml"].sort());
    expect(projectList()).toEqual(listing);
    expect((await syncWrappers()).written).toEqual(wrappers);
    expect(await instanceText()).toContain("  - name: home\n    path: workspaces/home\nengine:");
  });

  it("mounts as the default when asked, at the end of the order", async () => {
    await unmountWorkspace(root, { name: "home" }, options());
    const result = await mountWorkspace(root, { path: join(root, "workspaces", "home"), default: true }, options());
    expect(result.default).toBe("home");
    expect(instance().workspaces.map((workspace) => workspace.name)).toEqual(["main", "home"]);
  });

  it("refuses by name and leaves instance.yaml byte for byte", async () => {
    await makeWorkspace("third");
    await put("workspaces/broken/workspace.yaml", "name: broken\nsphere: x\nboundary: sometimes\n");
    await put("workspaces/nameless/memory/MEMORY.md", "# Memory index\n");
    await put("workspaces/twin/workspace.yaml", workspaceYaml("main"));
    await makeWorkspace("fourth");
    await project("fourth", "billing");
    const before = await instanceText();
    const cases: [string, string][] = [
      ["workspaces/missing", "folder missing"],
      ["workspaces/nameless", "workspace.yaml missing"],
      ["workspaces/broken", "workspace.yaml invalid"],
      ["workspaces/home", "path already mounted"],
      ["workspaces/twin", "name already mounted"],
      ["workspaces/fourth", "project name already held"],
      ["../outside", "folder outside the root"],
    ];
    for (const [path, expected] of cases) expect({ path, refusal: await refusal(mountWorkspace(root, { path }, options())) }).toEqual({ path, refusal: expected });
    await expect(mountWorkspace(root, { path: "workspaces/fourth" }, options())).rejects.toThrow(/project "billing" is held by mounted workspace "main"/);
    expect(await instanceText()).toBe(before);
  });
});

const wholeRoot = () => fingerprint(root);

describe("project-move", () => {
  it("is a dry run by default: it reports what would move and stale, and writes nothing", async () => {
    await put("workspaces/main/memory/note.md", "# Note\n\nThe plan is in workspaces/home/projects/kitchen/plans/p.md.\n");
    const before = wholeRoot();
    const result = await moveProject(root, { project: "kitchen", to: "main" }, { domain: "it" });
    expect(result).toMatchObject({ project: "kitchen", from: "home", to: "main", applied: false, files: 2 });
    expect(result.git).toEqual(["git -C workspaces/home add -A projects/kitchen", "git -C workspaces/main add -A projects/kitchen"]);
    expect(result.stale).toEqual([
      { file: "workspaces/main/memory/note.md", mentions: [{ line: 3, mention: "workspaces/home/projects/kitchen/plans/p.md", now: "workspaces/main/projects/kitchen/plans/p.md" }] },
    ]);
    expect(wholeRoot()).toEqual(before);
  });

  it("with apply moves the folder as it was and writes nothing else", async () => {
    await put("workspaces/home/projects/kitchen/plans/p.md", "A plan.\n");
    const folder = fingerprint(join(root, "workspaces", "home", "projects", "kitchen"));
    const others = fingerprint(join(root, "workspaces", "home", "projects", "orders-api"));
    const result = await moveProject(root, { project: "kitchen", to: "main", apply: true }, { domain: "it" });
    expect(result).toMatchObject({ from: "home", to: "main", applied: true, files: 3 });
    expect(fingerprint(join(root, "workspaces", "main", "projects", "kitchen"))).toEqual(folder);
    expect(fingerprint(join(root, "workspaces", "home", "projects", "orders-api"))).toEqual(others);
    expect(projectList()).toEqual(["main/billing", "main/kitchen", "home/orders-api"]);
  });

  it("lists a mention of the old path in a memory file with its line, counts one in a plan, and rewrites neither", async () => {
    await put("workspaces/home/memory/tools.md", "# Tools\n\n- the notes live in workspaces/home/projects/kitchen/notes.md\n");
    await put("workspaces/home/projects/kitchen/plans/20261201-plan.md", "See workspaces/home/projects/kitchen/specs/s.md.\n");
    await put("AGENTS.md", "Kitchen: workspaces/home/projects/kitchen/project.md\n");
    const result = await moveProject(root, { project: "kitchen", to: "main", apply: true }, { domain: "it" });
    expect(result.stale).toEqual([
      { file: "AGENTS.md", mentions: [{ line: 1, mention: "workspaces/home/projects/kitchen/project.md", now: "workspaces/main/projects/kitchen/project.md" }] },
      { file: "workspaces/home/memory/tools.md", mentions: [{ line: 3, mention: "workspaces/home/projects/kitchen/notes.md", now: "workspaces/main/projects/kitchen/notes.md" }] },
    ]);
    expect(result.records).toEqual([{ folder: "workspaces/main/projects/kitchen/plans", files: 1, mentions: 1 }]);
    expect(result.warnings).toEqual(["2 live file(s) still name workspaces/home/projects/kitchen; nothing was rewritten"]);
    expect(await readFile(join(root, "workspaces/home/memory/tools.md"), "utf-8")).toContain("workspaces/home/projects/kitchen/notes.md");
    expect(await readFile(join(root, "workspaces/main/projects/kitchen/plans/20261201-plan.md"), "utf-8")).toContain("workspaces/home/projects/kitchen/specs/s.md");
  });

  it("refuses by name before anything is written", async () => {
    await makeWorkspace("third");
    for (const name of ["billing", "garden", "pond", "kitchen"]) await project("third", name);
    await put("instance.yaml", (await instanceText()).replace("engine:", "  - name: third\n    path: workspaces/third\nengine:"));
    await project("main", "garden");
    await put("workspaces/main/projects/pond", "a file where the target would take the folder");
    const before = wholeRoot();
    const cases: [ProjectMoveCase, string][] = [
      [{ project: "nowhere", to: "main" }, "not found"],
      [{ project: "billing", to: "home" }, "held by two workspaces"],
      [{ project: "kitchen", to: "main", apply: true }, "held by two workspaces"],
      [{ project: "orders-api", to: "elsewhere" }, "target not mounted"],
      [{ project: "orders-api", to: "home" }, "same workspace"],
      [{ project: "garden", to: "main", apply: true }, "name taken in target"],
      [{ project: "pond", to: "main" }, "name taken in target"],
      [{ project: "pond", to: "home", apply: true }, "never-leaves into may-sync"],
    ];
    for (const [input, expected] of cases) expect({ input, refusal: await refusal(moveProject(root, input, { domain: "it" })) }).toEqual({ input, refusal: expected });
    expect(wholeRoot()).toEqual(before);
  });

  it("refuses a never-leaves project into a may-sync workspace whatever the input, and allows the other direction and the same boundary", async () => {
    const before = wholeRoot();
    expect(await refusal(moveProject(root, { project: "billing", to: "home", apply: true }, { domain: "it" }))).toBe("never-leaves into may-sync");
    expect(wholeRoot()).toEqual(before);
    expect(await moveProject(root, { project: "orders-api", to: "main", apply: true }, { domain: "it" })).toMatchObject({ from: "home", to: "main", applied: true });
    await makeWorkspace("third");
    await put("instance.yaml", (await instanceText()).replace("engine:", "  - name: third\n    path: workspaces/third\nengine:"));
    expect(await moveProject(root, { project: "billing", to: "third", apply: true }, { domain: "it" })).toMatchObject({ from: "main", to: "third", applied: true });
    expect(projectList()).toEqual(["main/orders-api", "home/kitchen", "third/billing"]);
  });
});

type ProjectMoveCase = { project: string; to: string; apply?: boolean };

describe("the commands through the entry", () => {
  it("answer and refuse by name with exit codes 0 and 1", async () => {
    const fixture = await makeInstallFixture("workspaces-move-mount-cli-", [{ name: "main" }, { name: "home", boundary: "may-sync" }]);
    try {
      const unmounted = fixture.run("workspace-unmount", { name: "home" });
      expect(unmounted).toMatchObject({ name: "home", path: "workspaces/home", default: "main", projects: 0 });
      const refused = fixture.runRaw("workspace-unmount", { name: "home" });
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stderr)).toMatchObject({ details: { refusal: "unknown workspace" } });
      expect(fixture.run("workspace-mount", { path: "workspaces/home" })).toMatchObject({ name: "home", boundary: "may-sync" });
      const mountedTwice = fixture.runRaw("workspace-mount", { path: "workspaces/home" });
      expect(JSON.parse(mountedTwice.stderr).error).toMatch(/^path already mounted:/);
      expect(fixture.runRaw("workspace-mount", { path: "workspaces/home", extra: 1 }).stderr).toContain("unknown field extra");
    } finally {
      await fixture.cleanup();
    }
  }, 180_000);
});

describe("project-move through the entry", () => {
  it("moves a project after which where, milestones and validate answer for it as before", async () => {
    const fixture = await makeInstallFixture("project-move-cli-", [{ name: "main" }, { name: "home" }]);
    try {
      fixture.run("init", { name: "garden", vision: "Grow things.", stack: "soil" });
      const answers = () => ({ milestones: fixture.run("milestones", { project: "garden" }), validate: fixture.run("validate", { project: "garden" }) });
      const before = answers();
      const dry = fixture.run("project-move", { project: "garden", to: "home" });
      expect(dry).toMatchObject({ applied: false, from: "main", to: "home" });
      expect(fixture.run("where", { project: "garden" })).toMatchObject({ workspace: "main" });
      const moved = fixture.run("project-move", { project: "garden", to: "home", apply: true });
      expect(moved).toMatchObject({ applied: true, from: "main", to: "home" });
      expect(fixture.run("where", { project: "garden" })).toMatchObject({ workspace: "home", path: "workspaces/home/projects/garden" });
      // Only the workspace the answer names changes with the move.
      const withoutWorkspace = (value: Record<string, Record<string, unknown>>) => Object.fromEntries(Object.entries(value).map(([name, answer]) => [name, { ...answer, workspace: undefined }]));
      expect(withoutWorkspace(answers())).toEqual(withoutWorkspace(before));
      expect(answers().milestones.workspace).toBe("home");
      const refused = fixture.runRaw("project-move", { project: "garden", to: "home" });
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stderr)).toMatchObject({ details: { refusal: "same workspace" } });
      expect(fixture.runRaw("project-move", { project: "garden", to: "main", force: true }).stderr).toContain("unknown field force");
    } finally {
      await fixture.cleanup();
    }
  }, 180_000);
});
