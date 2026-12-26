import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { keepWrittenAndClear, makeReviewerCopy, ReviewCopyError, writtenFiles } from "../review/copy";

let root: string;
let repository: string;
let copyFolder: string;

// A file the repository keeps out of git and that holds something private.
const PRIVATE_FILE = "private-values.local";

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "review-change-copy-")));
  repository = join(root, "repository");
  copyFolder = join(root, "scratch", "copy");
  mkdirSync(repository);
  git("init", "-q", "-b", "main");
  put(join(repository, ".gitignore"), `node_modules/\ndist/\n${PRIVATE_FILE}\n`);
  put(join(repository, "package.json"), "{}\n");
  put(join(repository, "app", "package.json"), "{}\n");
  put(join(repository, "app", "kept.ts"), "kept\n");
  put(join(repository, "app", "changed.ts"), "before\n");
  put(join(repository, "app", "deleted.ts"), "gone soon\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  put(join(repository, "app", "changed.ts"), "after\n");
  rmSync(join(repository, "app", "deleted.ts"));
  put(join(repository, "app", "untracked.ts"), "new\n");
  put(join(repository, "app", "dist", "out.js"), "built\n");
  put(join(repository, PRIVATE_FILE), "value=1\n");
  put(join(repository, "node_modules", "left-pad", "index.js"), "pad\n");
  put(join(repository, "app", "node_modules", "inner", "index.js"), "inner\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the reviewer's copy", () => {
  it("holds tracked, changed and untracked files, and no ignored or deleted one", async () => {
    await makeReviewerCopy(repository, copyFolder);
    const read = (path: string): string => readFileSync(join(copyFolder, path), "utf-8");
    expect(read("app/kept.ts")).toBe("kept\n");
    expect(read("app/changed.ts")).toBe("after\n");
    expect(read("app/untracked.ts")).toBe("new\n");
    expect(read(".gitignore")).toContain("node_modules/");
    for (const absent of ["app/deleted.ts", "app/dist/out.js", PRIVATE_FILE]) expect(existsSync(join(copyFolder, absent))).toBe(false);
  });

  it("links the installed packages at the top and in a package, and does not copy them", async () => {
    await makeReviewerCopy(repository, copyFolder);
    for (const folder of ["node_modules", "app/node_modules"]) {
      expect(lstatSync(join(copyFolder, folder)).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(copyFolder, folder))).toBe(join(repository, folder));
    }
    expect(readFileSync(join(copyFolder, "node_modules", "left-pad", "index.js"), "utf-8")).toBe("pad\n");
  });

  it("adds no worktree entry, ref or file to the repository", async () => {
    const before = [git("worktree", "list"), git("for-each-ref"), git("status", "--porcelain")];
    await makeReviewerCopy(repository, copyFolder);
    expect([git("worktree", "list"), git("for-each-ref"), git("status", "--porcelain")]).toEqual(before);
    expect(existsSync(join(copyFolder, ".git"))).toBe(false);
  });

  it("keeps the files a session added or changed, with their paths, and removes the copy", async () => {
    const copy = await makeReviewerCopy(repository, copyFolder);
    put(join(copyFolder, "app", "proof.test.ts"), "a test\n");
    put(join(copyFolder, "app", "kept.ts"), "edited\n");
    put(join(copyFolder, "node_modules", "left-pad", "ignored-write.js"), "through the link\n");
    // What a build the reviewer ran left behind is ignored by the repository, and is not the reviewer's writing.
    put(join(copyFolder, "dist", "built.js"), "left by a build\n");
    expect(await writtenFiles(copy)).toEqual(["app/kept.ts", "app/proof.test.ts"]);
    const keepFolder = join(root, "reviews", "demo", "one.kept");
    expect(await keepWrittenAndClear(copy, keepFolder)).toEqual(["app/kept.ts", "app/proof.test.ts"]);
    expect(readFileSync(join(keepFolder, "app", "proof.test.ts"), "utf-8")).toBe("a test\n");
    expect(readFileSync(join(keepFolder, "app", "kept.ts"), "utf-8")).toBe("edited\n");
    expect(existsSync(copyFolder)).toBe(false);
    expect(existsSync(join(repository, "node_modules", "left-pad", "index.js"))).toBe(true);
  });

  it("keeps nothing and removes the copy when the session wrote nothing", async () => {
    const copy = await makeReviewerCopy(repository, copyFolder);
    expect(await keepWrittenAndClear(copy, join(root, "none.kept"))).toEqual([]);
    expect(existsSync(copyFolder)).toBe(false);
    expect(existsSync(join(root, "none.kept"))).toBe(false);
  });

  it("refuses a folder that exists, and leaves what was there alone", async () => {
    mkdirSync(copyFolder, { recursive: true });
    writeFileSync(join(copyFolder, "mine"), "x");
    await expect(makeReviewerCopy(repository, copyFolder)).rejects.toThrow(ReviewCopyError);
    await expect(makeReviewerCopy(repository, copyFolder)).rejects.toThrow("the folder exists");
    expect(readFileSync(join(copyFolder, "mine"), "utf-8")).toBe("x");
  });

  it("leaves nothing half-made when the copy fails", async () => {
    await expect(makeReviewerCopy(join(root, "not-a-repository"), copyFolder)).rejects.toThrow(ReviewCopyError);
    expect(existsSync(copyFolder)).toBe(false);
  });
});

describe("what a session leaves in its copy that is no file", () => {
  it("keeps the files, follows no link and opens no pipe, and keeps a line for what is no file and names it", async () => {
    const copy = await makeReviewerCopy(repository, copyFolder);
    put(join(root, "secret", "value.txt"), "not for the record\n");
    symlinkSync(join(root, "secret"), join(copy.folder, "to-folder"));
    symlinkSync(join(root, "secret", "value.txt"), join(copy.folder, "to-file"));
    rmSync(join(copy.folder, "app", "kept.ts"));
    symlinkSync(join(root, "secret", "value.txt"), join(copy.folder, "app", "kept.ts"));
    execFileSync("mkfifo", [join(copy.folder, "pipe")]);
    put(join(copy.folder, "app", "proof.test.ts"), "proof\n");
    const keepFolder = join(root, "out.kept");
    const notKept: string[] = [];

    const kept = await keepWrittenAndClear(copy, keepFolder, notKept);
    expect(kept.sort()).toEqual(["app/kept.ts", "app/proof.test.ts", "pipe", "to-file", "to-folder"]);
    expect(notKept.sort()).toEqual(["app/kept.ts", "pipe", "to-file", "to-folder"]);
    expect(readFileSync(join(keepFolder, "to-file"), "utf-8")).toContain("which was not followed");
    expect(kept.map((path) => readFileSync(join(keepFolder, path), "utf-8")).join("")).not.toContain("not for the record");
    expect(existsSync(copyFolder)).toBe(false);
    expect(readFileSync(join(root, "secret", "value.txt"), "utf-8")).toBe("not for the record\n");
  });
});
