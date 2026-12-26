import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { claudeAdapter } from "../models/claude-adapter";
import { lookAtRepositories, newSince } from "../sandbox/git-names";
import { withHidden } from "../sandbox/hidden";
import { MOUNT_BOUND, accessOf, describeSandbox, machineFacts, type SandboxDescription, type SandboxInstall } from "../sandbox/rules";
import { GitNotLooked, ownGit } from "../utils/own-git";
import { readModelSetting } from "../workspaces/model-setting";
import { sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * What a session leaves where the next start reads never keeps that start waiting: whatever is no plain
 * file and no folder cannot be looked at, and many folders cost no more than a few.
 */

let base: string;
let root: string;
let install: SandboxInstall;
const writers: ChildProcess[] = [];

const at = (path: string): string => join(root, path);
const put = (path: string, content = "x\n"): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
};

beforeEach(() => {
  base = sandboxTestRoot("sandbox-places");
  root = join(base, "install");
  mkdirSync(join(base, "home"));
  put(at("workspaces/main/notes.md"));
  put(at("codebases/app/.git/config"), "[core]\n");
  install = { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }] };
});

afterEach(() => {
  for (const writer of writers.splice(0)) process.kill(-(writer.pid as number), "SIGKILL");
  rmSync(base, { recursive: true, force: true });
});

/** A named pipe with a writer that comes late, so that a read that waits for it ends and is seen by its time. */
function pipe(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  rmSync(path, { recursive: true, force: true });
  execFileSync("mkfifo", [path]);
  writers.push(spawn("sh", ["-c", 'while :; do sleep 4; : > "$1"; done', "writer", path], { detached: true, stdio: "ignore" }));
  return path;
}

function timed<T>(action: () => T, within: number): T {
  const started = Date.now();
  const answer = action();
  expect(Date.now() - started).toBeLessThan(within);
  return answer;
}

function described(): SandboxDescription {
  const own = join(base, "session");
  mkdirSync(own, { recursive: true });
  const facts = machineFacts({ PATH: "/usr/bin:/bin" }, join(base, "home"), claudeAdapter.files);
  return withHidden(describeSandbox(install, { workingFolder: root, isHostSession: true, sessionFolder: own, signIn: "key", environment: { PATH: "/usr/bin:/bin" }, starterFiles: [] }, facts), undefined);
}

describe("the credential file of a refused setting", () => {
  it("stays hidden where it lies in a folder the session sees", () => {
    put(at("codebases/app/credential"), "invented-value\n");
    put(at("config.json"), JSON.stringify({ models: { signIn: "key", credentialFile: at("codebases/app/credential"), address: "https://gateway.example.com" } }));
    expect(withHidden(described(), install).hidden).toContain(at("codebases/app/credential"));
  });
});

describe("what is no plain file and no folder", () => {
  it.each([".git", ".git/config", ".git/commondir", ".claude", ".git/worktrees/one/gitdir"])("leaves a repository read-only whole where a pipe stands at %s, at once", (place) => {
    pipe(at(`codebases/app/${place}`));
    const description = timed(described, 3000);
    expect(accessOf(description, at("codebases/app/file"))).toBe("read-only");
    expect(description.notes?.join(" ")).toContain("could not be looked at");
    expect(accessOf(description, at("workspaces/main/notes.md"))).toBe("writable");
  });

  it("is a socket as well, and a .git file of many megabytes is not read", async () => {
    rmSync(at("codebases/app/.git"), { recursive: true });
    const server: Server = createServer();
    await new Promise<void>((done) => server.listen(at("codebases/app/.git"), done));
    put(at("codebases/large/.git"), `gitdir: ${"x".repeat(5_000_000)}\n`);
    const description = described();
    server.close();
    expect(accessOf(description, at("codebases/app/file"))).toBe("read-only");
    expect(accessOf(description, at("codebases/large/file"))).toBe("read-only");
  });

  it.each([".git/config", ".git"])("is told at a run's end of a repository made in it with a pipe at %s", (place) => {
    const before = lookAtRepositories([at("codebases")]);
    mkdirSync(at("codebases/made/.git/hooks"), { recursive: true });
    pipe(at(`codebases/made/${place}`));
    const sentences = timed(() => newSince(before, [at("codebases")]), 3000);
    expect(sentences.join(" ")).toContain("codebases/made");
    expect(sentences.join(" ")).toContain("could not be read");
  });

  it("is not waited for where a workspace's model setting lies", () => {
    pipe(at("workspaces/main/modules.yaml"));
    put(at("instance.yaml"), "version: 1\n");
    const reading = timed(() => readModelSetting(root, [{ name: "main", dir: at("workspaces/main") }]), 3000);
    expect(reading).toBeDefined();
  });

  it.each([".git/config", ".git/HEAD", ".git/index", ".gitattributes"])("is not waited for by Duncan's own git where it stands at %s", async (place) => {
    execFileSync("git", ["init", "-q", at("codebases/own")]);
    pipe(at(`codebases/own/${place}`));
    const started = Date.now();
    await expect(ownGit(at("codebases/own"), ["status", "--porcelain"])).rejects.toThrow(GitNotLooked);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("many folders", () => {
  const folders = (count: number): void => {
    for (let index = 0; index < count; index += 1) mkdirSync(at(`codebases/e${index}`), { recursive: true });
  };

  it("that are empty are stepped down to read-only in one pass, before any repository", () => {
    folders(400);
    const description = timed(described, 5000);
    expect(description.paths.length).toBeLessThanOrEqual(MOUNT_BOUND);
    expect(accessOf(description, at("codebases/app/file"))).toBe("writable");
    expect(accessOf(description, at("workspaces/main/notes.md"))).toBe("writable");
    expect(description.notes?.filter((note) => note.includes("read-only for this run"))).toHaveLength(1);
  });

  it("past what mounts can hold leave the folder they lie in read-only, and the workspaces as they were", () => {
    folders(3000);
    const description = timed(described, 8000);
    expect(description.paths.length).toBeLessThanOrEqual(MOUNT_BOUND);
    expect(accessOf(description, at("codebases/e1/file"))).toBe("read-only");
    expect(accessOf(description, at("codebases/new/file"))).toBe("read-only");
    expect(accessOf(description, at("workspaces/main/notes.md"))).toBe("writable");
    expect(description.notes?.join(" ")).toContain(`${at("codebases")} is read-only for this run`);
  });

  it("leave a hundred ordinary repositories writable", () => {
    for (let index = 0; index < 100; index += 1) put(at(`codebases/r${index}/.git/config`), "[core]\n");
    const description = described();
    expect(Array.from({ length: 100 }, (_, index) => accessOf(description, at(`codebases/r${index}/file`))).filter((access) => access !== "writable")).toEqual([]);
  });
});
