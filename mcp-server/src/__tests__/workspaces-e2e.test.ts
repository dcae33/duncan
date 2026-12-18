import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadInstance, type LoadedInstance } from "../workspaces/instance";

/**
 * A workflow across two workspaces and in legacy mode, driven through the real command functions.
 * create-spec and create-plan live in the CLI entry rather than in a core, so those two run as the
 * real CLI against the same temp root; everything else is called in process with a config double
 * that carries the instance the way config.ts does.
 */

let TEST_ROOT: string;
let INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    const instance = INSTANCE;
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: instance
        ? instance.workspaces.find((workspace) => workspace.name === instance.default)!.projectsDir
        : join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      ...(instance ? { instance, workspaces: instance.workspaces } : {}),
    };
  },
}));

import { claimTaskCore, completeCore, initCore, updateStatusCore } from "../commands/core";
import { runReadOnly } from "../commands/read-only";
import { checkBoundary } from "../workspaces/boundary";
import { whereReport, workspaceContext, workspacesReport } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { projectPath } from "../utils/files";

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

function cli(command: string, input: unknown) {
  const result = spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: TEST_ROOT, NODE_OPTIONS: "" },
    timeout: 90_000,
  });
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

const remount = (): void => {
  INSTANCE = loadInstance(TEST_ROOT, "it");
};
const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );
const repoContext = () => ({ rootDir: TEST_ROOT, projectsDir: INSTANCE!.workspaces[0].projectsDir, ...workspaceContext(INSTANCE!) });
const asDir = (workspace: string, project: string) => join(TEST_ROOT, "workspaces", workspace, "projects", project);

const PLAN = (name: string) =>
  `# ${name}\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "workspaces-e2e-"));
  INSTANCE = undefined;
  await mkdir(join(TEST_ROOT, "domains"), { recursive: true });
  // A single-root tree carries the engine, which its mcp-server folder marks.
  await mkdir(join(TEST_ROOT, "mcp-server"), { recursive: true });
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("a root with two workspaces", () => {
  async function mountTwo(): Promise<void> {
    await initWorkspace(TEST_ROOT, { name: "work", sphere: "work", boundary: "never-leaves" });
    await initWorkspace(TEST_ROOT, { name: "life", sphere: "life", boundary: "may-sync" });
    remount();
  }

  it(
    "runs init, spec, plan, claim, update and complete in each workspace, and lists both",
    async () => {
      await mountTwo();

      // init: the default workspace, a named workspace, and a refused duplicate.
      const portal = await initCore({ name: "acme-portal", vision: "A portal.", stack: "Node" });
      const garden = await initCore({ name: "garden", vision: "A garden.", stack: "Soil", workspace: "life" });
      const errands = await initCore({ name: "errands", vision: "Errands.", stack: "Legs" });
      expect(portal).toEqual({ project: "acme-portal", path: asDir("work", "acme-portal"), workspace: "work" });
      expect(garden).toEqual({ project: "garden", path: asDir("life", "garden"), workspace: "life" });
      expect(errands.workspace).toBe("work");
      await expect(initCore({ name: "garden", vision: "v", stack: "s" })).rejects.toThrow('Project "garden" already exists (workspace "life")');
      await expect(initCore({ name: "garden", vision: "v", stack: "s", workspace: "work" })).rejects.toThrow(/already exists \(workspace "life"\)/);
      await expect(initCore({ name: "x-project", vision: "v", stack: "s", workspace: "play" })).rejects.toThrow(/Unknown workspace "play" \(mounted: work, life\)/);
      expect(await exists(asDir("work", "garden"))).toBe(false);
      expect(await exists(join(TEST_ROOT, "domains", "it", "projects", "acme-portal"))).toBe(false);

      // create-spec and create-plan, the real commands, in the project of the non-default workspace.
      const spec = cli("create-spec", {
        project: "garden",
        name: "beds",
        objective: "Grow things.",
        successCriteria: [{ id: "SC-001", outcome: "Beds are planted", observedBy: "npm test" }],
        actors: [{ name: "Gardener", description: "Plants." }],
        requirements: [{ id: "FR-001", name: "Beds", description: "Raised beds exist.", acceptance: "npm test" }],
        constraints: ["None."],
        interfaces: { provides: "beds", consumes: "soil" },
      });
      expect(spec.path).toBe(join(asDir("life", "garden"), "specs", "beds.md"));
      const plan = cli("create-plan", {
        project: "garden",
        name: "spring",
        specRef: "beds",
        overview: "Plant the beds.",
        doneWhen: [{ outcome: "npm test passes", meets: ["SC-001"], command: "npm test" }],
        phases: [
          {
            name: "Plant",
            tasks: [
              { task: "P1.1", name: "Dig", files: ["a"], owner: "lead", implements: ["FR-001"], action: "Dig.", verify: "npm test", done: "Dug." },
              { task: "P1.2", name: "Sow", files: ["b"], owner: "lead", blockedBy: ["P1.1"], implements: ["FR-001"], action: "Sow.", verify: "npm test", done: "Sown." },
            ],
          },
        ],
      });
      expect(plan.path).toContain(join(asDir("life", "garden"), "plans"));
      expect(await exists(join(asDir("work", "garden"), "plans"))).toBe(false);

      // claim and update in the life workspace.
      const claimed = await claimTaskCore({ project: "garden", milestone: "spring", taskId: "P1.1" });
      expect(claimed).toMatchObject({ project: "garden", milestone: "spring", taskId: "P1.1", status: "in_progress" });
      expect(await exists(join(asDir("life", "garden"), "state", "milestones", "spring.yaml"))).toBe(true);
      await expect(claimTaskCore({ project: "garden", milestone: "spring", taskId: "P1.2" })).rejects.toThrow(/blocked by: P1\.1/);
      await updateStatusCore({ project: "garden", milestone: "spring", taskId: "P1.1", status: "done" });
      await claimTaskCore({ project: "garden", milestone: "spring", taskId: "P1.2" });

      // claim and update in the default (work) workspace, with a plan seeded by hand.
      await mkdir(join(asDir("work", "acme-portal"), "plans"), { recursive: true });
      await writeFile(join(asDir("work", "acme-portal"), "plans", "20260101-launch.md"), PLAN("launch"), "utf-8");
      await claimTaskCore({ project: "acme-portal", milestone: "launch", taskId: "P1.1" });
      const done = await updateStatusCore({ project: "acme-portal", milestone: "launch", taskId: "P1.1", status: "done" });
      expect(done).toMatchObject({ project: "acme-portal", taskId: "P1.1", status: "done" });
      expect(await readFile(join(asDir("work", "acme-portal"), "state", "milestones", "launch.yaml"), "utf-8")).toContain("done");
      expect(await exists(join(asDir("life", "acme-portal"), "state"))).toBe(false);
      expect(projectPath("garden", "state", "meta.yaml")).toBe(join(asDir("life", "garden"), "state", "meta.yaml"));

      // complete closes the milestone in its own workspace.
      await updateStatusCore({ project: "garden", milestone: "spring", taskId: "P1.2", status: "done" });
      const completed = await completeCore({ project: "garden", milestone: "spring" });
      expect(completed).toMatchObject({ project: "garden", milestone: "spring", tasksCompleted: 2 });
      expect(await readFile(join(asDir("life", "garden"), "summary.md"), "utf-8")).toContain("### spring");

      // milestones lists both, each tagged with its workspace; the single form carries the tag too.
      const listing = (await runReadOnly("milestones", repoContext(), { all: true })) as { projects: Record<string, unknown>[] };
      expect(listing.projects.map((entry) => [entry.project, entry.workspace])).toEqual([
        ["acme-portal", "work"],
        ["errands", "work"],
        ["garden", "life"],
      ]);
      expect(listing.projects.find((entry) => entry.project === "garden")).toMatchObject({ completed: ["spring"], active: [] });
      // Every task of acme-portal's plan is done but the milestone is not completed yet.
      expect(listing.projects.find((entry) => entry.project === "acme-portal")).toMatchObject({ active: [], readyToComplete: ["launch"] });
      expect(await runReadOnly("milestones", repoContext(), { project: "garden" })).toMatchObject({ project: "garden", workspace: "life", completed: ["spring"] });
      await expect(runReadOnly("milestones", repoContext(), { all: true, project: "garden" })).rejects.toThrow(/either project, or all:true/);
      await expect(runReadOnly("milestones", repoContext(), { project: "nowhere" })).rejects.toThrow('Project "nowhere" not found');

      // validate reads the project from its workspace.
      expect(await runReadOnly("validate", repoContext(), { project: "garden" })).toMatchObject({ project: "garden", summary: { count: 0 } });
    },
    240_000,
  );

  it("resolves a project with where and lists the workspaces with their project counts", async () => {
    await mountTwo();
    await initCore({ name: "acme-portal", vision: "v", stack: "s" });
    await initCore({ name: "garden", vision: "v", stack: "s", workspace: "life" });
    expect(whereReport(INSTANCE!, "garden")).toEqual({
      project: "garden",
      workspace: "life",
      boundary: "may-sync",
      path: "workspaces/life/projects/garden",
      dir: asDir("life", "garden"),
    });
    expect(whereReport(INSTANCE!, "acme-portal")).toMatchObject({ workspace: "work", boundary: "never-leaves", path: "workspaces/work/projects/acme-portal" });
    expect(() => whereReport(INSTANCE!, "nowhere")).toThrow('Project "nowhere" not found');
    expect(() => whereReport(INSTANCE!, "")).toThrow("Missing required: project");

    expect(workspacesReport(INSTANCE!, TEST_ROOT)).toEqual({
      mode: "instance",
      default: "work",
      workspaces: [
        { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", isDefault: true, projects: 1 },
        { name: "life", sphere: "life", boundary: "may-sync", path: "workspaces/life", isDefault: false, projects: 1 },
      ],
      conflicts: [],
      engine: { dir: TEST_ROOT, layout: "root" },
    });
  });

  it("reports a name present in two workspaces as a conflict everywhere, and picks neither", async () => {
    await mountTwo();
    await initCore({ name: "twin", vision: "v", stack: "s" });
    await mkdir(asDir("life", "twin"), { recursive: true });
    expect(() => whereReport(INSTANCE!, "twin")).toThrow(/"twin" exists in more than one workspace \(work, life\)/);
    expect(workspacesReport(INSTANCE!, TEST_ROOT).conflicts).toEqual([{ project: "twin", workspaces: ["work", "life"] }]);
    expect(() => projectPath("twin", "project.md")).toThrow(/more than one workspace/);
    await expect(claimTaskCore({ project: "twin", milestone: "m", taskId: "P1.1" })).rejects.toThrow(/more than one workspace/);
    await expect(initCore({ name: "twin", vision: "v", stack: "s", workspace: "life" })).rejects.toThrow(/more than one workspace/);
    await expect(runReadOnly("validate", repoContext(), { project: "twin" })).rejects.toThrow(/more than one workspace/);
    await expect(runReadOnly("milestones", repoContext(), { all: true })).rejects.toThrow(/more than one workspace/);
  });

  it("keeps work data out of the may-sync workspace: the boundary check is clean, then finds a leaked project name", async () => {
    await mountTwo();
    await initCore({ name: "acme-portal", vision: "v", stack: "s" });
    await initCore({ name: "garden", vision: "v", stack: "s", workspace: "life" });
    expect(await checkBoundary(INSTANCE!, "life")).toMatchObject({ ok: true, findings: [] });
    await writeFile(join(asDir("life", "garden"), "todos.md"), "# garden Todos\n\n- ask about the acme-portal launch\n", "utf-8");
    const report = await checkBoundary(INSTANCE!, "life");
    expect(report.findings).toEqual([{ file: "projects/garden/todos.md", line: 3, pattern: "project:acme-portal", kind: "project-name" }]);
  });
});

describe("a legacy root", () => {
  const legacyProject = (name: string) => join(TEST_ROOT, "domains", "it", "projects", name);

  it("produces today's output shape: no workspace field, paths under domains/it/projects", async () => {
    remount();
    expect(INSTANCE!.mode).toBe("legacy");
    const created = await initCore({ name: "old-one", vision: "v", stack: "s" });
    expect(created).toEqual({ project: "old-one", path: legacyProject("old-one") });
    await expect(initCore({ name: "old-one", vision: "v", stack: "s" })).rejects.toThrow('Project "old-one" already exists');
    await expect(initCore({ name: "old-one", vision: "v", stack: "s" })).rejects.not.toThrow(/workspace/);
    await expect(initCore({ name: "other", vision: "v", stack: "s", workspace: "work" })).rejects.toThrow(/Unknown workspace "work" \(mounted: main\)/);
    expect(await initCore({ name: "other", vision: "v", stack: "s", workspace: "main" })).toEqual({ project: "other", path: legacyProject("other") });

    await mkdir(join(legacyProject("old-one"), "plans"), { recursive: true });
    await writeFile(join(legacyProject("old-one"), "plans", "20260101-m1.md"), PLAN("m1"), "utf-8");
    expect(await claimTaskCore({ project: "old-one", milestone: "m1", taskId: "P1.1" })).toMatchObject({ status: "in_progress" });
    const status = await updateStatusCore({ project: "old-one", milestone: "m1", taskId: "P1.1", status: "done" });
    expect(Object.keys(status)).not.toContain("workspace");
    expect(await exists(join(legacyProject("old-one"), "state", "milestones", "m1.yaml"))).toBe(true);

    const context = repoContext();
    expect(context).not.toHaveProperty("workspaces");
    const single = (await runReadOnly("milestones", context, { project: "old-one" })) as Record<string, unknown>;
    expect(Object.keys(single)).toEqual(["project", "active", "completed", "readyToComplete", "plannedNotStarted"]);
    const all = (await runReadOnly("milestones", context, { all: true })) as { projects: Record<string, unknown>[] };
    expect(all.projects.map((entry) => entry.project)).toEqual(["old-one", "other"]);
    expect(all.projects.every((entry) => !("workspace" in entry))).toBe(true);
  }, 60_000);

  it("reports one workspace named main for workspaces and finds projects with where", async () => {
    await initCore({ name: "old-one", vision: "v", stack: "s" });
    remount();
    expect(workspacesReport(INSTANCE!, TEST_ROOT)).toEqual({
      mode: "legacy",
      default: "main",
      workspaces: [{ name: "main", sphere: "main", boundary: "never-leaves", path: ".", isDefault: true, projects: 1 }],
      conflicts: [],
      engine: { dir: TEST_ROOT, layout: "root" },
    });
    expect(whereReport(INSTANCE!, "old-one")).toMatchObject({ workspace: "main", path: "domains/it/projects/old-one" });
  });
});
