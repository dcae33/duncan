import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderHousekeepingText, type HousekeepingReport } from "../housekeeping/index";
import { NOTES_END, NOTES_START } from "../notes/working-notes";
import { GIT_ENV, git } from "./helpers/benchmark-fixture";

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

const OLD = "2026-01-01T00:00:00Z";

let root: string;
let repository: string;
let worktree: string;

function housekeeping(input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "housekeeping", JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 60_000,
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "housekeeping-cli-"));
  await writeFile(join(root, "CLAUDE.md"), "# fixture\n");
  const projectDir = join(root, "domains", "it", "projects", "shop");
  await mkdir(join(projectDir, "state", "notes"), { recursive: true });
  await writeFile(join(projectDir, "state", "meta.yaml"), "version: 1\nactiveMilestones:\n  - checkout\n");
  await writeFile(
    join(projectDir, "state", "notes", "checkout.md"),
    `# checkout\n\n${NOTES_START}\n${NOTES_END}\n\n## Agent notes\n\n### Test data\n- store: shop-db; records: order-1, order-2; by: walk-through; at: 2026-10-27\n`,
  );
  repository = join(root, "codebases", "shop", "app");
  await mkdir(repository, { recursive: true });
  git(repository, ["init", "-q", "-b", "main"]);
  await writeFile(join(repository, "README.md"), "shop\n");
  git(repository, ["add", "-A"]);
  // An old commit, so the 24-hour rule does not call the worktree in use.
  execFileSync("git", ["commit", "-q", "-m", "first"], { cwd: repository, env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_DATE: OLD, GIT_COMMITTER_DATE: OLD } });
  worktree = join(root, "codebases", "shop", ".worktrees", "done", "app");
  git(repository, ["worktree", "add", "-q", "-b", "fix/done", worktree, "main"]);
}, 30_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("housekeeping input", () => {
  it.each([
    [{}, "project"],
    [{ project: "shop", format: "yaml" }, "format"],
    [{ project: "shop", fetch: "yes" }, "fetch"],
    [{ project: "shop", delete: true }, "delete"],
  ])("refuses %j naming %s", (input, field) => {
    const result = housekeeping(input);
    expect(result.status).toBe(1);
    const error = JSON.parse(result.stderr) as { error: string };
    expect(error.error).toContain("Invalid housekeeping input");
    expect(error.error).toContain(field);
  });

  it("judges against the branch the input names and refuses one that does not exist", () => {
    const named = housekeeping({ project: "shop", defaultBranch: "main" });
    expect(named.status).toBe(0);
    expect((JSON.parse(named.stdout) as HousekeepingReport).worktrees.map((entry) => [entry.verdict, entry.defaultBranch])).toEqual([["in-use", "main"], ["removable", "main"]]);
    const missing = housekeeping({ project: "shop", defaultBranch: "nowhere" });
    expect(missing.status).toBe(1);
    expect(JSON.parse(missing.stderr).error).toContain("Unknown defaultBranch: nowhere");
  });

  it("refuses a project with neither context nor codebase", () => {
    const result = housekeeping({ project: "nowhere" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown project: nowhere");
  });
});

describe("housekeeping output", () => {
  it("gives JSON by default with every section present", () => {
    const result = housekeeping({ project: "shop" });
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as HousekeepingReport;
    expect(report.project).toBe("shop");
    expect(Object.keys(report).sort()).toEqual(["branches", "containers", "containersUnavailable", "emptyFolders", "fetchFailures", "generatedAt", "project", "servers", "testData", "worktrees"]);
    expect(report.worktrees.map((entry) => [entry.path, entry.verdict])).toEqual([
      [repository, "in-use"],
      [worktree, "removable"],
    ]);
    expect(report.worktrees[1].commands).toEqual([
      `git -C ${repository} worktree remove ${worktree}`,
      `rmdir ${join(worktree, "..")}`,
      `git -C ${repository} branch -d fix/done`,
    ]);
    expect(report.branches).toEqual([]);
    expect(report.emptyFolders).toEqual([]);
    expect(report.servers).toEqual([]);
    expect(report.testData).toEqual([
      { milestone: "checkout", notesPath: "domains/it/projects/shop/state/notes/checkout.md", entries: [{ line: "store: shop-db; records: order-1, order-2; by: walk-through; at: 2026-10-27", store: "shop-db" }] },
    ]);
    expect(report.fetchFailures).toEqual([]);
  });

  it("gives the cleanup list with format text, and changes nothing", () => {
    const before = [git(repository, ["for-each-ref"]), git(repository, ["worktree", "list", "--porcelain"])];
    const result = housekeeping({ project: "shop", format: "text" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Nothing below has been run.");
    expect(result.stdout).toContain(`      git -C ${repository} worktree remove ${worktree}`);
    expect(result.stdout).toContain("shop/.worktrees/done/app (fix/done): removable");
    expect(result.stdout).toContain("store: shop-db; records: order-1, order-2");
    expect([git(repository, ["for-each-ref"]), git(repository, ["worktree", "list", "--porcelain"])]).toEqual(before);
  });
});

describe("the text cleanup list", () => {
  const codebases = "/work/codebases";
  const worktreeEntry = (name: string, verdict: HousekeepingReport["worktrees"][number]["verdict"], commands: string[]): HousekeepingReport["worktrees"][number] => ({
    path: `${codebases}/shop/.worktrees/${name}/app`,
    repository: "app",
    branch: `fix/${name}`,
    head: "abc",
    mainCheckout: false,
    defaultBranch: "origin/main",
    inDefaultBranch: verdict === "removable",
    containedIn: verdict === "contained" ? "def" : null,
    branchOnRemote: false,
    dirtyFiles: 0,
    lastChangeAt: null,
    verdict,
    reason: `${name} reason`,
    commands,
  });
  const report: HousekeepingReport = {
    project: "shop",
    generatedAt: "2026-10-27T22:00:00.000Z",
    worktrees: [worktreeEntry("busy", "in-use", []), worktreeEntry("open", "unmerged-work", []), worktreeEntry("held", "contained", ["git held"]), worktreeEntry("merged", "removable", ["git merged"])],
    branches: [{ repository: "app", branch: "fix/old", head: "123", defaultBranch: "origin/main", branchOnRemote: true, lastChangeAt: null, reason: "old reason", commands: ["git branch -d fix/old"] }],
    emptyFolders: [{ path: `${codebases}/shop/.worktrees/gone`, reason: "empty, left by a worktree removal", commands: [`rmdir ${codebases}/shop/.worktrees/gone`] }],
    servers: [{ pid: 42, command: "ng serve", port: 4200, cwd: `${codebases}/shop/app`, startedAt: null, stopCommand: "kill 42" }],
    containers: [],
    containersUnavailable: "docker did not answer within 3 s",
    testData: [],
    fetchFailures: [],
  };

  it("puts safe items first, then those needing a decision, then in-use ones without commands", () => {
    const text = renderHousekeepingText(report, codebases);
    const order = ["Safe to clean up:", "merged reason", "git merged", "branch fix/old in app: old reason", "shop/.worktrees/gone/: empty, left by a worktree removal", "rmdir /work/codebases/shop/.worktrees/gone", "Needs a decision:", "held reason", "git held", "open reason", "In use or unknown, no command:", "busy reason", "Servers", "port 4200, pid 42, ng serve in shop/app", "kill 42", "Containers", "Docker was not reachable: docker did not answer within 3 s", "Test data", "none recorded"];
    const positions = order.map((fragment) => text.indexOf(fragment));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    expect(text.slice(text.indexOf("busy reason")).split("\n")[1]).toBe("");
  });
});
