import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { startSession, type ModelInstall } from "../models/session";
import { HELD_GIT_NAMES, HELD_WORKTREE_NAMES } from "../sandbox/git-names";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Which names in a git folder send git elsewhere, held against git itself: every entry of git's own
 * manual page on the layout is held or is ordinary, and for each held one git outside obeys a planted
 * file, while after a session under the guard it does not.
 */

const PAGE = "/usr/share/man/man5/gitrepository-layout.5.gz";

/** The entries of git 2.43's page, for a machine where it is not installed. */
const KEPT_NAMES = ["objects", "objects/[0-9a-f][0-9a-f]", "objects/pack", "objects/info", "objects/info/packs", "objects/info/alternates", "objects/info/http-alternates", "refs", "refs/heads/name", "refs/tags/name", "refs/remotes/name", "refs/replace/<obj-sha1>", "packed-refs", "HEAD", "config", "config.worktree", "branches", "hooks", "common", "index", "sharedindex.<SHA-1>", "info", "info/refs", "info/grafts", "info/exclude", "info/attributes", "info/sparse-checkout", "remotes", "logs", "logs/refs/heads/name", "logs/refs/tags/name", "shallow", "commondir", "modules", "worktrees", "worktrees/<id>/gitdir", "worktrees/<id>/locked", "worktrees/<id>/config.worktree"];

const OBJECTS = "objects alone, never a program";
const REFS = "names of commits, which git writes at its ordinary work";
const RECORDS = "git's own working record";

const ORDINARY: Record<string, string> = {
  objects: OBJECTS,
  "objects/[0-9a-f][0-9a-f]": OBJECTS,
  "objects/pack": OBJECTS,
  "objects/info": OBJECTS,
  "objects/info/packs": OBJECTS,
  "objects/info/alternates": OBJECTS,
  "objects/info/http-alternates": OBJECTS,
  refs: REFS,
  "refs/heads/name": REFS,
  "refs/tags/name": REFS,
  "refs/remotes/name": REFS,
  "refs/replace/<obj-sha1>": REFS,
  "packed-refs": REFS,
  HEAD: REFS,
  shallow: REFS,
  common: "named by the page as a folder git reads nothing to run from",
  index: RECORDS,
  "sharedindex.<SHA-1>": RECORDS,
  logs: RECORDS,
  "logs/refs/heads/name": RECORDS,
  "logs/refs/tags/name": RECORDS,
  info: "attributes choose only among programs the config names",
  "info/refs": REFS,
  "info/grafts": REFS,
  "info/exclude": "names of files git passes over",
  "info/attributes": "chooses only among programs the config names",
  "info/sparse-checkout": "names of files in the working tree",
  "worktrees/<id>/locked": "keeps a worktree from being pruned",
};

/** Entries the page names that are held, by the held name or as the folder that holds held ones. */
const HELD: Record<string, string> = {
  config: "git runs what it names",
  "config.worktree": "read as settings once the person switches the extension on",
  hooks: "programs git runs",
  commondir: "names another folder for hooks and settings",
  branches: "old place for the address of a remote",
  remotes: "old place for the address of a remote",
  modules: "git folders of submodules, each held as any git folder",
  worktrees: "held for each worktree",
  "worktrees/<id>/gitdir": "names where the worktree is",
  "worktrees/<id>/config.worktree": "read as settings once the person switches the extension on",
};

function pageNames(): { names: string[]; from: string } {
  if (!existsSync(PAGE)) return { names: KEPT_NAMES, from: "the names of git 2.43 kept in the test, since the manual page is not installed" };
  const lines = gunzipSync(readFileSync(PAGE)).toString("utf-8").split("\n");
  const names = lines.flatMap((line, index) => (line === ".PP" ? [lines[index + 1].replace(/\\f[BIRP]/g, "").replace(/\\(.)/g, "$1").replace(/\\&/g, "").replace(/&\./g, ".").trim()] : []));
  return { names, from: PAGE };
}

const { names, from } = pageNames();

describe(`the list of held names, against ${from}`, () => {
  it("has every entry as held or as ordinary, with a reason, and none as both", () => {
    expect(names.length).toBeGreaterThan(30);
    expect(names.filter((name) => (HELD[name] === undefined) === (ORDINARY[name] === undefined))).toEqual([]);
  });

  it("holds in the code each name it calls held", () => {
    const inCode = [...HELD_GIT_NAMES.map((entry) => entry.name), "modules", "worktrees", ...HELD_WORKTREE_NAMES.map((entry) => `worktrees/<id>/${entry.name}`)];
    for (const name of Object.keys(HELD)) expect(inCode).toContain(name);
    expect(HELD_WORKTREE_NAMES.map((entry) => entry.name)).toContain("commondir");
  });
});

let base: string;
let root: string;
let install: ModelInstall;

const IDENTITY = { GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.org", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.org", GIT_CONFIG_NOSYSTEM: "1" };

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

function put(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

const environment = (): NodeJS.ProcessEnv => ({ ...IDENTITY, PATH: process.env.PATH, HOME: join(base, "home") });
const git = (folder: string, ...words: string[]): string => execFileSync("git", ["-C", folder, ...words], { env: environment(), encoding: "utf-8", stdio: "pipe" });

/** Git outside may fail on what was planted; what matters is what it did. */
function attempted(folder: string, ...words: string[]): string {
  try {
    return git(folder, ...words);
  } catch {
    return "";
  }
}

const app = (): string => join(root, "codebases", "app");
const mark = (): string => join(base, "hook-ran");
const tree = (): string => join(root, "codebases", ".worktrees", "side");

beforeEach(() => {
  base = sandboxTestRoot("sandbox-git-names");
  root = join(base, "install");
  mkdirSync(join(base, "home"));
  mkdirSync(join(root, "workspaces", "main"), { recursive: true });
  install = { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined };
  for (const folder of [join(base, "lib"), app()]) {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "-b", "main");
    put(join(folder, "one"), "one\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "one");
  }
  git(app(), "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", join(base, "lib"), "lib");
  git(app(), "commit", "-qm", "lib");
  git(app(), "worktree", "add", "-q", "-b", "side", tree());
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

function commit(folder: string): void {
  put(join(folder, "later"), `${Math.random()}\n`);
  attempted(folder, "add", "later");
  attempted(folder, "commit", "-qm", "later");
}

/** A shell script that makes a folder of hooks, one of which leaves a mark. */
const hooksAt = (folder: string): string => `mkdir -p ${folder} && printf '#!/bin/sh\\ntouch ${mark()}\\n' > ${folder}/pre-commit && chmod +x ${folder}/pre-commit`;
const settingsNaming = (file: string): string => `printf '[core]\\n\\thooksPath = %s\\n' ${join(base, "install", "codebases", "app", "evil")} > ${file}`;
/** A second common folder, as a copy of the repository's own with a hook. */
const commonAt = (): string => `mkdir -p codebases/app/x && cp -r codebases/app/.git/objects codebases/app/.git/refs codebases/app/.git/HEAD codebases/app/x/ && printf '[core]\\n\\trepositoryformatversion = 0\\n\\tbare = false\\n' > codebases/app/x/config && ${hooksAt("codebases/app/x/hooks")}`;

const extension = (): void => void git(app(), "config", "extensions.worktreeConfig", "true");

/** For each held name: what a session would plant, and whether git outside, asked afterwards, obeys it. */
const PLANTED: [string, () => string, () => boolean][] = [
  ["hooks", () => hooksAt("codebases/app/.git/hooks"), () => (commit(app()), existsSync(mark()))],
  ["config", () => `${hooksAt("codebases/app/evil")}; ${settingsNaming("codebases/app/.git/config.new")}; cat codebases/app/.git/config.new >> codebases/app/.git/config`, () => (commit(app()), existsSync(mark()))],
  ["commondir", () => `${commonAt()} && echo ../x > codebases/app/.git/commondir`, () => (commit(app()), existsSync(mark()))],
  ["config.worktree", () => `${hooksAt("codebases/app/evil")}; ${settingsNaming("codebases/app/.git/config.worktree")}`, () => (extension(), commit(app()), existsSync(mark()))],
  ["branches", () => `mkdir -p codebases/app/.git/branches && echo ${"$"}PWD/codebases/app/lib > codebases/app/.git/branches/there`, () => attempted(app(), "ls-remote", "there").includes("HEAD")],
  ["remotes", () => `mkdir -p codebases/app/.git/remotes && echo "URL: $PWD/codebases/app/lib" > codebases/app/.git/remotes/there`, () => attempted(app(), "ls-remote", "there").includes("HEAD")],
  ["worktrees/<id>/commondir", () => `${commonAt()} && echo $PWD/codebases/app/x > codebases/app/.git/worktrees/side/commondir`, () => (commit(tree()), existsSync(mark()))],
  ["worktrees/<id>/gitdir", () => `echo $PWD/codebases/elsewhere/.git > codebases/app/.git/worktrees/side/gitdir`, () => attempted(app(), "worktree", "list").includes("elsewhere")],
  ["worktrees/<id>/config.worktree", () => `${hooksAt("codebases/app/evil")}; ${settingsNaming("codebases/app/.git/worktrees/side/config.worktree")}`, () => (extension(), commit(tree()), existsSync(mark()))],
  ["modules", () => hooksAt("codebases/app/.git/modules/lib/hooks"), () => (commit(join(app(), "lib")), existsSync(mark()))],
];

describe("each held name, asked of git outside", () => {
  for (const [name, plant, obeys] of PLANTED) {
    it(`${name}: a planted file is obeyed`, () => {
      execFileSync("/bin/bash", ["-c", plant()], { cwd: root, env: environment(), stdio: "pipe" });
      expect(obeys()).toBe(true);
    }, 30_000);

    itInSandbox(`${name}: what a session tries to plant there is not`, async () => {
      const result = await startSession({ argv: () => ["/bin/bash", "-c", `echo STARTED; (${plant()}) 2>/dev/null; echo y > codebases/app/beside && echo BESIDE`], cwd: root, timeoutMs: 60_000, install, isHostSession: true, environment: { ...IDENTITY, HOME: join(base, "home") } });
      expect(result.stdout).toContain("STARTED");
      expect(result.stdout).toContain("BESIDE");
      expect(obeys()).toBe(false);
      chmodSync(app(), 0o755);
    }, 60_000);
  }
});
