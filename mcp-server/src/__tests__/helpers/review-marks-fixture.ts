import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionRequest, SessionResult } from "../../models/session";
import { planReviewChange, type ReviewChangeContext } from "../../review/plan";
import { reviewsFolder } from "../../review/record";
import { runReviewChange, type ReviewRunContext } from "../../review/run";
import { closeDepsFor } from "../../tasks/close-checks";
import type { JobRunner, RunnerResult } from "../../tests-for/run";

/**
 * A small install for a review with marks: a project with a repository under codebases, a spec, a plan
 * whose task is done, and a stand-in for the session. The tests of the change are a stand-in job runner;
 * the commands of the Done When and the invariants are real, small shell commands.
 */

const engineDir = join(__dirname, "..", "..", "..", "..");

export const NOW = new Date("2026-12-26T10:20:30.456Z");

export const PLAN_NAME = "20261201-feat.md";

export function git(folder: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

export function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function commitAll(folder: string, message: string): string {
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", message);
  return git(folder, "rev-parse", "HEAD");
}

export interface PlanParts {
  files?: string[];
  doneWhen?: string[];
  invariants?: string[];
  spec?: string;
}

export const planText = ({ files = ["codebases/demo/src/a.js"], doneWhen = ["test -f codebases/demo/package.json"], invariants = [], spec = "feature.md" }: PlanParts = {}): string =>
  [
    "# feat",
    "",
    "## Done When",
    ...doneWhen.flatMap((command, at) => [`- outcome ${at}`, `  - command: ${command}`]),
    "",
    "## Spec",
    `specs/${spec}`,
    "",
    "## Invariants",
    "",
    ...invariants.map((command) => `- ${command}`),
    "",
    "## Phase 1",
    "",
    "- task: P1.1",
    "  name: the work",
    `  files: [${files.join(", ")}]`,
    "",
  ].join("\n");

export const printed = (answer: string, extra: Record<string, unknown> = {}): string =>
  [JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }), JSON.stringify({ type: "result", result: answer, session_id: "session-1", usage: { input_tokens: 1000, output_tokens: 100 }, ...extra })].join("\n");

export const ASKED_NAMES = ["signInAccess", "keysSecrets", "personalData", "changedDefault", "dataLoss", "irreversible"];

/** A whole answer with every part good and no finding, for the ids of part 1 given. */
export const marksAnswer = (ids: readonly string[] = ["done-1"], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  findings: [],
  parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: "good", evidence: [{ file: "src/a.js", line: 1, text: 'module.exports = "changed";' }] })),
  requirements: ids.map((id) => ({ id, met: true, evidence: [] })),
  risk: { level: "low", reason: "one small value changed", asked: Object.fromEntries(ASKED_NAMES.map((name) => [name, { yes: false, saw: "nothing of it" }])) },
  title: "A value changed",
  changed: "The value is another one.",
  couldGoWrong: "A caller could expect the old value.",
  unsure: "Nothing.",
  tries: ["Read the value"],
  ...extra,
});

/** The ids of part 1 that a request lists. */
export const askedIn = (request: SessionRequest): string[] => {
  const argv = request.argv({});
  return [...argv[argv.indexOf("-p") + 1].matchAll(/^- ((?:FR|done)-\d+):/gm)].map((match) => match[1]);
};

export const answered = (request: SessionRequest, extra: Record<string, unknown> = {}): SessionResult => sessionResult({ stdout: printed(JSON.stringify(marksAnswer(askedIn(request), extra))) });

export const sessionResult = (extra: Partial<SessionResult> = {}): SessionResult => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false, interrupted: false, signInFound: "proven", sandbox: "sandboxed", ...extra });

export class Install {
  readonly root: string;
  readonly copies: string;
  readonly repository: string;
  readonly projectDir: string;
  /** The requests the stand-in session was started with. */
  requests: SessionRequest[] = [];
  /** What each request's working folder held as the session began. */
  seen: { files: string[]; change: string; a: string }[] = [];
  answer: (request: SessionRequest) => SessionResult = (request) => answered(request);
  /** The tests' runs, answered in turn; past the end each passes. */
  jobs: RunnerResult[] = [];
  jobCalls: { command: string[]; cwd: string }[] = [];

  constructor(prefix: string, base?: string) {
    this.root = base ?? realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)));
    this.copies = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-copies-`)));
    this.repository = join(this.root, "codebases", "demo");
    this.projectDir = join(this.root, "domains", "it", "projects", "demo");
  }

  /** The repository on a branch of its own, with a change that is not committed. */
  make(plan: PlanParts = {}): void {
    this.makeRepository(this.repository);
    put(join(this.projectDir, "project.md"), "# demo\n");
    put(join(this.projectDir, "specs", "feature.md"), "# feature\n");
    this.plan(plan);
    this.state();
    git(this.repository, "switch", "-q", "-c", "work");
    put(join(this.repository, "src", "a.js"), 'module.exports = "changed";\n');
  }

  makeRepository(folder: string): void {
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "-b", "main");
    put(join(folder, ".gitignore"), "node_modules\n");
    put(join(folder, "package.json"), JSON.stringify({ devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
    put(join(folder, "src", "a.js"), 'module.exports = "a";\n');
    put(join(folder, "src", "__tests__", "a.test.js"), 'require("../a");\ntest("a", () => {});\n');
    // Two tests that do not reach a.js, so that a pick of its change is not the whole suite.
    for (const name of ["b", "c"]) put(join(folder, "src", "__tests__", `${name}.test.js`), `test("${name}", () => {});\n`);
    commitAll(folder, "first");
    git(folder, "tag", "v1");
    this.installPackages(folder);
  }

  installPackages(folder: string): void {
    symlinkSync(join(__dirname, "..", "..", "..", "node_modules"), join(folder, "node_modules"));
  }

  plan(parts: PlanParts, name = PLAN_NAME): void {
    put(join(this.projectDir, "plans", name), planText(parts));
  }

  state(tasks: Record<string, string> = { "P1.1": "done" }, extra = "", milestone = "feat", plan = PLAN_NAME): void {
    const lines = Object.entries(tasks).map(([id, status]) => `  ${id}:\n    status: ${status}`);
    put(join(this.projectDir, "state", "milestones", `${milestone}.yaml`), `milestone: ${milestone}\nplan: ${plan}\ntasks:\n${lines.join("\n")}\n${extra}`);
  }

  context(overrides: Partial<ReviewRunContext> = {}): ReviewRunContext {
    const testsContext = { rootDir: this.root, codebasesDir: join(this.root, "codebases"), projectDir: () => this.projectDir, cliPath: "/built/cli.js" };
    const registryDir = join(this.root, "heavy-jobs");
    const runJob: JobRunner = async (command, cwd) => {
      this.jobCalls.push({ command, cwd });
      return this.jobs[this.jobCalls.length - 1] ?? { exitCode: 0, output: "" };
    };
    return {
      codebasesDir: testsContext.codebasesDir,
      projectDir: testsContext.projectDir,
      install: { rootDir: this.root, workspaces: [] },
      environment: { PATH: process.env.PATH },
      standing: () => ({ kind: "full" }),
      engineDir,
      cliPath: "/built/cli.js",
      agentCommand: ["reviewer-stub"],
      transcriptRoot: join(this.root, "transcripts"),
      copyParent: this.copies,
      now: NOW,
      checks: { ...closeDepsFor(testsContext, { registryDir } as never, () => {}), registryDir, runJob },
      start: async (request) => {
        this.requests.push(request);
        const scratch = join(this.root, ".ai", "scratch", "review-change");
        const [latest] = readdirSync(scratch).sort().reverse();
        this.seen.push({ files: readdirSync(request.cwd).sort(), change: readFileSync(join(scratch, latest, "change.diff"), "utf-8"), a: readFileSync(join(request.cwd, "src", "a.js"), "utf-8") });
        return this.answer(request);
      },
      ...overrides,
    };
  }

  input(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { project: "demo", plan: PLAN_NAME, marks: true, from: "v1", model: "sonnet", ...extra };
  }

  async planOf(input = this.input()) {
    return planReviewChange(input, this.context() as ReviewChangeContext);
  }

  /** Plan and run, with the confirm value of the plan just made. */
  async review(input = this.input(), context = this.context()) {
    const planned = await planReviewChange(input, context as ReviewChangeContext);
    return runReviewChange(input, planned.confirm, context);
  }

  records(): Record<string, any>[] {
    let names: string[] = [];
    try {
      names = readdirSync(reviewsFolder(this.root, "demo")).filter((name) => name.endsWith(".json")).sort();
    } catch {
      return [];
    }
    return names.map((name) => JSON.parse(readFileSync(join(reviewsFolder(this.root, "demo"), name), "utf-8")));
  }

  remove(): void {
    rmSync(this.root, { recursive: true, force: true });
    rmSync(this.copies, { recursive: true, force: true });
  }
}
