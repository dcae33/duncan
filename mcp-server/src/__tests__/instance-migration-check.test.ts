import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// check -> apply -> install-init -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { checkMigration, fingerprintRoot, runMigration, summarizeCheck, type MigrationRun } from "../instance-migration/check";
import { planMigration } from "../instance-migration/plan";
import { makeArchiveInstall, type ArchiveInstall } from "./helpers/archive-fixture";
import { OWN_ENTRIES, makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

/** Needs the checkout to be built (npm run build), as the other archive tests do. */
describe("the check that nothing was lost", () => {
  let archive: ArchiveInstall;
  let fixture: OldInstanceFixture;
  let run: MigrationRun;
  const input = () => ({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });

  beforeAll(async () => {
    archive = await makeArchiveInstall("duncan-check-");
    fixture = await makeOldInstance({ archive });
    run = await runMigration(await planMigration(input()));
  }, 120_000);
  afterAll(() => archive.cleanup());

  it("has the two fingerprints of the old root equal after a run", () => {
    expect(run.fingerprint.equal).toBe(true);
    expect(run.fingerprint.before.files).toBeGreaterThan(30);
    expect(run.fingerprint.before.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("passes after a migration and shows what was carried piece by piece", async () => {
    expect(run.check).toMatchObject({ ok: true, losses: [] });
    const report = await checkMigration(input());
    expect(report.ok).toBe(true);
    const carried = Object.fromEntries(report.carried.map((item) => [item.path, item]));
    expect(carried["domains/it/conventions.md"].pieces).toEqual(['section "Learned Conventions"', 'section "Floating panels vs stacking contexts (fixture)"']);
    expect(carried["mcp-server/config.json"]).toMatchObject({ into: "config.json", pieces: ["key contextSoftCap"] });
    expect(carried[".claude/settings.json"].pieces).toHaveLength(16);
    expect(carried[".claude/settings.local.json"].pieces).toHaveLength(2);
    expect(carried["assistant/night-shift/standing.yaml"].pieces).toEqual(["job tests", "job validate"]);
    expect(report.left.find((item) => item.path === ".git")?.reason).toContain("git folder");
    expect(report.left.find((item) => item.path === "README.md")).toBeDefined();
  });

  it("names a changed copy, a removed learned section and a removed settings entry, and a file added to the old root", async () => {
    await writeFile(join(fixture.newRoot, "workspaces/work/projects/shop/project.md"), "changed\n");
    const conventions = join(fixture.newRoot, "workspaces/work/conventions.md");
    await writeFile(conventions, (await readFile(conventions, "utf-8")).replace(/## Floating panels[\s\S]*$/, ""));
    const settings = join(fixture.newRoot, ".claude/settings.local.json");
    await writeFile(settings, (await readFile(settings, "utf-8")).replace(`"${OWN_ENTRIES[5]}",`, ""));
    await fixture.put("domains/it/templates/added-later.md", "late\n");

    const report = await checkMigration(input());
    expect(report.ok).toBe(false);
    expect(report.losses).toEqual(
      expect.arrayContaining([
        { path: "workspaces/work/projects/shop/project.md", missing: "its copy workspaces/work/projects/shop/project.md differs in the new install" },
        { path: "domains/it/conventions.md", missing: 'section "Floating panels vs stacking contexts (fixture)" is not in workspaces/work/conventions.md' },
        { path: ".claude/settings.json", missing: `permissions.allow: "${OWN_ENTRIES[5]}" is not in .claude/settings.local.json` },
        { path: "domains/it/templates/added-later.md", missing: "its copy workspaces/work/templates/added-later.md is missing from the new install" },
      ]),
    );
    expect(report.losses).toHaveLength(4);
  });

  describe("with a worktree under codebases", () => {
    const pointerFiles = ["codebases/orders-api-fix/.git", "codebases/orders-api/.git/worktrees/fix/gitdir"];
    let keepEngineDir: string;
    let keepRoot: string;
    let keptRun: MigrationRun;
    const keepInput = () => ({ oldRoot: fixture.oldRoot, engineDir: keepEngineDir, keepName: true });

    beforeAll(async () => {
      await fixture.put("codebases/orders-api-fix/.git", `gitdir: ${fixture.oldRoot}/codebases/orders-api/.git/worktrees/fix\n`);
      await fixture.put("codebases/orders-api/.git/worktrees/fix/gitdir", `${fixture.oldRoot}/codebases/orders-api-fix/.git\n`);
      keepRoot = join(fixture.base, "keeps-its-name");
      keepEngineDir = join(keepRoot, "engine", archive.version);
      await mkdir(join(keepRoot, "engine"), { recursive: true });
      await cp(fixture.engineDir, keepEngineDir, { recursive: true });
      keptRun = await runMigration(await planMigration(keepInput()));
    });

    it("accounts for each rewritten pointer by rule, with what was replaced, and finds no loss", async () => {
      expect(keptRun.fingerprint.equal).toBe(true);
      expect(keptRun.check).toMatchObject({ ok: true, losses: [] });
      expect([...keptRun.check.rewritten].sort((left, right) => (left.path < right.path ? -1 : 1))).toEqual([...pointerFiles].sort().map((path) => ({ path, replaced: `${fixture.oldRoot} became ${keepRoot}` })));
      expect(summarizeCheck(keptRun.check)).toMatchObject({ ok: true, rewrittenByRule: 2, losses: 0 });
      const again = await checkMigration(keepInput());
      expect(again.ok).toBe(true);
      expect(again.rewritten).toHaveLength(2);
    });

    it("names a pointer that was changed to something else, and accepts one that still equals the source's", async () => {
      const pointer = join(keepRoot, pointerFiles[0]);
      const rewrittenText = await readFile(pointer, "utf-8");
      await writeFile(pointer, "gitdir: /somewhere/else/.git/worktrees/fix\n");
      const changed = await checkMigration(keepInput());
      expect(changed.losses).toEqual([{ path: pointerFiles[0], missing: `its copy ${pointerFiles[0]} differs in the new install` }]);
      await writeFile(pointer, await readFile(join(fixture.oldRoot, pointerFiles[0]), "utf-8"));
      expect((await checkMigration(keepInput())).losses).toEqual([]);
      await writeFile(pointer, rewrittenText);
    });

    it("finds no rewritten pointer without keepName, where the new folder holds the source's files", async () => {
      const plain = join(fixture.base, "takes-the-name");
      const engineDir = join(plain, "engine", archive.version);
      await mkdir(join(plain, "engine"), { recursive: true });
      await cp(fixture.engineDir, engineDir, { recursive: true });
      const run = await runMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir }));
      expect(run.check).toMatchObject({ ok: true, rewritten: [] });
      expect(await readFile(join(plain, pointerFiles[0]), "utf-8")).toBe(await readFile(join(fixture.oldRoot, pointerFiles[0]), "utf-8"));
    });
  });

  it("counts none of Python's compiled cache as a loss and names it as left", async () => {
    await fixture.put("domains/it/templates/__pycache__/render.cpython-311.pyc", "binary");
    await fixture.put("workspaces/work/projects/shop/tools/__pycache__/build.cpython-311.pyc", "binary");
    await fixture.put("codebases/shop/__pycache__/app.cpython-311.pyc", "binary");
    const root = join(fixture.base, "caches");
    const engineDir = join(root, "engine", archive.version);
    await mkdir(join(root, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    const cached = await runMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir }));
    expect(cached.check).toMatchObject({ ok: true, losses: [] });
    expect(cached.check.left).toEqual(
      expect.arrayContaining([
        { path: "domains/it/templates/__pycache__/render.cpython-311.pyc", reason: "a compiled cache the interpreter writes again" },
        { path: "workspaces/work/projects/shop/tools/__pycache__", reason: "a compiled cache the interpreter writes again" },
      ]),
    );
    expect(cached.check.left.some((item) => item.path.startsWith("codebases/"))).toBe(false);
    expect((await checkMigration({ oldRoot: fixture.oldRoot, engineDir })).ok).toBe(true);
  });

  it("has the fingerprints differ when a step writes into the old root", async () => {
    const second = join(fixture.base, "second");
    const engineDir = join(second, "engine", archive.version);
    await mkdir(join(second, "engine"), { recursive: true });
    await cp(fixture.engineDir, engineDir, { recursive: true });
    const before = await fingerprintRoot(fixture.oldRoot);
    const stopped = await runMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir }), { beforeStep: async (step) => { if (step === "install") await writeFile(join(fixture.oldRoot, "stray.txt"), "written by a stand-in\n"); } });
    expect(stopped.fingerprint.equal).toBe(false);
    expect(stopped.fingerprint.after.digest).not.toBe(before.digest);
  });
});
