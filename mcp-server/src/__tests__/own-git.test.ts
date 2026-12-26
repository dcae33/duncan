import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { commitPaths, refuseUnsafeRepository } from "../memory/compact";
import { inventoryWorktrees } from "../housekeeping/worktrees";
import { engineDrift } from "../product/drift";
import { askGit } from "../rules/repository";
import { settingKind, type SettingKind } from "../utils/own-git";
import { git as runGit } from "../utils/run-git";

// The records of runs are this file's own, so that a made-up one says nothing to the tests beside these.
let mockRuns = "";
jest.mock("../utils/session-folders", () => {
  const actual = jest.requireActual("../utils/session-folders");
  return Object.defineProperty({ ...actual }, "SESSION_FOLDERS_PARENT", { get: () => mockRuns });
});

const ENGINE = join(__dirname, "..", "..", "..");
const SOURCE = join(ENGINE, "mcp-server", "src");

/** Every start of git that does not go through the helper, with why it may stand by itself. */
const BY_THEMSELVES: Record<string, string> = {
  "mcp-server/src/utils/own-git.ts": "the helper",
  "mcp-server/src/benchmark/grade-code.ts": "reads what a benchmark session left, inside the sandbox, in a git folder of the runner's own",
  "mcp-server/src/product/drift.ts": "hashes file after file through a pipe, with the arguments and environment the helper prepares",
  "mcp-server/src/release/build.ts": "the release is built by the person from their own checkout",
  "mcp-server/src/release/walk-newcomer.ts": "the newcomer's walk runs git in a codebase it has just written in a folder of its own",
  "mcp-server/src/governor/statusline.ts": "asks the current branch, a command that starts nothing",
  ".claude/hooks/load-memory.sh": "asks where the shared git folder lies, a command that starts nothing",
};

/** A call that starts a program with git first, among its arguments or in a command line, and in a shell script a command of that name. */
const STARTS = [/\b(?:execFile|execFileSync|spawn|spawnSync|exec|execSync|run|result|start|runProcess|runJob|call)\(\s*\[?\s*["'`]git\b/];
const SHELL_START = /(?:^|[;&|(]|\$\(|\benv(?:\s+-u\s+\w+)*)\s*git\s+(?:-C\s+\S+\s+)?[a-z]/m;

const startsGit = (path: string, text: string): boolean =>
  path.endsWith(".sh") ? SHELL_START.test(text.replace(/^\s*#.*$/gm, "")) : STARTS.some((pattern) => pattern.test(text));

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (["__tests__", "node_modules", "dist"].includes(entry.name)) return [];
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

const sources = (): string[] => [
  ...filesUnder(SOURCE),
  ...["mcp-server/scripts", "scripts", ".claude/hooks"].map((folder) => join(ENGINE, folder)).filter(existsSync).flatMap(filesUnder),
].filter((path) => /\.(ts|js|mjs|cjs|sh)$/.test(path));

describe("every start of git", () => {
  it("goes through the helper, or stands in the list with its reason", () => {
    const found = sources()
      .filter((path) => startsGit(path, readFileSync(path, "utf-8")))
      .map((path) => relative(ENGINE, path).split("\\").join("/"));
    expect(found.filter((path) => BY_THEMSELVES[path] === undefined)).toEqual([]);
    expect(Object.keys(BY_THEMSELVES).filter((path) => !found.includes(path))).toEqual([]);
  });

  it("is seen in each form it takes", () => {
    for (const text of ['spawnSync("git", words)', 'await run(\n  "git", args)', 'runJob(["git", "status"])', 'execSync(`git status`)']) expect(startsGit("a.ts", text)).toBe(true);
    for (const text of ['  git -C "$here" status', 'x="$(git rev-parse HEAD)"', "true && git add -A", "env -u GIT_DIR git status"]) expect(startsGit("a.sh", text)).toBe(true);
    expect(startsGit("a.ts", 'command("git", "-C", repository)')).toBe(false);
  });
});

/**
 * git's own list of names, by section: what Duncan makes of each and why. The first row that fits a name
 * decides; a name no row fits fails, so that a section git adds is judged before it passes.
 */
const NAMES: [RegExp, SettingKind, string][] = [
  [/^core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|alternaterefscommand|gitproxy)$/, "off", "starts a program; overruled for each command, or only for what Duncan never does"],
  [/^core\./, "harmless", "how git reads and writes the files"],
  [/^extensions\.partialclone$/, "unknown", "git fetches what is missing"],
  [/^extensions\./, "harmless", "the format of the repository"],
  [/^user\./, "harmless", "who commits"],
  [/^branch\.[^.]+\.(remote|merge|rebase|pushremote|description)$/, "harmless", "what a branch follows"],
  [/^branch\./, "unknown", "how a merge of the branch is made"],
  [/^remote\.pushdefault$/, "harmless", "an address"],
  [/^remote\.[^.]+\.(url|pushurl|fetch|push|prune|prunetags|tagopt|mirror|skipdefaultupdate|skipfetchall)$/, "harmless", "a remote's addresses and what is taken from them"],
  [/^remote\.[^.]+\.(uploadpack|receivepack|vcs|proxy)$/, "off", "a program of a transport, which only the person's fetch opens, and not with these"],
  [/^remote\./, "unknown", "a partial clone, or a transport's own setting"],
  [/^submodule\.(active|[^.]+\.(url|active|branch))$/, "harmless", "a submodule's address and state"],
  [/^submodule\.(recurse|[^.]+\.(ignore|update|fetchrecursesubmodules))$/, "off", "enters a repository inside, which each command says itself"],
  [/^submodule\./, "unknown", "how git treats submodules further"],
  [/^(pull|push|fetch|color|gui)\./, "harmless", "what a pull, push or fetch takes, and how things look"],
  [/^(commit|tag)\.gpgsign$|^gpg\.format$/, "harmless", "whether something is signed; the program is the person's"],
  [/^index\.sparse$|^lfs\./, "harmless", "written by git and git-lfs by themselves"],
  [/^diff\.(external|[^.]+\.(command|textconv|cachetextconv))$/, "off", "a program for differences or texts, which no command of Duncan's runs"],
  [/^filter\.[^.]+\.(clean|smudge)$/, "off", "switched off by name before a command that touches files"],
  [/^credential\./, "off", "asked only by a transport"],
  [/^(include\.path|includeif\.[^.]+\.path)$/, "off", "what it takes in is listed and judged with the rest"],
  [/^log\.showsignature$/, "off", "starts the program for signatures"],
  [/^(alias|pager|protocol)\./, "off", "no alias stands for a command of git, nothing is paged, and the transports are set for each command"],
  [/^sequence\.editor$/, "off", "only for a rebase with a person at it"],
  [/^(add|advice|am|apply|attr|author|blame|browser|bundle|checkout|clean|clone|column|commit|commitgraph|committer|completion|credentialcache|credentialstore|diff|difftool|fastimport|feature|filter|format|fsck|fsmonitor|gc|gitcvs|gitweb|gpg|grep|guitool|help|http|i18n|imap|index|init|instaweb|interactive|log|lsrefs|mailinfo|mailmap|maintenance|man|merge|mergetool|notes|pack|pretty|protocol|rebase|receive|remotes|repack|rerere|revert|safe|sendemail|showbranch|sparse|splitindex|ssh|stash|status|tag|tar|trace2|transfer|uploadarchive|uploadpack|uploadpackfilter|url|versionsort|web|worktree)\./, "unknown", "not written by git or a common tool by itself: among these are programs, and settings further programs are read from"],
];

/** A name as git lists it: the section and the last part in small letters, and a part to be filled in as a plain word. */
const listed = (name: string): string => {
  const parts = name.replace(/<[^>]*>|\*/g, "x").split(".");
  return parts.map((part, at) => (at === 0 || at === parts.length - 1 ? part.toLowerCase() : part)).join(".");
};

describe("the names a repository's settings can hold", () => {
  it("each of git's own list stands as harmless, switched off or unknown, with a reason", () => {
    const names = execFileSync("git", ["help", "--config"], { encoding: "utf-8" })
      .split("\n")
      .filter((line) => /^[A-Za-z0-9]+\./.test(line))
      .map(listed);
    expect(names.length).toBeGreaterThan(500);
    const wrong = names.flatMap((name) => {
      const row = NAMES.find(([pattern]) => pattern.test(name));
      if (row === undefined) return [`${name}: in no row`];
      return settingKind(name) === row[1] ? [] : [`${name}: ${settingKind(name)}, listed as ${row[1]}`];
    });
    expect(wrong).toEqual([]);
  });

  it("takes a name nobody lists as unknown", () => {
    for (const name of ["lfsx.url", "core2.x", "extensions.partialclone", "branch.main.mergeoptions"]) expect(settingKind(name)).toBe("unknown");
  });
});

const BASE = mkdtempSync("/var/tmp/duncan-own-callers-");
const REPOSITORY = join(BASE, "made");
const MARKS = join(BASE, "marks");
const PROGRAM = join(BASE, "tool.sh");
const OWN_SETTINGS = join(BASE, "own-settings");
const saved = { ...process.env };
const AUTHOR = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };

const git = (folder: string, ...args: string[]): string => execFileSync("git", args, { cwd: folder, encoding: "utf-8" });
const ran = (): string[] => readdirSync(MARKS).sort();
const append = (file: string, text: string): void => writeFileSync(file, `${existsSync(file) ? readFileSync(file, "utf-8") : ""}${text}`);
const settings = (text: string): void => append(join(REPOSITORY, ".git", "config"), text);
const program = (path: string, who: string): void => {
  writeFileSync(path, `#!/bin/sh\n: > ${MARKS}/${who}\n`);
  chmodSync(path, 0o755);
};
const filtered = (): void => {
  settings(`[filter "x"]\n\tclean = ${PROGRAM} session\n\tsmudge = ${PROGRAM} session\n`);
  writeFileSync(join(REPOSITORY, ".git", "info", "attributes"), "* filter=x\n");
};
const change = (): void => append(join(REPOSITORY, "memory", "a.md"), "more\n");

beforeAll(() => {
  Object.assign(process.env, AUTHOR, { GIT_CONFIG_GLOBAL: OWN_SETTINGS, GIT_CONFIG_NOSYSTEM: "1" });
  writeFileSync(PROGRAM, `#!/bin/sh\n: > ${MARKS}/$1\ncat\n`);
  chmodSync(PROGRAM, 0o755);
});
beforeEach(() => {
  mockRuns = join(BASE, "runs");
  for (const folder of [REPOSITORY, MARKS, mockRuns]) rmSync(folder, { recursive: true, force: true });
  mkdirSync(MARKS);
  mkdirSync(join(REPOSITORY, "memory"), { recursive: true });
  writeFileSync(OWN_SETTINGS, "");
  git(REPOSITORY, "init", "-q", "-b", "main");
  writeFileSync(join(REPOSITORY, "memory", "a.md"), "a\n");
  git(REPOSITORY, "add", "-A");
  git(REPOSITORY, "commit", "-q", "-m", "start");
});
afterAll(() => {
  process.env = saved;
  rmSync(BASE, { recursive: true, force: true });
});

describe("a commit of the memory", () => {
  it("runs the person's commit checks of a plain repository", async () => {
    program(join(REPOSITORY, ".git", "hooks", "pre-commit"), "check");
    await refuseUnsafeRepository(REPOSITORY);
    change();
    await commitPaths(REPOSITORY, ["memory"], "more");
    expect(ran()).toEqual(["check"]);
    expect(git(REPOSITORY, "log", "-1", "--format=%s").trim()).toBe("more");
  });

  it.each([
    ["a filter", filtered, "filter.x.clean"],
    ["a folder of hooks", () => settings("[core]\n\thooksPath = hooks\n"), "core.hookspath"],
    ["a name Duncan does not know", () => settings("[gpg]\n\tprogram = anything\n"), "gpg.program"],
  ])("is refused before anything is written where the repository names %s", async (_what, make, name) => {
    mkdirSync(join(REPOSITORY, "hooks"));
    program(join(REPOSITORY, "hooks", "pre-commit"), "session");
    make();
    change();
    for (const refused of [refuseUnsafeRepository(REPOSITORY), commitPaths(REPOSITORY, ["memory"], "more")]) await expect(refused).rejects.toThrow(name);
    await expect(runGit(REPOSITORY, ["checkout", "-q", "HEAD", "--", "memory"])).resolves.toBeDefined().catch(() => undefined);
    expect(ran()).toEqual([]);
    expect(git(REPOSITORY, "diff", "--cached", "--name-only")).toBe("");
  });

  it("runs the folder of hooks the person named for this repository", async () => {
    mkdirSync(join(REPOSITORY, "hooks"));
    program(join(REPOSITORY, "hooks", "pre-commit"), "session");
    mkdirSync(join(BASE, "mine"), { recursive: true });
    program(join(BASE, "mine", "pre-commit"), "person");
    settings("[core]\n\thooksPath = hooks\n");
    writeFileSync(join(BASE, "allowed"), `[core]\n\thooksPath = ${join(BASE, "mine")}\n`);
    writeFileSync(OWN_SETTINGS, `[includeIf "gitdir:${REPOSITORY}/"]\n\tpath = ${join(BASE, "allowed")}\n`);
    change();
    await commitPaths(REPOSITORY, ["memory"], "more");
    expect(ran()).toEqual(["person"]);
  });
});

describe("a fetch the person asks for", () => {
  const remote = join(BASE, "remote");
  beforeAll(() => {
    execFileSync("git", ["init", "-q", "-b", "main", remote]);
    execFileSync("git", ["-C", remote, "commit", "-q", "--allow-empty", "-m", "there"], { env: { ...process.env, ...AUTHOR } });
  });
  const fetch = () => runGit(REPOSITORY, ["fetch", "--quiet"], {}, { fetch: true });

  it("reaches a remote, which no other command does", async () => {
    settings(`[remote "origin"]\n\turl = ${remote}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    await expect(runGit(REPOSITORY, ["fetch", "--quiet"])).rejects.toThrow("not allowed");
    await fetch();
    expect(git(REPOSITORY, "rev-parse", "--verify", "refs/remotes/origin/main").trim()).toHaveLength(40);
  });

  it("starts no helper an address names", async () => {
    program(join(BASE, "helper.sh"), "session");
    settings(`[remote "origin"]\n\turl = ext::${join(BASE, "helper.sh")}\n[protocol "ext"]\n\tallow = always\n`);
    await expect(fetch()).rejects.toThrow();
    expect(ran()).toEqual([]);
  });

  it("is refused where the repository names a program for it", async () => {
    program(join(BASE, "ssh.sh"), "session");
    settings(`[core]\n\tsshCommand = ${join(BASE, "ssh.sh")}\n[remote "origin"]\n\turl = nohost:nowhere\n`);
    await expect(fetch()).rejects.toThrow("core.sshcommand");
    expect(ran()).toEqual([]);
  });
});

describe("what else Duncan asks git", () => {
  it("answers where the hooks of a repository lie with what is set", () => {
    expect(askGit(REPOSITORY, "rev-parse", "--git-path", "hooks")).toBe(".git/hooks");
  });

  it("starts nothing when the engine is compared with a product version", async () => {
    filtered();
    writeFileSync(join(REPOSITORY, "engine.md"), "text\n");
    await engineDrift({ rootDir: REPOSITORY, manifest: { engine: ["**"], neutralized: [], instance: [], runtime: [] } as never, ref: "main" }).catch(() => undefined);
    expect(ran()).toEqual([]);
  });

  it("does not call a worktree clean that it could not look at", async () => {
    const codebase = join(BASE, "codebase");
    rmSync(codebase, { recursive: true, force: true });
    mkdirSync(codebase);
    execFileSync("git", ["clone", "-q", REPOSITORY, join(codebase, "one")]);
    writeFileSync(join(codebase, "one", "new.txt"), "work\n");
    mkdirSync(join(mockRuns, "duncan-session-x"), { recursive: true });
    writeFileSync(join(mockRuns, "duncan-session-x", "run.json"), JSON.stringify({ written: [BASE], repositories: [] }));
    const [only] = (await inventoryWorktrees(codebase, { now: new Date() })).worktrees;
    expect(only.reason).toContain("was not looked at");
    expect(only.verdict).not.toBe("removable");
  });
});
