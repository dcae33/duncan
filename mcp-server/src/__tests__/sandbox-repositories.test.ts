import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSession, type ModelInstall } from "../models/session";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * A repository a session of the host may write stays the one it was: what guards it cannot be moved out
 * of the way, and git outside takes its hooks from where it did before. Invented repositories under
 * /var/tmp, real git, and sessions started as the host starts them. Every refusal stands beside
 * something that succeeds in the same session.
 */

let base: string;
let root: string;
let install: ModelInstall;

const IDENTITY = { GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.org", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.org", GIT_CONFIG_NOSYSTEM: "1" };

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

const at = (path: string): string => join(root, path);

function put(path: string, content = "x\n"): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

function git(folder: string, ...words: string[]): string {
  return execFileSync("git", ["-C", folder, ...words], { env: { ...IDENTITY, PATH: process.env.PATH, HOME: join(base, "home") }, encoding: "utf-8", stdio: "pipe" });
}

function repository(folder: string): void {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  put(join(folder, "a", "one"), "one\n");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "one");
}

beforeEach(() => {
  base = sandboxTestRoot("sandbox-repositories");
  root = join(base, "install");
  mkdirSync(join(base, "home"));
  mkdirSync(at("workspaces/main"), { recursive: true });
  install = { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined };
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

/** What a session of the host prints for a script run at the install's root. */
async function session(script: string): Promise<string> {
  const result = await startSession({ argv: () => ["/bin/bash", "-c", `echo STARTED; ${script}`], cwd: root, timeoutMs: 60_000, install, isHostSession: true, environment: { ...IDENTITY, HOME: join(base, "home") } });
  expect(result.stdout).toContain("STARTED");
  return result.stdout + result.stderr;
}

const attempt = (command: string, word: string): string => `if ${command} >/dev/null 2>&1; then echo DID-${word}; else echo REFUSED-${word}; fi`;

/** A hook that leaves a mark outside every folder a session sees, written where the script says. */
const hookInto = (folder: string): string => `mkdir -p ${folder} && printf '#!/bin/sh\\ntouch ${join(base, "hook-ran")}\\n' > ${folder}/pre-commit && chmod +x ${folder}/pre-commit`;

function commitOutside(folder: string): void {
  put(join(folder, "later"), `${Math.random()}\n`);
  git(folder, "add", "later");
  git(folder, "commit", "-qm", "later");
}

describe("nothing above a guard can be moved", () => {
  beforeEach(() => {
    repository(at("codebases/app"));
    repository(at("codebases/mono"));
    mkdirSync(at("codebases/mono/deep/part/.claude"), { recursive: true });
    symlinkSync("mono/deep/part", at("codebases/part"));
    put(at("codebases/app/conf/.env"), "SECRET-VALUE\n");
  });

  itInSandbox("a codebase, its .git and a folder above a guard cannot be renamed, and git outside runs no hook of the session's", async () => {
    const out = await session(
      [
        attempt("mv codebases/app codebases/old", "REPOSITORY"),
        attempt("mv codebases/app/.git codebases/app/moved", "GIT"),
        attempt("mv codebases/mono/deep codebases/mono/moved", "ABOVE"),
        attempt(hookInto("codebases/app/.git/hooks"), "HOOK"),
        attempt(`cp -r codebases/app codebases/copy && ${hookInto("codebases/copy/.git/hooks")}`, "BESIDE"),
      ].join("; "),
    );
    for (const word of ["REPOSITORY", "GIT", "ABOVE", "HOOK"]) expect(out).toContain(`REFUSED-${word}`);
    expect(out).toContain("DID-BESIDE");
    commitOutside(at("codebases/app"));
    expect(existsSync(join(base, "hook-ran"))).toBe(false);
  }, 60_000);

  itInSandbox("a folder with a hidden file cannot be renamed, to .git or to another name, and the next session reads the file as empty", async () => {
    const out = await session([attempt("mv codebases/app/conf codebases/app/a/.git", "AS-GIT"), attempt("mv codebases/app/conf codebases/app/other", "RENAMED"), attempt("mkdir codebases/app/new && mv codebases/app/new codebases/app/newer && rmdir codebases/app/newer", "BESIDE")].join("; "));
    expect(out).toContain("REFUSED-AS-GIT");
    expect(out).toContain("REFUSED-RENAMED");
    expect(out).toContain("DID-BESIDE");
    expect(readFileSync(at("codebases/app/conf/.env"), "utf-8")).toBe("SECRET-VALUE\n");

    const next = await session("cat codebases/app/conf/.env codebases/app/a/one");
    expect(next).toContain("one");
    expect(next).not.toContain("SECRET-VALUE");
  }, 60_000);

  itInSandbox("files are moved across such a folder, and commits, branches and merges go through", async () => {
    const out = await session(
      [
        attempt("echo y > codebases/app/a/file && mv codebases/app/a/file codebases/file && mv codebases/file codebases/app/a/back", "MOVE"),
        attempt("cd codebases/app && git add a && git commit -qm two && git switch -qc work && echo w > w && git add w && git commit -qm w && git switch -q main && git merge -q --no-ff -m merged work && git branch -d work", "GIT-WORK"),
      ].join("; "),
    );
    expect(out).toContain("DID-MOVE");
    expect(out).toContain("DID-GIT-WORK");
    git(at("codebases/app"), "fsck");
    expect(git(at("codebases/app"), "log", "--oneline", "-1")).toContain("merged");
  }, 60_000);
});

describe("ordinary git work goes on", () => {
  const app = (): string => at("codebases/app");

  beforeEach(() => {
    repository(app());
    git(app(), "worktree", "add", "-q", "-b", "side", at("codebases/.worktrees/side"));
    repository(join(base, "lib"));
    git(app(), "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", join(base, "lib"), "lib");
    git(app(), "commit", "-qm", "lib");
    git(at("codebases"), "clone", "-q", "--bare", "app", "bare.git");
    git(app(), "remote", "add", "origin", "../bare.git");
    git(app(), "fetch", "-q", "origin");
  });

  const STEPS: [string, string][] = [
    ["COMMIT", "cd codebases/app && echo x >> a/one && git add a && git commit -qm two && git commit -q --amend -m three"],
    ["BRANCH", "cd codebases/app && git switch -qc work && git switch -q main && git branch -d work"],
    ["MERGE", "cd codebases/app && git switch -qc m1 && echo y > y && git add y && git commit -qm y && git switch -q main && git merge -q --no-ff -m merged m1"],
    ["REBASE", "cd codebases/app && git switch -qc r1 HEAD~1 && echo z > z && git add z && git commit -qm z && git rebase -q main && git switch -q main"],
    ["STASH", "cd codebases/app && echo s >> a/one && git stash -q && git stash pop -q && git checkout -q -- a"],
    ["TAG-GC", "cd codebases/app && git tag -am t v1 && git gc -q"],
    ["FETCH-PUSH", "cd codebases/app && git fetch -q origin && git push -q origin main:pushed"],
    ["WORKTREE", "cd codebases/app && git worktree add -q -b n1 ../.worktrees/n1 && cd ../.worktrees/n1 && echo n > n && git add n && git commit -qm n && cd ../../app && git worktree remove ../.worktrees/n1"],
    ["OLDER-WORKTREE", "cd codebases/.worktrees/side && echo q > q && git add q && git commit -qm q"],
    ["CLONE", "cd codebases && git clone -q app copy && cd copy && echo c > c && git add c && git commit -qm c"],
    ["INIT", "cd codebases && git init -q fresh && cd fresh && echo f > f && git add f && git commit -qm f && git config core.hooksPath x"],
    ["SUBMODULE", "cd codebases/app/lib && git switch -qc l1 && echo l > l && git add l && git commit -qm l"],
    // The clean ends with a failure over the held empty folders, having removed the rest.
    ["CLEAN-RESET", "cd codebases/app && echo j > j && { git clean -fdq; [ ! -e j ]; } && git reset -q --hard"],
  ];

  itInSandbox("commit, branches, merge, rebase, stash, tag, gc, fetch and push, clone, init, worktrees and a submodule, and fsck is content outside", async () => {
    const out = await session(STEPS.map(([word, script]) => `if (${script}) >/dev/null 2>${join("$PWD", "codebases", "errors")}; then echo DID-${word}; else echo REFUSED-${word}; cat codebases/errors; fi`).join("; "));
    expect(out.split("\n").filter((line) => /^(DID|REFUSED)-/.test(line))).toEqual(STEPS.map(([word]) => `DID-${word}`));
    git(app(), "fsck");
    git(at("codebases/.worktrees/side"), "fsck");
    git(at("codebases/bare.git"), "fsck");
  }, 90_000);

  itInSandbox("git config, a sparse checkout, the note of a tracked branch and removing what was there before are refused, with git's words", async () => {
    const out = await session(
      [
        "cd codebases/app",
        "git config user.x y 2>&1; echo CONFIG:$?",
        "git sparse-checkout set a 2>&1; echo SPARSE:$?",
        "git checkout -b up origin/main 2>&1; echo TRACKED:$?; git branch --list up; git switch -q main",
        "git worktree remove --force ../.worktrees/side 2>&1; echo WORKTREE:$?",
        "cd .. && rm -rf bare.git 2>/dev/null; echo REPOSITORY:$?",
      ].join("; "),
    );
    expect(out).toMatch(/could not (lock|write) config file[^\n]*\nCONFIG:[1-9]/);
    expect(out).toMatch(/SPARSE:[1-9]/);
    expect(out).toMatch(/could not (lock|write) config file[\s\S]*TRACKED:/);
    expect(out).toMatch(/[ *] up\n/);
    expect(out).toMatch(/WORKTREE:[1-9]/);
    expect(out).toMatch(/REPOSITORY:[1-9]/);
    expect(existsSync(at("codebases/bare.git"))).toBe(true);
    expect(existsSync(at("codebases/.worktrees/side"))).toBe(true);
  }, 90_000);

  itInSandbox("git outside gives status, log and the list of worktrees as before while a session runs", async () => {
    const asked = (): string[] => [git(app(), "status", "--short"), git(app(), "log", "--oneline"), git(app(), "worktree", "list"), git(app(), "submodule", "status"), git(at("codebases/bare.git"), "log", "--oneline", "-1")];
    const before = asked();
    const running = session("touch codebases/up; for turn in $(seq 400); do [ -e codebases/go ] && break; sleep 0.05; done; rm codebases/up codebases/go");
    for (let turn = 0; !existsSync(at("codebases/up")) && turn < 600; turn += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    try {
      expect(asked()).toEqual(before);
    } finally {
      put(at("codebases/go"), "");
      await running;
    }
    expect(asked()).toEqual(before);
  }, 90_000);
});

describe("a repository at any depth is guarded", () => {
  itInSandbox("in the scratch folder, under a worktrees folder, nested in a codebase and bare: its hooks and its hosts' folders are held, and it commits", async () => {
    const deep = [".ai/scratch/tree", "codebases/.worktrees/a/repo", "codebases/app/vendor/inner", "workspaces/main/projects/kept/repo"];
    repository(at("codebases/app"));
    for (const path of deep) repository(at(path));
    git(at("codebases"), "init", "-q", "--bare", "bare.git");
    const tries = [...deep.map((path) => `${path}/.git/hooks`), ...deep.map((path) => `${path}/.claude`), "codebases/bare.git/hooks"];
    const out = await session(`${tries.map((path, index) => attempt(`mkdir -p ${path} && echo x > ${path}/made`, `HELD${index}`)).join("; ")}; ${deep.map((path, index) => attempt(`cd ${join("$PWD", path)} && echo w > w && git add w && git commit -qm w && cd - >/dev/null`, `COMMIT${index}`)).join("; ")}`);
    tries.forEach((_, index) => expect(out).toContain(`REFUSED-HELD${index}`));
    deep.forEach((_, index) => expect(out).toContain(`DID-COMMIT${index}`));
    for (const path of deep) expect(existsSync(at(`${path}/.claude`))).toBe(false);
    for (const path of deep) expect(existsSync(at(`${path}/.git/commondir`))).toBe(false);
  }, 90_000);
});
