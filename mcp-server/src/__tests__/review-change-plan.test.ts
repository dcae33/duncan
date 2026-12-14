import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The plan reuses milestoneNameFromPlan and parseSpecRef, whose modules reach config.ts: mock it before the imports.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { readChanges } from "../what-changed/change";
import { changeText, planReviewChange, ReviewChangeError, type ReviewChangeContext, type ReviewChangePlan } from "../review/plan";

let root: string;
let codebases: string;
let projectDir: string;
let repository: string;
let first: string;

const sandboxed = { status: { machine: "can build", setting: "sandboxed", sessions: "sandboxed" }, problems: [] };

function git(folder: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: folder, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

function makeRepository(folder: string): string {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  put(join(folder, "a.ts"), "one\ntwo\nthree\n");
  put(join(folder, "src", "b.ts"), "keep\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "first");
  return git(folder, "rev-parse", "HEAD");
}

const contextOf = (overrides: Partial<ReviewChangeContext> = {}): ReviewChangeContext => ({
  codebasesDir: codebases,
  projectDir: (project) => (project === "demo" ? projectDir : null),
  install: { rootDir: root, workspaces: [] },
  environment: { PATH: process.env.PATH },
  sandbox: () => sandboxed,
  ...overrides,
});

const input = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ project: "demo", from: "v1", model: "sonnet", ...extra });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "review-change-plan-")));
  codebases = join(root, "codebases");
  projectDir = join(root, "workspaces", "main", "projects", "demo");
  repository = join(codebases, "demo");
  mkdirSync(projectDir, { recursive: true });
  first = makeRepository(repository);
  git(repository, "tag", "v1");
  put(join(projectDir, "specs", "feature.md"), "# feature\n");
  put(join(projectDir, "plans", "20261214-build-it.md"), "# build-it\n\n## Spec\nspecs/feature.md\n");
  put(join(repository, "a.ts"), "one\n2\nthree\nfour\n");
  put(join(repository, "src", "c.ts"), "new\n");
  git(repository, "add", "-A");
  git(repository, "commit", "-q", "-m", "second");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const plan = (extra: Record<string, unknown> = {}, context: ReviewChangeContext = contextOf()): Promise<ReviewChangePlan> => planReviewChange(input(extra), context);
const refusal = async (extra: Record<string, unknown>, context?: ReviewChangeContext): Promise<string> => {
  try {
    await plan(extra, context);
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewChangeError);
    return (error as Error).message;
  }
  throw new Error("the plan was not refused");
};

describe("the plan of a review", () => {
  it("measures a committed change", async () => {
    const made = await plan();
    expect(made).toMatchObject({
      project: "demo",
      repository: "demo",
      startCommit: first,
      currentCommit: git(repository, "rev-parse", "HEAD"),
      includesUncommittedWork: false,
      files: 2,
      linesAdded: 3,
      linesRemoved: 1,
      documents: [],
      model: "sonnet",
      signIn: "subscription",
    });
    const [{ files }] = await readChanges([{ folder: repository, from: first }], codebases);
    expect(made.textBytes).toBe(Buffer.byteLength(changeText(files)));
    expect(made.command).toContain("review-change");
    expect(made.command).toContain(made.confirm);
    expect(made.note).toContain("Nothing has started");
    expect(JSON.stringify(made)).not.toMatch(/token|cost|estimate/i);
  });

  it("counts uncommitted work as part of the change", async () => {
    put(join(repository, "a.ts"), "one\n2\nthree\nfour\nfive\n");
    put(join(repository, "untracked.ts"), "x\ny\n");
    const made = await plan();
    expect(made).toMatchObject({ includesUncommittedWork: true, files: 3, linesAdded: 6, linesRemoved: 1 });
  });

  it("keeps the review to the paths named", async () => {
    expect(await plan({ paths: ["src"] })).toMatchObject({ files: 1, linesAdded: 1, linesRemoved: 0, paths: ["src"] });
    expect(await plan({ paths: ["a.ts"] })).toMatchObject({ files: 1, linesAdded: 2, linesRemoved: 1 });
  });

  it("gives the documents of a spec and a plan, or of a milestone", async () => {
    const named = await plan({ spec: "feature.md", plan: "20261214-build-it.md" });
    expect(named.documents).toEqual([join(projectDir, "specs", "feature.md"), join(projectDir, "plans", "20261214-build-it.md")]);
    expect((await plan({ milestone: "build-it" })).documents).toEqual(named.documents);
  });

  it("refuses with a reason", async () => {
    expect(await refusal({ project: "other" })).toContain('Unknown project "other"');
    expect(await refusal({ model: undefined })).toContain("no model is named");
    expect(await refusal({ from: undefined })).toContain("the starting point is missing");
    expect(await refusal({ from: "nothing-like-it" })).toContain("nothing-like-it is not a tag, a branch or a commit");
    expect(await refusal({ spec: "absent.md" })).toContain("The spec absent.md is not in specs/");
    expect(await refusal({ plan: "absent.md" })).toContain("The plan absent.md is not in plans/");
    expect(await refusal({ milestone: "absent" })).toContain("The milestone absent has no plan");
    expect(await refusal({ from: "HEAD" })).toContain("is empty");
    expect(await refusal({ paths: ["nowhere"] })).toContain("is empty");
    expect(await refusal({ paths: ["../x"] })).toContain("not inside the repository");
    expect(await refusal({ extra: 1 })).toContain("unknown field extra");
    rmSync(join(repository, ".git"), { recursive: true, force: true });
    expect(await refusal({})).toContain("has no repository");
    rmSync(codebases, { recursive: true, force: true });
    expect(await refusal({})).toContain("has no codebase");
  });

  it("lists the repositories when there are several and none is named", async () => {
    rmSync(join(repository, ".git"), { recursive: true, force: true });
    for (const name of ["api", "web"]) makeRepository(join(repository, name));
    const message = await refusal({ from: "HEAD" });
    expect(message).toContain("several repositories");
    expect(message).toContain("demo/api");
    expect(message).toContain("demo/web");
    expect(await refusal({ repository: "mobile" })).toContain("has no repository mobile");
    git(join(repository, "api"), "tag", "v1");
    put(join(repository, "api", "a.ts"), "changed\n");
    expect(await plan({ repository: "api" })).toMatchObject({ repository: "demo/api", files: 1 });
  });

  it("gives another confirm value for one more changed line, another model and another spec", async () => {
    const base = (await plan()).confirm;
    expect((await plan()).confirm).toBe(base);
    expect((await plan({ model: "opus" })).confirm).not.toBe(base);
    const withSpec = (await plan({ spec: "feature.md" })).confirm;
    expect(withSpec).not.toBe(base);
    put(join(projectDir, "specs", "feature.md"), "# feature\nmore\n");
    expect((await plan({ spec: "feature.md" })).confirm).not.toBe(withSpec);
    put(join(repository, "src", "c.ts"), "new\nline\n");
    expect((await plan()).confirm).not.toBe(base);
  });

  it("is refused where sessions run open and where the machine cannot build a sandbox", async () => {
    const open = contextOf({ sandbox: () => ({ status: { machine: "", setting: "", sessions: "open, outside the sandbox, by this install's setting" }, problems: [] }) });
    const message = await refusal({}, open);
    expect(message).toContain("a review needs the sandbox");
    expect(message).toContain("open, outside the sandbox");
    expect(message).toContain("sessions: sandboxed");
    writeFileSync(join(root, "session-sandbox.yaml"), "sessions: open\n");
    expect(await refusal({}, contextOf({ sandbox: undefined }))).toContain("open, outside the sandbox");
    rmSync(join(root, "session-sandbox.yaml"));
    const unable = await refusal({}, contextOf({ sandbox: undefined, environment: { PATH: "" } }));
    expect(unable).toContain("would be refused");
    expect(unable).toContain("bubblewrap is not installed");
    expect(unable).toContain("sudo apt install bubblewrap");
  });

  it("writes no file", async () => {
    put(join(repository, "untracked.ts"), "x\n");
    const before = [readdirSync(root, { recursive: true }), git(repository, "status", "--porcelain")];
    await plan();
    expect([readdirSync(root, { recursive: true }), git(repository, "status", "--porcelain")]).toEqual(before);
  });
});
