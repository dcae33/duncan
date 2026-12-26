let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: `${TEST_ROOT}/domains/it/projects`, codebasesDir: `${TEST_ROOT}/codebases`, heavyJobsDir: `${TEST_ROOT}/heavy-jobs` };
  },
}));

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { installedPackages } from "../review/copy";
import { planReviewChange, type ReviewChangeContext } from "../review/plan";
import { runReviewChange } from "../review/run";
import { assertBuildFresh } from "./helpers/built-command";
import { machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";
import { commitAll, git, Install, marksAnswer, put } from "./helpers/review-marks-fixture";

const mcpRoot = join(__dirname, "..", "..");

/** The engine as an install holds it, under engine/{version}/, where nothing above what the session is shown marks a root. */
function installEngine(rootDir: string): { engineDir: string; cliPath: string } {
  const engineDir = join(rootDir, "engine", "1.0.0");
  const built = join(engineDir, "mcp-server");
  mkdirSync(built, { recursive: true });
  for (const part of ["dist", "dist-hooks", "package.json"]) cpSync(join(mcpRoot, part), join(built, part), { recursive: true });
  // Hard links: a folder of its own, as an install's is, without the bytes a second time.
  execFileSync("cp", ["-al", realpathSync(join(mcpRoot, "node_modules")), join(built, "node_modules")]);
  for (const part of [join(".claude", "hooks"), join("domains", "it", "review")]) cpSync(join(mcpRoot, "..", part), join(engineDir, part), { recursive: true });
  return { engineDir, cliPath: join(built, "dist", "cli.js") };
}

const COMMIT_MESSAGE = "a commit message the reviewer must not read";

/** Tries what it is given from inside and says in its answer what came of each. */
const stubSource = (kept: Record<string, string>): string => `#!/usr/bin/env node
const fs = require("node:fs");
const { execSync, execFileSync } = require("node:child_process");
const argv = process.argv.slice(2);
const prompt = argv[argv.indexOf("-p") + 1];
const tried = (action) => { try { return action(); } catch (error) { return error.code || "failed"; } };
const read = (path) => tried(() => (fs.readFileSync(path, "utf-8"), "read"));
const changeFile = /The text of the change: (.*)/.exec(prompt)[1];
const documents = [...prompt.matchAll(/^- (\\/.*\\.md)$/gm)].map((match) => match[1]);
const line = prompt.split("\\n").find((entry) => entry.includes(" heavy-run "));
const run = line.replace('["<program>","<argument>"]', '["npx","jest","src/__tests__/a.test.js"]');
const settings = JSON.parse(fs.readFileSync(argv[argv.indexOf("--settings") + 1], "utf-8"));
const guard = settings.hooks.PreToolUse.find((entry) => JSON.stringify(entry).includes("heavy-guard")).hooks[0].command;
const guarded = (command) => execSync(guard, { input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: process.cwd() }), env: { ...process.env, CLAUDE_PROJECT_DIR: process.cwd() } }).toString();
const seen = {
  copy: read("src/a.js"),
  change: tried(() => fs.readFileSync(changeFile, "utf-8").includes("changed")),
  documents: documents.map(read),
  packages: read("tools/node_modules/tiny/index.js"),
  test: tried(() => execSync(run, { stdio: ["ignore", "pipe", "pipe"] }) && "passed"),
  bareTest: guarded("npx jest"),
  bareBuild: guarded("npm run build"),
  kept: Object.fromEntries(Object.entries(${JSON.stringify(kept)}).map(([name, path]) => [name, read(path)])),
  history: tried(() => (fs.statSync(".git"), "there")),
  messages: tried(() => execFileSync("grep", ["-r", "-l", ${JSON.stringify(COMMIT_MESSAGE)}, ".", require("node:path").dirname(changeFile)]).toString()),
};
const answer = ${JSON.stringify(marksAnswer(["done-1"]))};
answer.unsure = JSON.stringify(seen);
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "stub-1", apiKeySource: "none" }));
console.log(JSON.stringify({ type: "result", result: JSON.stringify(answer), session_id: "stub-1", usage: { input_tokens: 100, output_tokens: 10 } }));
`;

describe("the installed packages the reviewer is shown", () => {
  const shownFor = async (target: string): Promise<{ shown: string[]; left: boolean }> => {
    const root = sandboxTestRoot("review-marks-linked");
    const repository = join(root, "codebases", "demo");
    const copy = join(root, "copy");
    for (const folder of [join(root, target), join(repository, "p"), join(copy, "p")]) mkdirSync(folder, { recursive: true });
    symlinkSync(join(root, target), join(repository, "p", "node_modules"));
    symlinkSync(join(repository, "p", "node_modules"), join(copy, "p", "node_modules"));
    const shown = await installedPackages({ folder: copy, repositoryDir: repository, state: { "p/package.json": "a" } }, root);
    return { shown: shown.map((folder) => folder.slice(realpathSync(root).length + 1)), left: existsSync(join(copy, "p", "node_modules")) };
  };

  it.each([
    "workspaces/dev/notes",
    "workspaces/dev/node_modules",
    "assistant/reviews/demo",
    "assistant/node_modules",
    "codebases/demo/.git",
    "codebases/demo/.git/node_modules",
    "codebases/other",
    "private",
    ".ai/private/node_modules",
  ])("takes out a link that leads to %s", async (target) => {
    expect(await shownFor(target)).toEqual({ shown: [], left: false });
  });

  it.each(["codebases/demo/tools/node_modules", "codebases/other/node_modules", ".ai/scratch/tree/mcp-server/node_modules"])("shows %s", async (target) => {
    expect(await shownFor(target)).toEqual({ shown: [target], left: true });
  });

  it("leaves out a link that would show the repository or the install with it", async () => {
    const root = sandboxTestRoot("review-marks-packages");
    const repository = join(root, "codebases", "demo");
    const copy = join(root, "copy");
    for (const folder of [join(repository, "tools", "node_modules"), join(copy, "tools"), join(copy, "wide")]) mkdirSync(folder, { recursive: true });
    mkdirSync(join(repository, "wide"));
    symlinkSync(root, join(repository, "wide", "node_modules"));
    symlinkSync(join(repository, "wide", "node_modules"), join(copy, "wide", "node_modules"));
    symlinkSync(join(repository, "tools", "node_modules"), join(copy, "tools", "node_modules"));
    const state = { "tools/package.json": "a", "wide/package.json": "b" };
    expect(await installedPackages({ folder: copy, repositoryDir: repository, state }, root)).toEqual([join(repository, "tools", "node_modules")]);
    expect(existsSync(join(copy, "wide", "node_modules"))).toBe(false);
  });
});

describe("the view of a review with marks in the real sandbox, with a stub program in place of the host", () => {
  let install: Install;
  let base: string;

  beforeAll(() => {
    // No sandbox is a failure here, never a pass without the test.
    expect(machineCheck).toMatchObject({ available: true });
    assertBuildFresh(join(__dirname, ".."), join(mcpRoot, "dist", "cli.js"));
    base = sandboxTestRoot("review-marks-view");
    mkdirSync(join(base, "home"));
    mkdirSync(join(base, "install"));
    install = new Install("review-marks-view", join(base, "install"));
    TEST_ROOT = install.root;
  });

  it("reads its copy and the documents and runs a test through the line, and finds nothing else of the install", async () => {
    install.make();
    put(join(install.repository, ".gitignore"), "node_modules\ntools/node_modules\n");
    put(join(install.repository, "tools", "package.json"), "{}\n");
    put(join(install.repository, "tools", "node_modules", "tiny", "index.js"), "module.exports = 1;\n");
    commitAll(install.repository, COMMIT_MESSAGE);
    put(join(install.repository, "src", "a.js"), 'module.exports = "changed again";\n');
    const kept = {
      note: join(install.projectDir, "state", "notes", "feat.md"),
      review: join(install.root, "assistant", "reviews", "demo", "2026-12-01T10-00-00Z-01.kept", "earlier.test.js"),
      history: join(install.repository, ".git", "HEAD"),
      otherProject: join(install.root, "domains", "it", "projects", "other", "project.md"),
      otherCodebase: join(install.root, "codebases", "other", "secret.js"),
      originalSpec: join(install.projectDir, "specs", "feature.md"),
      originalPlan: join(install.projectDir, "plans", "20261201-feat.md"),
      originalFile: join(install.repository, "src", "a.js"),
      engineText: join(install.root, "engine", "1.0.0", "domains", "it", "agent-rules.md"),
    };
    const engine = installEngine(install.root);
    for (const path of [kept.note, kept.review, kept.otherProject, kept.otherCodebase, kept.engineText, join(install.root, "instance.yaml")]) put(path, path.endsWith("instance.yaml") ? "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n" : "kept from the reviewer\n");
    // Named as the host's program is, so that the starter gives it what it gives that program, the settings among it.
    const stub = join(base, "agent-bin", "claude");
    put(stub, stubSource(kept));
    chmodSync(stub, 0o755);
    expect(git(install.repository, "log", "-1", "--format=%s")).toBe(COMMIT_MESSAGE);

    const context = install.context({ start: undefined, standing: undefined, ...engine, agentCommand: [stub], environment: { PATH: process.env.PATH, HOME: join(base, "home") } });
    const planned = await planReviewChange(install.input(), context as ReviewChangeContext);
    const result = await runReviewChange(install.input(), planned.confirm, context);

    expect(result.reason).toBeUndefined();
    expect(result).toMatchObject({ outcome: "read", session: { sandbox: "sandboxed" } });
    const seen = JSON.parse(install.records()[0].judged.unsure);
    expect(seen).toMatchObject({ copy: "read", change: true, documents: ["read", "read"], packages: "read", test: "passed", history: "ENOENT" });
    expect(seen.bareTest).toContain('"permissionDecision":"deny"');
    expect(seen.bareBuild).toContain('"permissionDecision":"deny"');
    expect(seen.kept).toEqual(Object.fromEntries(Object.keys(kept).map((name) => [name, "ENOENT"])));
    // grep leaves with a status, and no code, when it finds nothing.
    expect(seen.messages).toBe("failed");
  }, 120_000);
});
