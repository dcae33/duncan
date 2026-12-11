import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ChangeError, changedPaths, diffStates, readChange, readState } from "../tests-for/change";
import { emptyMemory, passedFile, readPassed, updatePassed, writePassed } from "../tests-for/passed";
import { commitAll, git, makeRepository, makeRoot, put, removeRoots } from "./tests-for-fixture";
import { readFileSync, writeFileSync } from "node:fs";

afterAll(removeRoots);

function repositoryWithCommit(): string {
  const folder = makeRepository(makeRoot("tests-for-change"));
  put(folder, "src/a.ts", "export const a = 1;\n");
  put(folder, "src/b.ts", "export const b = 1;\n");
  put(folder, ".gitignore", "ignored/\n");
  commitAll(folder, "base");
  return folder;
}

const shape = (change: { added: string[]; changed: string[]; removed: string[] }) => ({ added: change.added, changed: change.changed, removed: change.removed });

describe("the state of a repository", () => {
  it("hashes the files git tracks or sees as new and leaves the ignored ones out", async () => {
    const folder = repositoryWithCommit();
    put(folder, "src/new.ts", "new\n");
    put(folder, "ignored/x.ts", "x\n");
    const state = await readState(folder);
    expect(Object.keys(state).sort()).toEqual([".gitignore", "src/a.ts", "src/b.ts", "src/new.ts"]);
  });

  it("holds a path with a space", async () => {
    const folder = repositoryWithCommit();
    put(folder, "my docs/read me.md", "hello\n");
    expect(Object.keys(await readState(folder))).toContain("my docs/read me.md");
  });

  it("leaves a nested repository and a submodule alone", async () => {
    const folder = repositoryWithCommit();
    const nested = join(folder, "nested");
    mkdirSync(nested);
    git(nested, "init", "-q", "-b", "main");
    put(nested, "inner.ts", "inner\n");
    git(folder, "update-index", "--add", "--cacheinfo", `160000,${commitAllIn(nested)},sub`);
    mkdirSync(join(folder, "sub"));
    const paths = Object.keys(await readState(folder));
    expect(paths.some((path) => path.startsWith("nested") || path.startsWith("sub"))).toBe(false);
  });

  it("changes nothing in the repository, its index included", async () => {
    const folder = repositoryWithCommit();
    put(folder, "src/new.ts", "new\n");
    const before = git(folder, "status", "--porcelain=v2");
    const index = readFileSync(join(folder, ".git", "index"));
    await readState(folder);
    await readChange(folder);
    expect(readFileSync(join(folder, ".git", "index")).equals(index)).toBe(true);
    expect(git(folder, "status", "--porcelain=v2")).toBe(before);
  });

  it("refuses a folder that is not a repository", async () => {
    await expect(readState(makeRoot("tests-for-not-git"))).rejects.toBeInstanceOf(ChangeError);
  });
});

function commitAllIn(folder: string): string {
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "inner");
  return git(folder, "rev-parse", "HEAD").trim();
}

describe("the difference of two states", () => {
  it("names the files added, changed and removed", () => {
    expect(diffStates({ a: "1", b: "1", c: "1" }, { a: "1", b: "2", d: "1" })).toEqual({ added: ["d"], changed: ["b"], removed: ["c"] });
  });
});

describe("the change", () => {
  it("is the difference from the last commit when nothing has passed", async () => {
    const folder = repositoryWithCommit();
    expect(shape(await readChange(folder))).toEqual({ added: [], changed: [], removed: [] });
    put(folder, "src/a.ts", "export const a = 2;\n");
    put(folder, "src/new.ts", "new\n");
    rmSync(join(folder, "src/b.ts"));
    const change = await readChange(folder);
    expect(shape(change)).toEqual({ added: ["src/new.ts"], changed: ["src/a.ts"], removed: ["src/b.ts"] });
    expect(change.basis).toBe("commit");
  });

  it("counts staged files, unstaged files and new files alike", async () => {
    const folder = repositoryWithCommit();
    put(folder, "src/a.ts", "staged\n");
    git(folder, "add", "src/a.ts");
    put(folder, "src/b.ts", "unstaged\n");
    put(folder, "src/c.ts", "untracked\n");
    put(folder, "src/d.ts", "staged new\n");
    git(folder, "add", "src/d.ts");
    expect(shape(await readChange(folder))).toEqual({ added: ["src/c.ts", "src/d.ts"], changed: ["src/a.ts", "src/b.ts"], removed: [] });
  });

  it("does not count an ignored file", async () => {
    const folder = repositoryWithCommit();
    put(folder, "ignored/x.ts", "x\n");
    expect(changedPaths(await readChange(folder))).toEqual([]);
  });

  it("works on a repository with no commit", async () => {
    const folder = makeRepository(makeRoot("tests-for-change"));
    put(folder, "a.ts", "a\n");
    expect(shape(await readChange(folder))).toEqual({ added: ["a.ts"], changed: [], removed: [] });
  });

  it("is the difference from the state that passed, whatever the commits in between", async () => {
    const folder = repositoryWithCommit();
    const passed = await readState(folder);
    put(folder, "src/a.ts", "export const a = 2;\n");
    commitAll(folder, "later");
    put(folder, "src/b.ts", "export const b = 2;\n");
    const change = await readChange(folder, { passed });
    expect(shape(change)).toEqual({ added: [], changed: ["src/a.ts", "src/b.ts"], removed: [] });
    expect(change.basis).toBe("passed");
  });

  it("gives nothing for a file changed and changed back", async () => {
    const folder = repositoryWithCommit();
    const passed = await readState(folder);
    put(folder, "src/a.ts", "something else\n");
    put(folder, "src/a.ts", "export const a = 1;\n");
    expect(changedPaths(await readChange(folder, { passed }))).toEqual([]);
  });

  it("sees a new, a renamed and a deleted file", async () => {
    const folder = repositoryWithCommit();
    const passed = await readState(folder);
    put(folder, "src/new.ts", "new\n");
    renameSync(join(folder, "src/a.ts"), join(folder, "src/renamed.ts"));
    rmSync(join(folder, "src/b.ts"));
    expect(shape(await readChange(folder, { passed }))).toEqual({
      added: ["src/new.ts", "src/renamed.ts"],
      changed: [],
      removed: ["src/a.ts", "src/b.ts"],
    });
  });

  it("sees a link that now points elsewhere", async () => {
    const folder = repositoryWithCommit();
    symlinkSync("a.ts", join(folder, "src/link.ts"));
    const passed = await readState(folder);
    rmSync(join(folder, "src/link.ts"));
    symlinkSync("b.ts", join(folder, "src/link.ts"));
    expect(shape(await readChange(folder, { passed }))).toEqual({ added: [], changed: ["src/link.ts"], removed: [] });
  });

  it("is the files that were named, a missing one as removed", async () => {
    const folder = repositoryWithCommit();
    const change = await readChange(folder, { files: ["src/a.ts", `${folder}/src/b.ts`, "src/gone.ts", "./src/a.ts"] });
    expect(shape(change)).toEqual({ added: [], changed: ["src/a.ts", "src/b.ts"], removed: ["src/gone.ts"] });
    expect(change.basis).toBe("named-files");
  });

  it("refuses a named file outside the repository", async () => {
    const folder = repositoryWithCommit();
    await expect(readChange(folder, { files: ["../x.ts"] })).rejects.toBeInstanceOf(ChangeError);
  });

  it("is what differs since a named commit, the working files included", async () => {
    const folder = repositoryWithCommit();
    const base = git(folder, "rev-parse", "HEAD").trim();
    put(folder, "src/a.ts", "export const a = 2;\n");
    rmSync(join(folder, "src/b.ts"));
    put(folder, "src/c.ts", "c\n");
    commitAll(folder, "second");
    put(folder, "src/d.ts", "d\n");
    const change = await readChange(folder, { since: base });
    expect(shape(change)).toEqual({ added: ["src/c.ts", "src/d.ts"], changed: ["src/a.ts"], removed: ["src/b.ts"] });
    expect(change.basis).toBe("named-commit");
  });

  it("refuses a commit that does not exist", async () => {
    const folder = repositoryWithCommit();
    await expect(readChange(folder, { since: "deadbeef" })).rejects.toBeInstanceOf(ChangeError);
  });
});

describe("what passed", () => {
  it("is kept whole and read back", async () => {
    const root = makeRoot("tests-for-passed");
    expect(await readPassed(root, "shop")).toEqual({});
    await updatePassed(root, "shop", "shop/api", (memory) => ({ ...memory, passed: { at: "2026-01-01T00:00:00.000Z", files: { "a.ts": "1" } } }));
    await updatePassed(root, "shop", "shop/web", (memory) => ({ ...memory, picksSinceWhole: ["x.test.ts"] }));
    const kept = await readPassed(root, "shop");
    expect(kept["shop/api"].passed?.files).toEqual({ "a.ts": "1" });
    expect(kept["shop/web"].picksSinceWhole).toEqual(["x.test.ts"]);
  });

  it.each([["not JSON", "{"], ["another shape", '{"format":1,"packages":3}'], ["another format", '{"format":2,"packages":{}}']])("counts as none when it is %s", async (_name, text) => {
    const root = makeRoot("tests-for-passed");
    await writePassed(root, "shop", { "shop/api": emptyMemory() });
    writeFileSync(passedFile(root, "shop"), text);
    expect(await readPassed(root, "shop")).toEqual({});
    const change = await updatePassed(root, "shop", "shop/api", (memory) => memory);
    expect(change).toEqual(emptyMemory());
  });
});
