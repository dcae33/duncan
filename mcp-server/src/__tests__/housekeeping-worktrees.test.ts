import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProjectRepositories, inventoryWorktrees, measureContainment, shellQuote, type WorktreeReport } from "../housekeeping/worktrees";
import { git } from "./helpers/benchmark-fixture";

let base: string;
let project: string;
let repository: string;
let worktreesDir: string;

const LATER = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);

const BODY = ["export function greet(name: string): string {", "  return `Hello ${name}`;", "}", ""].join("\n");

async function commitFile(directory: string, path: string, content: string, message: string): Promise<string> {
  await mkdir(join(directory, path, ".."), { recursive: true });
  await writeFile(join(directory, path), content);
  git(directory, ["add", "-A"]);
  git(directory, ["commit", "-q", "-m", message]);
  return git(directory, ["rev-parse", "HEAD"]).trim();
}

/** Point origin/main (and origin/HEAD) at main's tip, as a fetch would, without any remote. */
function publishMain(): void {
  git(repository, ["update-ref", "refs/remotes/origin/main", git(repository, ["rev-parse", "main"]).trim()]);
  git(repository, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
}

function addWorktree(name: string, branch: string): string {
  const path = join(worktreesDir, name, "app");
  git(repository, ["worktree", "add", "-q", "-b", branch, path, "main"]);
  return path;
}

const byName = (worktrees: WorktreeReport[], name: string): WorktreeReport => {
  const found = worktrees.find((worktree) => worktree.path.includes(`/${name}/`) || worktree.path.endsWith(`/${name}`));
  if (found === undefined) throw new Error(`no worktree ${name}`);
  return found;
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "housekeeping-worktrees-"));
  project = join(base, "codebases", "shop");
  repository = join(project, "app");
  worktreesDir = join(project, ".worktrees");
  await mkdir(repository, { recursive: true });
  git(repository, ["init", "-q", "-b", "main"]);
  await commitFile(repository, "src/greet.ts", BODY, "first");
  publishMain();
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("finding repositories", () => {
  it("lists repositories one level inside the project and folds a linked worktree into its repository", async () => {
    addWorktree("feature", "feature");
    await mkdir(join(project, "notes"), { recursive: true });
    expect(await findProjectRepositories(project)).toEqual({ app: repository });
  });

  it("takes the project directory itself when it is the repository", async () => {
    expect(await findProjectRepositories(repository)).toEqual({ ".": repository });
  });
});

describe("worktree verdicts", () => {
  it("never proposes the main checkout for removal", async () => {
    const { worktrees } = await inventoryWorktrees(project, { now: LATER });
    const main = worktrees.find((worktree) => worktree.mainCheckout);
    expect(main?.path).toBe(repository);
    expect(main?.verdict).toBe("in-use");
    expect(main?.commands).toEqual([]);
  });

  it("reports a clean worktree whose HEAD is in origin/main as removable, with the remove and branch delete commands", async () => {
    const path = addWorktree("merged", "fix/merged");
    await commitFile(path, "src/greet.ts", BODY.replace("Hello", "Hi"), "fix");
    git(repository, ["merge", "-q", "--ff-only", "fix/merged"]);
    publishMain();
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "merged");
    expect(report).toMatchObject({ verdict: "removable", inDefaultBranch: true, defaultBranch: "origin/main", dirtyFiles: 0, branch: "fix/merged", branchOnRemote: false, mainCheckout: false });
    expect(report.commands).toEqual([`git -C ${repository} worktree remove ${path}`, `rmdir ${join(worktreesDir, "merged")}`, `git -C ${repository} branch -d fix/merged`]);
  });

  it("reports a worktree whose staged change a later commit on main holds as contained, naming the commit and forcing the removal", async () => {
    const path = addWorktree("superseded", "fix/superseded");
    const changed = BODY.replace("Hello", "Hello there");
    await writeFile(join(path, "src/greet.ts"), changed);
    await writeFile(join(path, "src/extra.ts"), "export const extra = 1;\n");
    git(path, ["add", "-A"]);
    await commitFile(repository, "src/other.ts", "export const other = 2;\n", "unrelated");
    await writeFile(join(repository, "src/extra.ts"), "export const extra = 1;\n");
    const holder = await commitFile(repository, "src/greet.ts", changed, "the same change, landed elsewhere");
    publishMain();
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "superseded");
    expect(report.verdict).toBe("contained");
    expect(report.containedIn).toBe(holder);
    expect(report.dirtyFiles).toBe(2);
    expect(report.reason).toContain("2 identical");
    expect(report.commands[0]).toBe(`git -C ${repository} worktree remove --force ${path}`);
    expect(report.commands[1]).toBe(`rmdir ${join(worktreesDir, "superseded")}`);
    expect(report.commands[2]).toBe(`git -C ${repository} branch -d fix/superseded`);
  });

  it("holds a change that a later commit took and extended, as 82020f9 took contact-email-matches-api", async () => {
    const path = addWorktree("extended", "fix/extended");
    const lines = Array.from({ length: 12 }, (_, index) => `export const value${index} = ${index};`);
    await writeFile(join(path, "src/values.ts"), `${lines.join("\n")}\n`);
    git(path, ["add", "-A"]);
    const extended = [...lines.slice(0, 11), "export const value11 = 11; // renamed later", "export const value12 = 12;"];
    const holder = await commitFile(repository, "src/values.ts", `${extended.join("\n")}\n`, "values, extended");
    publishMain();
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "extended");
    expect(report.verdict).toBe("contained");
    expect(report.containedIn).toBe(holder);
    expect(report.reason).toContain("1 with their changed lines there, 1 line not found verbatim");
  });

  it("reports a worktree with new work as having unmerged work, with no commands", async () => {
    const path = addWorktree("new-work", "feat/new-work");
    await commitFile(path, "src/new.ts", "export const fresh = true;\n", "new work");
    await writeFile(join(path, "src/greet.ts"), BODY.replace("Hello", "Howdy"));
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "new-work");
    expect(report).toMatchObject({ verdict: "unmerged-work", inDefaultBranch: false, containedIn: null, dirtyFiles: 1, commands: [] });
    expect(report.reason).toContain("2 of 2 changed files not found in origin/main");
  });

  it("does not take a commit that changed a file differently for one that holds the change", async () => {
    const path = addWorktree("diverged", "fix/diverged");
    await writeFile(join(path, "src/greet.ts"), BODY.replace("Hello", "Bonjour"));
    await commitFile(repository, "src/greet.ts", BODY.replace("Hello", "Hola"), "a different change");
    publishMain();
    expect(byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "diverged").verdict).toBe("unmerged-work");
  });

  it("reports a squash-merged branch as contained and deletes its branch with -D", async () => {
    const path = addWorktree("squashed", "feat/squashed");
    await commitFile(path, "src/a.ts", "export const a = 1;\n", "a");
    await commitFile(path, "src/b.ts", "export const b = 2;\n", "b");
    await writeFile(join(repository, "src/a.ts"), "export const a = 1;\n");
    const squash = await commitFile(repository, "src/b.ts", "export const b = 2;\n", "squashed");
    publishMain();
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "squashed");
    expect(report).toMatchObject({ verdict: "contained", inDefaultBranch: false, containedIn: squash });
    expect(report.commands).toEqual([`git -C ${repository} worktree remove ${path}`, `rmdir ${join(worktreesDir, "squashed")}`, `git -C ${repository} branch -D feat/squashed`]);
  });

  it("calls a worktree changed in the last 24 hours in use", async () => {
    addWorktree("fresh", "fix/fresh");
    const report = byName((await inventoryWorktrees(project, { now: new Date() })).worktrees, "fresh");
    expect(report.verdict).toBe("in-use");
    expect(report.reason).toMatch(/^changed \d+ h ago$/);
    expect(report.commands).toEqual([]);
  });

  it("calls a worktree a process works in in use", async () => {
    const path = addWorktree("served", "fix/served");
    const report = byName((await inventoryWorktrees(project, { now: LATER, processes: [{ pid: 4242, cwd: join(path, "src"), command: "node server.js" }] })).worktrees, "served");
    expect(report.verdict).toBe("in-use");
    expect(report.reason).toBe("process 4242 (node server.js) works in it");
  });

  it("proposes a prune for a worktree whose directory is gone", async () => {
    const path = addWorktree("gone", "fix/gone");
    await rm(path, { recursive: true, force: true });
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "gone");
    expect(report.verdict).toBe("removable");
    expect(report.commands).toEqual([`git -C ${repository} worktree prune`]);
    expect((await inventoryWorktrees(project, { now: LATER })).emptyFolders.map((folder) => folder.commands)).toEqual([[`rmdir ${join(worktreesDir, "gone")}`]]);
  });

  it("judges against local main when there is no remote-tracking ref", async () => {
    git(repository, ["update-ref", "-d", "refs/remotes/origin/HEAD"]);
    git(repository, ["update-ref", "-d", "refs/remotes/origin/main"]);
    addWorktree("local", "fix/local");
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "local");
    expect(report).toMatchObject({ verdict: "removable", defaultBranch: "main", branchOnRemote: null });
  });

  it("reports whether the branch has a remote-tracking ref", async () => {
    addWorktree("pushed", "fix/pushed");
    git(repository, ["update-ref", "refs/remotes/origin/fix/pushed", git(repository, ["rev-parse", "fix/pushed"]).trim()]);
    expect(byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "pushed").branchOnRemote).toBe(true);
  });

  it("changes nothing in the repository it reads", async () => {
    const path = addWorktree("watched", "fix/watched");
    await writeFile(join(path, "src/greet.ts"), BODY.replace("Hello", "Hey"));
    git(path, ["add", "-A"]);
    const before = [git(repository, ["for-each-ref"]), git(path, ["status", "--porcelain"]), git(repository, ["worktree", "list", "--porcelain"])];
    await inventoryWorktrees(project, { now: LATER });
    expect([git(repository, ["for-each-ref"]), git(path, ["status", "--porcelain"]), git(repository, ["worktree", "list", "--porcelain"])]).toEqual(before);
  });
});

describe("a default branch that is neither main nor master", () => {
  let trunkProject: string;
  let trunk: string;

  /** A repository whose only branch is trunk, without any remote. */
  async function makeTrunkRepository(): Promise<void> {
    trunkProject = join(base, "codebases", "billing");
    trunk = join(trunkProject, "app");
    await mkdir(trunk, { recursive: true });
    git(trunk, ["init", "-q", "-b", "trunk"]);
    await commitFile(trunk, "src/greet.ts", BODY, "first");
    git(trunk, ["worktree", "add", "-q", "-b", "fix/old", join(trunkProject, ".worktrees", "old", "app"), "trunk"]);
  }

  it("judges against the branch of the main checkout when nothing else is found", async () => {
    await makeTrunkRepository();
    const report = byName((await inventoryWorktrees(trunkProject, { now: LATER })).worktrees, "old");
    expect(report).toMatchObject({ verdict: "removable", defaultBranch: "trunk" });
  });

  /** The main checkout on a branch only this clone has, made from trunk, which origin holds. */
  async function checkOutLocalOnlyBranch(): Promise<void> {
    await makeTrunkRepository();
    git(trunk, ["update-ref", "refs/remotes/origin/trunk", git(trunk, ["rev-parse", "trunk"]).trim()]);
    git(trunk, ["checkout", "-q", "-b", "release"]);
  }

  it("never lists a branch origin holds as merged when the yardstick is a branch only this clone has", async () => {
    await checkOutLocalOnlyBranch();
    git(trunk, ["branch", "fix/local"]);
    const { worktrees, branches } = await inventoryWorktrees(trunkProject, { now: LATER });
    expect(byName(worktrees, "old").defaultBranch).toBe("release");
    expect(branches.map((branch) => branch.branch)).toEqual(["fix/local"]);
  });

  it("removes a worktree but keeps its branch when origin holds it and the yardstick is a branch only this clone has", async () => {
    await checkOutLocalOnlyBranch();
    git(trunk, ["update-ref", "refs/remotes/origin/fix/old", git(trunk, ["rev-parse", "fix/old"]).trim()]);
    const report = byName((await inventoryWorktrees(trunkProject, { now: LATER })).worktrees, "old");
    expect(report.verdict).toBe("removable");
    expect(report.commands.filter((line) => line.includes(" branch "))).toEqual([]);
    expect(report.commands[0]).toContain(" worktree remove ");
  });

  it("names the upstream of the main checkout's branch when it has one", async () => {
    await makeTrunkRepository();
    const remote = join(base, "remote.git");
    git(base, ["init", "-q", "--bare", remote]);
    git(trunk, ["remote", "add", "origin", remote]);
    git(trunk, ["push", "-q", "-u", "origin", "trunk"]);
    const report = byName((await inventoryWorktrees(trunkProject, { now: LATER })).worktrees, "old");
    expect(report).toMatchObject({ verdict: "removable", defaultBranch: "origin/trunk" });
  });

  it("gives no candidate for a main checkout on a detached head", async () => {
    await makeTrunkRepository();
    git(trunk, ["checkout", "-q", "--detach"]);
    const report = byName((await inventoryWorktrees(trunkProject, { now: LATER })).worktrees, "old");
    expect(report.verdict).toBe("unknown");
    expect(report.reason).toContain("no default branch found (tried the defaultBranch input, origin/HEAD, origin/main, origin/master, main, master and the branch of the main checkout)");
  });

  it("judges against the branch the input names, before every candidate", async () => {
    await commitFile(repository, "src/extra.ts", "export const extra = 1;\n", "second");
    git(repository, ["branch", "develop", "main"]);
    addWorktree("behind", "fix/behind");
    const named = byName((await inventoryWorktrees(project, { now: LATER, defaultBranch: "develop" })).worktrees, "behind");
    expect(named).toMatchObject({ defaultBranch: "develop", verdict: "removable" });
    const usual = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "behind");
    expect(usual.defaultBranch).toBe("origin/main");
  });

  it("refuses an input naming a branch that does not exist, and judges nothing", async () => {
    addWorktree("any", "fix/any");
    await expect(inventoryWorktrees(project, { now: LATER, defaultBranch: "nowhere" })).rejects.toThrow(/Unknown defaultBranch: nowhere/);
  });

  it("still judges a repository with main against origin/HEAD, whatever its main checkout is on", async () => {
    git(repository, ["checkout", "-q", "-b", "elsewhere"]);
    addWorktree("usual", "fix/usual");
    const report = byName((await inventoryWorktrees(project, { now: LATER })).worktrees, "usual");
    expect(report).toMatchObject({ defaultBranch: "origin/main", verdict: "removable" });
  });
});

describe("emptied worktree folders", () => {
  it("lists an empty .worktrees/{name}/ folder with its rmdir, and leaves out one that holds anything", async () => {
    await mkdir(join(worktreesDir, "left-behind"), { recursive: true });
    await mkdir(join(worktreesDir, "notes"), { recursive: true });
    await writeFile(join(worktreesDir, "notes", "todo.md"), "keep\n");
    const { emptyFolders } = await inventoryWorktrees(project, { now: LATER });
    expect(emptyFolders).toEqual([
      { path: join(worktreesDir, "left-behind"), reason: "empty, left by a worktree removal", commands: [`rmdir ${join(worktreesDir, "left-behind")}`] },
    ]);
  });

  it("gives no rmdir after a removal when the folder also holds a second repository's worktree", async () => {
    const path = addWorktree("shared", "fix/shared");
    await commitFile(path, "src/greet.ts", BODY.replace("Hello", "Hi"), "fix");
    git(repository, ["merge", "-q", "--ff-only", "fix/shared"]);
    publishMain();
    const api = join(project, "api");
    await mkdir(api, { recursive: true });
    git(api, ["init", "-q", "-b", "main"]);
    await commitFile(api, "src/index.ts", "export const api = 1;\n", "first");
    git(api, ["worktree", "add", "-q", "-b", "fix/shared", join(worktreesDir, "shared", "api"), "main"]);
    const { worktrees, emptyFolders } = await inventoryWorktrees(project, { now: LATER });
    const report = worktrees.find((worktree) => worktree.path === path);
    expect(report?.verdict).toBe("removable");
    expect(report?.commands).toEqual([`git -C ${repository} worktree remove ${path}`, `git -C ${repository} branch -d fix/shared`]);
    expect(emptyFolders).toEqual([]);
  });

  it("gives no rmdir for a worktree outside .worktrees/", async () => {
    const path = join(project, "elsewhere", "app");
    git(repository, ["worktree", "add", "-q", "-b", "fix/elsewhere", path, "main"]);
    const report = (await inventoryWorktrees(project, { now: LATER })).worktrees.find((worktree) => worktree.path === path);
    expect(report?.verdict).toBe("removable");
    expect(report?.commands.some((line) => line.startsWith("rmdir"))).toBe(false);
  });
});

describe("merged branches with no worktree", () => {
  it("lists a merged branch and leaves out an unmerged one, the default branch and checked-out ones", async () => {
    git(repository, ["branch", "fix/done"]);
    git(repository, ["checkout", "-q", "-b", "feat/open"]);
    await commitFile(repository, "src/open.ts", "export const open = 1;\n", "open");
    git(repository, ["checkout", "-q", "main"]);
    addWorktree("busy", "fix/busy");
    const { branches } = await inventoryWorktrees(project, { now: LATER });
    expect(branches.map((branch) => branch.branch)).toEqual(["fix/done"]);
    expect(branches[0]).toMatchObject({ repository: "app", defaultBranch: "origin/main", branchOnRemote: false, commands: [`git -C ${repository} branch -d fix/done`] });
  });
});

describe("measuring containment", () => {
  it("counts the changed lines a later version lacks, in both directions", () => {
    const original = "a\nb\nc\n";
    expect(measureContainment(original, "a\nb\nc\nd\n", "a\nb\nc\nd\ne\n")).toEqual({ changed: 1, missing: 0 });
    expect(measureContainment(original, "a\nc\n", "a\nc\nz\n")).toEqual({ changed: 1, missing: 0 });
    expect(measureContainment(original, "a\nc\n", "a\nb\nc\n")).toEqual({ changed: 1, missing: 1 });
    expect(measureContainment(null, "x\ny\n", "x\n")).toEqual({ changed: 2, missing: 1 });
  });
});

describe("quoting", () => {
  it("leaves plain paths bare and quotes the rest", () => {
    expect(shellQuote("/home/dev/codebases/shop/.worktrees/a-b/shop-frontend")).toBe("/home/dev/codebases/shop/.worktrees/a-b/shop-frontend");
    expect(shellQuote("it's here")).toBe(`'it'\\''s here'`);
  });
});
