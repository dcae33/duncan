// The sandbox shows its own /tmp, so the install of this test lies under /var/tmp.
jest.mock("node:os", () => ({ ...jest.requireActual<typeof import("node:os")>("node:os"), tmpdir: () => "/var/tmp" }));

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * review-change through the built command of an install, with a program named like the host's CLI in
 * place of it: it prints a result and starts no model.
 */

let fixture: InstallFixture;
let repository: string;
let binFolder: string;

const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync("proof.test.ts", "a test\\n");
const findings = [
  { kind: "defect", certainty: "proven", file: "a.ts", line: 2, wrong: "it fails on two", case: "a list of two", ran: "npx jest proof", output: "1 failed" },
  { kind: "requirement-not-met", certainty: "shown", file: "gone.ts", line: 1, wrong: "the file is absent", case: "any input", requirement: "FR-001" },
];
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "stub-1", apiKeySource: "none" }));
console.log(JSON.stringify({ type: "result", result: JSON.stringify({ findings }), session_id: "stub-1", usage: { input_tokens: 100, output_tokens: 10 } }));
`;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function review(input: unknown): { status: number | null; answer: any; error: any } {
  const result = spawnSync("node", [join(fixture.engineDir, "mcp-server", "dist", "cli.js"), "review-change", JSON.stringify(input)], {
    encoding: "utf-8",
    cwd: join(fixture.base, "home"),
    env: { ...fixture.environment(), PATH: `${binFolder}:${process.env.PATH}` },
    timeout: 120_000,
  });
  const parse = (text: string): any => (text.trim() === "" ? undefined : JSON.parse(text));
  return { status: result.status, answer: result.status === 0 ? parse(result.stdout) : undefined, error: result.status === 0 ? undefined : parse(result.stderr) };
}

beforeEach(async () => {
  fixture = await makeInstallFixture("review-change-cli-");
  await fixture.addBuiltCommand();
  cpSync(join(treeRoot, "domains", "it", "review"), join(fixture.engineDir, "domains", "it", "review"), { recursive: true });
  repository = join(fixture.root, "codebases", "demo");
  mkdirSync(repository, { recursive: true });
  git("init", "-q", "-b", "main");
  put(join(repository, "a.ts"), "one\ntwo\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  git("tag", "v1");
  put(join(repository, "a.ts"), "one\n2\nthree\n");
  put(join(fixture.root, "workspaces", "main", "projects", "demo", "specs", "feature.md"), "# feature\n");
  binFolder = join(fixture.base, "host-stub");
  put(join(binFolder, "claude"), STUB);
  chmodSync(join(binFolder, "claude"), 0o755);
});
afterEach(async () => {
  await fixture.cleanup();
});

const base = { project: "demo", from: "v1", model: "sonnet" };
const itWithSandbox = machineCheck.available ? it : it.skip;

describe("review-change through the built command", () => {
  itWithSandbox("plans, and starts nothing and writes nothing", async () => {
    const before = [readdirSync(fixture.root, { recursive: true }), git("status", "--porcelain")];
    const { status, answer } = review(base);
    expect(status).toBe(0);
    expect(answer).toMatchObject({ project: "demo", repository: "demo", includesUncommittedWork: true, files: 1, linesAdded: 2, linesRemoved: 1, model: "sonnet", signIn: "subscription", documents: [] });
    expect(answer.command).toContain(answer.confirm);
    expect([readdirSync(fixture.root, { recursive: true }), git("status", "--porcelain")]).toEqual(before);
  });

  itWithSandbox("runs on the confirm value, and shows the record afterwards", async () => {
    const { answer: plan } = review({ ...base, spec: "feature.md" });
    const { status, answer, error } = review({ ...base, spec: "feature.md", confirm: plan.confirm });
    expect({ status, error }).toEqual({ status: 0, error: undefined });
    expect({ outcome: answer.outcome, reason: answer.reason }).toEqual({ outcome: "read", reason: undefined });
    expect(answer).toMatchObject({ outcome: "read", tokens: { input: 100, output: 10 }, session: { sandbox: "sandboxed" }, keptFiles: ["proof.test.ts"] });
    expect(answer.findings.join("\n")).toContain("proven, defect: a.ts:2");
    expect(answer.findings.join("\n")).toContain("not placed");
    expect(answer.record.startsWith(join(fixture.root, "assistant", "reviews", "demo"))).toBe(true);
    expect(existsSync(join(answer.record.replace(/\.json$/, ".kept"), "proof.test.ts"))).toBe(true);

    const shown = review({ project: "demo", show: true });
    expect(shown.answer).toMatchObject({ project: "demo", outcome: "read", findings: answer.findings });
    const named = review({ project: "demo", show: shown.answer.record });
    expect(named.answer.findings).toEqual(answer.findings);
    expect(JSON.parse(readFileSync(answer.record, "utf-8")).findings).toHaveLength(2);
  }, 120_000);

  it("says so when the project has no record, and for a name it does not hold", () => {
    expect(review({ project: "demo", show: true }).answer).toEqual({ project: "demo", message: "No review of demo is on record" });
    expect(review({ project: "demo", show: "absent" }).error.error).toContain("No review named absent");
  });

  it("refuses an unknown field, a missing model and a missing starting point, and show with other fields", () => {
    expect(review({ ...base, extra: 1 }).error.error).toContain("unknown field extra");
    expect(review({ project: "demo", from: "v1" }).error.error).toContain("no model is named");
    expect(review({ project: "demo", model: "sonnet" }).error.error).toContain("the starting point is missing");
    expect(review({ project: "demo", show: true, model: "sonnet" }).error.error).toContain("show takes the project and nothing else");
  });

  itWithSandbox("refuses a confirm value that is not the plan's, and starts nothing", () => {
    const { status, error } = review({ ...base, confirm: "wrong" });
    expect(status).toBe(1);
    expect(error.error).toContain("does not match this plan");
    expect(existsSync(join(fixture.root, ".ai", "scratch", "review-change"))).toBe(false);
  });

  it("plans as on any install where the old file says open, or refuses with the trial's sentence where no sandbox can be built", () => {
    writeFileSync(join(fixture.root, "session-sandbox.yaml"), "sessions: open\n");
    const { status, answer, error } = review(base);
    if (machineCheck.available) expect({ status, confirm: typeof answer?.confirm }).toEqual({ status: 0, confirm: "string" });
    else expect(error.error).toMatch(/^This install is a trial of Duncan/);
  });
});

describe("the reference", () => {
  const reference = readFileSync(join(treeRoot, "mcp-server", "TOOLS.md"), "utf-8");
  const section = reference.slice(reference.indexOf("\n## review-change\n"), reference.indexOf("\n## recall\n"));
  const fields = ["project", "from", "model", "repository", "paths", "spec", "plan", "milestone", "marks", "disputes", "confirm", "show", "page"];

  it("lists every field the command takes, as the command takes them", () => {
    expect(section.length).toBeGreaterThan(100);
    const listed = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((match) => match[1]);
    expect(listed).toEqual(fields);
    const cli = readFileSync(join(treeRoot, "mcp-server", "src", "cli.ts"), "utf-8");
    const allowed = /onlyFields\(data, "review-change", \[([^\]]*)\]/.exec(cli)?.[1] ?? "";
    expect([...allowed.matchAll(/"(\w+)"/g)].map((match) => match[1])).toEqual(fields);
  });

  it("gives one example line for each of the three uses, and says what the plan and the record hold", () => {
    expect(section).toContain("review-change '{\"project\":\"demo\",\"from\":\"v1.0.0\",\"model\":\"sonnet\"}'");
    expect(section).toContain('"confirm":"<value>"');
    expect(section).toContain('"show":true');
    for (const word of ["startCommit", "currentCommit", "includesUncommittedWork", "textBytes", "documents", "confirm", "assistant/reviews/{project}/", "not placed", "placed", "unread", "ended-early", "Never a second session", "nothing but this command with a confirm value starts a review"]) {
      expect(section.toLowerCase()).toContain(word.toLowerCase());
    }
  });

  it("is listed in the help of the entry, with the fact that it spends usage only with the confirm value", () => {
    const cli = readFileSync(join(treeRoot, "mcp-server", "src", "cli.ts"), "utf-8");
    const line = cli.split("\n").find((entry) => entry.startsWith("  review-change   "));
    expect(line).toContain("spends model tokens only with confirm");
  });
});
