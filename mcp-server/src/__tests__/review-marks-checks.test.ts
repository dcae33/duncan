let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: `${TEST_ROOT}/domains/it/projects`, codebasesDir: `${TEST_ROOT}/codebases`, heavyJobsDir: `${TEST_ROOT}/heavy-jobs` };
  },
}));

import { PlanParts } from "./helpers/review-marks-fixture";
import { mkdirSync } from "node:fs";
import { tryLock } from "../heavy/registry";
import { releaseLock } from "../heavy/registry";
import { chmodSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { claimTaskCore } from "../commands/core";
import { clearAbandonedCopies } from "../review/copy";
import { CHECK_KIND, registerJob } from "../heavy/registry";
import { reviewsFolder } from "../review/record";
import { CONFIRM_MISMATCH, runReviewChange } from "../review/run";
import { answered, commitAll, git, Install, PLAN_NAME, put, sessionResult, printed } from "./helpers/review-marks-fixture";

let install: Install;
const FAIL = { exitCode: 1, output: "FAIL src/__tests__/a.test.js\n  ● a\n" };

beforeEach(() => {
  install = new Install("review-marks-checks");
  TEST_ROOT = install.root;
});
afterEach(() => install.remove());

const noSessionRecord = () => {
  const [record] = install.records();
  expect(install.requests).toEqual([]);
  expect(record).toMatchObject({ format: 2, status: "check-failed", round: 1, work: { plan: PLAN_NAME } });
  expect(record).not.toHaveProperty("session");
  expect(record).not.toHaveProperty("keptFiles");
  return record;
};

describe("the checks before a session", () => {
  it("runs the tests, the commands and the invariants, then one session, and keeps a record with the start", async () => {
    install.make({ invariants: ["test -f codebases/demo/.gitignore"] });
    const result = await install.review();
    expect(result.outcome).toBe("read");
    expect(install.requests).toHaveLength(1);
    expect(install.jobCalls.length).toBeGreaterThan(0);
    const [record] = install.records();
    expect(record).toMatchObject({ format: 2, status: "read", round: 1, folder: "codebases/demo", disputes: [], size: { files: 1, linesAdded: 1, linesRemoved: 1 } });
    expect(record.confirmedStart).toBe(git(install.repository, "rev-parse", "v1"));
    expect(record.startCommit).toBe(record.confirmedStart);
    expect(record.checks.passed.map((entry: { check: string }) => entry.check)).toEqual(["suite", "done-when", "invariant"]);
    expect(record.checks.failed).toEqual([]);
    expect(record.checks.notTried).toEqual([]);
  });

  it("starts its one session with no name, reach or cap", async () => {
    install.make();
    await install.review();
    const [request] = install.requests;
    for (const field of ["name", "reach", "capUsd", "mustHoldCap", "beforeRun"]) expect(request).not.toHaveProperty(field);
  });

  it("ends in a record with no session when a test fails", async () => {
    install.make();
    install.jobs = [FAIL, FAIL, { exitCode: 0, output: "" }];
    const result = await install.review();
    expect(result.outcome).toBe("check-failed");
    expect(noSessionRecord().checks.failed).toMatchObject([{ check: "suite", exitCode: 1 }]);
    expect(result.lines.join("\n")).toContain("src/__tests__/a.test.js");
  });

  it("ends in a record with no session when a command of the Done When fails", async () => {
    install.make({ doneWhen: ["test -f no-such-file"] });
    await install.review();
    expect(noSessionRecord().checks.failed).toMatchObject([{ check: "done-when", command: "test -f no-such-file" }]);
  });

  it("ends in a record with no session when an invariant fails", async () => {
    install.make({ invariants: ["test -f no-such-invariant"] });
    await install.review();
    expect(noSessionRecord().checks.failed).toMatchObject([{ check: "invariant", command: "test -f no-such-invariant" }]);
  });

  it("names the tests that cannot start and each command after them as not tried, and goes on to the session", async () => {
    install.make({ doneWhen: ["test -f codebases/demo/package.json", "test -f codebases/demo/.gitignore"], invariants: ["test -d codebases/demo/src", "test -f codebases/demo/package.json"] });
    install.jobs = [{ exitCode: 75, output: "" }];
    const result = await install.review();
    expect(result.outcome).toBe("read");
    expect(install.requests).toHaveLength(1);
    const [record] = install.records();
    expect(record.checks.notTried.map((entry: { check: string; command: string }) => entry.command)).toEqual([expect.stringContaining("tests-for"), "test -f codebases/demo/package.json", "test -f codebases/demo/.gitignore", "test -d codebases/demo/src"]);
    expect(record.checks.notTried[0]).toMatchObject({ check: "tests", why: expect.stringContaining("could not start") });
    expect(record.checks.passed).toEqual([]);
  });

  it("names the command that cannot start and the ones after it", async () => {
    install.make({ doneWhen: ["test -f codebases/demo/package.json", "exit 75", "test -d codebases/demo/src"] });
    await install.review();
    expect(install.records()[0].checks.notTried.map((entry: { command: string }) => entry.command)).toEqual(["exit 75", "test -d codebases/demo/src"]);
  });

  it("refuses, with no record, while another check runs in the folder", async () => {
    install.make();
    registerJob(join(install.root, "heavy-jobs"), { argv: ["another check"], cwd: install.repository, kind: CHECK_KIND, estimatedPeakMb: 0, shard: null });
    await expect(install.review()).rejects.toThrow("a check is already running in codebases/demo");
    expect(install.records()).toEqual([]);
    expect(install.requests).toEqual([]);
  });

  it("refuses when a check changes the files the yes was given for", async () => {
    install.make({ doneWhen: ["echo 'module.exports = 1;' > codebases/demo/src/a.js"] });
    await expect(install.review()).rejects.toThrow(CONFIRM_MISMATCH);
    expect(install.requests).toEqual([]);
  });
});

describe("what is refused with no record", () => {
  const refuses = async (input: Record<string, unknown>, message: string) => {
    await expect(install.planOf(input)).rejects.toThrow(message);
    await expect(runReviewChange(input, "any", install.context())).rejects.toThrow(message);
    expect(install.records()).toEqual([]);
    expect(install.requests).toEqual([]);
    expect(install.jobCalls).toEqual([]);
  };

  it("an open task, and a task of the plan never claimed", async () => {
    install.make();
    install.state({ "P1.1": "in_progress" });
    await refuses(install.input(), "not done: P1.1");
    install.state({});
    await refuses(install.input(), "not done: P1.1");
  });

  it("paths", async () => {
    install.make();
    await refuses(install.input({ paths: ["src"] }), "paths");
  });

  it("marks with no plan, milestone or spec, and no start at the first review", async () => {
    install.make();
    await refuses({ project: "demo", marks: true, from: "v1", model: "sonnet" }, "plan, a milestone or a spec");
    await refuses({ project: "demo", plan: PLAN_NAME, marks: true, model: "sonnet" }, "starting point is missing");
  });

  it("another start at a second review, while the same start or none is taken", async () => {
    install.make({ doneWhen: ["test -f no-such-file"] });
    await install.review();
    commitAll(install.repository, "work");
    await expect(install.planOf(install.input({ from: "HEAD" }))).rejects.toThrow("first review");
    expect((await install.planOf(install.input())).round).toBe(2);
    const { from: _from, ...withoutFrom } = install.input();
    const planned = await install.planOf(withoutFrom);
    expect(planned.startCommit).toBe(git(install.repository, "rev-parse", "v1"));
    expect(install.records()).toHaveLength(1);
  });

  it("a plan over two repositories", async () => {
    install.make({ files: ["codebases/demo/one/src/a.js", "codebases/demo/two/src/a.js"] });
    install.remove();
    install = new Install("review-marks-checks");
    TEST_ROOT = install.root;
    for (const name of ["one", "two"]) install.makeRepository(join(install.repository, name));
    put(join(install.projectDir, "specs", "feature.md"), "# feature\n");
    install.plan({ files: ["codebases/demo/one/src/a.js", "codebases/demo/two/src/a.js"] });
    install.state();
    await refuses(install.input(), "two repositories");
  });

  it("a plan over two copies of one repository", async () => {
    install.make();
    git(install.repository, "worktree", "add", "-q", "-b", "other", join(install.root, "tree"), "v1");
    install.plan({ files: ["codebases/demo/src/a.js", "tree/src/a.js"] });
    await refuses(install.input(), "two copies");
  });
});

describe("the folder of the review", () => {
  it("checks, reads and copies the worktree the plan's tasks name, with the repository on another branch", async () => {
    install.make({ files: ["tree/src/a.js"], doneWhen: ["grep -q in-the-tree tree/src/a.js"] });
    git(install.repository, "checkout", "-q", "src/a.js");
    git(install.repository, "switch", "-q", "main");
    git(install.repository, "worktree", "add", "-q", "-b", "feature", join(install.root, "tree"), "v1");
    install.installPackages(join(install.root, "tree"));
    put(join(install.root, "tree", "src", "a.js"), 'module.exports = "in-the-tree";\n');
    const planned = await install.planOf();
    expect(planned.folder).toBe("tree");
    const result = await install.review();
    expect(result.outcome).toBe("read");
    expect(install.jobCalls.map((call) => call.cwd)).toContain(join(install.root, "tree"));
    expect(install.seen[0].change).toContain("+module.exports = \"in-the-tree\";");
    expect(install.seen[0].a).toContain("in-the-tree");
    expect(install.records()[0]).toMatchObject({ folder: "tree", repository: "demo" });
  });

  it("tests only the folder of a review with a spec alone, not the copies of tasks in progress", async () => {
    install.make({ doneWhen: ["exit 1"] });
    git(install.repository, "worktree", "add", "-q", "-b", "other", join(install.root, "tree"), "v1");
    put(join(install.root, "tree", "src", "a.js"), 'module.exports = "other work";\n');
    install.plan({ files: ["tree/src/a.js"] }, "20261202-other.md");
    install.state({ "P1.1": "in_progress" }, "", "other", "20261202-other.md");
    const input = { project: "demo", spec: "feature.md", marks: true, from: "v1", model: "sonnet" };
    const planned = await install.planOf(input);
    expect(planned.folder).toBe("codebases/demo");
    expect(planned.note).toContain("needs a plan");
    const result = await install.review(input);
    expect(result.outcome).toBe("read");
    expect(install.jobCalls.length).toBeGreaterThan(0);
    expect(install.jobCalls.every((call) => call.cwd === install.repository)).toBe(true);
    expect(install.records()[0]).toMatchObject({ work: { spec: "feature.md" } });
    expect(install.records()[0].work).not.toHaveProperty("plan");
  });

  it("tests the committed change of a review with a spec alone", async () => {
    install.make();
    commitAll(install.repository, "work");
    await install.review({ project: "demo", spec: "feature.md", marks: true, from: "v1", model: "sonnet" });
    expect(install.jobCalls.map((call) => call.command)).toEqual([["npx", "jest", "--runTestsByPath", "src/__tests__/a.test.js"]]);
  });
});

describe("the start", () => {
  it("moves to where the main branch parts when it was taken in since the first review, and says so", async () => {
    install.make({ doneWhen: ["test -f no-such-file"] });
    await install.review();
    commitAll(install.repository, "work");
    git(install.repository, "switch", "-q", "main");
    put(join(install.repository, "elsewhere.txt"), "other work\n");
    const tip = commitAll(install.repository, "other work");
    git(install.repository, "switch", "-q", "work");
    git(install.repository, "merge", "-q", "--no-edit", "main");
    const planned = await install.planOf();
    expect(planned.startCommit).toBe(tip);
    expect(planned.startNote).toContain("main branch was taken in");
    expect(planned.files).toBe(1);
    await install.review();
    expect(install.records()[1]).toMatchObject({ startCommit: tip, confirmedStart: git(install.repository, "rev-parse", "v1"), round: 2 });
  });

  it("says that the main branch is not known where there is none", async () => {
    install.make();
    git(install.repository, "branch", "-q", "-m", "main", "trunk");
    expect((await install.planOf()).startNote).toContain("main branch of this repository is not known");
  });

  it("names the commits the start leaves out since the plan's first claim", async () => {
    install.make();
    const claimedAt = git(install.repository, "rev-parse", "HEAD");
    put(join(install.repository, "src", "b.js"), "early\n");
    const early = commitAll(install.repository, "early part of the work");
    put(join(install.repository, "src", "a.js"), "later\n");
    install.state({ "P1.1": "done" }, `since:\n  - path: demo\n    tree: ${claimedAt}\n    commit: ${claimedAt}\n`);
    const planned = await install.planOf(install.input({ from: early }));
    expect(planned.leftOut).toMatchObject({ commits: 1, first: [expect.stringContaining("early part of the work")] });
    expect(await install.planOf(install.input({ from: "v1" }))).not.toHaveProperty("leftOut");
  });

  it("is kept by a claim from the first one on, also where no whole suite runs elsewhere", async () => {
    install.make();
    install.state({});
    await claimTaskCore({ project: "demo", milestone: "feat", taskId: "P1.1" });
    const state = readFileSync(join(install.projectDir, "state", "milestones", "feat.yaml"), "utf-8");
    expect(state).toContain(`commit: ${git(install.repository, "rev-parse", "HEAD")}`);
    expect(state).toContain("since:");
  });
});

const FINDING = { part: 2, weight: "must-close", kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "Wrong.", case: "A case." };

describe("the confirm value and the plan", () => {
  it("covers the marks, the round and the disputes, and shows the folder and the checks", async () => {
    install.make({ invariants: ["test -d codebases/demo/src"], doneWhen: ["test -f no-such-file"] });
    const planned = await install.planOf();
    expect(planned).toMatchObject({ folder: "codebases/demo", round: 1, checks: ["the tests of the change", "test -f no-such-file", "test -d codebases/demo/src"] });
    const { marks: _marks, plan, ...rest } = install.input();
    const without = await install.planOf({ ...rest, plan });
    expect(without.confirm).not.toBe(planned.confirm);
    put(join(install.root, "no-such-file"), "");
    install.answer = (request) => answered(request, { findings: [FINDING] });
    await install.review();
    const second = await install.planOf();
    expect(second.confirm).not.toBe(planned.confirm);
    const disputed = await install.planOf(install.input({ disputes: [{ id: "f1", reason: "not so" }] }));
    expect(disputed.confirm).not.toBe(second.confirm);
    await expect(install.planOf(install.input({ disputes: [{ id: "f1" }] }))).rejects.toThrow("disputes");
  });

  it("keeps the disputes on the record, and refuses them at a first review", async () => {
    install.make();
    const disputes = [{ id: "f1", reason: "not so" }];
    await expect(install.planOf(install.input({ disputes }))).rejects.toThrow("earlier findings");
    install.answer = (request) => answered(request, { findings: [FINDING] });
    await install.review();
    await install.review(install.input({ disputes }));
    expect(install.records()[1].disputes).toEqual(disputes);
  });

  it("leaves the review without marks as it was: no check is run and the record is of the first format", async () => {
    install.make({ doneWhen: ["test -f no-such-file"] });
    install.state({ "P1.1": "in_progress" });
    const { marks: _marks, ...input } = install.input();
    const planned = await install.planOf(input);
    expect(planned).not.toHaveProperty("folder");
    expect(planned).not.toHaveProperty("round");
    const result = await install.review(input);
    expect(result).not.toHaveProperty("checks");
    expect(install.jobCalls).toEqual([]);
    expect(install.records()).toMatchObject([{ format: 1, outcome: "read" }]);
  });

  it("keeps a session that ended early as a round with a session", async () => {
    install.make();
    install.answer = () => sessionResult({ stdout: printed("no", { is_error: true }) });
    await install.review();
    expect(install.records()[0]).toMatchObject({ format: 2, status: "ended-early", session: { sandbox: "sandboxed" } });
    expect(existsSync(reviewsFolder(install.root, "demo"))).toBe(true);
  });
});

const SIGN_WORDS = "the start moved with a main branch only this machine knows, so commits may have left the change";

describe("a main branch moved over commits of the work", () => {
  const moveMainOver = async (): Promise<Record<string, any>> => {
    put(join(install.repository, "src", "early.js"), "early\n");
    commitAll(install.repository, "early part of the work");
    await install.review();
    git(install.repository, "branch", "-f", "main", "HEAD");
    put(join(install.repository, "src", "later.js"), "later\n");
    await install.review();
    return install.records()[1];
  };

  it("does not move the start where origin has a main branch", async () => {
    install.make();
    git(install.repository, "update-ref", "refs/remotes/origin/main", "main");
    const record = await moveMainOver();
    expect(record.startCommit).toBe(record.confirmedStart);
    expect(record.risk.reasons).not.toContain(SIGN_WORDS);
  });

  it("is a sign of high risk, named first, where only this machine knows the branch", async () => {
    install.make();
    const record = await moveMainOver();
    expect(record.startCommit).not.toBe(record.confirmedStart);
    expect(record.risk.level).toBe("high");
    expect(record.risk.reasons[0]).toBe(SIGN_WORDS);
  });
});

describe("a change no test runner covers", () => {
  const withoutRunner = (plan: PlanParts = {}): void => {
    install.make(plan);
    put(join(install.repository, "package.json"), "{}\n");
    put(join(install.repository, "README.md"), "# demo\n");
    git(install.repository, "add", "package.json", "README.md");
    git(install.repository, "commit", "-q", "-m", "no runner");
    git(install.repository, "tag", "-f", "v1");
  };
  const shown = async (): Promise<{ promised: string[] | undefined; record: Record<string, any>; page: string }> => {
    const promised = (await install.planOf()).checks;
    const result = await install.review();
    return { promised, record: install.records()[0], page: result.lines.join("\n") };
  };

  it("promises no tests and says that none ran, and what ran in their place", async () => {
    withoutRunner();
    const { promised, record, page } = await shown();
    expect(promised).toEqual(["test -f codebases/demo/package.json"]);
    expect(record.checks.notTried).toEqual([]);
    expect(page).toContain("No tests were run. What ran in their place: test");
  });

  it("names a check that could not be tried where nothing at all ran", async () => {
    withoutRunner({ doneWhen: [] });
    const { record, page } = await shown();
    expect(record.checks.notTried).toEqual([expect.objectContaining({ check: "tests" })]);
    expect(record.outcome.next).toBe("full-look");
    expect(page).toContain("No tests were run, and nothing ran in their place.");
  });

  it("asks nothing of a change of documents", async () => {
    withoutRunner({ doneWhen: [] });
    put(join(install.repository, "src", "a.js"), 'module.exports = "a";\n');
    put(join(install.repository, "README.md"), "# demo, told better\n");
    install.answer = (request) => answered(request, { parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: "good", evidence: [{ file: "README.md", line: 1 }] })) });
    const { record } = await shown();
    expect(record.checks.notTried).toEqual([]);
  });

  it.each([
    [0, "The tests of the change were run, and nothing more was checked."],
    [1, "The tests of the change were not run, and nothing more was checked."],
  ])("says with a spec alone what was checked", async (noRunner, sentence) => {
    if (noRunner) withoutRunner();
    else install.make();
    const result = await install.review({ project: "demo", spec: "feature", marks: true, from: "v1", model: "sonnet" });
    expect(result.lines.join("\n")).toContain(sentence);
  });
});

describe("what a session leaves behind", () => {
  it("leaves a record that says so when its files cannot be kept", async () => {
    install.make();
    install.answer = (request) => {
      put(join(request.cwd, "proof.test.js"), "x\n");
      return answered(request);
    };
    put(join(reviewsFolder(install.root, "demo"), "2026-12-26T10-20-30Z-01.kept"), "in the way\n");
    await install.review();
    const [record] = install.records();
    expect(record.status).toBe("read");
    expect(record.keptFiles).toMatchObject({ files: [], failed: expect.stringContaining("EEXIST") });
  });

  it.each(["for findings alone", "with marks"])("keeps a line for a link a session left and names it on the record, in a review %s", async (kind) => {
    install.make();
    install.answer = (request) => {
      put(join(request.cwd, "proof.test.js"), "x\n");
      symlinkSync(join(install.root, "nowhere"), join(request.cwd, "left.link"));
      return answered(request);
    };
    const { marks, ...alone } = install.input();
    await install.review(kind === "with marks" ? { ...alone, marks } : alone);
    const [record] = install.records();
    expect(record.keptFiles).toMatchObject({ files: ["left.link", "proof.test.js"], notKept: ["left.link"] });
    expect(readFileSync(join(record.keptFiles!.folder, "left.link"), "utf-8")).toContain("which was not followed");
  });

  it("takes away an abandoned copy that holds a folder its session closed", async () => {
    const reviews = join(install.root, ".ai", "scratch", "review-change");
    const copy = join(install.copies, "duncan-review-2026-12-25T01-00-00-000Z-104");
    mkdirSync(join(reviews, "2026-12-25T01-00-00-000Z-104"), { recursive: true });
    put(join(copy, "shut", "inside.txt"), "x\n");
    chmodSync(join(copy, "shut"), 0o000);
    try {
      await clearAbandonedCopies(reviews, install.copies);
      expect(existsSync(copy)).toBe(false);
    } finally {
      if (existsSync(copy)) chmodSync(join(copy, "shut"), 0o700);
    }
  });

  it("takes away the copies of its own reviews that run no more, and no other", async () => {
    install.make();
    const copyOf = (name: string, own: boolean): string[] => {
      if (own) mkdirSync(join(install.root, ".ai", "scratch", "review-change", name), { recursive: true });
      const folders = ["", "-given"].map((end) => join(install.copies, `duncan-review-${name}${end}`));
      folders.forEach((folder) => put(join(folder, "a.js"), "x\n"));
      return folders;
    };
    const ended = copyOf("2026-12-25T01-00-00-000Z-101", true);
    const foreign = copyOf("2026-12-25T01-00-00-000Z-102", false);
    const running = copyOf("2026-12-25T01-00-00-000Z-103", true);
    const lock = join(install.root, ".ai", "scratch", "review-change", "2026-12-25T01-00-00-000Z-103", "running.lock");
    expect(tryLock(lock, Number.POSITIVE_INFINITY)).toBe(true);
    try {
      await install.review();
    } finally {
      releaseLock(lock);
    }
    expect(ended.map((folder) => existsSync(folder))).toEqual([false, false]);
    expect([...foreign, ...running].map((folder) => existsSync(folder))).toEqual([true, true, true, true]);
  });
});
