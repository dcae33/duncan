import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as fsPromises from "node:fs/promises";
import { keepWrittenAndClear, makeReviewerCopy, type ReviewerCopy } from "../review/copy";
import * as tree from "../utils/remove-tree";

/** What a reviewer wrote is kept as plain files, and nothing is read through a link it left. */

let root: string;
let repository: string;
let outside: string;
let keepFolder: string;
let copy: ReviewerCopy;

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "handed-back-")));
  repository = join(root, "repository");
  outside = join(root, "outside");
  keepFolder = join(root, "kept");
  put(join(outside, "private.txt"), "private words\n");
  put(join(repository, "app", "kept.ts"), "kept\n");
  symlinkSync("kept.ts", join(repository, "app", "own-link"));
  const git = (...words: string[]): void => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...words], { cwd: repository });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "first");
  copy = await makeReviewerCopy(repository, join(root, "copy"));
});
afterEach(() => {
  jest.restoreAllMocks();
  // The system's own rm, which also takes away what is nested past the longest path.
  execFileSync("rm", ["-rf", root]);
});

const written = (path: string): string => join(copy.folder, path);
const kept = (path: string): string => readFileSync(join(keepFolder, path), "utf-8");
const isPlain = (path: string): boolean => lstatSync(join(keepFolder, path)).isFile();

describe("what a reviewer wrote", () => {
  it("is kept as one line in the place of a link, to a private file or a folder", async () => {
    symlinkSync(join(outside, "private.txt"), written("notes.txt"));
    symlinkSync(outside, written("a-folder"));
    put(written("finding.test.ts"), "a test\n");
    expect(await keepWrittenAndClear(copy, keepFolder)).toEqual(["a-folder", "finding.test.ts", "notes.txt"]);
    expect([isPlain("notes.txt"), isPlain("a-folder")]).toEqual([true, true]);
    expect(kept("notes.txt")).toBe(`This was a link to ${join(outside, "private.txt")}, which was not followed.\n`);
    expect(kept("a-folder")).toBe(`This was a link to ${outside}, which was not followed.\n`);
    expect(kept("finding.test.ts")).toBe("a test\n");
    expect(existsSync(copy.folder)).toBe(false);
  });

  it("is kept as before for files, new folders and changed files, and a link the repository had is not the reviewer's", async () => {
    put(written("new/deep/file.ts"), "deep\n");
    put(written("app/kept.ts"), "changed\n");
    put(written("run.sh"), "#!/bin/sh\n");
    chmodSync(written("run.sh"), 0o755);
    expect(await keepWrittenAndClear(copy, keepFolder)).toEqual(["app/kept.ts", "new/deep/file.ts", "run.sh"]);
    expect([kept("app/kept.ts"), kept("new/deep/file.ts")]).toEqual(["changed\n", "deep\n"]);
    expect(statSync(join(keepFolder, "run.sh")).mode & 0o100).toBe(0o100);
  });

  it("goes on past what cannot be kept, which is named: a pipe, a socket, a closed file, and a closed folder is read", async () => {
    execFileSync("mkfifo", [written("a-pipe")]);
    const server = createServer();
    await new Promise<void>((ready) => server.listen(written("a-socket"), ready));
    put(written("closed.txt"), "x\n");
    put(written("shut/inside.txt"), "inside\n");
    put(written("zz-last.txt"), "last\n");
    chmodSync(written("closed.txt"), 0o000);
    chmodSync(written("shut"), 0o000);
    try {
      expect(await keepWrittenAndClear(copy, keepFolder)).toEqual(["a-pipe", "a-socket", "closed.txt", "shut/inside.txt", "zz-last.txt"]);
    } finally {
      server.close();
    }
    for (const path of ["a-pipe", "a-socket"]) expect(kept(path)).toBe("This was no plain file, so it was not read.\n");
    expect(kept("closed.txt")).toMatch(/^This could not be read: EACCES/);
    expect([kept("shut/inside.txt"), kept("zz-last.txt")]).toEqual(["inside\n", "last\n"]);
    expect(existsSync(copy.folder)).toBe(false);
  });

  it("is kept beside a folder nested past the longest path, which is named shortly, and the copy goes", async () => {
    writeFileSync(join(repository, ".git", "info", "exclude"), "*.log\n");
    put(written("finding.test.ts"), "a test\n");
    put(written("build.log"), "ignored\n");
    execFileSync("/bin/sh", ["-c", "exec 2>/dev/null; n=$(printf 'd%.0s' $(seq 1 200)); i=0; while [ $i -lt 30 ]; do mkdir $n && cd $n; i=$((i+1)); done"], { cwd: copy.folder });
    const list = await keepWrittenAndClear(copy, keepFolder);
    expect(list).toEqual(["finding.test.ts", expect.stringMatching(/^d{20}.*\.\.\. \(not kept: .*deeper than a path can name\)$/)]);
    expect(list[1].length).toBeLessThan(250);
    expect(kept("finding.test.ts")).toBe("a test\n");
    expect(existsSync(copy.folder)).toBe(false);
  });

  it("is answered also when the copy cannot be taken away", async () => {
    put(written("finding.test.ts"), "a test\n");
    const stuck = new Error("EBUSY: the stand-in's removal failed");
    jest.spyOn(jest.requireActual<typeof fsPromises>("node:fs/promises"), "rm").mockRejectedValue(stuck);
    jest.spyOn(tree, "removeTree").mockRejectedValue(stuck);
    expect(await keepWrittenAndClear(copy, keepFolder)).toEqual(["finding.test.ts"]);
  });
});
