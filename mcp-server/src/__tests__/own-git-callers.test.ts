import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nightPaths } from "../night/paths";
import { buildNightReport, renderNightReportText } from "../night/report";
import { compareSnapshots, takeSnapshot } from "../night/snapshot";
import { checkChange, checkTask, type CloseChecksDeps } from "../tasks/close-checks";
import { keepClaimedState, type ClaimedState } from "../tasks/claimed-state";
import { proveWithout } from "../tasks/proof-without";
import { extractWithGit, judgeFailures } from "../tests-for/judge";
import { runNight } from "../tests-for/night-run";
import { decideSendBack } from "../tests-for/send-back";

const BASE = mkdtempSync("/var/tmp/duncan-own-git-");
const MARKS = join(BASE, "marks");
const INSTALL = join(BASE, "install");
const CODEBASES = join(INSTALL, "codebases");
const REPOSITORY = join(CODEBASES, "made");
const PROJECT = join(BASE, "project");
const OWN_SETTINGS = join(BASE, "own-settings");
const PROGRAM = join(BASE, "tool.sh");
// The records of runs are this file's own, so that a made-up one says nothing to the tests beside these.
let mockRuns = "";
jest.mock("../utils/session-folders", () => {
  const actual = jest.requireActual("../utils/session-folders");
  return Object.defineProperty({ ...actual }, "SESSION_FOLDERS_PARENT", { get: () => mockRuns });
});
const RUNS = join(BASE, "runs");
const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };

const AUTHOR = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (folder: string, ...args: string[]): string => execFileSync("git", args, { cwd: folder, encoding: "utf-8", env: { ...process.env, ...AUTHOR } });
const filter = (who: string, name = "x"): string => `[filter "${name}"]\n\tclean = ${PROGRAM} ${who}\n\tsmudge = ${PROGRAM} ${who}\n`;
const append = (file: string, text: string): void => writeFileSync(file, `${existsSync(file) ? readFileSync(file, "utf-8") : ""}${text}`);
const settings = (text: string): void => append(join(REPOSITORY, ".git", "config"), text);
const attributes = (text: string, folder = REPOSITORY): void => writeFileSync(join(folder, ".git", "info", "attributes"), text);
/** Changes a file's size, so that git has to read it and run what turns it. */
const touch = (path: string): void => append(path, "more\n");
const ran = (): string[] => readdirSync(MARKS).sort();
const clear = (): void => ran().forEach((name) => rmSync(join(MARKS, name)));

function repositoryAt(folder: string): void {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  writeFileSync(join(folder, "package.json"), "{}\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "start");
}

beforeAll(() => {
  mockRuns = RUNS;
  mkdirSync(RUNS);
  writeFileSync(PROGRAM, `#!/bin/sh\n: > ${MARKS}/$1\n[ "$2" = quiet ] || cat\nexit 0\n`);
  chmodSync(PROGRAM, 0o755);
  process.env.GIT_CONFIG_GLOBAL = OWN_SETTINGS;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
beforeEach(() => {
  for (const folder of [MARKS, INSTALL, PROJECT]) rmSync(folder, { recursive: true, force: true });
  mkdirSync(MARKS);
  mkdirSync(join(PROJECT, "state"), { recursive: true });
  writeFileSync(OWN_SETTINGS, "");
  repositoryAt(REPOSITORY);
});
afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = saved.global;
  if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = saved.system;
  rmSync(BASE, { recursive: true, force: true });
});

const context = { rootDir: INSTALL, codebasesDir: CODEBASES, projectDir: () => PROJECT, cliPath: "/built/cli.js" };
const deps: CloseChecksDeps = { context, scratchDir: join(INSTALL, ".ai", "scratch"), runVerify: async () => ({ exitCode: 0, output: "" }), runJob: async () => ({ exitCode: 0, output: "" }) };

const picture = async () => (await takeSnapshot(INSTALL, [], new Date())).repositories["codebases/made"];
const claim = () => keepClaimedState(CODEBASES, "made");
const turn = () => checkChange("made", deps);
async function takenOut(): Promise<boolean> {
  const folder = mkdtempSync(join(BASE, "out-"));
  try {
    return (await extractWithGit(REPOSITORY, "HEAD", folder)) && existsSync(join(folder, "a.txt"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const callers = { "the night's picture": picture, "a turn's end": turn, "the files at a claim": claim, "the code taken out": takenOut };

/** An inner repository with a filter of its own, recorded in the outer one, which .gitmodules asks git to enter. */
function innerRepository(): void {
  const inner = join(REPOSITORY, "sub");
  repositoryAt(inner);
  writeFileSync(join(REPOSITORY, ".gitmodules"), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n');
  git(REPOSITORY, "add", ".gitmodules", "sub");
  git(REPOSITORY, "commit", "-q", "-m", "inner");
  append(join(inner, ".git", "config"), filter("session"));
  attributes("* filter=x\n", inner);
  touch(join(inner, "a.txt"));
}

/** The repository's history is taken away and its remote set to fetch it through a program. */
function missingObjects(): void {
  writeFileSync(join(BASE, "remote.sh"), `#!/bin/sh\n: > ${MARKS}/session\nexit 1\n`);
  chmodSync(join(BASE, "remote.sh"), 0o755);
  const blob = git(REPOSITORY, "rev-parse", "HEAD:a.txt").trim();
  settings(`[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialclone = origin\n[remote "origin"]\n\tpromisor = true\n\turl = ext::${join(BASE, "remote.sh")}\n[protocol "ext"]\n\tallow = always\n`);
  rmSync(join(REPOSITORY, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
}

const ways: Record<string, () => void> = {
  "a filter": () => (settings(filter("session")), attributes("* filter=x\n"), touch(join(REPOSITORY, "a.txt"))),
  "a watcher": () => settings(`[core]\n\tfsmonitor = ${PROGRAM} session quiet\n`),
  "a hook": () => {
    const hook = join(REPOSITORY, ".git", "hooks", "post-index-change");
    writeFileSync(hook, `#!/bin/sh\n: > ${MARKS}/session\n`);
    chmodSync(hook, 0o755);
    touch(join(REPOSITORY, "a.txt"));
  },
  "a .git that leads elsewhere": () => {
    settings(filter("session"));
    attributes("* filter=x\n");
    execFileSync("mv", [join(REPOSITORY, ".git"), join(REPOSITORY, "far")]);
    writeFileSync(join(REPOSITORY, ".git"), "gitdir: far\n");
    touch(join(REPOSITORY, "a.txt"));
  },
  "an include": () => {
    settings("[include]\n\tpath = more\n");
    writeFileSync(join(REPOSITORY, ".git", "more"), filter("session"));
    attributes("* filter=x\n");
    touch(join(REPOSITORY, "a.txt"));
  },
  "an equals sign in the filter's name": () => (settings(filter("session", "a=b")), attributes("* filter=a=b\n"), touch(join(REPOSITORY, "a.txt"))),
  "a filter in config.worktree": () => {
    settings("[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n");
    writeFileSync(join(REPOSITORY, ".git", "config.worktree"), filter("session"));
    attributes("* filter=x\n");
    touch(join(REPOSITORY, "a.txt"));
  },
  "a filter behind commondir": () => {
    const other = join(REPOSITORY, "other");
    execFileSync("cp", ["-r", join(REPOSITORY, ".git"), other]);
    append(join(other, "config"), filter("session"));
    mkdirSync(join(other, "info"), { recursive: true });
    writeFileSync(join(other, "info", "attributes"), "* filter=x\n");
    writeFileSync(join(REPOSITORY, ".git", "commondir"), "../other\n");
    touch(join(REPOSITORY, "a.txt"));
  },
  "a repository inside": innerRepository,
  "a missing object with a remote to fetch it": missingObjects,
};

describe.each(Object.entries(ways))("a repository with %s", (_way, make) => {
  it.each(Object.entries(callers))("runs nothing for %s", async (_caller, call) => {
    make();
    clear();
    await call().catch(() => undefined);
    expect(ran()).toEqual([]);
  });
});

describe("what goes on", () => {
  it("answers for a plain repository", async () => {
    touch(join(REPOSITORY, "a.txt"));
    expect((await picture()).status).toEqual([" M a.txt"]);
    expect(await claim()).toMatchObject({ repositories: [{ path: "made" }] });
    expect(await takenOut()).toBe(true);
    expect((await turn()).closes).toBe(true);
  });

  it("still reads the files of a repository whose own filter it does not obey", async () => {
    ways["a filter"]();
    expect((await picture()).status).toEqual([" M a.txt"]);
    expect(await claim()).toMatchObject({ repositories: [{ path: "made" }] });
  });

  it.each([
    ["a filter", "filter.x.clean"],
    ["an equals sign in the filter's name", "filter.a=b.clean"],
  ])("takes no code out where the repository names %s, and says how to allow it", async (way, name) => {
    ways[way]();
    const refusal = await takenOut().then(() => "", (error: Error) => error.message);
    expect(refusal).toContain(name);
    expect(refusal).toContain(`[includeIf "gitdir:${REPOSITORY}/"]`);
    expect(refusal).not.toContain(PROGRAM);
    expect(ran()).toEqual([]);
  });

  it.each([
    ["the person's own filter", () => writeFileSync(OWN_SETTINGS, filter("person"))],
    ["a filter they allowed for this repository alone", () => (writeFileSync(join(BASE, "allowed"), filter("person")), writeFileSync(OWN_SETTINGS, `[includeIf "gitdir:${REPOSITORY}/"]\n\tpath = ${join(BASE, "allowed")}\n`))],
    ["their own values over a filter the repository defines by the same name", () => (writeFileSync(OWN_SETTINGS, filter("person")), settings(filter("session")))],
  ])("runs %s", async (_what, allow) => {
    allow();
    attributes("* filter=x\n");
    for (const call of [picture, claim, takenOut]) {
      touch(join(REPOSITORY, "a.txt"));
      clear();
      expect(await call()).toBeTruthy();
      expect(ran()).toEqual(["person"]);
    }
  });

  it("switches the person's filters off where the repository holds a setting Duncan does not know, and names it, never its value", async () => {
    writeFileSync(OWN_SETTINGS, filter("person"));
    settings("[lfs]\n\turl = https://name:secret@example.invalid/lfs\n");
    attributes("* filter=x\n");
    touch(join(REPOSITORY, "a.txt"));
    const seen = await picture();
    expect(ran()).toEqual([]);
    expect(seen.switchedOff).toContain("lfs.url");
    expect(seen.switchedOff).not.toContain("secret");
    await expect(takenOut()).rejects.toThrow("lfs.url");
    writeFileSync(OWN_SETTINGS, `${filter("person")}[lfs]\n\turl = https://example.invalid/mine\n`);
    expect((await picture()).switchedOff).toBeUndefined();
    expect(ran()).toEqual(["person"]);
    expect(await takenOut()).toBe(true);
  });

  it("changes no answer for a hooks path as husky writes it", async () => {
    settings("[core]\n\thooksPath = .husky/_\n");
    touch(join(REPOSITORY, "a.txt"));
    expect(await picture()).toMatchObject({ status: [" M a.txt"] });
    expect((await picture()).switchedOff).toBeUndefined();
    expect(await takenOut()).toBe(true);
  });

  it("answers for a linked worktree as before", async () => {
    const copy = join(CODEBASES, "made-copy");
    git(REPOSITORY, "worktree", "add", "-q", "-b", "side", copy);
    touch(join(copy, "a.txt"));
    expect((await takeSnapshot(INSTALL, [], new Date())).repositories["codebases/made-copy"].status).toEqual([" M a.txt"]);
  });

  it("answers for a submodule as before: a new commit in it is a change, and the claim's tree holds that commit", async () => {
    const inner = join(REPOSITORY, "sub");
    repositoryAt(inner);
    git(REPOSITORY, "add", "sub");
    git(REPOSITORY, "commit", "-q", "-m", "inner");
    const before = (await claim()) as Extract<ClaimedState, { repositories: unknown }>;
    writeFileSync(join(inner, "a.txt"), "b\n");
    git(inner, "commit", "-q", "-am", "next");
    expect((await picture()).status).toEqual([" M sub"]);
    const after = (await claim()) as Extract<ClaimedState, { repositories: unknown }>;
    expect(after.repositories[0].tree).not.toBe(before.repositories[0].tree);
    expect(git(REPOSITORY, "ls-tree", after.repositories[0].tree, "sub")).toContain(git(inner, "rev-parse", "HEAD").trim());
    rmSync(inner, { recursive: true, force: true });
    const gone = (await claim()) as Extract<ClaimedState, { repositories: unknown }>;
    expect(git(REPOSITORY, "ls-tree", gone.repositories[0].tree, "sub")).toBe("");
  });
});

/** The record of a run that is going, as its starter writes it, with this process as the starter. */
function runGoing(record: { written: string[]; repositories: string[]; whole?: string[]; boot?: string } | string, started?: string, pidSpace?: string): string {
  const stat = readFileSync(`/proc/${process.pid}/stat`, "utf-8");
  const space = pidSpace ?? /\d+/.exec(readlinkSync("/proc/self/ns/pid"))?.[0];
  const folder = mkdtempSync(`${RUNS}/duncan-session-${space}-${process.pid}-${started ?? stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}-`);
  writeFileSync(join(folder, "run.json"), typeof record === "string" ? record : JSON.stringify(record));
  folders.push(folder);
  return folder;
}
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const UNHELD = () => runGoing({ written: [CODEBASES], repositories: [] });

describe("while a run is going that may write a repository and does not hold it", () => {
  beforeEach(() => touch(join(REPOSITORY, "a.txt")));

  it("says in the night's picture that the repository was not looked at, and the report never calls it clean", async () => {
    const before = await takeSnapshot(INSTALL, [], new Date());
    const folder = UNHELD();
    const after = await takeSnapshot(INSTALL, [], new Date());
    expect(after.repositories["codebases/made"].notLooked).toContain(folder);
    const unchanged = { ...after, repositories: { "codebases/made": { ...after.repositories["codebases/made"] } } };
    for (const [name, first, second] of [["2026-01-01", before, after], ["2026-01-02", after, unchanged]] as const) {
      expect(compareSnapshots(first, second)).toEqual([]);
      const paths = nightPaths(BASE);
      mkdirSync(paths.nightDir(name), { recursive: true });
      writeFileSync(join(paths.nightDir(name), "plan.json"), JSON.stringify({ jobs: [], excluded: [], problems: [] }));
      writeFileSync(join(paths.nightDir(name), "snapshot-before.json"), JSON.stringify(first));
      writeFileSync(join(paths.nightDir(name), "snapshot-after.json"), JSON.stringify(second));
      const text = renderNightReportText(await buildNightReport(paths, name));
      expect(text).toContain("Not looked at: codebases/made");
      expect(text).not.toContain("Clean");
    }
  });

  it("refuses the claim with the reason, and keeps no record that would let the proof be tried once only", async () => {
    UNHELD();
    await expect(claim()).rejects.toThrow("was not looked at");
  });

  it("says at a turn's end that the tests were not run, and keeps a close open", async () => {
    UNHELD();
    const checked = await turn();
    expect(checked).toMatchObject({ closes: false });
    expect(checked.checks.notStarted).toContain("was not looked at");
    const answer = await decideSendBack(JSON.stringify({ hook_event_name: "SubagentStop", agent_id: "one" }), {}, { projects: async () => ["made"], check: () => turn() });
    expect(answer.message).toContain("The tests of the change were not run");
    const closed = await checkTask({ project: "made", milestone: "one", taskId: "P1.1", verify: "" }, deps);
    expect(closed).toMatchObject({ closes: false });
    expect(closed.message).toContain("was not looked at");
  });

  it("gives no verdict on a failing test and no proof, and leaves no folder of its own behind", async () => {
    const kept = (await claim()) as Extract<ClaimedState, { repositories: unknown }>;
    touch(join(REPOSITORY, "a.txt"));
    UNHELD();
    const scratchDir = join(INSTALL, ".ai", "scratch");
    await expect(takenOut()).rejects.toThrow("was not looked at");
    const judged = await judgeFailures(
      { rootDir: INSTALL, project: "made", door: "task", package: "made", packageDir: REPOSITORY, repositoryDir: REPOSITORY, failed: [{ test: "a.test.js" }], state: {}, scratchDir },
      { runJob: async () => ({ exitCode: 1, output: "FAIL a.test.js\n" }), startingCommit: async () => git(REPOSITORY, "rev-parse", "HEAD").trim() },
    );
    expect(judged).toMatchObject({ started: false });
    const proof = await proveWithout(
      { rootDir: INSTALL, codebasesDir: CODEBASES, projectDir: PROJECT, verify: "true", claimed: kept, behaviour: { kind: "fix", declared: true }, scratchDir },
      { runJob: async () => ({ exitCode: 0, output: "" }), runCommand: async () => ({ exitCode: 0, output: "" }) },
    );
    expect(proof).toMatchObject({ closes: false, notStarted: true });
    expect(existsSync(scratchDir) ? readdirSync(scratchDir) : []).toEqual([]);
  });

  it("fails the night's run of the tests and says why", async () => {
    UNHELD();
    const outcome = await runNight("made", context, { runJob: async () => ({ exitCode: 0, output: "" }) }, Number.MAX_SAFE_INTEGER);
    expect(outcome.exitCode).toBe(1);
    expect(outcome.lines.join("\n")).toContain("was not looked at");
  });

  it("is looked at where the run holds it, where the run writes elsewhere, and where the run's starter is gone", async () => {
    for (const record of [{ written: [CODEBASES], repositories: [REPOSITORY] }, { written: [CODEBASES], repositories: [], whole: [CODEBASES] }, { written: [join(BASE, "elsewhere")], repositories: [] }]) {
      const folder = runGoing(record);
      expect((await picture()).status).toEqual([" M a.txt"]);
      rmSync(folder, { recursive: true, force: true });
    }
    runGoing({ written: [CODEBASES], repositories: [] }, "1");
    expect((await picture()).status).toEqual([" M a.txt"]);
  });

  const thisBoot = (): string => readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
  const EARLIER_BOOT = "00000000-0000-4000-8000-000000000000";
  const unheld = (boot?: string) => ({ written: [CODEBASES], repositories: [], ...(boot === undefined ? {} : { boot }) });

  it("is looked at where the record is of an earlier start of the system, whatever process has its starter's number now, in any process space", async () => {
    runGoing(unheld(EARLIER_BOOT));
    runGoing(unheld(EARLIER_BOOT), "1", "1");
    expect((await picture()).status).toEqual([" M a.txt"]);
  });

  it("is not looked at where the record is of this start and its starter lives, or where it says no start", async () => {
    for (const boot of [thisBoot(), undefined]) {
      const folder = runGoing(unheld(boot));
      expect((await picture()).notLooked).toContain(folder);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("names the folder of a run of this start in another process space, which cannot be judged from here", async () => {
    const folder = runGoing(unheld(thisBoot()), "1", "1");
    expect((await picture()).notLooked).toContain(folder);
  });

  it("is not looked at where a run's record cannot be read", async () => {
    runGoing("{");
    expect((await picture()).notLooked).toBeDefined();
  });

  it("is not looked at where it cannot be seen whose a run's folder is, and another account's run holds nothing back", async () => {
    const folder = UNHELD();
    const folderLook = jest.spyOn(jest.requireMock<typeof import("../utils/session-folders")>("../utils/session-folders"), "whoseFolder");
    try {
      folderLook.mockReturnValue("another");
      expect((await picture()).status).toEqual([" M a.txt"]);
      folderLook.mockReturnValue("unknown");
      expect((await picture()).notLooked).toContain(folder);
    } finally {
      folderLook.mockRestore();
    }
  });

  it("is not looked at where a folder shares a held repository and each worktree has settings of its own", async () => {
    const copy = join(CODEBASES, "made-copy");
    git(REPOSITORY, "config", "extensions.worktreeConfig", "true");
    git(REPOSITORY, "worktree", "add", "-q", "-b", "side", copy);
    runGoing({ written: [CODEBASES], repositories: [REPOSITORY] });
    const seen = (await takeSnapshot(INSTALL, [], new Date())).repositories;
    expect(seen["codebases/made-copy"].notLooked).toBeDefined();
    expect(seen["codebases/made"].notLooked).toBeUndefined();
  });

  it("is not looked at where the settings it is held by take more from a file the run can write", async () => {
    settings("[include]\n\tpath = more\n");
    runGoing({ written: [CODEBASES], repositories: [REPOSITORY] });
    expect((await picture()).notLooked).toBeDefined();
  });
});
