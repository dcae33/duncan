import { LIMIT_DENIALS } from "../models/limit";
import { SANDBOX_SETTING_DENIALS } from "../sandbox/setting";
import { secretDenials } from "../secrets/list";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildRunDirectory } from "../benchmark/run-dir";
import { DEFAULT_ALLOW_COMMANDS, parseTask, type Task } from "../benchmark/schema";
import { FIXTURE_PILLARS, configurationOf, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";

const SHA = "0123456789abcdef0123456789abcdef01234567";

const CODE_TASK = `id: add-greeting
kind: code
description: Adds a greeting
instruction: Add a greeting function.
sources:
  - { repo: shop, commit: ${SHA}, at: . }
grader:
  repo: shop
  shippedCommit: ${SHA}
  hiddenTests: [src/greeting.test.ts]
  command: npx jest greeting
`;

const parsed = (text: string) => parseTask(text, "add-greeting.yaml");

describe("a code task", () => {
  it("accepts the declared shape and fills the defaults", () => {
    const { item, problems } = parsed(CODE_TASK);
    expect(problems).toEqual([]);
    const task = item as Extract<Task, { kind: "code" }>;
    expect(task.grader.timeoutMinutes).toBe(10);
    expect(task.allowCommands).toEqual(DEFAULT_ALLOW_COMMANDS);
    expect(task.linkDependencies).toEqual([]);
  });

  it("refuses an unknown grader field by name", () => {
    const { problems } = parsed(CODE_TASK.replace("  command:", "  tests: x\n  command:"));
    expect(problems[0]).toContain("grader");
    expect(problems[0]).toContain('"tests"');
  });

  it("refuses a code-only field on a question, a grader that names no source, and no hidden tests", () => {
    expect(parsed(CODE_TASK.replace("kind: code", "kind: question").replace(/grader:[\s\S]*$/, "grader: { properties: [{ kind: contains, text: x }] }\nallowCommands: []\n")).problems[0]).toContain("allowCommands");
    expect(parsed(CODE_TASK.replace("  repo: shop\n  shipped", "  repo: other\n  shipped")).problems[0]).toContain("must name one of the task's sources");
    expect(parsed(CODE_TASK.replace("[src/greeting.test.ts]", "[]")).problems[0]).toContain("no hidden tests");
    expect(parsed(CODE_TASK.replace("[src/greeting.test.ts]", "[../outside.test.ts]")).problems[0]).toContain("inside it");
  });

  it("refuses an allow pattern that is not a Bash permission pattern", () => {
    const text = `${CODE_TASK}allowCommands: ["rm -rf /"]\n`;
    expect(parsed(text).problems[0]).toContain("Bash permission pattern");
  });
});

describe("a code task's run directory", () => {
  let fx: BenchmarkFixture;
  beforeEach(async () => {
    fx = await makeBenchmarkFixture();
    await mkdir(join(fx.shopDir, "node_modules", "tool"), { recursive: true });
    await writeFile(join(fx.shopDir, "node_modules", "tool", "index.js"), "module.exports = 1;\n");
  });
  afterEach(async () => {
    await fx.cleanup();
  });

  const build = (extra: Record<string, unknown> = {}) =>
    buildRunDirectory({
      runsRoot: fx.runsRoot,
      roundId: "round-1",
      runId: "run-1",
      sources: [
        { repo: "harness", commit: fx.harnessCommit, at: "." },
        { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
      ],
      repositoryFor: fx.repositoryFor,
      configuration: configurationOf("cfg"),
      pillars: FIXTURE_PILLARS,
      ...extra,
    });

  it("adds the task's commands to the allow list and keeps the deny rules", async () => {
    const run = await build({ allowCommands: DEFAULT_ALLOW_COMMANDS });
    const { permissions } = JSON.parse(readFileSync(run.settingsPath, "utf-8")) as { permissions: { allow: string[]; deny: string[] } };
    expect(permissions.allow).toEqual(expect.arrayContaining(["Bash(node mcp-server/dist/cli.js:*)", ...DEFAULT_ALLOW_COMMANDS]));
    expect(permissions.deny).toEqual(["Bash(*benchmark-run*)", "Bash(git push:*)", ...LIMIT_DENIALS, ...SANDBOX_SETTING_DENIALS, ...secretDenials()]);
  });

  it("links a declared dependency directory to the source repository's and keeps it out of the baseline", async () => {
    const run = await build({ linkDependencies: { repo: "shop", paths: ["node_modules"] } });
    const linked = join(run.runDir, "codebases", "shop", "node_modules");
    expect(realpathSync(linked)).toBe(realpathSync(join(fx.shopDir, "node_modules")));
    expect(readFileSync(join(linked, "tool", "index.js"), "utf-8")).toBe("module.exports = 1;\n");
    expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
    expect(git(run.runDir, ["ls-files", "codebases/shop"]).includes("node_modules")).toBe(false);
  });

  it("refuses a dependency path the source repository does not have", async () => {
    await expect(build({ linkDependencies: { repo: "shop", paths: ["missing_modules"] } })).rejects.toThrow(/does not exist/);
    expect(existsSync(join(fx.runsRoot, "round-1", "run-1", "codebases", "shop", "missing_modules"))).toBe(false);
  });
});
