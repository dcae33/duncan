import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareSnapshots, findRepositories, takeSnapshot, type Snapshot } from "../night/snapshot";
import { git } from "./helpers/benchmark-fixture";

let base: string;
let root: string;
let nightDirectory: string;
let benchmarkRecords: string;

const NOW = new Date("2026-10-27T01:00:00Z");
const snapshot = (): Promise<Snapshot> => takeSnapshot(root, [nightDirectory, benchmarkRecords], NOW);

async function initRepository(directory: string, files: Record<string, string> = { "README.md": "fixture\n" }): Promise<void> {
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  git(directory, ["init", "-q", "-b", "main"]);
  git(directory, ["add", "-A"]);
  git(directory, ["commit", "-q", "-m", "first"]);
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "night-snapshot-"));
  root = join(base, "root");
  nightDirectory = join(root, "assistant", "night-shift", "nights", "2026-10-27");
  benchmarkRecords = join(root, "domains", "it", "benchmarks", "runs");
  await initRepository(root, { "README.md": "root\n", ".gitignore": "codebases/\n" });
  await initRepository(join(root, "codebases", "shop"));
  await initRepository(join(root, "codebases", "team", "api"));
  await mkdir(join(root, "codebases", "notes-only"), { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("finding the repositories", () => {
  it("lists the root and the repositories at codebases/<x> and codebases/<x>/<y>, and not a directory without .git", async () => {
    expect(Object.keys(await findRepositories(root))).toEqual([".", "codebases/shop", "codebases/team/api"]);
  });
});

describe("the snapshot", () => {
  it("holds head, branch, branches, stashes, status and worktrees per repository", async () => {
    const taken = await snapshot();
    const shop = taken.repositories["codebases/shop"];
    expect(shop.head).toBe(git(join(root, "codebases", "shop"), ["rev-parse", "HEAD"]).trim());
    expect(shop.branch).toBe("main");
    expect(shop.branches).toEqual({ main: shop.head });
    expect(shop.stashes).toEqual([]);
    expect(shop.status).toEqual([]);
    expect(shop.worktrees.some((line) => line.startsWith("worktree "))).toBe(true);
    expect(taken.takenAt).toBe(NOW.toISOString());
  });

  it("reports an unchanged night as clean", async () => {
    expect(compareSnapshots(await snapshot(), await snapshot())).toEqual([]);
  });

  it("leaves the night's own record directory out of the root's status, even the first time it appears", async () => {
    const before = await snapshot();
    await mkdir(nightDirectory, { recursive: true });
    await writeFile(join(nightDirectory, "report.md"), "report\n");
    await writeFile(join(nightDirectory, "runner.log"), "log\n");
    expect(compareSnapshots(before, await snapshot())).toEqual([]);
  });

  it("leaves the benchmark's run records out of the root's status", async () => {
    const before = await snapshot();
    await mkdir(join(benchmarkRecords, "round-1"), { recursive: true });
    await writeFile(join(benchmarkRecords, "round-1", "run.json"), "{}");
    expect(compareSnapshots(before, await snapshot())).toEqual([]);
  });

  it("reports an edited tracked file with the status field", async () => {
    const before = await snapshot();
    await writeFile(join(root, "codebases", "shop", "README.md"), "edited\n");
    const changes = compareSnapshots(before, await snapshot());
    expect(changes).toHaveLength(1);
    expect(changes[0].repository).toBe("codebases/shop");
    expect(changes[0].fields.map((field) => field.field)).toEqual(["status"]);
    expect(changes[0].fields[0].after).toEqual([" M README.md"]);
  });

  it("reports a new untracked file in the root, but not in the ignored codebases of the root", async () => {
    const before = await snapshot();
    await writeFile(join(root, "stray.txt"), "x");
    expect(compareSnapshots(before, await snapshot()).map((change) => change.repository)).toEqual(["."]);
  });

  it("reports a new stash with the stashes field", async () => {
    const shop = join(root, "codebases", "shop");
    await writeFile(join(shop, "README.md"), "dirty\n");
    const before = await snapshot();
    git(shop, ["stash", "push", "-q"]);
    const fields = compareSnapshots(before, await snapshot())[0].fields.map((field) => field.field);
    expect(fields).toEqual(expect.arrayContaining(["stashes", "status"]));
  });

  it("reports a new branch with the branches field", async () => {
    const before = await snapshot();
    git(join(root, "codebases", "team", "api"), ["branch", "experiment"]);
    const changes = compareSnapshots(before, await snapshot());
    expect(changes).toMatchObject([{ repository: "codebases/team/api", fields: [{ field: "branches" }] }]);
  });

  it("reports a moved HEAD with the head and branches fields, and a switched branch with branch", async () => {
    const shop = join(root, "codebases", "shop");
    const before = await snapshot();
    await writeFile(join(shop, "more.txt"), "more\n");
    git(shop, ["add", "-A"]);
    git(shop, ["commit", "-q", "-m", "second"]);
    expect(compareSnapshots(before, await snapshot())[0].fields.map((field) => field.field)).toEqual(["head", "branches", "worktrees"]);

    const afterCommit = await snapshot();
    git(shop, ["switch", "-q", "-c", "side"]);
    expect(compareSnapshots(afterCommit, await snapshot())[0].fields.map((field) => field.field)).toEqual(expect.arrayContaining(["branch", "branches"]));
  });

  it("reports a new worktree with the worktrees field", async () => {
    const before = await snapshot();
    git(join(root, "codebases", "shop"), ["worktree", "add", "-q", "-b", "feature", join(base, "shop-feature")]);
    const fields = compareSnapshots(before, await snapshot())[0].fields.map((field) => field.field);
    expect(fields).toEqual(expect.arrayContaining(["worktrees", "branches"]));
  });

  it("reports a repository that appeared", async () => {
    const before = await snapshot();
    await initRepository(join(root, "codebases", "fresh"));
    expect(compareSnapshots(before, await snapshot())).toMatchObject([{ repository: "codebases/fresh", fields: [{ field: "repository", after: "present" }] }]);
  });

  it("reports a fetch that adds remote refs as clean", async () => {
    const upstream = join(base, "upstream.git");
    git(base, ["init", "-q", "--bare", "-b", "main", upstream]);
    const shop = join(root, "codebases", "shop");
    git(shop, ["remote", "add", "origin", upstream]);
    git(shop, ["push", "-q", "origin", "main"]);
    git(shop, ["fetch", "-q"]);

    const before = await snapshot();
    const other = join(base, "other");
    git(base, ["clone", "-q", upstream, other]);
    await writeFile(join(other, "new.txt"), "n");
    git(other, ["add", "-A"]);
    git(other, ["commit", "-q", "-m", "elsewhere"]);
    git(other, ["push", "-q", "origin", "main"]);
    git(other, ["push", "-q", "origin", "main:refs/heads/topic"]);

    const remoteBefore = git(shop, ["for-each-ref", "refs/remotes"]);
    git(shop, ["fetch", "-q"]);
    expect(git(shop, ["for-each-ref", "refs/remotes"])).not.toBe(remoteBefore);
    expect(compareSnapshots(before, await snapshot())).toEqual([]);
  });
});
