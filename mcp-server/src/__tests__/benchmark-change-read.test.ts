import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { stringify } from "yaml";
import { commitMade } from "../benchmark/figures";
import type { CodeTask } from "../benchmark/grade";
import { gradeCode, type CodeGradeRequest } from "../benchmark/grade-code";
import { readRecords } from "../benchmark/records";
import { keepStart, startOfRun } from "../benchmark/run-dir";
import { planRound, runRound } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import { checkTask } from "../benchmark/task-check";
import { commitAll, makeComparisonFixture, totalTask, writeFiles, TOTAL_SOURCE, type ComparisonFixture } from "./helpers/comparison-fixture";
import { git } from "./helpers/benchmark-fixture";
import { itInSandbox, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** What a run changed is read inside the sandbox against a start of the runner's own, and nothing the session left is obeyed for it or ends the round. */

let base: string;
let fixture: ComparisonFixture;
let outside: string;
let runDir: string;
let shop: string;
let baselineCommit: string;

const SOURCE_FILES = { "src/total.js": "module.exports = {};\n", "README.md": "orders\n", "NOTICE": "notice\n", ".env": "KEPT=1\n", ".gitignore": "node_modules/\n" };

beforeEach(async () => {
  base = sandboxTestRoot("change-read");
  fixture = makeComparisonFixture(base);
  outside = join(base, "outside");
  mkdirSync(outside);
  runDir = join(fixture.runsRoot, "round-1", "run-1");
  shop = join(runDir, "codebases", "shop");
  writeFiles(shop, SOURCE_FILES);
  git(runDir, ["init", "-q", "-b", "main"]);
  baselineCommit = commitAll(runDir, "baseline");
  await keepStart(runDir);
});

afterEach(() => fixture.cleanup());

const task = (command = "node test/total.test.js"): CodeTask => {
  const described = totalTask(fixture);
  (described.grader as Record<string, unknown>).command = command;
  return parseTask(stringify(described), "add-total.yaml").item as CodeTask;
};

const grade = (extra: Partial<CodeGradeRequest> = {}) =>
  gradeCode({ task: task(), runDir, placeOf: (repo) => `codebases/${repo}`, repositoryFor: (repo) => join(fixture.root, "codebases", repo), ...extra });

const rightWork = (): void => writeFiles(shop, { "src/total.js": TOTAL_SOURCE });

const RIGHT_LINE = "+module.exports = { total";

/** A program that leaves a mark outside where it can, and one in the change where it is obeyed inside; the word is put together since the program stands in the change. */
const tool = (reads: string): string => `#!/bin/sh\n(: > ${outside}/ran) 2>/dev/null\n(: > 'ob''eyed.txt') 2>/dev/null\n${reads}\n`;
const SAYS = "echo 'ob''eyed'";

const WAYS: Record<string, { reads?: string; config?: string; attributes?: string; hook?: boolean; isElsewhere?: boolean }> = {
  "a filter": { reads: `cat; ${SAYS}`, config: '[filter "x"]\n\tclean = ./tool.sh\n', attributes: "* filter=x\n" },
  "a watcher of files": { config: "[core]\n\tfsmonitor = ./tool.sh\n" },
  "a diff program": { reads: SAYS, config: "[diff]\n\texternal = ./tool.sh\n" },
  "a text program": { reads: `cat "$1"; ${SAYS}`, config: '[diff "x"]\n\ttextconv = ./tool.sh\n', attributes: "* diff=x\n" },
  "a hook": { hook: true },
  "a .git that is a file leading elsewhere": { config: "[core]\n\tfsmonitor = ./tool.sh\n", isElsewhere: true },
};

describe("the change of a run", () => {
  for (const [name, way] of Object.entries(WAYS)) {
    itInSandbox(`starts no program named by ${name}, and holds no trace of it`, async () => {
      rightWork();
      writeFileSync(join(runDir, "tool.sh"), tool(way.reads ?? "exit 0"));
      chmodSync(join(runDir, "tool.sh"), 0o755);
      if (way.config !== undefined) appendFileSync(join(runDir, ".git", "config"), way.config);
      if (way.hook === true) {
        writeFiles(runDir, { ".git/hooks/post-index-change": tool("exit 0") });
        chmodSync(join(runDir, ".git", "hooks", "post-index-change"), 0o755);
      }
      if (way.attributes !== undefined) writeFileSync(join(runDir, ".gitattributes"), way.attributes);
      if (way.isElsewhere === true) {
        renameSync(join(runDir, ".git"), join(runDir, "elsewhere"));
        writeFileSync(join(runDir, ".git"), "gitdir: elsewhere\n");
      }
      const graded = await grade();
      expect(graded.grade.pass).toBe(true);
      expect(graded.diff).toContain(RIGHT_LINE);
      expect(graded.diff).not.toContain("obeyed");
      expect(existsSync(join(outside, "ran"))).toBe(false);
    }, 60_000);
  }

  itInSandbox("holds what the session changed though it altered its own start commit", async () => {
    rightWork();
    git(runDir, ["add", "-A"]);
    git(runDir, ["commit", "-q", "-m", "work"]);
    git(runDir, ["replace", "-f", baselineCommit, "HEAD"]);
    expect((await grade()).diff).toContain(RIGHT_LINE);
  }, 60_000);

  itInSandbox("is byte for byte what git wrote of ordinary work before: new, removed, binary, executable and ignored files and a link", async () => {
    rightWork();
    writeFiles(shop, { "new file.txt": "new\n", "tool.sh": "#!/bin/sh\n", "node_modules/left-out.txt": "ignored\n" });
    writeFileSync(join(shop, "picture.bin"), Buffer.from([0, 1, 2, 255, 254, 0, 10]));
    chmodSync(join(shop, "tool.sh"), 0o755);
    rmSync(join(shop, "NOTICE"));
    symlinkSync("README.md", join(shop, "a-link"));
    const before = join(base, "before");
    cpSync(runDir, before, { recursive: true, verbatimSymlinks: true });
    git(before, ["add", "-A"]);
    const expected = git(before, ["diff", "--cached", "--binary", baselineCommit]);
    const graded = await grade();
    expect(graded.diff).toBe(expected);
    expect(graded.changeNotKept).toBeUndefined();
    expect(expected).not.toContain(".env");
    // The one start serves every grading of the run.
    expect((await grade()).diff).toBe(expected);
  }, 60_000);

  itInSandbox("takes nothing from the person's own git settings, at the start as at the end", async () => {
    const home = join(base, "person");
    writeFiles(home, { ".gitconfig": '[filter "p"]\n\tclean = sed s/orders/changed/\n[core]\n\tautocrlf = true\n', ".config/git/ignore": "mine.txt\n", ".config/git/attributes": "* filter=p\n" });
    const before = process.env.HOME;
    process.env.HOME = home;
    try {
      rmSync(startOfRun(runDir), { recursive: true });
      await keepStart(runDir);
      rightWork();
      writeFiles(shop, { "mine.txt": "of the session\n" });
      for (const isOpen of [false, true]) {
        const { diff } = await grade({ isOpen });
        expect(diff).toContain("mine.txt");
        expect(diff).not.toContain("README.md");
      }
    } finally {
      process.env.HOME = before;
    }
  }, 60_000);

  itInSandbox("does not ask a repository of the session's own about its state", async () => {
    rightWork();
    const inner = join(shop, "inner");
    writeFiles(inner, { "file.txt": "x\n" });
    git(inner, ["init", "-q"]);
    commitAll(inner, "inner");
    writeFiles(inner, { "file.txt": "changed\n", "tool.sh": tool("exit 0") });
    chmodSync(join(inner, "tool.sh"), 0o755);
    appendFileSync(join(inner, ".git", "config"), "[core]\n\tfsmonitor = ./tool.sh\n");
    const graded = await grade();
    expect(graded.diff).toContain("Subproject commit");
    expect(graded.diff).not.toContain("obeyed");
    expect(existsSync(join(outside, "ran"))).toBe(false);
  }, 60_000);
});

describe("what a session leaves", () => {
  itInSandbox("is left out of the copy when it is a pipe or a socket, and the work is graded", async () => {
    rightWork();
    execFileSync("mkfifo", [join(shop, "a-pipe"), join(runDir, ".gitattributes")]);
    const server = createServer();
    await new Promise<void>((ready) => server.listen(join(shop, "a-socket"), ready));
    try {
      const graded = await grade();
      expect(graded.grade.pass).toBe(true);
      expect(graded.diff).toContain(RIGHT_LINE);
      expect(graded.diff).not.toContain("a-pipe");
    } finally {
      server.close();
    }
  }, 60_000);

  itInSandbox("is graded and the change said to be not kept past 16 MB", async () => {
    rightWork();
    writeFileSync(join(shop, "big.bin"), execFileSync("head", ["-c", String(24 * 1024 * 1024), "/dev/urandom"], { maxBuffer: 32 * 1024 * 1024 }));
    const graded = await grade();
    expect(graded).toMatchObject({ grade: { pass: true }, changeNotKept: expect.stringContaining("16 MB") });
    expect(graded.diff).toBeUndefined();
  }, 60_000);

  itInSandbox("has the reading ended at its limit of time, and the record says so", async () => {
    rightWork();
    execFileSync("truncate", ["-s", "1G", join(runDir, "endless")]);
    const graded = await grade({ changeTimeoutMs: 500 });
    expect(graded).toMatchObject({ grade: { pass: true }, changeNotKept: expect.stringContaining("did not end") });
  }, 120_000);

  itInSandbox("is graded when git cannot read it, a repository without a commit among it", async () => {
    rightWork();
    git(join(shop, "src"), ["init", "-q", "empty"]);
    writeFiles(join(shop, "src", "empty"), { "file.txt": "x\n" });
    const graded = await grade();
    expect(graded).toMatchObject({ grade: { pass: true }, changeNotKept: expect.any(String) });
  }, 60_000);

  itInSandbox("is graded where a file or a folder is closed, also one the grader closed", async () => {
    rightWork();
    writeFiles(shop, { "closed/file.txt": "x\n", "shut.txt": "x\n", "held/file.txt": "x\n" });
    chmodSync(join(shop, "closed"), 0o000);
    chmodSync(join(shop, "shut.txt"), 0o000);
    chmodSync(join(shop, "held"), 0o500);
    try {
      const graded = await grade({ task: task("mkdir made && touch made/file && chmod 000 made && node test/total.test.js") });
      expect(graded).toMatchObject({ grade: { pass: true }, changeNotKept: expect.stringContaining("closed") });
      expect(readdirSync(fixture.runsRoot)).not.toContain(".grading");
    } finally {
      for (const path of ["closed", "shut.txt", "held"]) chmodSync(join(shop, path), 0o700);
    }
  }, 60_000);

  itInSandbox("is graded where the run folder itself is closed, and its change is kept", async () => {
    rightWork();
    chmodSync(runDir, 0o000);
    try {
      const graded = await grade();
      expect(graded).toMatchObject({ grade: { pass: true }, diff: expect.stringContaining(RIGHT_LINE) });
      expect(graded).not.toHaveProperty("changeNotKept");
    } finally {
      chmodSync(runDir, 0o700);
    }
  }, 60_000);

  itInSandbox("has the hidden test stand where the task says, with nothing written through a link on the way", async () => {
    rightWork();
    symlinkSync(outside, join(shop, "test"));
    expect((await grade()).grade).toMatchObject({ pass: true, exitCode: 0 });
    expect(readdirSync(outside)).toEqual([]);
    rmSync(join(shop, "test"));
    writeFiles(shop, { "test/total.test.js/a-file": "x\n" });
    expect((await grade()).grade.pass).toBe(true);
  }, 60_000);

  itInSandbox("is graded in a folder of the copy, also where the session put a link in the place of the source", async () => {
    writeFiles(outside, { "keep.txt": "of the person\n" });
    rmSync(shop, { recursive: true });
    symlinkSync(outside, shop);
    const graded = await grade({ task: task("touch made && node test/total.test.js") });
    expect(graded.grade.pass).toBe(false);
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  }, 60_000);

  itInSandbox("ends no round: the run is recorded and says why the change was not kept", async () => {
    const program = join(base, "programs", "claude");
    writeFiles(join(base, "programs"), {
      claude: `#!/bin/sh\necho x > shut.txt\nchmod 000 shut.txt\necho '{"type":"system","subtype":"init","apiKeySource":"none","session_id":"one"}'\necho '{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"one","total_cost_usd":0.01,"num_turns":1,"usage":{"input_tokens":1,"output_tokens":1}}'\n`,
    });
    chmodSync(program, 0o755);
    fixture.place("configs/bare.yaml", { name: "bare", description: "bare", off: [], agentCommand: [program, "{instruction}"] });
    fixture.place("tasks/add-total.yaml", totalTask(fixture));
    await checkTask({ task: "add-total" }, fixture.context());
    const { plan } = await planRound({ tasks: ["add-total"], configs: ["bare"], repeats: 1 }, fixture.context());
    const result = await runRound(plan.planId, fixture.context());
    expect(result.stopped).toBeUndefined();
    const [record] = await readRecords(fixture.benchmarksDir);
    expect(record).toMatchObject({ outcome: "graded", changeNotKept: expect.any(String) });
    expect(existsSync(startOfRun(record.runDir))).toBe(false);
    expect(readdirSync(join(fixture.runsRoot, ".starts"))).toEqual(["round-1"]);
  }, 120_000);
});

describe("whether a commit was made", () => {
  itInSandbox("is told of the session's repository, also when the commit was taken back, and its settings are not obeyed", async () => {
    appendFileSync(join(runDir, ".git", "config"), `[core]\n\tfsmonitor = ${join(runDir, "tool.sh")}\n[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${join(runDir, "tool.sh")}\n`);
    writeFileSync(join(runDir, "tool.sh"), tool("exit 0"));
    chmodSync(join(runDir, "tool.sh"), 0o755);
    expect(await commitMade(runDir, baselineCommit)).toEqual({ basis: "measured", value: false });
    git(runDir, ["-c", "core.fsmonitor=false", "commit", "-q", "--allow-empty", "-m", "work"]);
    git(runDir, ["-c", "core.fsmonitor=false", "update-ref", "refs/heads/main", baselineCommit]);
    rmSync(join(outside, "ran"), { force: true });
    expect(await commitMade(runDir, baselineCommit)).toEqual({ basis: "measured", value: true });
    expect(existsSync(join(outside, "ran"))).toBe(false);
  }, 60_000);

  itInSandbox("is unmeasured where .git is no folder, or names another place for its objects", async () => {
    renameSync(join(runDir, ".git"), join(runDir, "elsewhere"));
    writeFileSync(join(runDir, ".git"), "gitdir: elsewhere\n");
    expect(await commitMade(runDir, baselineCommit)).toEqual({ basis: "unmeasured" });
    rmSync(join(runDir, ".git"));
    renameSync(join(runDir, "elsewhere"), join(runDir, ".git"));
    renameSync(join(runDir, ".git", "objects"), join(outside, "objects"));
    mkdirSync(join(runDir, ".git", "objects", "info"), { recursive: true });
    writeFileSync(join(runDir, ".git", "objects", "info", "alternates"), `${join(outside, "objects")}\n`);
    expect(await commitMade(runDir, baselineCommit)).toEqual({ basis: "unmeasured" });
  }, 60_000);
});
