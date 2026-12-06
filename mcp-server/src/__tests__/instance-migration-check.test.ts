import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// check -> apply -> install-init -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { checkMigration, fingerprintRoot, runMigration, type MigrationRun } from "../instance-migration/check";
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
