import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MapError, checkRepositoryAgainstFiles, matchesAny, matchesPattern, parseTestMap, readTestMap } from "../tests-for/map";

const FULL = `repositories:
  - path: shop/api
    lines:
      - changed: ["src/cli.ts", "../README.md"]
        tests: ["src/__tests__/cli-*.test.ts"]
      - changed: ["templates/**"]
        tests: ["src/__tests__/render.test.ts"]
    shared: ["src/config.ts"]
    build: ["npm", "run", "build"]
    from: ["src/**"]
`;

function problemsOf(text: string): string[] {
  try {
    parseTestMap(text);
  } catch (error) {
    expect(error).toBeInstanceOf(MapError);
    return (error as MapError).problems;
  }
  throw new Error("the map was accepted");
}

describe("reading a map", () => {
  it("reads a full map with the line of each entry", () => {
    const map = parseTestMap(FULL);
    expect(map.repositories).toHaveLength(1);
    const [repository] = map.repositories;
    expect(repository).toMatchObject({ path: "shop/api", shared: ["src/config.ts"], build: ["npm", "run", "build"], from: ["src/**"], line: 2 });
    expect(repository.lines.map((line) => line.line)).toEqual([4, 6]);
    expect(repository.lines[0].changed).toEqual(["src/cli.ts", "../README.md"]);
  });

  it("fills in what is optional", () => {
    const [repository] = parseTestMap("repositories:\n  - path: shop/api\n").repositories;
    expect(repository).toMatchObject({ lines: [], shared: [], from: ["**"] });
    expect(repository.build).toBeUndefined();
  });

  it("is no error when there is no map", async () => {
    const folder = await mkdtemp(join(tmpdir(), "tests-for-map-"));
    try {
      expect(await readTestMap(folder)).toBeNull();
      await writeFile(join(folder, "test-map.yaml"), FULL);
      expect((await readTestMap(folder))?.repositories).toHaveLength(1);
      await writeFile(join(folder, "test-map.yaml"), "repositories: 3\n");
      await expect(readTestMap(folder)).rejects.toBeInstanceOf(MapError);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("a wrong map", () => {
  it.each([
    ["not YAML", "repositories: [\n", "line"],
    ["no repositories", "other: 1\n", "repositories"],
    ["an empty list of repositories", "repositories: []\n", "repositories"],
    ["an unknown field", "repositories:\n  - path: a/b\n    colour: red\n", "colour"],
    ["a path climbing out", "repositories:\n  - path: ../b\n", "repositories.0.path"],
    ["a line without tests", "repositories:\n  - path: a/b\n    lines:\n      - changed: [x]\n", "repositories.0.lines.0.tests"],
    ["an empty list of tests", "repositories:\n  - path: a/b\n    lines:\n      - changed: [x]\n        tests: []\n", "tests"],
    ["an absolute pattern", "repositories:\n  - path: a/b\n    shared: [/etc/x]\n", "repositories.0.shared.0"],
    ["a pattern with braces", "repositories:\n  - path: a/b\n    from: ['src/{a,b}']\n", "repositories.0.from.0"],
    ["a climbing test pattern", "repositories:\n  - path: a/b\n    lines:\n      - changed: [x]\n        tests: ['../x.test.ts']\n", "tests.0"],
    ["a build that is not a list", "repositories:\n  - path: a/b\n    build: npm run build\n", "repositories.0.build"],
    ["a pattern climbing in its middle", "repositories:\n  - path: a/b\n    shared: ['a/../b']\n", "repositories.0.shared.0"],
  ])("refuses %s by name", (_name, text, field) => {
    expect(problemsOf(text).join("\n")).toContain(field);
  });

  it("names the line of the field", () => {
    const problems = problemsOf("repositories:\n  - path: a/b\n    lines:\n      - changed: [x]\n        tests: []\n");
    expect(problems[0]).toMatch(/^test-map\.yaml line 5, repositories\.0\.lines\.0\.tests/);
  });

  it("refuses a package listed twice", () => {
    expect(problemsOf("repositories:\n  - path: a/b\n  - path: a/b\n")[0]).toContain("listed twice");
  });
});

describe("against the files that exist", () => {
  const [repository] = parseTestMap(FULL).repositories;
  const tests = ["src/__tests__/cli-a.test.ts", "src/__tests__/render.test.ts"];

  it("accepts a package and tests that exist", () => {
    expect(checkRepositoryAgainstFiles(repository, true, tests)).toEqual([]);
  });

  it("names a package that does not exist", () => {
    expect(checkRepositoryAgainstFiles(repository, false, tests)).toEqual([expect.stringContaining("no package at codebases/shop/api")]);
  });

  it("names a pattern that matches no test", () => {
    const problems = checkRepositoryAgainstFiles(repository, true, ["src/__tests__/cli-a.test.ts"]);
    expect(problems).toEqual([expect.stringMatching(/line 6, tests: pattern "src\/__tests__\/render\.test\.ts" matches no test file/)]);
  });
});

describe("matching a file against patterns", () => {
  it.each([
    ["src/cli.ts", "src/cli.ts", true],
    ["src/*.ts", "src/cli.ts", true],
    ["src/*.ts", "src/a/cli.ts", false],
    ["src/**", "src/a/b/cli.ts", true],
    ["**/*.md", "docs/a/b.md", true],
    ["**/*.md", "b.md", true],
    ["templates/", "templates/x/y.html", true],
    ["../README.md", "../README.md", true],
    ["../*.md", "../docs/a.md", false],
    ["src/c?.ts", "src/cx.ts", true],
    ["src/a.ts", "src/axts", false],
  ])("pattern %s against %s is %s", (pattern, path, expected) => {
    expect(matchesPattern(pattern, path)).toBe(expected);
  });

  it("matches a file outside the package by its path climbing out of it", () => {
    expect(matchesAny(["../README.md"], "../README.md")).toBe(true);
    expect(matchesAny(["src/**"], "../README.md")).toBe(false);
  });
});
