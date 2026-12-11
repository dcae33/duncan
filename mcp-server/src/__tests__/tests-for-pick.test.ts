import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Change } from "../tests-for/change";
import type { MapRepository } from "../tests-for/map";
import { type Picks, detectRunner, pickTests } from "../tests-for/pick";
import { commitAll, makeRepository, makeRoot, put, removeRoots } from "./tests-for-fixture";

const mcpRoot = join(__dirname, "..", "..");

let repository: string;
let packageDir: string;

beforeAll(() => {
  repository = makeRepository(makeRoot("tests-for-pick"));
  packageDir = join(repository, "pkg");
  put(repository, ".gitignore", "node_modules\n");
  put(repository, "README.md", "readme\n");
  put(repository, "docs/guide.md", "guide\n");
  put(repository, "pkg/package.json", JSON.stringify({ name: "small", devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
  put(repository, "pkg/src/a.js", "module.exports = 1;\n");
  put(repository, "pkg/src/b.js", "module.exports = 2;\n");
  put(repository, "pkg/src/c.js", 'module.exports = require("./a") + 1;\n');
  put(repository, "pkg/src/lonely.js", "module.exports = 3;\n");
  put(repository, "pkg/src/mapped.js", "module.exports = 4;\n");
  put(repository, "pkg/src/lib/index.js", "module.exports = 5;\n");
  put(repository, "pkg/src/data.js", "module.exports = 6;\n");
  put(repository, "pkg/src/__tests__/a.test.js", 'require("../a");\ntest("a", () => {});\n');
  put(repository, "pkg/src/__tests__/b.test.js", 'require("../b");\ntest("b", () => {});\n');
  put(repository, "pkg/src/__tests__/c.test.js", 'require("../c");\ntest("c", () => {});\n');
  put(repository, "pkg/src/__tests__/docs.test.js", '// reads docs/guide.md and lib/index.js, not metadata.js\ntest("docs", () => {});\n');
  put(repository, "pkg/src/__tests__/cli.test.js", '// runs the file src/lonely.js\ntest("cli", () => {});\n');
  commitAll(repository, "base");
  symlinkSync(join(mcpRoot, "node_modules"), join(packageDir, "node_modules"));
}, 60_000);

afterAll(removeRoots);

const change = (parts: Partial<Change>): Change => ({ added: [], changed: [], removed: [], basis: "passed", ...parts });
const pick = (parts: Partial<Change>, extra: { map?: MapRepository; all?: boolean } = {}): Promise<Picks> =>
  pickTests({ repository, packageDir, change: change(parts), ...extra });
const testsOf = (picks: Picks): string[] => picks.picks.map((entry) => entry.test.replace("src/__tests__/", ""));
const reasonsOf = (picks: Picks, test: string) => picks.picks.find((entry) => entry.test.endsWith(test))?.reasons;

const mapOf = (parts: Partial<MapRepository>): MapRepository => ({ path: "small/pkg", lines: [], shared: [], from: ["**"], line: 1, ...parts });

describe("the sources of a pick", () => {
  it("picks a test that changed", async () => {
    const result = await pick({ changed: ["pkg/src/__tests__/b.test.js"] });
    expect(testsOf(result)).toEqual(["b.test.js"]);
    expect(reasonsOf(result, "b.test.js")).toEqual([{ kind: "changed" }]);
    expect(result.totalTests).toBe(5);
    expect(result.whole).toBeNull();
    expect(result.unreached).toEqual([]);
  });

  it("picks the tests that reach a changed file by import, through other files too", async () => {
    const result = await pick({ changed: ["pkg/src/a.js"] });
    expect(testsOf(result)).toEqual(["a.test.js", "c.test.js"]);
    expect(reasonsOf(result, "c.test.js")).toEqual([{ kind: "imports", file: "src/a.js" }]);
    expect(result.unreached).toEqual([]);
  });

  it("says from which file each test is reached when several changed", async () => {
    const result = await pick({ changed: ["pkg/src/b.js", "pkg/src/lonely.js"] });
    expect(reasonsOf(result, "b.test.js")).toEqual([{ kind: "imports", file: "src/b.js" }]);
    expect(reasonsOf(result, "cli.test.js")).toEqual([{ kind: "names", file: "src/lonely.js" }]);
  });

  it("looks by name for a file nothing imports, by its path from the package or the repository", async () => {
    const result = await pick({ changed: ["docs/guide.md"] });
    expect(testsOf(result)).toEqual(["docs.test.js"]);
    expect(reasonsOf(result, "docs.test.js")).toEqual([{ kind: "names", file: "../docs/guide.md" }]);
  });

  it("looks for a file name that is common only with its folder, and for another by its name alone", async () => {
    const common = await pick({ changed: ["pkg/src/lib/index.js"] });
    expect(testsOf(common)).toEqual(["docs.test.js"]);
    const lone = await pick({ changed: ["README.md"] });
    expect(testsOf(lone)).toEqual([]);
    expect(lone.unreached).toEqual(["../README.md"]);
    const named = await pick({ changed: ["pkg/src/lonely.js"] });
    expect(testsOf(named)).toEqual(["cli.test.js"]);
  });

  it("does not take a longer name for the file's own", async () => {
    const result = await pick({ changed: ["pkg/src/data.js"] });
    expect(testsOf(result)).toEqual([]);
    expect(result.unreached).toEqual(["src/data.js"]);
  });

  it("looks for a removed file as it was", async () => {
    const result = await pick({ removed: ["pkg/src/lonely.js"] });
    expect(testsOf(result)).toEqual(["cli.test.js"]);
    expect(reasonsOf(result, "cli.test.js")).toEqual([{ kind: "names", file: "src/lonely.js" }]);
  });

  it("picks what a line of the map says, with the line", async () => {
    const map = mapOf({ lines: [{ changed: ["src/mapped.js"], tests: ["src/__tests__/b.test.js"], line: 7 }] });
    const result = await pick({ changed: ["pkg/src/mapped.js"] }, { map });
    expect(testsOf(result)).toEqual(["b.test.js"]);
    expect(reasonsOf(result, "b.test.js")).toEqual([{ kind: "map", line: 7 }]);
    expect(result.unreached).toEqual([]);
  });

  it("matches a line of the map with a file outside the package by its path climbing out of it", async () => {
    const map = mapOf({ lines: [{ changed: ["../docs/*.md"], tests: ["src/__tests__/a.test.js"], line: 3 }] });
    const result = await pick({ changed: ["docs/guide.md"] }, { map });
    expect(reasonsOf(result, "a.test.js")).toEqual([{ kind: "map", line: 3 }]);
  });

  it("gives a test that several reasons pick once, with every reason", async () => {
    const map = mapOf({ lines: [{ changed: ["src/a.js"], tests: ["src/__tests__/a.test.js"], line: 2 }] });
    const result = await pick({ changed: ["pkg/src/a.js", "pkg/src/__tests__/a.test.js"] }, { map });
    expect(result.picks.filter((entry) => entry.test.endsWith("a.test.js"))).toHaveLength(1);
    expect(reasonsOf(result, "a.test.js")).toEqual(expect.arrayContaining([{ kind: "changed" }, { kind: "map", line: 2 }, { kind: "imports", file: "src/a.js" }]));
  });

  it("names the changed files no test was found for", async () => {
    const result = await pick({ changed: ["pkg/src/b.js", "pkg/src/data.js"], added: ["pkg/src/new.js"] });
    expect(result.unreached).toEqual(["src/data.js", "src/new.js"]);
    expect(testsOf(result)).toEqual(["b.test.js"]);
  });
});

describe("the whole suite", () => {
  it("is picked when the map marks a changed file as shared", async () => {
    const result = await pick({ changed: ["pkg/src/b.js"] }, { map: mapOf({ shared: ["src/b.js"] }) });
    expect(result.whole).toEqual({ cause: "shared", files: ["src/b.js"] });
  });

  it.each(["package.json", "jest.config.cjs", "package-lock.json", "tsconfig.json"])("is picked when %s changed", async (file) => {
    const result = await pick({ changed: [`pkg/${file}`] });
    expect(result.whole).toEqual({ cause: "configuration", files: [file] });
  });

  it("is not picked for a package file of another folder", async () => {
    const result = await pick({ changed: ["pkg/src/package.json"] });
    expect(result.whole).toBeNull();
  });

  it("is picked when more than half of the test files are", async () => {
    const result = await pick({ changed: ["pkg/src/a.js", "pkg/src/b.js"] });
    expect(testsOf(result)).toEqual(["a.test.js", "b.test.js", "c.test.js"]);
    expect(result.whole).toEqual({ cause: "more-than-half", picked: 3, of: 5 });
  });

  it("is picked when asked", async () => {
    const result = await pick({}, { all: true });
    expect(result.whole).toEqual({ cause: "asked" });
    expect(result.totalTests).toBe(5);
  });
});

describe("a runner that is not Jest", () => {
  it("is named and nothing is picked", async () => {
    const other = join(repository, "other");
    mkdirSync(other);
    put(repository, "other/package.json", JSON.stringify({ devDependencies: { mocha: "*" } }));
    expect(detectRunner(other)).toBe("mocha");
    const result = await pickTests({ repository, packageDir: other, change: change({ changed: ["other/x.js"] }) });
    expect(result).toMatchObject({ runner: "mocha", unsupported: true, picks: [], whole: null });
  });

  it.each([
    [{ scripts: { test: "vitest run" }, devDependencies: { vitest: "1" } }, "vitest"],
    [{ scripts: { test: "node --test" } }, "node"],
    [{ jest: {} }, "jest"],
    [{}, "unknown"],
  ])("is read from %j as %s", (manifest, runner) => {
    put(repository, "runners/package.json", JSON.stringify(manifest));
    expect(detectRunner(join(repository, "runners"))).toBe(runner);
  });
});
