import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Mock config BEFORE importing modules that depend on it.
let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { resolveSpecRef, fileExists } from "../utils/files";

const PROJECT = "specref-proj";
function specsDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT, "specs");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "workflow-fixes-specref-"));
  await mkdir(specsDir(), { recursive: true });
  await writeFile(join(specsDir(), "v1-scope.md"), "# v1-scope\n", "utf-8");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("create-plan specRef normalization", () => {
  test("a bare filename resolves to the spec under specs/", async () => {
    const { normalized, path } = resolveSpecRef(PROJECT, "v1-scope.md");
    expect(normalized).toBe("v1-scope");
    expect(await fileExists(path)).toBe(true);
  });

  test("a bare name without .md resolves to the same spec", async () => {
    const { path } = resolveSpecRef(PROJECT, "v1-scope");
    expect(await fileExists(path)).toBe(true);
  });

  test("a 'specs/'-prefixed value resolves to the same spec", async () => {
    const bare = resolveSpecRef(PROJECT, "v1-scope.md");
    const prefixed = resolveSpecRef(PROJECT, "specs/v1-scope.md");
    expect(prefixed.path).toBe(bare.path);
    expect(prefixed.normalized).toBe("v1-scope");
    expect(await fileExists(prefixed.path)).toBe(true);
  });

  test("a truly-missing spec yields a resolved path that does not exist", async () => {
    const { path } = resolveSpecRef(PROJECT, "does-not-exist");
    expect(await fileExists(path)).toBe(false);
    // The handler surfaces this resolved path in its error so the cause is obvious.
    expect(path).toContain(join("specs", "does-not-exist.md"));
  });
});
