import { cp, lstat, mkdir, readFile, readdir, readlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

// apply -> install-init -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { applyMigration } from "../instance-migration/apply";
import { MigrationRefusal, planMigration, readReceipt } from "../instance-migration/plan";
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
