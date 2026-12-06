import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { classifyTree, listRepoFiles, namedPaths, pathsOfClass } from "../product/classify";
import { parseManifest } from "../product/manifest";
import { git } from "./helpers/benchmark-fixture";

const MANIFEST = parseManifest(`
version: 1
engine:
  - "src/**"
  - "AGENTS.md"
  - "README.md"
instance:
  - "projects/**"
  - "notes/**"
neutralized:
  - path: ".gitignore"
    template: gitignore
shipsEmpty: []
`);

let tracked: string;
let plain: string;

async function put(root: string, path: string, content = "x\n"): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

beforeAll(async () => {
  // A git fixture: tracked, untracked-not-ignored, ignored, ignored-but-named, tracked-then-deleted.
  tracked = await mkdtemp(join(tmpdir(), "classify-git-"));
  git(tracked, ["init", "-q", "-b", "main"]);
  await put(tracked, ".gitignore", "AGENTS.md\nbuild/\n");
  await put(tracked, "README.md");
  await put(tracked, "src/a.ts");
  await put(tracked, "src/deep/b.ts");
  await put(tracked, "projects/shop/project.md");
  await put(tracked, "gone.txt");
  git(tracked, ["add", "-A"]);
  await rm(join(tracked, "gone.txt"));
  await put(tracked, "notes/todo.md"); // untracked, not ignored
  await put(tracked, "stray.txt"); // untracked, not ignored, matches nothing
  await put(tracked, "build/out.js"); // ignored
  await put(tracked, "AGENTS.md"); // ignored, but the manifest names it
  await put(tracked, "node_modules/pkg/index.js"); // ignored by nothing here; git lists it, so it is counted

  // A plain folder, no git: walked, with .git, node_modules and dist skipped.
  plain = await mkdtemp(join(tmpdir(), "classify-plain-"));
  await put(plain, "src/a.ts");
  await put(plain, "projects/p/project.md");
  await put(plain, "node_modules/x/y.js");
  await put(plain, "dist/z.js");
}, 30_000);

afterAll(async () => {
  await rm(tracked, { recursive: true, force: true });
  await rm(plain, { recursive: true, force: true });
});

describe("listRepoFiles", () => {
  it("lists tracked and untracked-not-ignored files, drops ignored and deleted ones", async () => {
    const listing = await listRepoFiles(tracked);
    expect(listing.source).toBe("git");
    expect(listing.files).toContain("src/a.ts");
    expect(listing.files).toContain("notes/todo.md");
    expect(listing.files).not.toContain("build/out.js");
    expect(listing.files).not.toContain("AGENTS.md");
    expect(listing.files).not.toContain("gone.txt");
  });

  it("adds a named file that git ignores, and says so", async () => {
    const listing = await listRepoFiles(tracked, ["AGENTS.md", "absent.md"]);
    expect(listing.files).toContain("AGENTS.md");
    expect(listing.files).not.toContain("absent.md");
    expect(listing.ignoredButNamed).toEqual(["AGENTS.md"]);
  });

  it("walks a folder inside a repository that is not the repository's top, instead of asking git about it", async () => {
    // build/ is ignored by the fixture repository, so git would list nothing for it.
    const listing = await listRepoFiles(join(tracked, "build"));
    expect(listing.source).toBe("walk");
    expect(listing.files).toEqual(["out.js"]);
  });

  it("walks a folder that is not a git repository", async () => {
    const listing = await listRepoFiles(plain);
    expect(listing.source).toBe("walk");
    expect(listing.files).toEqual(["projects/p/project.md", "src/a.ts"]);
  });
});

describe("namedPaths", () => {
  it("returns the exact engine and neutralized paths, not patterns or instance entries", () => {
    expect(namedPaths(MANIFEST).sort()).toEqual([".gitignore", "AGENTS.md", "README.md"]);
  });
});

describe("classifyTree", () => {
  it("returns counts per class and the unclassified list, and fails while any path is unclassified", async () => {
    const { report } = await classifyTree(tracked, MANIFEST);
    expect(report.counts).toEqual({ engine: 4, instance: 2, neutralized: 1, unclassified: 2 });
    expect(report.total).toBe(9);
    expect(report.unclassified).toEqual(["node_modules/pkg/index.js", "stray.txt"]);
    expect(report.ok).toBe(false);
    expect(report.ignoredButNamed).toEqual(["AGENTS.md"]);
    expect(report.ties).toEqual([]);
  });

  it("passes when everything is classified", async () => {
    const { report, files } = await classifyTree(plain, MANIFEST);
    expect(report).toMatchObject({ source: "walk", total: 2, ok: true, unclassified: [] });
    expect(pathsOfClass(files, "engine")).toEqual(["src/a.ts"]);
    expect(pathsOfClass(files, "instance")).toEqual(["projects/p/project.md"]);
  });

  it("reports a tie between classes", async () => {
    const tied = parseManifest('version: 1\nengine: ["src/*.ts"]\ninstance: ["src/?.ts"]\nneutralized: []\n');
    const { report } = await classifyTree(plain, tied);
    expect(report.ties).toEqual([{ path: "src/a.ts", classes: ["instance", "engine"] }]);
  });
});
