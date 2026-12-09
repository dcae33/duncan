import { cp, lstat, mkdir, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

// apply -> install-init -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { applyMigration } from "../instance-migration/apply";
import { MigrationRefusal, planMigration, readReceipt, summarizePlan } from "../instance-migration/plan";
import { compareFolder, readRecord } from "../release/record";
import { makeArchiveInstall, type ArchiveInstall } from "./helpers/archive-fixture";
import { fingerprint } from "./helpers/install-fixture";
import { OWN_ENTRIES, makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

/** Needs the checkout to be built (npm run build), as the other archive tests do. */
describe("applying a migration", () => {
  let archive: ArchiveInstall;
  let fixture: OldInstanceFixture;

  beforeAll(async () => {
    archive = await makeArchiveInstall("duncan-apply-");
    fixture = await makeOldInstance({ archive });
  }, 120_000);
  afterAll(() => archive.cleanup());

  const newInstall = (root: string) => fingerprint(root).filter((line) => !line.startsWith("engine") && !line.startsWith("migration-receipt.yaml"));
  const plan = (engineDir = fixture.engineDir) => planMigration({ oldRoot: fixture.oldRoot, engineDir });
  let uninterrupted: string[];

  it("writes the install beside an old root that stays as it was, and never writes the engine folder", async () => {
    const oldBefore = fingerprint(fixture.oldRoot);
    const result = await applyMigration(await plan());
    expect(fingerprint(fixture.oldRoot)).toEqual(oldBefore);
    expect(compareFolder(fixture.engineDir, readRecord(fixture.engineDir)!)).toEqual({ missing: [], changed: [], added: [] });
    expect(result.copied).toBeGreaterThan(20);
    expect(readReceipt(fixture.newRoot)).toMatchObject({ status: "finished", from: fixture.oldRoot });
    uninterrupted = newInstall(fixture.newRoot);
  });

  it("holds each item at its destination with the same content, modes and links, ignored files and git folders included", async () => {
    const same = async (from: string, to = from): Promise<void> => {
      expect(await readFile(join(fixture.newRoot, to), "utf-8")).toBe(await readFile(join(fixture.oldRoot, from), "utf-8"));
    };
    for (const path of ["workspaces/work/projects/shop/project.md", "workspaces/work/ignored.txt", "workspaces/work/.git/HEAD", "workspaces/pub/.git/HEAD", "codebases/shop/dist/out.js", "assistant/activity/events.jsonl", ".ai/scratch/note.txt", ".claude/projects/-fixture/memory.md", ".ai/deny-list.yaml", "CLAUDE.local.md", ".claude/agents/mine.md", "memory.tmp"]) await same(path);
    await same("domains/it/design-systems/acme/tokens.json", "workspaces/work/design-systems/acme/tokens.json");
    await same("domains/it/benchmarks/runs/round-1/run.json", "assistant/benchmarks/runs/round-1/run.json");
    await same("domains/it/.personal/launch-registry.yaml", "assistant/launch-registry.yaml");
    await same("docs/guides/creating-a-feature-map.md", "workspaces/work/guides/creating-a-feature-map.md");
    expect((await lstat(join(fixture.newRoot, "codebases/shop/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readlink(join(fixture.newRoot, "codebases/shop/main.js"))).toBe("index.js");
  });

  it("carries the learned sections, the own settings and the standing jobs, and lays the install down last", async () => {
    expect(await readFile(join(fixture.newRoot, "workspaces/work/conventions.md"), "utf-8")).toContain("## Learned Conventions");
    const local = JSON.parse(await readFile(join(fixture.newRoot, ".claude/settings.local.json"), "utf-8")) as { permissions: { allow: string[] } };
    expect(local.permissions.allow).toEqual(["Bash(already:*)", "Bash(another:*)", ...OWN_ENTRIES]);
    expect(await readFile(join(fixture.newRoot, "assistant/night-shift/standing.yaml"), "utf-8")).toContain("./duncan");
    expect(JSON.parse(await readFile(join(fixture.newRoot, "config.json"), "utf-8"))).toMatchObject({ contextSoftCap: 500000 });
    for (const path of ["instance.yaml", "duncan", ".gitignore", "CLAUDE.md", ".claude/settings.json"]) expect(existsSync(join(fixture.newRoot, path))).toBe(true);
    expect(existsSync(join(fixture.newRoot, ".ai/setup-state.yaml"))).toBe(false);
  });

  it("lays down an ignore file that leaves out the dated night records and keeps the standing jobs file tracked", async () => {
    const rules = (await readFile(join(fixture.newRoot, ".gitignore"), "utf-8")).split("\n").filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toContain("/assistant/night-shift/nights/");
    expect(rules.filter((rule) => /^\/?assistant\/night-shift\/(\*|[^/]*(standing|README|example|\*)[^/]*)?$/.test(rule))).toEqual([]);
  });

  it("does not copy the engine's files, the source or the old root's own git folder", async () => {
    for (const path of ["mcp-server/src", "mcp-server/node_modules", ".git", "README.md", "engine-manifest.yaml"]) expect(existsSync(join(fixture.newRoot, path))).toBe(false);
  });

  it("ends in the same tree when a run is stopped halfway and started again", async () => {
    const second = join(fixture.base, "second");
    const engineDir = join(second, "engine", archive.version);
    await mkdir(join(second, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    await expect(applyMigration(await plan(engineDir), { beforeStep: (name) => { if (name === "write:config.json") throw new Error("stand-in failure"); } })).rejects.toThrow("stand-in failure");
    expect(readReceipt(second)).toMatchObject({ status: "unfinished" });
    expect(existsSync(join(second, "instance.yaml"))).toBe(false);

    const again = await plan(engineDir);
    expect(again.resumes).toBe(true);
    const result = await applyMigration(again);
    expect(result.skipped).toBeGreaterThan(0);
    expect(newInstall(second)).toEqual(uninterrupted);
  });

  it("may start again after a stop that came after the instance file was written", async () => {
    const third = join(fixture.base, "third");
    const engineDir = join(third, "engine", archive.version);
    await mkdir(join(third, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    await expect(applyMigration(await plan(engineDir), { beforeStep: (name) => { if (name === "install") throw new Error("stand-in failure"); } })).rejects.toThrow("stand-in failure");
    await writeFile(join(third, "instance.yaml"), "partial");
    const resumed = await plan(engineDir);
    expect(resumed.resumes).toBe(true);
    await applyMigration(resumed);
    expect(newInstall(third)).toEqual(uninterrupted);
  });

  it("stops before the first write when a file of the new folder conflicts", async () => {
    const fourth = join(fixture.base, "fourth");
    const engineDir = join(fourth, "engine", archive.version);
    await mkdir(join(fourth, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    await mkdir(join(fourth, "codebases", "shop"), { recursive: true });
    await writeFile(join(fourth, "codebases", "shop", "index.js"), "planted\n");
    await expect(applyMigration(await plan(engineDir))).rejects.toBeInstanceOf(MigrationRefusal);
    expect((await readdir(fourth)).sort()).toEqual(["codebases", "engine"]);
  });

  describe("with a worktree under codebases", () => {
    const pointerFiles = ["codebases/orders-api-fix/.git", "codebases/orders-api/.git/worktrees/fix/gitdir"];
    const folderFor = async (name: string): Promise<{ root: string; engineDir: string }> => {
      const root = join(fixture.base, name);
      const engineDir = join(root, "engine", archive.version);
      await mkdir(join(root, "engine"), { recursive: true });
      await cp(fixture.engineDir, engineDir, { recursive: true });
      return { root, engineDir };
    };
    const texts = (root: string): Promise<string[]> => Promise.all(pointerFiles.map((path) => readFile(join(root, path), "utf-8")));

    beforeAll(async () => {
      await fixture.put("codebases/orders-api-fix/.git", `gitdir: ${fixture.oldRoot}/codebases/orders-api/.git/worktrees/fix\n`);
      await fixture.put("codebases/orders-api/.git/worktrees/fix/gitdir", `${fixture.oldRoot}/codebases/orders-api-fix/.git\n`);
    });

    it("rewrites both pointer files inside the new folder with keepName, leaves the source's byte for byte and its fingerprint equal", async () => {
      const { root, engineDir } = await folderFor("keeps-its-name");
      const sourceTexts = await texts(fixture.oldRoot);
      const oldBefore = fingerprint(fixture.oldRoot);
      await applyMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir, keepName: true }));
      expect(await texts(root)).toEqual([`gitdir: ${root}/codebases/orders-api/.git/worktrees/fix\n`, `${root}/codebases/orders-api-fix/.git\n`]);
      expect(await texts(fixture.oldRoot)).toEqual(sourceTexts);
      expect(fingerprint(fixture.oldRoot)).toEqual(oldBefore);
    });

    it("rewrites also the pointers that name a copy used as the source, and leaves one that names neither", async () => {
      const { root, engineDir } = await folderFor("from-a-copy");
      const livedAt = "/home/jane/instances/billing-home";
      await fixture.put("codebases/crm/.git", "gitdir: /elsewhere/crm/.git/worktrees/other\n");
      try {
        await applyMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir, livedAt, keepName: true }));
        expect(await texts(root)).toEqual([`gitdir: ${root}/codebases/orders-api/.git/worktrees/fix\n`, `${root}/codebases/orders-api-fix/.git\n`]);
        expect(await readFile(join(root, "codebases/crm/.git"), "utf-8")).toBe("gitdir: /elsewhere/crm/.git/worktrees/other\n");
      } finally {
        await rm(join(fixture.oldRoot, "codebases/crm"), { recursive: true });
      }
    });

    it("rewrites nothing without keepName", async () => {
      const { root, engineDir } = await folderFor("takes-the-name");
      await applyMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir }));
      expect(await texts(root)).toEqual(await texts(fixture.oldRoot));
    });

    it("leaves the pointers alone when the same plan is applied again over a finished run", async () => {
      const { root, engineDir } = await folderFor("applied-twice");
      const plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir, keepName: true });
      await applyMigration(plan);
      const before = await Promise.all(pointerFiles.map(async (path) => (await lstat(join(root, path))).mtimeMs));
      await applyMigration(plan);
      expect(await Promise.all(pointerFiles.map(async (path) => (await lstat(join(root, path))).mtimeMs))).toEqual(before);
      expect(await texts(root)).toEqual([`gitdir: ${root}/codebases/orders-api/.git/worktrees/fix\n`, `${root}/codebases/orders-api-fix/.git\n`]);
    });
  });

  it("leaves Python's compiled cache out of the new folder, in the engine tree and a workspace, and copies one under codebases", async () => {
    await fixture.put("domains/it/templates/__pycache__/render.cpython-311.pyc", "binary");
    await fixture.put("workspaces/work/projects/shop/tools/__pycache__/build.cpython-311.pyc", "binary");
    await fixture.put("workspaces/work/projects/shop/tools/build.py", "print('built')\n");
    await fixture.put("codebases/shop/__pycache__/app.cpython-311.pyc", "binary");
    const root = join(fixture.base, "caches");
    const engineDir = join(root, "engine", archive.version);
    await mkdir(join(root, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    const made = await planMigration({ oldRoot: fixture.oldRoot, engineDir });
    expect(summarizePlan(made).trees).toEqual(expect.arrayContaining([expect.objectContaining({ path: "workspaces/work", compiledCacheLeftOut: 1 })]));
    await applyMigration(made);
    expect(existsSync(join(root, "workspaces/work/projects/shop/tools/__pycache__"))).toBe(false);
    expect(existsSync(join(root, "workspaces/work/projects/shop/tools/build.py"))).toBe(true);
    expect(existsSync(join(root, "workspaces/work/templates/__pycache__"))).toBe(false);
    expect(existsSync(join(root, "codebases/shop/__pycache__/app.cpython-311.pyc"))).toBe(true);
  });

  it("refuses a destination inside the engine folder", async () => {
    const fifth = join(fixture.base, "fifth");
    const engineDir = join(fifth, "engine", archive.version);
    await mkdir(join(fifth, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    const aimed = await plan(engineDir);
    aimed.table.find((item) => item.from === "CLAUDE.local.md")!.to = `engine/${archive.version}/CLAUDE.local.md`;
    await expect(applyMigration(aimed)).rejects.toThrow(/inside the engine folder/);
    expect(existsSync(join(engineDir, "CLAUDE.local.md"))).toBe(false);
  });
});
