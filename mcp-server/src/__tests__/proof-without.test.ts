import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaimedState, keepClaimedState } from "../tasks/claimed-state";
import type { TaskBehaviour } from "../tasks/plan-fields";
import { type ProofOutcome, type ProofRequest, describeProof, proveWithout } from "../tasks/proof-without";
import type { JobRunner } from "../tests-for/run";

/**
 * A shop whose price is 1 at the claim and 3 after the work. Its tests are shell scripts under test/,
 * run for real in the copy by a stand-in for the heavy-job runner, so what they find is what the copy holds.
 */

const ROOT = mkdtempSync(join(tmpdir(), "proof-without-"));
const CODEBASES = join(ROOT, "codebases");
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf-8", env });
const put = (dir: string, path: string, text: string): void => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

let count = 0;
/** A repository of the shop at the claim: a commit, and work of another task not yet committed. */
function shop(tests: Record<string, string>): { name: string; dir: string } {
  const name = `shop-${++count}`;
  const dir = join(CODEBASES, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  put(dir, ".gitignore", "out/\n");
  put(dir, "src/price.ts", "export const price = 1;\n");
  for (const [path, text] of Object.entries(tests)) put(dir, path, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  put(dir, "src/other-task.ts", "export const half = true;\n");
  return { name, dir };
}

/** Runs each command for real in its folder: bash for a script, and the paths given to jest as scripts. */
const calls: { command: string[]; cwd: string }[] = [];
const runJob: JobRunner = async (command, cwd) => {
  calls.push({ command, cwd });
  const scripts = command[0] === "npx" ? command.slice(command.indexOf("--runTestsByPath") + 1) : [command.slice(1).join(" ")];
  for (const script of scripts) {
    const result = spawnSync("bash", ["-c", command[0] === "npx" ? `bash ${script}` : command.join(" ")], { cwd, encoding: "utf-8" });
    if (result.status !== 0) return { exitCode: result.status ?? 1, output: `FAIL ${script}\n` };
  }
  return { exitCode: 0, output: "" };
};
const runCommand = async (command: string, cwd: string) => {
  const result = spawnSync("bash", ["-c", command], { cwd, encoding: "utf-8" });
  return { exitCode: result.status ?? 1, output: result.stdout };
};

const verifyOf = (name: string, script: string): string => `./duncan heavy-run '{"command":["bash","${script}"],"cwd":"codebases/${name}"}'`;

// These are the second run itself, so each request is of a task that asks for it.
function request(claimed: ClaimedState, verify: string, behaviour: Partial<TaskBehaviour> = {}): ProofRequest {
  return { rootDir: ROOT, codebasesDir: CODEBASES, projectDir: join(ROOT, "project"), verify, claimed, posture: "review", behaviour: { kind: "new", declared: false, ...behaviour }, scratchDir: join(ROOT, ".ai", "scratch") };
}

/** Stand-in for the picks of tests-for: the scripts under test/ that the change does not leave out. */
jest.mock("../tests-for/pick", () => ({
  pickTests: async ({ repository }: { repository: string }) => {
    const reached = readFileSync(join(repository, "reaches"), "utf-8").split("\n").filter((line) => line !== "");
    return { runner: "jest", unsupported: false, totalTests: reached.length, picks: reached.map((test) => ({ test, reasons: [] })), whole: null, unreached: [] };
  },
}));

const closes = (outcome: ProofOutcome) => (outcome.closes ? outcome.record : null);

describe("new behaviour", () => {
  it("closes when its proof fails on the code from the claim, with the tests of now", async () => {
    const { name, dir } = shop({});
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    put(dir, "test/price.sh", 'grep -q "price = 3" src/price.ts\n');
    const record = closes(await proveWithout(request(claimed, verifyOf(name, "test/price.sh")), { runJob, runCommand }));
    expect(record?.parts).toEqual([{ part: "new", shown: "fails-without", evidence: "the verify fails on the code from the claim (exit 1)" }]);
    expect(describeProof(record!)).toBe("the proof: the verify fails on the code from the claim (exit 1).");
  });

  it("stays open with the reason when its proof passes without the work too", async () => {
    const { name, dir } = shop({});
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    put(dir, "test/price.sh", "test -f src/price.ts\n");
    const outcome = await proveWithout(request(claimed, verifyOf(name, "test/price.sh")), { runJob, runCommand });
    expect(outcome).toMatchObject({ closes: false, reason: expect.stringContaining("the proof does not notice the work") });
  });

  it("is proven once only where the verify was ended on the code from the claim with no test failing, and it keeps its limit there", async () => {
    const { name, dir } = shop({});
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    put(dir, "test/price.sh", 'grep -q "price = 3" src/price.ts\n');
    const limits: unknown[] = [];
    const ended: JobRunner = async (_command, _cwd, _kind, limitMinutes) => (limits.push(limitMinutes), { exitCode: 124, output: "Tests:       1 passed, 1 total\n" });
    const verify = `./duncan heavy-run '{"command":["bash","test/price.sh"],"cwd":"codebases/${name}","limitMinutes":2}'`;
    const record = closes(await proveWithout(request(claimed, verify), { runJob: ended, runCommand }));
    expect(record?.parts).toEqual([{ part: "new", shown: "once-only", evidence: "the verify was ended on the code from the claim, which shows nothing" }]);
    expect(limits).toEqual([2]);
  });

  it("runs on the work not yet committed at the claim, also of another task", async () => {
    const { name, dir } = shop({});
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    put(dir, "test/other.sh", "test -f src/other-task.ts\n");
    const outcome = await proveWithout(request(claimed, verifyOf(name, "test/other.sh")), { runJob, runCommand });
    expect(outcome.closes).toBe(false);
  });

  it("counts a build of the code from the claim that fails as the weaker sign", async () => {
    const { name, dir } = shop({});
    put(join(ROOT, "project"), "test-map.yaml", `repositories:\n  - path: ${name}\n    build: [bash, build.sh]\n`);
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    put(dir, "test/build.sh", "true\n");
    put(dir, "build.sh", 'grep -q "price = 3" src/price.ts\n');
    const record = closes(await proveWithout(request(claimed, verifyOf(name, "test/build.sh")), { runJob, runCommand }));
    rmSync(join(ROOT, "project", "test-map.yaml"));
    expect(record?.parts[0]).toMatchObject({ shown: "fails-without-build", evidence: expect.stringContaining("a weaker sign") });
  });

  it("is proven once only, and says why, where it cannot be tried", async () => {
    const { name, dir } = shop({});
    const claimed = await keepClaimedState(CODEBASES, name);
    const once = async (given: ClaimedState | undefined, verify: string) => closes(await proveWithout(request(given as ClaimedState, verify), { runJob, runCommand }))?.parts[0];
    expect(await once(claimed, verifyOf(name, "test/x.sh"))).toMatchObject({ shown: "once-only", evidence: "the work changed nothing in the project's repositories" });
    put(dir, "src/price.ts", "export const price = 3;\n");
    expect(await once(claimed, "npm test")).toMatchObject({ shown: "once-only", evidence: expect.stringContaining("not one heavy-run") });
    expect(await once({ at: "", once: "the project has no codebase at codebases/x" }, "npm test")).toMatchObject({ shown: "once-only", evidence: "the project has no codebase at codebases/x" });
    expect(await once(undefined, "npm test")).toMatchObject({ shown: "once-only" });
  });
});

describe("work that keeps behaviour", () => {
  const keeps = { kind: "keeps" as const, declared: true, aim: "one reader of the price", aimSeen: "true" };

  it("closes when the tests from before that reach the change pass on both sides, and runs the aim's command", async () => {
    const { name, dir } = shop({ "test/price.sh": 'grep -q "price" src/price.ts\n', reaches: "test/price.sh\n" });
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 1; // read once\n");
    calls.length = 0;
    const record = closes(await proveWithout(request(claimed, "", keeps), { runJob, runCommand }));
    expect(record).toMatchObject({ kind: "keeps", aim: "command", parts: [{ part: "keeps", shown: "kept" }] });
    // The tests are untouched, so only the side of the claim runs here: the close's own run covered the work.
    expect(calls).toHaveLength(1);
  });

  it("stays open when a test from before fails on one side, and runs both sides when the tests changed", async () => {
    const { name, dir } = shop({ "test/price.sh": 'grep -q "price = 1" src/price.ts\n', reaches: "test/price.sh\n" });
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 2;\n");
    put(dir, "test/price.sh", 'grep -q "price" src/price.ts\n');
    const outcome = await proveWithout(request(claimed, "", keeps), { runJob, runCommand });
    expect(outcome).toMatchObject({ closes: false, reason: expect.stringContaining("the tests from before fail on the work") });
  });

  it("names a change that no test from before reaches as not proven by them", async () => {
    const { name, dir } = shop({ reaches: "" });
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 1; // read once\n");
    const record = closes(await proveWithout(request(claimed, "", { ...keeps, aimSeen: "second reader" }), { runJob, runCommand }));
    expect(record).toMatchObject({ aim: "second reader", parts: [{ shown: "kept-unreached" }] });
    expect(describeProof(record!)).toContain("no test that was there before reaches the changed code, so a pass says nothing of it; its aim waits for the second reader");
  });

  it("asks a task of both kinds for both, and keeps the kind said at the close with its reason", async () => {
    const { name, dir } = shop({ "test/price.sh": 'grep -q "price" src/price.ts\n', reaches: "test/price.sh\ntest/new.sh\n" });
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 1;\nexport const tax = 2;\n");
    put(dir, "test/new.sh", 'grep -q "tax = 2" src/price.ts\n');
    const outcome = await proveWithout({ ...request(claimed, verifyOf(name, "test/new.sh"), { ...keeps, kind: "both" }), saidAtClose: "the price is read once and a tax is added" }, { runJob, runCommand });
    const record = closes(outcome);
    expect(record?.parts.map((part) => [part.part, part.shown])).toEqual([["new", "fails-without"], ["keeps", "kept"]]);
    expect(describeProof(record!)).toContain("said at the close to be of kind both: the price is read once and a tax is added");
  });
});

describe("the person's repository", () => {
  const seen = (dir: string): string => {
    const files = (folder: string): string[] => readdirSync(folder).flatMap((entry) => (entry === ".git" ? [] : statSync(join(folder, entry)).isDirectory() ? files(join(folder, entry)) : [`${entry}:${readFileSync(join(folder, entry), "utf-8")}`]));
    return JSON.stringify([files(dir), createHash("sha1").update(readFileSync(join(dir, ".git", "index"))).digest("hex"), git(dir, "for-each-ref"), git(dir, "stash", "list"), git(dir, "status", "--porcelain")]);
  };

  it("is the same before and after a close, and the copies are gone", async () => {
    const { name, dir } = shop({ "test/price.sh": 'grep -q "price" src/price.ts\n', reaches: "test/price.sh\n" });
    git(dir, "stash", "push", "-q", "--include-untracked");
    put(dir, "src/other-task.ts", "export const half = true;\n");
    const claimed = await keepClaimedState(CODEBASES, name);
    put(dir, "src/price.ts", "export const price = 3;\n");
    git(dir, "add", "src/price.ts");
    put(dir, "test/new.sh", 'grep -q "price = 3" src/price.ts\n');
    const before = seen(dir);
    await proveWithout(request(claimed, verifyOf(name, "test/new.sh"), { kind: "both", aim: "x", aimSeen: "true" }), { runJob, runCommand });
    expect(seen(dir)).toBe(before);
    expect(readdirSync(join(ROOT, ".ai", "scratch"))).toEqual([]);
  });
});
