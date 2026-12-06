import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

const MANIFEST = `version: 1
engine:
  - "src/**"
instance:
  - "projects/**"
neutralized: []
`;
const DENY = `version: 1
patterns:
  - name: operator-name
    pattern: "Jane Roe"
`;

let root: string;

function cli(command: string, input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
    timeout: 60_000,
  });
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "product-cli-"));
  await put("CLAUDE.md", "# fixture\n");
  await put("engine-manifest.yaml", MANIFEST);
  await put(".ai/deny-list.yaml", DENY);
  await put("src/a.ts", "export const a = 1;\n");
  await put("projects/shop/project.md", "by Jane Roe\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("product-classify", () => {
  it("fails while a path is unclassified, with the list on stderr", async () => {
    const result = cli("product-classify", {});
    expect(result.status).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error.error).toMatch(/unclassified/);
    expect(error.details.unclassified).toEqual(expect.arrayContaining(["CLAUDE.md", "engine-manifest.yaml"]));
  });

  it("passes once every path is classified and lists the paths asked for", async () => {
    await put("engine-manifest.yaml", MANIFEST.replace('- "src/**"', '- "src/**"\n  - "CLAUDE.md"\n  - "engine-manifest.yaml"\n  - ".ai/deny-list.yaml"'));
    const result = cli("product-classify", { show: ["engine"] });
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.counts).toMatchObject({ engine: 4, instance: 1, unclassified: 0 });
    expect(report.paths.engine).toContain("src/a.ts");
  });

  it("refuses an unknown field and a bad class", async () => {
    expect(cli("product-classify", { rot: "x" }).status).toBe(1);
    expect(cli("product-classify", { show: ["other"] }).status).toBe(1);
  });
});

describe("scan-personal", () => {
  it("prints each finding as file, line and pattern name, never the text, and exits 1", async () => {
    const result = cli("scan-personal", {});
    expect(result.status).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error.details.findings).toEqual(
      expect.arrayContaining([{ file: "projects/shop/project.md", line: 1, column: 4, pattern: "operator-name", kind: "deny-list" }]),
    );
    expect(result.stderr).not.toContain("Jane Roe");
  });

  it("exits 0 on a clean root given relative to the repository root", async () => {
    const result = cli("scan-personal", { root: "src" });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, filesScanned: 1 });
  });

  it("scans only the engine set with engineOnly, in text form", async () => {
    await put("src/b.ts", "// Jane Roe wrote this\n");
    const result = cli("scan-personal", { engineOnly: true, format: "text" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("src/b.ts:1  operator-name");
    expect(result.stdout).not.toContain("projects/shop");
    expect(result.stdout).toMatch(/scan-personal: \d+ files scanned, 1 findings/);
  });

  it("refuses to run without a deny-list", async () => {
    await rm(join(root, ".ai", "deny-list.yaml"));
    const result = cli("scan-personal", { root: "src" });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/deny-list.yaml not found/);
  });
});

describe("export-product", () => {
  /** Make every file of the fixture classifiable (the deny-list is instance). */
  async function classifiable(): Promise<void> {
    await put(
      "engine-manifest.yaml",
      `${MANIFEST.replace('- "src/**"', '- "src/**"\n  - "CLAUDE.md"\n  - "engine-manifest.yaml"').replace("instance:\n", "instance:\n  - \".ai/**\"\n")}`,
    );
  }

  it("needs a target and refuses unknown fields and bad flags", async () => {
    expect(cli("export-product", {}).status).toBe(1);
    expect(cli("export-product", { target: "out", dryrun: false }).stderr).toMatch(/unknown field dryrun/);
    expect(cli("export-product", { target: "out", dryRun: "no" }).stderr).toMatch(/dryRun must be true or false/);
  });

  it("dry run prints the plan and writes nothing", async () => {
    await classifiable();
    const result = cli("export-product", { target: "out" });
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.dryRun).toBe(true);
    expect(report.plan.map((item: { path: string }) => item.path)).toEqual(expect.arrayContaining(["src/a.ts", ".ai/setup-state.yaml"]));
    expect(existsSync(join(root, "out"))).toBe(false);
  });

  it("writes the tree with dryRun false and prints a summary without the plan", async () => {
    await classifiable();
    const result = cli("export-product", { target: "out", dryRun: false });
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ dryRun: false, ok: true, scan: { ok: true } });
    expect(report.plan).toBeUndefined();
    expect(existsSync(join(root, "out", "src", "a.ts"))).toBe(true);
    expect(existsSync(join(root, "out", "projects"))).toBe(false);
    expect(existsSync(join(root, "out", ".git"))).toBe(false);
  });

  it("fails on a planted identifier, giving file, line and pattern and not the text", async () => {
    await classifiable();
    await put("src/leak.ts", "// Jane Roe\n");
    const result = cli("export-product", { target: "out", dryRun: false });
    expect(result.status).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error.error).toMatch(/src\/leak\.ts/);
    expect(error.details.findings).toEqual([{ file: "src/leak.ts", line: 1, column: 4, pattern: "operator-name", kind: "deny-list" }]);
    expect(result.stderr).not.toContain("Jane Roe");
  });

  it("refuses a target inside the repository's own files", async () => {
    await classifiable();
    const result = cli("export-product", { target: "src", dryRun: false });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/inside the source tree/);
  });
});
