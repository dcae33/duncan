// The plan reuses milestoneNameFromPlan and parseSpecRef, whose modules reach config.ts: mock it before the imports.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionRequest, SessionResult } from "../models/session";
import { planReviewChange, type ReviewChangeContext } from "../review/plan";
import { reviewsFolder } from "../review/record";
import { CONFIRM_MISMATCH, COPY_FOLDER_PREFIX, runReviewChange, type ReviewRunContext } from "../review/run";
import { WRITES_NOTHING_VARIABLE } from "../tests-for/send-back";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

let root: string;
let repository: string;
let transcripts: string;
let copies: string;
let requests: SessionRequest[];
let seenInside: { copyExists: boolean; changeText: string; copyFiles: string[] }[];
let behave: (request: SessionRequest) => SessionResult;

const engineDir = join(__dirname, "..", "..", "..");
const NOW = new Date("2026-12-14T10:20:30.456Z");
const sandboxed = { status: { machine: "", setting: "", sessions: "sandboxed" }, problems: [] };

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const printed = (answer: string, extra: Record<string, unknown> = {}): string =>
  [JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }), JSON.stringify({ type: "result", result: answer, session_id: "session-1", usage: { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 100 }, ...extra })].join("\n");

const baseResult = (extra: Partial<SessionResult> = {}): SessionResult => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false, interrupted: false, signInFound: "proven", sandbox: "sandboxed", ...extra });

const finding = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "defect", certainty: "shown", file: "a.ts", line: 2, wrong: "it fails", case: "an empty list", ...extra });

const context = (overrides: Partial<ReviewRunContext> = {}): ReviewRunContext => ({
  codebasesDir: join(root, "codebases"),
  projectDir: () => join(root, "workspaces", "main", "projects", "demo"),
  install: { rootDir: root, workspaces: [] },
  environment: { PATH: process.env.PATH },
  sandbox: () => sandboxed,
  engineDir,
  cliPath: "/engine/mcp-server/dist/cli.js",
  agentCommand: ["reviewer-stub"],
  transcriptRoot: transcripts,
  copyParent: copies,
  now: NOW,
  start: async (request) => {
    requests.push(request);
    const copy = request.cwd;
    seenInside.push({ copyExists: existsSync(copy), changeText: readFileSync(join(scratch(), reviewFolders()[0], "change.diff"), "utf-8"), copyFiles: readdirSync(copy).sort() });
    // The pretended session adds a test and edits a file in its copy.
    put(join(copy, "proof.test.ts"), "a test\n");
    put(join(copy, "a.ts"), "edited by the reviewer\n");
    return behave(request);
  },
  ...overrides,
});

const input = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ project: "demo", from: "v1", model: "sonnet", ...extra });
const confirmOf = async (extra: Record<string, unknown> = {}): Promise<string> => (await planReviewChange(input(extra), context() as ReviewChangeContext)).confirm;
const scratch = (): string => join(root, ".ai", "scratch", "review-change");
const reviewFolders = (): string[] => (existsSync(scratch()) ? readdirSync(scratch()) : []);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "review-change-run-")));
  repository = join(root, "codebases", "demo");
  transcripts = join(root, "transcripts");
  copies = realpathSync(mkdtempSync(join(tmpdir(), "review-change-copies-")));
  requests = [];
  seenInside = [];
  behave = () => baseResult({ stdout: printed('{"findings": []}') });
  mkdirSync(repository, { recursive: true });
  git("init", "-q", "-b", "main");
  put(join(repository, "a.ts"), "one\ntwo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  git("tag", "v1");
  put(join(repository, "a.ts"), "one\n2\nthree\n");
  put(join(root, "workspaces", "main", "projects", "demo", "specs", "feature.md"), "# feature\n");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(copies, { recursive: true, force: true });
});

describe("running a review", () => {
  it("hands the starter one request, with the copy as the folder and the review as the purpose", async () => {
    await runReviewChange(input({ spec: "feature.md" }), await confirmOf({ spec: "feature.md" }), context());
    expect(requests).toHaveLength(1);
    const [request] = requests;
    const argv = request.argv({});
    const prompt = argv[argv.indexOf("-p") + 1];
    expect(argv.slice(0, 1)).toEqual(["reviewer-stub"]);
    expect(argv).toEqual(expect.arrayContaining(["--model", "sonnet", "--tools", "Read,Grep,Glob,Write,Edit,Bash", "--permission-mode", "dontAsk", "--output-format", "stream-json", "--verbose"]));
    expect(prompt).toContain("You are reviewing a change you did not write");
    expect(prompt).toContain(join(scratch(), reviewFolders()[0], "change.diff"));
    expect(prompt).toContain(join(root, "workspaces", "main", "projects", "demo", "specs", "feature.md"));
    expect(prompt).toContain("node /engine/mcp-server/dist/cli.js heavy-run");
    expect(request).toMatchObject({ purpose: "the review of a change", install: { rootDir: root }, timeoutMs: 60 * 60 * 1000 });
    expect(request.cwd).toBe(join(copies, `${COPY_FOLDER_PREFIX}${reviewFolders()[0]}`));
    // Outside the install, so the host reads none of its instruction files from above the working folder.
    expect(request.cwd.startsWith(root)).toBe(false);
    expect(request.writable).toBeUndefined();
    expect(request.writesWorkingFolder).toBeUndefined();
    expect(request.model).toBeUndefined();
    const settings = JSON.parse(readFileSync(String(request.settingsPath), "utf-8"));
    expect(settings.permissions.allow).toEqual(["Read", "Grep", "Glob", "Write", "Edit", "Bash"]);
    expect(settings.hooks.PreToolUse[0]).toMatchObject({ matcher: "Bash", hooks: [{ command: expect.stringContaining(join(engineDir, ".claude", "hooks", "heavy-guard.sh")) }] });
    expect(request.settingsPath?.startsWith(join(scratch(), reviewFolders()[0]))).toBe(true);
  });

  it("marks the session for the send-back hook", async () => {
    await runReviewChange(input(), await confirmOf(), context({ environment: { PATH: process.env.PATH, KEPT_OUT: "yes" } }));
    expect(requests[0].environment).toEqual({ [WRITES_NOTHING_VARIABLE]: "1" });
  });

  it("makes the copy before the session and clears it after, keeping what the reviewer wrote", async () => {
    const result = await runReviewChange(input(), await confirmOf(), context());
    expect(seenInside[0].copyExists).toBe(true);
    expect(seenInside[0].copyFiles).toEqual(["a.ts"]);
    expect(seenInside[0].changeText).toContain("+2");
    expect(existsSync(requests[0].cwd)).toBe(false);
    expect(result.keptFiles).toEqual(["a.ts", "proof.test.ts"]);
    const keptFolder = result.record.replace(/\.json$/, ".kept");
    expect(readFileSync(join(keptFolder, "proof.test.ts"), "utf-8")).toBe("a test\n");
    expect(existsSync(join(result.changeFolder, "change.diff"))).toBe(true);
    expect(git("status", "--porcelain")).toBe("M a.ts");
    expect(readFileSync(join(repository, "a.ts"), "utf-8")).toBe("one\n2\nthree\n");
  });

  it("reads an answer with two findings into the record, with the tokens as the session reported them", async () => {
    behave = () => baseResult({ stdout: printed(JSON.stringify({ findings: [finding({ certainty: "proven", ran: "npx jest proof", output: "1 failed" }), finding({ file: "gone.ts", certainty: "suspected" })] })), refusedHosts: ["example.com"] });
    const result = await runReviewChange(input(), await confirmOf(), context());
    expect(result).toMatchObject({ outcome: "read", findings: 2, tokens: { input: 1200, output: 100 }, session: { sandbox: "sandboxed", signInFound: "proven", refusedHosts: ["example.com"] } });
    expect(result.lines.join("\n")).toContain("proven, defect: a.ts:2");
    expect(result.lines.join("\n")).toContain("not placed");
    const record = JSON.parse(readFileSync(result.record, "utf-8"));
    expect(record).toMatchObject({ project: "demo", repository: "demo", model: "sonnet", outcome: "read", keptFiles: { files: ["a.ts", "proof.test.ts"] }, changeFolder: result.changeFolder });
    expect(record.findings.map((entry: { placed: boolean }) => entry.placed)).toEqual([true, false]);
    expect(Object.keys(record.state)).toEqual(["a.ts"]);
    expect(result.record.startsWith(reviewsFolder(root, "demo"))).toBe(true);
  });

  it("keeps an answer it cannot read whole", async () => {
    behave = () => baseResult({ stdout: printed("I looked and all is well.") });
    const result = await runReviewChange(input(), await confirmOf(), context());
    expect(result).toMatchObject({ outcome: "unread", findings: 0 });
    expect(JSON.parse(readFileSync(result.record, "utf-8")).answer).toBe("I looked and all is well.");
  });

  it("removes the host's transcript of the session by its exact id, and no other", async () => {
    const folder = (cwd: string): string => join(transcripts, cwd.replace(/[^A-Za-z0-9]/g, "-"));
    const writing = context().start as NonNullable<ReviewRunContext["start"]>;
    const start: ReviewRunContext["start"] = async (request) => {
      put(join(folder(request.cwd), "session-1.jsonl"), "{}\n");
      put(join(folder(request.cwd), "someone-elses.jsonl"), "{}\n");
      return writing(request);
    };
    await runReviewChange(input(), await confirmOf(), context({ start }));
    expect(readdirSync(folder(requests[0].cwd))).toEqual(["someone-elses.jsonl"]);
  });

  it.each([
    ["a session that was not started", () => baseResult({ exitCode: null, signInFound: "not-proven", notStarted: { rule: "model-spending", reason: "the day's limit is reached" } }), "the session was not started: the day's limit is reached"],
    ["a session cut by the time limit", () => baseResult({ exitCode: null, timedOut: true, stdout: printed('{"findings": []}') }), "the time limit of 60 minutes was reached"],
    ["a session that printed no result", () => baseResult({ stdout: "" }), "the session printed no result"],
    ["a session ended by the starter", () => baseResult({ endedEarly: "the session was ended: the credential was refused" }), "the session was ended: the credential was refused"],
    ["a session whose result is an error", () => baseResult({ stdout: printed("Your credit balance is too low", { is_error: true }) }), "the session ended with an error: Your credit balance is too low"],
  ])("leaves a record marked ended early for %s, with no findings, and clears the copy", async (_name, make, reason) => {
    behave = make;
    const result = await runReviewChange(input(), await confirmOf(), context());
    expect(result).toMatchObject({ outcome: "ended-early", reason, findings: 0 });
    expect(JSON.parse(readFileSync(result.record, "utf-8"))).toMatchObject({ outcome: "ended-early", reason, findings: [] });
    expect(existsSync(requests[0].cwd)).toBe(false);
    expect(requests).toHaveLength(1);
    expect(result.keptFiles).toEqual(["a.ts", "proof.test.ts"]);
  });

  it("leaves a record and an error for a session that ran open", async () => {
    behave = () => baseResult({ sandbox: "open", stdout: printed('{"findings": [{"kind":"defect"}]}') });
    await expect(runReviewChange(input(), await confirmOf(), context())).rejects.toThrow("ran open");
    const [name] = readdirSync(reviewsFolder(root, "demo")).filter((file) => file.endsWith(".json"));
    expect(JSON.parse(readFileSync(join(reviewsFolder(root, "demo"), name), "utf-8"))).toMatchObject({ outcome: "ended-early", reason: expect.stringContaining("outside the sandbox"), session: { sandbox: "open" }, findings: [] });
    expect(existsSync(requests[0].cwd)).toBe(false);
  });

  it("clears the copy and starts no second session when the starter itself fails", async () => {
    const failing = context({ start: async (request) => (requests.push(request), Promise.reject(new Error("the starter broke"))) });
    await expect(runReviewChange(input(), await confirmOf(), failing)).rejects.toThrow("the starter broke");
    expect(requests).toHaveLength(1);
    expect(existsSync(requests[0].cwd)).toBe(false);
  });
});

describe("what starts nothing", () => {
  it("refuses a wrong confirm value and one made stale by the change, the documents or the model", async () => {
    const stale = await confirmOf();
    await expect(runReviewChange(input(), "wrong", context())).rejects.toThrow(CONFIRM_MISMATCH);
    put(join(repository, "a.ts"), "one\n2\nthree\nfour\n");
    await expect(runReviewChange(input(), stale, context())).rejects.toThrow("does not match this plan");
    await expect(runReviewChange(input({ model: "opus" }), await confirmOf(), context())).rejects.toThrow("does not match");
    expect(requests).toEqual([]);
    expect(reviewFolders()).toEqual([]);
  });

  it("refuses where sessions run open, also when the setting changed after the plan, with no copy made", async () => {
    const confirm = await confirmOf();
    const open = context({ sandbox: () => ({ status: { machine: "", setting: "", sessions: "open, outside the sandbox, by this install's setting" }, problems: [] }) });
    await expect(runReviewChange(input(), confirm, open)).rejects.toThrow("a review needs the sandbox");
    expect(requests).toEqual([]);
    expect(reviewFolders()).toEqual([]);
    expect(existsSync(reviewsFolder(root, "demo"))).toBe(false);
  });

  it("refuses with an API key set on the subscription", async () => {
    await expect(runReviewChange(input(), await confirmOf(), context({ environment: { PATH: process.env.PATH, ANTHROPIC_API_KEY: "x" } }))).rejects.toThrow("ANTHROPIC_API_KEY is set, and an API key would turn this into money");
    expect(requests).toEqual([]);
    expect(reviewFolders()).toEqual([]);
  });

  it("refuses an empty change before anything is made", async () => {
    put(join(repository, "a.ts"), "one\ntwo\n");
    await expect(runReviewChange(input(), "any", context())).rejects.toThrow("is empty");
    expect(requests).toEqual([]);
  });
});

/** Says what it is given and what it may write, as its answer. */
const stubSource = (repositoryFile: string): string => `const fs = require("node:fs");
const path = require("node:path");
const tried = (action) => { try { return action(); } catch (error) { return error.code; } };
const argv = process.argv.slice(2);
const prompt = argv[argv.indexOf("-p") + 1];
const changeFile = /The text of the change: (.*)/.exec(prompt)[1];
const seen = {
  mark: process.env.${WRITES_NOTHING_VARIABLE},
  started: process.env.DUNCAN_STARTED_SESSION,
  change: tried(() => fs.readFileSync(changeFile, "utf-8").includes("+2")),
  cwdFile: tried(() => fs.readFileSync("a.ts", "utf-8").trim()),
  inCopy: tried(() => (fs.writeFileSync("proof.test.ts", "a test\\n"), "written")),
  inRepository: tried(() => (fs.writeFileSync(${JSON.stringify(repositoryFile)}, "x"), "written")),
};
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "stub-1", apiKeySource: "none" }));
console.log(JSON.stringify({ type: "result", result: JSON.stringify({ findings: [{ kind: "defect", certainty: "shown", file: "a.ts", line: 1, wrong: JSON.stringify(seen), case: "a stub" }] }), session_id: "stub-1", usage: { input_tokens: 100, output_tokens: 10 } }));
`;

describe("the review in the real sandbox, with a stub program in place of the host", () => {
  beforeAll(() => {
    if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
  });

  itInSandbox("starts one session in the copy, which it may write, with the real repository read-only", async () => {
    const base = sandboxTestRoot("review-change-run");
    const installRoot = join(base, "install");
    const sandboxRoot = join(installRoot, "codebases", "demo");
    mkdirSync(sandboxRoot, { recursive: true });
    const saved = [root, repository];
    root = installRoot;
    repository = sandboxRoot;
    try {
      git("init", "-q", "-b", "main");
      put(join(repository, "a.ts"), "one\ntwo\n");
      git("add", "-A");
      git("commit", "-q", "-m", "first");
      git("tag", "v1");
      put(join(repository, "a.ts"), "one\n2\nthree\n");
      put(join(root, "workspaces", "main", "projects", "demo", "specs", "feature.md"), "# feature\n");
      put(join(root, "agent-bin", "stub.js"), stubSource(join(repository, "written-by-the-reviewer.txt")));
      const real = context({ start: undefined, sandbox: undefined, agentCommand: ["node", join(root, "agent-bin", "stub.js")], environment: { PATH: process.env.PATH, HOME: join(base, "home") } });
      mkdirSync(join(base, "home"));
      const result = await runReviewChange(input(), await planReviewChange(input(), real).then((plan) => plan.confirm), real);
      const [first] = JSON.parse(readFileSync(result.record, "utf-8")).findings as { wrong: string }[];
      expect(JSON.parse(first.wrong)).toEqual({ mark: "1", started: "1", change: true, cwdFile: "one\n2\nthree", inCopy: "written", inRepository: "EROFS" });
      expect(result).toMatchObject({ outcome: "read", session: { sandbox: "sandboxed" }, tokens: { input: 100, output: 10 }, keptFiles: ["proof.test.ts"] });
      expect(existsSync(join(repository, "written-by-the-reviewer.txt"))).toBe(false);
      expect(existsSync(join(scratch(), reviewFolders()[0], "copy"))).toBe(false);
    } finally {
      [root, repository] = saved;
    }
  }, 60_000);
});
