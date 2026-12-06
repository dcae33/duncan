import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { engineDrift } from "../product/drift";
import { parseManifest } from "../product/manifest";

const MANIFEST_TEXT = `version: 1
engine:
  - "engine-manifest.yaml"
  - "src/**"
  - "docs/**"
instance:
  - "projects/**"
  - ".ai/**"
neutralized:
  - path: "config.json"
    template: "config.json"
`;
const manifest = parseManifest(MANIFEST_TEXT);

let base: string;
let product: string;
let instance: string;

/** Run git in a fixture repository. These repositories are throwaway test fixtures in the OS temp folder. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

const FILES: Record<string, string> = {
  "engine-manifest.yaml": MANIFEST_TEXT,
  "src/a.ts": "export const a = 1;\n",
  "src/b.ts": "export const b = 2;\n",
  "docs/guide.md": "# Guide\n",
  "config.json": '{"cap": 300}\n',
  "projects/shop/project.md": "# Shop\n",
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "engine-drift-"));
  product = join(base, "product");
  instance = join(base, "instance");
  await mkdir(product);
  await mkdir(instance);

  // The product: its engine files and a neutral config, on branch next.
  git(product, "init", "-b", "next");
  for (const [path, text] of Object.entries(FILES)) if (!path.startsWith("projects/")) await put(product, path, text);
  git(product, "add", "-A");
  git(product, "commit", "-m", "product release");

  // The instance: the same engine files, the operator's own projects, the product as a remote.
  git(instance, "init", "-b", "main");
  for (const [path, text] of Object.entries(FILES)) await put(instance, path, text);
  git(instance, "add", "-A");
  git(instance, "commit", "-m", "instance");
  git(instance, "remote", "add", "product", product);
  git(instance, "fetch", "-q", "product");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("engineDrift", () => {
  it("reports no drift when every engine file matches the product", async () => {
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report).toMatchObject({ ref: "product/next", status: "known", drift: false });
    expect(report.commit).toMatch(/^[0-9a-f]{7}$/);
    expect(report.engine).toEqual({ compared: 4, same: 4, changed: [], missing: [], localOnly: [] });
    expect(report.expected).toEqual([{ path: "config.json", state: "same" }]);
    expect(report.summary).toMatch(/0 engine files changed, 0 missing/);
  });

  it("lists an engine file the instance changed, committed or not", async () => {
    await put(instance, "src/a.ts", "export const a = 99; // personal tweak\n");
    git(instance, "add", "-A");
    git(instance, "commit", "-m", "tweak");
    await put(instance, "docs/guide.md", "# Guide, edited and not committed\n");
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report.drift).toBe(true);
    expect(report.engine.changed).toEqual(["docs/guide.md", "src/a.ts"]);
    expect(report.engine.same).toBe(2);
    expect(report.summary).toMatch(/2 engine files changed/);
  });

  it("lists an engine file of the product that the instance does not have", async () => {
    await rm(join(instance, "src", "b.ts"));
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report.drift).toBe(true);
    expect(report.engine.missing).toEqual(["src/b.ts"]);
    expect(report.engine.changed).toEqual([]);
  });

  it("lists an engine file only the instance has, without calling it drift", async () => {
    await put(instance, "src/extra.ts", "export const extra = 1;\n");
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report.engine.localOnly).toEqual(["src/extra.ts"]);
    expect(report.drift).toBe(false);
  });

  it("reports a neutralized file that differs as expected divergence, not drift", async () => {
    await put(instance, "config.json", '{"cap": 500, "warn": "operator"}\n');
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report.drift).toBe(false);
    expect(report.engine.changed).toEqual([]);
    expect(report.expected).toEqual([{ path: "config.json", state: "differs" }]);
    expect(report.summary).toMatch(/1 neutralized file differs as expected/);
  });

  it("ignores instance files that differ or that the product does not have", async () => {
    await put(instance, "projects/shop/project.md", "# Shop, changed\n");
    await put(instance, ".ai/setup-state.yaml", "completed: true\n");
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report.drift).toBe(false);
    expect(report.engine).toMatchObject({ changed: [], missing: [], localOnly: [] });
  });

  it("compares with a named ref instead of the default", async () => {
    git(product, "switch", "-c", "experiment");
    await put(product, "src/a.ts", "export const a = 2;\n");
    git(product, "commit", "-am", "experiment");
    git(instance, "fetch", "-q", "product");
    const report = await engineDrift({ rootDir: instance, manifest, ref: "product/experiment" });
    expect(report).toMatchObject({ ref: "product/experiment", status: "known", drift: true });
    expect(report.engine.changed).toEqual(["src/a.ts"]);
  });

  it("follows the remote and branch it is given", async () => {
    git(instance, "remote", "rename", "product", "upstream");
    const report = await engineDrift({ rootDir: instance, manifest, remote: "upstream", branch: "next" });
    expect(report).toMatchObject({ ref: "upstream/next", status: "known", drift: false });
  });

  it("reports an unknown product ref instead of failing when the remote is not there", async () => {
    git(instance, "remote", "remove", "product");
    const report = await engineDrift({ rootDir: instance, manifest });
    expect(report).toMatchObject({ ref: "product/next", status: "unknown", drift: false });
    expect(report.reason).toMatch(/no remote branch product\/next here.*git remote add product/);
    expect(report.engine.changed).toEqual([]);
    expect(report.summary).toMatch(/^Drift is unknown/);
  });

  it("reports an unknown ref when a named ref does not exist", async () => {
    const report = await engineDrift({ rootDir: instance, manifest, ref: "product/nowhere" });
    expect(report).toMatchObject({ status: "unknown", ref: "product/nowhere" });
    expect(report.reason).toMatch(/does not exist/);
  });

  it("never reads a ref that looks like an option", async () => {
    const report = await engineDrift({ rootDir: instance, manifest, ref: "--output=/tmp/x" });
    expect(report.status).toBe("unknown");
  });

  it("reports unknown for a folder that is not a git repository", async () => {
    const plain = join(base, "plain");
    await put(plain, "src/a.ts", "export const a = 1;\n");
    const report = await engineDrift({ rootDir: plain, manifest });
    expect(report.status).toBe("unknown");
    expect(report.reason).toMatch(/not a git repository/);
  });

  it("writes nothing to the repository", async () => {
    await put(instance, "src/a.ts", "export const a = 3;\n");
    const before = git(instance, "status", "--porcelain");
    const objects = git(instance, "count-objects", "-v");
    await engineDrift({ rootDir: instance, manifest });
    expect(git(instance, "status", "--porcelain")).toBe(before);
    expect(git(instance, "count-objects", "-v")).toBe(objects);
  });
});
