import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeRefusal, readChanges, type Change } from "../utils/repository-change";

const roots: string[] = [];

function git(folder: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

function makeRepository(root: string, name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  return folder;
}

function commitAll(folder: string, message: string): string {
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", message);
  return git(folder, "rev-parse", "HEAD").trim();
}

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "what-changed-change-")));
  roots.push(root);
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fileOf = (change: Change, path: string) => change.files.find((file) => file.path === path)!;

describe("readChanges", () => {
  it("reads a range of commits with git's own counts", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, "a.ts"), "one\ntwo\nthree\nfour\n");
    writeFileSync(join(folder, "b.ts"), "keep\n");
    const first = commitAll(folder, "first");
    writeFileSync(join(folder, "a.ts"), "one\n2\nthree\nfour\nfive\n");
    writeFileSync(join(folder, "c.ts"), "new\nfile\n");
    const last = commitAll(folder, "second");

    const [change] = await readChanges([{ folder, from: first, to: last }], root);
    expect(change.from).toBe(first);
    expect(change.to).toBe(last);
    expect(change.files.map((file) => file.path)).toEqual(["a.ts", "c.ts"]);

    const numstat = git(folder, "diff", "--numstat", first, last).trim().split("\n").map((row) => row.split("\t"));
    for (const [added, removed, path] of numstat) {
      expect(fileOf(change, path).added).toBe(Number(added));
      expect(fileOf(change, path).removed).toBe(Number(removed));
    }
    const lines = fileOf(change, "a.ts").lines;
    expect(lines.map((line) => `${line.kind[0]}${line.before ?? "-"}:${line.after ?? "-"}`)).toEqual([
      "u1:1",
      "r2:-",
      "a-:2",
      "u3:3",
      "u4:4",
      "a-:5",
    ]);
    expect(lines.map((line) => line.text)).toEqual(["one", "two", "2", "three", "four", "five"]);
    expect(fileOf(change, "c.ts").status).toBe("added");
  });

  it("reads staged, unstaged and new files together and leaves an ignored one out", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, ".gitignore"), "ignored.log\n");
    writeFileSync(join(folder, "staged.ts"), "a\n");
    writeFileSync(join(folder, "unstaged.ts"), "a\n");
    const from = commitAll(folder, "base");
    writeFileSync(join(folder, "staged.ts"), "a\nb\n");
    git(folder, "add", "staged.ts");
    writeFileSync(join(folder, "unstaged.ts"), "z\n");
    writeFileSync(join(folder, "fresh.ts"), "x\ny\nz\n");
    writeFileSync(join(folder, "ignored.log"), "noise\n");

    const [change] = await readChanges([{ folder, from }], root);
    expect(change.to).toBeNull();
    expect(change.files.map((file) => file.path)).toEqual(["fresh.ts", "staged.ts", "unstaged.ts"]);
    expect(fileOf(change, "fresh.ts")).toMatchObject({ added: 3, removed: 0, status: "added" });
    expect(fileOf(change, "staged.ts")).toMatchObject({ added: 1, removed: 0 });
    expect(fileOf(change, "unstaged.ts")).toMatchObject({ added: 1, removed: 1 });
  });

  it("reads a renamed, a deleted and a binary file", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    const body = Array.from({ length: 20 }, (_, at) => `line ${at}`).join("\n") + "\n";
    writeFileSync(join(folder, "old-name.ts"), body);
    writeFileSync(join(folder, "gone.ts"), "bye\nnow\n");
    writeFileSync(join(folder, "image.bin"), Buffer.from([0, 1, 2, 3]));
    const from = commitAll(folder, "base");
    git(folder, "mv", "old-name.ts", "new-name.ts");
    writeFileSync(join(folder, "new-name.ts"), body.replace("line 3", "line three"));
    rmSync(join(folder, "gone.ts"));
    writeFileSync(join(folder, "image.bin"), Buffer.from([0, 9, 9, 9, 9]));
    writeFileSync(join(folder, "fresh.bin"), Buffer.from([0, 7]));

    const [change] = await readChanges([{ folder, from }], root);
    expect(fileOf(change, "new-name.ts")).toMatchObject({ earlierPath: "old-name.ts", status: "renamed", added: 1, removed: 1 });
    expect(fileOf(change, "gone.ts")).toMatchObject({ status: "deleted", added: 0, removed: 2 });
    expect(fileOf(change, "gone.ts").lines.every((line) => line.kind === "removed")).toBe(true);
    expect(fileOf(change, "image.bin")).toMatchObject({ binary: true, lines: [] });
    expect(fileOf(change, "fresh.bin")).toMatchObject({ binary: true, lines: [] });
  });

  it("keeps a file with no newline at its end and counts it as git does", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, "tail.txt"), "a\nb");
    const from = commitAll(folder, "base");
    writeFileSync(join(folder, "tail.txt"), "a\nc");
    writeFileSync(join(folder, "fresh.txt"), "only");

    const [change] = await readChanges([{ folder, from }], root);
    expect(fileOf(change, "tail.txt")).toMatchObject({ added: 1, removed: 1 });
    expect(fileOf(change, "tail.txt").lines.map((line) => line.text)).toEqual(["a", "b", "c"]);
    expect(fileOf(change, "fresh.txt")).toMatchObject({ added: 1, removed: 0 });
    expect(fileOf(change, "fresh.txt").lines.map((line) => line.text)).toEqual(["only"]);
  });

  it("reads paths with a space and an accent", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, "keep.txt"), "x\n");
    const from = commitAll(folder, "base");
    mkdirSync(join(folder, "my folder"));
    writeFileSync(join(folder, "my folder", "café é.ts"), "one\n");
    writeFileSync(join(folder, "keep.txt"), "y\n");

    const [change] = await readChanges([{ folder, from }], root);
    expect(change.files.map((file) => file.path)).toEqual(["keep.txt", "my folder/café é.ts"]);
    expect(fileOf(change, "my folder/café é.ts").added).toBe(1);
  });

  it("reads two repositories and a linked worktree apart", async () => {
    const root = makeRoot();
    const first = makeRepository(root, "first");
    const second = makeRepository(root, "second");
    writeFileSync(join(first, "f.ts"), "1\n");
    writeFileSync(join(second, "s.ts"), "1\n");
    const firstBase = commitAll(first, "base");
    const secondBase = commitAll(second, "base");
    const linked = join(root, "linked");
    git(first, "worktree", "add", "-q", "--no-track", "-b", "side", linked);
    writeFileSync(join(first, "f.ts"), "1\n2\n");
    writeFileSync(join(second, "s.ts"), "2\n");
    writeFileSync(join(linked, "extra.ts"), "e\n");

    const changes = await readChanges(
      [
        { folder: first, from: firstBase },
        { folder: second, from: secondBase },
        { folder: linked, from: firstBase },
      ],
      root,
    );
    expect(changes.map((change) => change.files.map((file) => file.path))).toEqual([["f.ts"], ["s.ts"], ["extra.ts"]]);
    expect(changes.map((change) => change.folder)).toEqual([first, second, linked]);
  });

  it("refuses a folder outside the codebases folder, not at a top, a missing commit, all at once", async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, "f.ts"), "1\n");
    const from = commitAll(folder, "base");
    mkdirSync(join(folder, "inner"));
    const stranger = makeRepository(outside, "stranger");

    const failure = await readChanges(
      [
        { folder: stranger, from },
        { folder: join(folder, "inner"), from },
        { folder, from: "deadbeef" },
        { folder, from, to: "cafebabe" },
        { folder: join(root, "missing"), from },
      ],
      root,
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(ChangeRefusal);
    expect(failure.problems).toEqual([
      `${stranger} is not the codebases folder or a folder below it`,
      `${join(folder, "inner")} is not the top of a repository or worktree`,
      `deadbeef is not a commit in ${folder}`,
      `cafebabe is not a commit in ${folder}`,
      `${join(root, "missing")} does not exist`,
    ]);
  });

  it("accepts the codebases folder itself as a repository", async () => {
    const root = makeRoot();
    git(root, "init", "-q", "-b", "main");
    writeFileSync(join(root, "f.ts"), "1\n");
    const from = commitAll(root, "base");
    writeFileSync(join(root, "f.ts"), "2\n");
    const [change] = await readChanges([{ folder: root, from }], root);
    expect(change.files).toHaveLength(1);
  });

  it("leaves the status and the index of the repository as they were", async () => {
    const root = makeRoot();
    const folder = makeRepository(root, "app");
    writeFileSync(join(folder, "a.ts"), "1\n");
    writeFileSync(join(folder, "b.ts"), "1\n");
    const from = commitAll(folder, "base");
    writeFileSync(join(folder, "a.ts"), "2\n");
    git(folder, "add", "a.ts");
    writeFileSync(join(folder, "b.ts"), "3\n");
    writeFileSync(join(folder, "c.ts"), "new\n");

    const before = { status: git(folder, "status", "--porcelain=v2"), index: readFileSync(join(folder, ".git", "index")) };
    await readChanges([{ folder, from }], root);
    const after = { status: git(folder, "status", "--porcelain=v2"), index: readFileSync(join(folder, ".git", "index")) };
    expect(after.status).toBe(before.status);
    expect(after.index.equals(before.index)).toBe(true);
  });
});
