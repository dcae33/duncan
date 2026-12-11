import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readState } from "../tests-for/change";
import { writePassed } from "../tests-for/passed";
import { builtCommand } from "./helpers/built-command";
import { commitAll, makeRepository, makeRoot, put, removeRoots } from "./tests-for-fixture";

const mcpRoot = join(__dirname, "..", "..");

let root: string;
let app: string;

function installAt(folder: string): void {
  put(folder, "instance.yaml", "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n");
  put(folder, "workspaces/main/workspace.yaml", "name: main\nsphere: main\nboundary: never-leaves\ndescription: test\n");
  put(folder, "workspaces/main/projects/demo/project.md", "# demo\n\nA demo.\n");
  put(folder, "workspaces/main/projects/bare/project.md", "# bare\n\nNo codebase.\n");
  mkdirSync(join(folder, "domains"), { recursive: true });
  mkdirSync(join(folder, "mcp-server"), { recursive: true });
}

function makePackage(folder: string): void {
  put(folder, ".gitignore", "node_modules\n");
  put(folder, "pkg/package.json", JSON.stringify({ name: "demo", devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  put(folder, "pkg/src/a.js", "module.exports = 1;\n");
  put(folder, "pkg/src/b.js", "module.exports = 2;\n");
  put(folder, "pkg/src/c.js", "module.exports = 3;\n");
  put(folder, "pkg/src/__tests__/a.test.js", 'require("../a");\ntest("a", () => {});\n');
  put(folder, "pkg/src/__tests__/b.test.js", 'require("../b");\ntest("b", () => {});\n');
  put(folder, "pkg/src/__tests__/c.test.js", 'require("../c");\ntest("c", () => {});\n');
  put(folder, "pkg/src/__tests__/d.test.js", 'test("d", () => {});\n');
  commitAll(folder, "base");
  symlinkSync(join(mcpRoot, "node_modules"), join(folder, "pkg", "node_modules"));
}

beforeAll(() => {
  root = makeRoot("tests-for-command");
  installAt(root);
  app = makeRepository(join(root, "codebases"), "demo");
  makePackage(app);
}, 60_000);

afterAll(removeRoots);

function run(input: unknown) {
  const result = spawnSync("node", [builtCommand(), "tests-for", JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 120_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const answer = (input: unknown) => {
  const result = run(input);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
};

const errorOf = (input: unknown): { error: string; details?: { problems: string[] } } => {
  const result = run(input);
  expect(result.status).toBe(1);
  return JSON.parse(result.stderr);
};

describe("the listing", () => {
  it("says nothing changed since the last commit, and runs nothing", () => {
    const result = answer({ project: "demo" });
    expect(result).toEqual({ project: "demo", packages: [], message: "Nothing changed in a package of this project" });
  });

  it("lists the tests of a changed file with their reasons, how many of how many, and the command that runs them", () => {
    const result = answer({ project: "demo", files: ["pkg/src/a.js"] });
    expect(result.packages).toHaveLength(1);
    const [entry] = result.packages;
    expect(entry).toMatchObject({
      package: "demo/pkg",
      runner: "jest",
      status: "picked",
      count: { picked: 1, of: 4 },
      picks: [{ test: "src/__tests__/a.test.js", reasons: ["imports src/a.js"] }],
    });
    expect(entry.command).toContain("heavy-run");
    expect(entry.command).toContain("--runTestsByPath");
    expect(entry.command).toContain("src/__tests__/a.test.js");
    expect(entry.noTestFound).toBeUndefined();
  });

  it("names the changed files no test was found for", () => {
    put(app, "pkg/docs/notes.md", "notes\n");
    const result = answer({ project: "demo", files: ["pkg/src/a.js", "pkg/docs/notes.md"] });
    expect(result.packages[0].noTestFound).toEqual(["docs/notes.md"]);
  });

  it("picks from the files that changed since the commit", () => {
    const result = answer({ project: "demo", since: "HEAD" });
    expect(result.packages[0].changed.added).toEqual(["docs/notes.md"]);
    expect(result.packages[0].noTestFound).toEqual(["docs/notes.md"]);
  });

  it("picks the whole suite when asked, with the cause", () => {
    const [entry] = answer({ project: "demo", all: true }).packages;
    expect(entry).toMatchObject({ status: "whole", whole: { cause: "asked" }, count: { picked: 4, of: 4 } });
    expect(entry.command).not.toContain("--runTestsByPath");
  });

  it("says when nothing changed since the tests passed, with when", async () => {
    await writePassed(root, "demo", { "demo/pkg": { picksSinceWhole: [], passed: { at: "2026-12-11T10:00:00.000Z", files: await readState(app) } } });
    const [entry] = answer({ project: "demo" }).packages;
    expect(entry).toMatchObject({ package: "demo/pkg", status: "nothing-changed", passedAt: "2026-12-11T10:00:00.000Z" });
    expect(entry.message).toContain("2026-12-11T10:00:00.000Z");
    expect(entry.command).toBeUndefined();
  });

  it("is the difference from the state that passed, however many commits lie between", () => {
    put(app, "pkg/src/b.js", "module.exports = 22;\n");
    const [entry] = answer({ project: "demo" }).packages;
    expect(entry).toMatchObject({ basis: "passed", status: "picked", changed: { changed: ["src/b.js"] }, picks: [{ test: "src/__tests__/b.test.js" }] });
  });

  it("names a runner other than Jest and picks nothing", () => {
    put(root, "workspaces/main/projects/other/project.md", "# other\n");
    const other = makeRepository(join(root, "codebases"), "other");
    put(other, "package.json", JSON.stringify({ devDependencies: { mocha: "*" } }));
    put(other, "x.js", "x\n");
    commitAll(other);
    put(other, "x.js", "y\n");
    const [entry] = answer({ project: "other" }).packages;
    expect(entry).toMatchObject({ runner: "mocha", status: "unsupported" });
    expect(entry.message).toContain("mocha");
  });
});

describe("a map", () => {
  it("adds the tests of a line for what no import shows", () => {
    put(root, "workspaces/main/projects/demo/test-map.yaml", "repositories:\n  - path: demo/pkg\n    lines:\n      - changed: ['docs/*.md']\n        tests: ['src/__tests__/d.test.js']\n");
    const [entry] = answer({ project: "demo", files: ["pkg/docs/notes.md"] }).packages;
    expect(entry.picks).toEqual([{ test: "src/__tests__/d.test.js", reasons: ["map line 4"] }]);
    expect(entry.noTestFound).toBeUndefined();
  });

  it("is refused by line and field when wrong", () => {
    put(root, "workspaces/main/projects/demo/test-map.yaml", "repositories:\n  - path: demo/pkg\n    lines:\n      - changed: ['docs/*.md']\n");
    const failure = errorOf({ project: "demo" });
    expect(failure.error).toContain("test-map.yaml line 4");
    expect(failure.error).toContain("tests");
    expect(failure.details?.problems).toHaveLength(1);
  });

  it("is refused when its package does not exist or its tests match nothing", () => {
    put(root, "workspaces/main/projects/demo/test-map.yaml", "repositories:\n  - path: demo/nothing\n");
    expect(errorOf({ project: "demo" }).error).toContain("no package at codebases/demo/nothing");
    put(root, "workspaces/main/projects/demo/test-map.yaml", "repositories:\n  - path: demo/pkg\n    lines:\n      - changed: [x]\n        tests: ['src/__tests__/zzz.test.js']\n");
    expect(errorOf({ project: "demo" }).error).toContain("matches no test file");
    writeFileSync(join(root, "workspaces/main/projects/demo/test-map.yaml"), "repositories:\n  - path: demo/pkg\n");
  });
});

describe("refusals", () => {
  it("refuses a project that does not exist, naming it", () => {
    expect(errorOf({ project: "ghost" }).error).toContain('"ghost"');
  });

  it("refuses a project with no codebase, naming it", () => {
    const failure = errorOf({ project: "bare" });
    expect(failure.error).toContain('"bare"');
    expect(failure.error).toContain("no codebase");
  });

  it.each([
    [{}, "project"],
    [{ project: "demo", colour: 1 }, "colour"],
    [{ project: "demo", files: ["a"], since: "HEAD" }, "not both"],
    [{ project: "demo", all: true, files: ["a"] }, "all asks"],
    [{ project: "demo", since: "deadbeef" }, "not a commit"],
  ])("refuses %j", (input, word) => {
    expect(errorOf(input).error).toContain(word);
  });
});
