import { appendFileSync, chmodSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const mockPlaces = { root: "" };
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockPlaces.root, engineDir: mockPlaces.root, domain: "it", projectsDir: `${mockPlaces.root}/domains/it/projects`, codebasesDir: `${mockPlaces.root}/codebases` };
  },
}));

import { claimTaskCore, updateStatusCore } from "../commands/core";
import { type ClaimedState, keepClaimedState } from "../tasks/claimed-state";
import { type CloseChecked, type CloseChecksDeps, checkMilestone, checkTask } from "../tasks/close-checks";
import { diffStates, readState } from "../tests-for/change";
import type { RunnerResult } from "../tests-for/run";
import { commitAll, git, makeInstall, makeRepository, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** A task whose work changed nothing in the repositories since its claim closes on its verify and starts no test job; any doubt runs the tests. */

const { root, makeProject } = makeInstall("close-no-change");
mockPlaces.root = root;
afterAll(removeRoots);

const ok: RunnerResult = { exitCode: 0, output: "" };
const REASON = "nothing in the repositories changed since the task was claimed";
const SENTENCE = `The tests were not run: ${REASON}.`;

/** A project whose tree differs from its last commit and has no pass on record, so that a close that runs the tests has some to run. */
function projectWithWork(): SmallProject {
  const project = makeProject();
  // The machine's own git settings may turn line ends, which is a case of its own below.
  git(project.app, "config", "core.autocrlf", "false");
  put(project.app, ".gitignore", "node_modules\n*.log\n");
  symlinkSync("src/a.js", join(project.app, "current.js"));
  commitAll(project.app, "a link and the ignored logs");
  put(project.app, "src/b.js", 'module.exports = "work from before the claim";\n');
  return project;
}

const claim = (project: SmallProject): Promise<ClaimedState> => keepClaimedState(project.context.codebasesDir, project.name);

function runners(project: SmallProject): { deps: CloseChecksDeps; verified: string[]; started: string[][] } {
  const verified: string[] = [];
  const started: string[][] = [];
  const deps: CloseChecksDeps = {
    context: project.context,
    scratchDir: join(root, ".ai", "scratch"),
    runVerify: async (command) => {
      verified.push(command);
      return ok;
    },
    runJob: async (command) => {
      started.push(command);
      return ok;
    },
  };
  return { deps, verified, started };
}

async function close(project: SmallProject, claimed: ClaimedState | undefined): Promise<{ checked: CloseChecked; verified: string[]; started: string[][] }> {
  const { deps, verified, started } = runners(project);
  const checked = await checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check", ...(claimed === undefined ? {} : { claimed }) }, deps);
  return { checked, verified, started };
}

const file = (project: SmallProject, path: string): string => join(project.app, path);

describe("a task claimed and closed with no change", () => {
  it("runs its verify and no tests, although the tree differs from what passed last, and says so", async () => {
    const project = projectWithWork();
    const { checked, verified, started } = await close(project, await claim(project));
    expect(verified).toEqual(["npm run check"]);
    expect(started).toEqual([]);
    expect(checked.closes).toBe(true);
    expect(checked.checks.ran.map((entry) => entry.check)).toEqual(["verify"]);
    expect(checked.checks.passed).toEqual([
      { check: "verify", command: "npm run check" },
      { check: "tests", command: expect.stringContaining("tests-for"), provenBy: REASON },
    ]);
    expect(checked.message).toBe(`Task P1.1 closes: verify passed. ${SENTENCE}`);
  });

  it("stays open when its verify fails, with nothing said of the tests", async () => {
    const project = projectWithWork();
    const { deps } = runners(project);
    const checked = await checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check", claimed: await claim(project) }, { ...deps, runVerify: async () => ({ exitCode: 1, output: "" }) });
    expect(checked.closes).toBe(false);
    expect(checked.checks.passed).toEqual([]);
  });

  it("leaves the close of the plan to run the whole suite", async () => {
    const project = projectWithWork();
    await close(project, await claim(project));
    const { deps, started } = runners(project);
    await checkMilestone({ project: project.name, milestone: "m1", files: ["src/a.js"] }, deps);
    expect(started).toEqual([["npx", "jest"]]);
  });
});

describe("the comparison with the claim is the rule of the same tree", () => {
  const same: [string, (project: SmallProject) => void][] = [
    ["a change of a file git ignores", (project) => put(project.app, "debug.log", "written\n")],
    ["a new time of change on a tracked file", (project) => utimesSync(file(project, "src/a.js"), new Date("2030-01-01"), new Date("2030-01-01"))],
    ["a file staged with the same content", (project) => git(project.app, "add", "src/b.js")],
    ["a file taken out of the index with the same content", (project) => git(project.app, "rm", "-q", "--cached", "src/c.js")],
  ];
  it.each(same)("%s after the claim runs no tests", async (_name, make) => {
    const project = projectWithWork();
    const claimed = await claim(project);
    const before = await readState(project.app);
    make(project);
    expect(diffStates(before, await readState(project.app))).toEqual({ added: [], changed: [], removed: [] });
    const { started, verified } = await close(project, claimed);
    expect(started).toEqual([]);
    expect(verified).toHaveLength(1);
  });

  it("a commit in a repository nested in the project's runs no tests, since neither sees into it", async () => {
    const project = projectWithWork();
    const nested = makeRepository(project.app, "vendor");
    put(nested, "one.txt", "1\n");
    commitAll(nested);
    const claimed = await claim(project);
    const before = await readState(project.app);
    put(nested, "two.txt", "2\n");
    commitAll(nested);
    expect(await readState(project.app)).toEqual(before);
    expect((await close(project, claimed)).started).toEqual([]);
  });

  it("a change in a nested repository that the project's test map names runs its tests", async () => {
    const project = projectWithWork();
    const nested = makeRepository(project.app, "vendor");
    put(nested, "package.json", JSON.stringify({ devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
    put(nested, "one.js", "module.exports = 1;\n");
    put(nested, "one.test.js", 'require("./one");\ntest("one", () => {});\n');
    put(nested, ".gitignore", "node_modules\n");
    commitAll(nested);
    symlinkSync(join(project.app, "node_modules"), join(nested, "node_modules"));
    put(root, `workspaces/main/projects/${project.name}/test-map.yaml`, `repositories:\n  - path: ${project.name}/vendor\n`);
    const claimed = await claim(project);
    put(nested, "one.js", "module.exports = 2;\n");
    const { checked, started } = await close(project, claimed);
    expect(started).toHaveLength(1);
    expect(checked.message).not.toContain(SENTENCE);
  });

  const different: [string, (project: SmallProject) => void][] = [
    ["one byte changed in a tracked file", (project) => appendFileSync(file(project, "src/a.js"), "\n")],
    ["a new file git does not ignore", (project) => put(project.app, "src/e.js", "module.exports = 5;\n")],
    ["a tracked file removed", (project) => rmSync(file(project, "src/c.js"))],
    ["a link given another target", (project) => {
      rmSync(file(project, "current.js"));
      symlinkSync("src/b.js", file(project, "current.js"));
    }],
    ["the executable bit set on a tracked file", (project) => chmodSync(file(project, "src/a.js"), 0o755)],
  ];
  it.each(different)("%s after the claim runs the tests", async (_name, make) => {
    const project = projectWithWork();
    const claimed = await claim(project);
    const before = await readState(project.app);
    make(project);
    expect(diffStates(before, await readState(project.app))).not.toEqual({ added: [], changed: [], removed: [] });
    const { checked, started, verified } = await close(project, claimed);
    expect(started.length).toBeGreaterThan(0);
    expect(verified).toHaveLength(1);
    expect(checked.checks.ran.map((entry) => entry.check)).toEqual(["verify", "tests"]);
    expect(checked.message).not.toContain(REASON);
  });
});

describe("where the trees cannot show that nothing changed, the tests run", () => {
  it.each<[string, (project: SmallProject) => void]>([
    ["a repository with core.fileMode off", (project) => git(project.app, "config", "core.fileMode", "false")],
    ["a repository where links are checked out as files", (project) => git(project.app, "config", "core.symlinks", "false")],
    ["a repository whose settings turn line ends", (project) => git(project.app, "config", "core.autocrlf", "input")],
    ["a repository whose attributes turn line ends", (project) => put(project.app, ".gitattributes", "*.js text=auto\n")],
    ["a repository whose attributes filter content", (project) => put(project.app, ".gitattributes", "*.js filter=tidy\n")],
    ["a repository with a file git was told to take as unchanged", (project) => git(project.app, "update-index", "--assume-unchanged", "src/a.js")],
  ])("%s, although nothing changed since the claim", async (_name, make) => {
    const project = projectWithWork();
    make(project);
    const { checked, started, verified } = await close(project, await claim(project));
    expect(started.length).toBeGreaterThan(0);
    expect(verified).toHaveLength(1);
    expect(checked.message).not.toContain(REASON);
  });

  it("attributes that say a file is taken as it is hide nothing", async () => {
    const project = projectWithWork();
    put(project.app, ".gitattributes", "*.js -text\n");
    expect((await close(project, await claim(project))).started).toEqual([]);
  });

  it("a claim that kept no tree, one from before trees were kept, and one that holds no tree of the repository", async () => {
    const project = projectWithWork();
    expect((await close(project, { at: "2026-12-19T10:00:00.000Z", once: "the files could not be read into git" })).started).toHaveLength(1);
    expect((await close(projectWithWork(), undefined)).started).toHaveLength(1);
    expect((await close(projectWithWork(), { at: "2026-12-19T10:00:00.000Z", repositories: [] })).started).toHaveLength(1);
  });

  it("a tree that cannot be read now", async () => {
    const project = projectWithWork();
    const claimed = await claim(project);
    const own = join(project.app, ".git", "index");
    const index = readFileSync(own);
    const { deps, verified } = runners(project);
    writeFileSync(own, "no index");
    const checked = await checkTask({ project: project.name, milestone: "m1", taskId: "P1.1", verify: "npm run check", claimed }, deps);
    writeFileSync(own, index);
    expect(verified).toHaveLength(1);
    expect(checked.message).not.toContain(REASON);
  });
});

describe("the answer of update-status", () => {
  async function closeThrough(change: boolean): Promise<Awaited<ReturnType<typeof updateStatusCore>>> {
    const project = projectWithWork();
    const at = `domains/it/projects/${project.name}`;
    put(root, `${at}/project.md`, `# ${project.name}\n`);
    put(root, `${at}/plans/20261219-books.md`, "# books\n\n## Phase 1: One\n\n- task: P1.1\n  name: Books\n  files: [src/a.js]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Prose.\n  verify: npm run check\n  done: D.\n");
    await claimTaskCore({ project: project.name, milestone: "books", taskId: "P1.1", plan: "20261219-books.md" });
    if (change) put(project.app, "src/a.js", 'module.exports = "changed";\n');
    const { deps } = runners(project);
    const checks = { task: (request: Parameters<typeof checkTask>[0]) => checkTask(request, deps), milestone: async () => Promise.reject(new Error("not asked")) };
    return updateStatusCore({ project: project.name, milestone: "books", taskId: "P1.1", status: "done", plan: "20261219-books.md" }, { checks });
  }

  it("holds the entry and the sentence for a task that changed nothing", async () => {
    const result = await closeThrough(false);
    expect(result.checks).toMatchObject({ passed: [{ check: "verify" }, { check: "tests", provenBy: REASON }], message: expect.stringContaining(SENTENCE) });
  });

  it("has the keys of before for a task with a change", async () => {
    const result = await closeThrough(true);
    const checks = result.checks as unknown as { passed: object[]; ran: object[]; message: string };
    expect(Object.keys(checks).sort()).toEqual(["failed", "message", "outside", "passed", "ran"]);
    expect(checks.passed.map((entry) => Object.keys(entry).sort())).toEqual([["check", "command"], ["check", "command"]]);
    expect(checks.message).toContain("Task P1.1 closes: verify and tests passed.");
  });
});
