import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { archiveName, packArchive, runProgram, sha256OfFile, unpackArchive } from "../release/archive";
import { RELEASE_FILE, compareFolder, readRecord, type ReleaseDetails } from "../release/record";
import { isLeftOut, productionPackages, stageTree } from "../release/stage";

const details: ReleaseDetails = {
  version: "1.0.0",
  commit: "0123456789abcdef0123456789abcdef01234567",
  node: "20.0.0",
  trial: false,
  suite: { tests: 5, passed: 5, skipped: 0 },
  scan: { findings: 0 },
};

const LOCK = {
  lockfileVersion: 3,
  packages: {
    "": { name: "fixture" },
    "node_modules/prod-package": { version: "1.0.0" },
    "node_modules/prod-package/node_modules/nested-package": { version: "2.0.0" },
    "node_modules/dev-package": { version: "1.0.0", dev: true },
    "node_modules/dev-package/node_modules/dev-nested": { version: "1.0.0", dev: true },
  },
};

function put(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text, "utf-8");
}

/** A small built tree: the product files, the built command, the source, two packages and one nested. */
function makeTree(root: string): void {
  put(root, "README.md", "readme");
  for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md", ".claude/skills/a/SKILL.md", ".cursor/commands/a.md", ".gemini/commands/a.toml"]) put(root, path, "generated");
  for (const path of [".claude/hooks/load-memory.sh", ".claude/settings.json", ".claude/agents/README.md", ".github/workflows/ci.yml", "domains/it/init-source.md", "domains/it/init-overrides/claude.md"]) put(root, path, "kept");
  put(root, "domains/it/playbooks/a/SKILL.md", "skill");
  put(root, "scripts/night-shift.sh", "#!/bin/sh\n");
  chmodSync(join(root, "scripts/night-shift.sh"), 0o755);
  put(root, "mcp-server/package.json", '{"name":"fixture","version":"1.0.0"}');
  put(root, "mcp-server/package-lock.json", JSON.stringify(LOCK));
  put(root, "mcp-server/tsconfig.json", "{}");
  put(root, "mcp-server/jest.config.cjs", "module.exports = {};");
  put(root, "mcp-server/src/cli.ts", "source");
  put(root, "mcp-server/src/__tests__/cli.test.ts", "test");
  put(root, "mcp-server/dist/cli.js", "built");
  put(root, "mcp-server/node_modules/prod-package/index.js", "prod");
  put(root, "mcp-server/node_modules/prod-package/node_modules/nested-package/index.js", "nested");
  put(root, "mcp-server/node_modules/dev-package/index.js", "dev");
  put(root, "mcp-server/node_modules/dev-package/node_modules/dev-nested/index.js", "dev nested");
  symlinkSync("README.md", join(root, "link-to-readme"));
}

const archiveEntries = (archivePath: string): string[] => runProgram("tar", ["--list", "--gzip", "--file", archivePath]).stdout.split("\n").filter((line) => line !== "");

describe("the archive's content", () => {
  let base: string;
  let tree: string;
  let counter = 0;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "release-archive-file-"));
    tree = join(base, "tree");
    makeTree(tree);
    counter = 0;
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const build = async (trial = false) => {
    counter += 1;
    const stage = join(base, `stage-${counter}`);
    await stageTree(tree, stage);
    return { stage, ...(await packArchive(stage, join(base, `target-${counter}`), { ...details, trial })) };
  };

  it("reads the production packages from the lock file alone", () => {
    expect(productionPackages(JSON.stringify(LOCK))).toEqual(["prod-package", "prod-package/node_modules/nested-package"]);
    expect(() => productionPackages('{"lockfileVersion":1}')).toThrow(/no packages list/);
  });

  it("names what is left out by one rule", () => {
    expect(isLeftOut("mcp-server/src/cli.ts")).toBe(true);
    expect(isLeftOut("mcp-server/node_modules/x/index.js")).toBe(true);
    expect(isLeftOut("mcp-server/tsconfig.json")).toBe(true);
    expect(isLeftOut("mcp-server/dist/cli.js")).toBe(false);
    expect(isLeftOut("mcp-server/srcs/a.js")).toBe(false);
    expect(isLeftOut(".git/config")).toBe(true);
    expect(isLeftOut(".gitignore")).toBe(false);
    for (const laid of ["CLAUDE.local.md", ".claude/settings.local.json"]) expect(isLeftOut(laid)).toBe(true);
    expect(isLeftOut(".claude/settings.json")).toBe(false);
  });

  it("names the init files and the command wrappers of the three hosts as left out, and nothing the generators read", () => {
    for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md", ".claude/skills/a/SKILL.md", ".cursor/commands/a.md", ".gemini/commands/a.toml"]) {
      expect(isLeftOut(path)).toBe(true);
    }
    for (const path of [".claude/hooks/load-memory.sh", ".claude/settings.json", ".claude/agents/README.md", ".github/workflows/ci.yml", "domains/it/init-source.md", "domains/it/init-overrides/claude.md", "domains/it/playbooks/a/SKILL.md", "mcp-server/templates/product/settings.json", "docs/CLAUDE.md"]) {
      expect(isLeftOut(path)).toBe(false);
    }
  });

  it("stages the built command and the production packages and leaves out the source, the settings and the development packages", async () => {
    const { stage } = await build();
    for (const path of ["mcp-server/dist/cli.js", "mcp-server/node_modules/prod-package/index.js", "mcp-server/node_modules/prod-package/node_modules/nested-package/index.js", "README.md", "domains/it/playbooks/a/SKILL.md", "mcp-server/package-lock.json"]) {
      expect(existsSync(join(stage, path))).toBe(true);
    }
    for (const path of ["mcp-server/src", "mcp-server/tsconfig.json", "mcp-server/jest.config.cjs", "mcp-server/node_modules/dev-package"]) {
      expect(existsSync(join(stage, path))).toBe(false);
    }
    for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md", ".claude/skills", ".cursor/commands", ".gemini/commands"]) {
      expect(existsSync(join(stage, path))).toBe(false);
      expect(existsSync(join(tree, path))).toBe(true);
    }
    for (const path of [".claude/hooks/load-memory.sh", ".claude/settings.json", ".claude/agents/README.md", ".github/workflows/ci.yml", "domains/it/init-source.md", "domains/it/init-overrides/claude.md"]) {
      expect(existsSync(join(stage, path))).toBe(true);
    }
    expect(statSync(join(stage, "scripts/night-shift.sh")).mode & 0o111).not.toBe(0);
    expect(existsSync(join(tree, "mcp-server", "src", "cli.ts"))).toBe(true);
  });

  it("refuses a tree that is not built and a staging folder that is not empty", async () => {
    rmSync(join(tree, "mcp-server", "dist"), { recursive: true });
    await expect(stageTree(tree, join(base, "stage"))).rejects.toThrow(/not built/);
    put(tree, "mcp-server/dist/cli.js", "built");
    put(base, "full/file.txt", "x");
    await expect(stageTree(tree, join(base, "full"))).rejects.toThrow(/not empty/);
  });

  it("packs every file into the archive at the top level, each one in the record with a matching checksum", async () => {
    const { archivePath, record } = await build();
    const entries = archiveEntries(archivePath);
    expect(entries).toEqual([...entries].sort());
    expect(entries.some((entry) => entry.startsWith("./") || entry.startsWith("stage"))).toBe(false);
    expect(entries).toContain(RELEASE_FILE);
    expect(entries.filter((entry) => entry !== RELEASE_FILE)).toEqual(record.files.map((entry) => entry.path));

    const unpacked = join(base, "unpacked");
    await unpackArchive(archivePath, unpacked);
    expect(compareFolder(unpacked, record)).toEqual({ missing: [], changed: [], added: [] });
    expect(readRecord(unpacked)).toEqual(record);
    expect(record.files).toContainEqual({ path: "link-to-readme", link: "README.md" });
    expect(entries.some((entry) => entry.includes("src/") || entry.includes("dev-package"))).toBe(false);
  });

  it("gives the same file list and checksums for two builds of one tree", async () => {
    const first = await build();
    const second = await build();
    expect(second.record).toEqual(first.record);
    expect(readFileSync(join(first.stage, RELEASE_FILE), "utf-8")).toBe(readFileSync(join(second.stage, RELEASE_FILE), "utf-8"));
  });

  it("writes a checksum file that matches the archive, and names a trial as one", async () => {
    const { archivePath, checksumPath } = await build();
    expect(archivePath.endsWith("duncan-1.0.0.tar.gz")).toBe(true);
    expect(readFileSync(checksumPath, "utf-8")).toBe(`${sha256OfFile(archivePath)}  duncan-1.0.0.tar.gz\n`);
    const check = runProgram("sha256sum", ["--check", checksumPath.slice(checksumPath.lastIndexOf("/") + 1)], { cwd: dirname(archivePath) });
    expect(check.status).toBe(0);

    const trial = await build(true);
    expect(trial.archivePath.endsWith(archiveName("1.0.0", true))).toBe(true);
    expect(archiveName("1.0.0", true)).toBe("duncan-1.0.0-trial.tar.gz");
    expect(readRecord(join(base, "stage-2"))?.trial).toBe(true);
  });

  it("refuses to unpack into a folder that is not empty", async () => {
    const { archivePath } = await build();
    put(base, "occupied/file.txt", "x");
    await expect(unpackArchive(archivePath, join(base, "occupied"))).rejects.toThrow(/not empty/);
    expect(existsSync(join(base, "occupied", RELEASE_FILE))).toBe(false);
  });
});
