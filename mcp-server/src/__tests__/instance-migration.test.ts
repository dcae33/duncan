import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The listings are read with the library of this checkout, which reaches the configuration through utils/files.
jest.mock("../config.js", () => ({ config: {} }));

import { listTree } from "../instance-migration/inventory";
import { parseLearnedConventions } from "../validation/stack-rules";
import { KINDS, readEntryFiles, readEntryLayers, resolveNamedItems, type LayerKind } from "../workspaces/layers";
import { loadInstance } from "../workspaces/instance";
import { listProjects } from "../workspaces/resolve";
import { makeArchiveInstall, type ArchiveInstall } from "./helpers/archive-fixture";
import { fingerprint } from "./helpers/install-fixture";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

/** Needs the checkout to be built (npm run build): the command runs from inside an unpacked archive of it. */
describe("migrating a whole instance from an archive", () => {
  let archive: ArchiveInstall;
  let fixture: OldInstanceFixture;
  let oldBefore: string[];
  const SAME_FOLDERS = { livedAt: "/the/place/the/instance/lived", keepName: false };
  const reportFile = (): string => join(archive.base, "reports", "plan.json");

  beforeAll(async () => {
    archive = await makeArchiveInstall("duncan-migration-");
    fixture = await makeOldInstance({ archive });
    oldBefore = fingerprint(fixture.oldRoot);
  }, 180_000);
  afterAll(() => archive.cleanup());

  /** What the layered kinds list in an instance: names per kind, and the learned convention lines. */
  const listings = (root: string, engineDir: string): Record<string, unknown> => {
    const instance = loadInstance(root, "it");
    const names = (kind: LayerKind): string[] => resolveNamedItems(instance, engineDir, kind).items.map((item) => item.name);
    const rows = readEntryFiles(instance, engineDir, "eval-rows").flatMap((layer) => layer.files.map((file) => file.slice(file.lastIndexOf("/") + 1)));
    const learned = readEntryLayers(instance, engineDir, "conventions").flatMap((layer) => parseLearnedConventions(layer.text).map((entry) => JSON.stringify(entry)));
    return {
      projects: listProjects(instance).map((ref) => `${ref.workspace}/${ref.project}`).sort(),
      skills: names("skills"),
      personas: names("personas"),
      designSystems: names("design-systems"),
      evalRows: rows.sort(),
      learned: learned.sort(),
    };
  };

  it("runs the dry run from inside the unpacked archive, writes nothing and accounts for every file", async () => {
    const newBefore = fingerprint(fixture.newRoot);
    const answer = archive.run("migrate-instance", { from: fixture.oldRoot, report: reportFile() });
    expect(answer).toMatchObject({ dryRun: true, conflicts: [] });
    expect(fingerprint(fixture.oldRoot)).toEqual(oldBefore);
    expect(fingerprint(fixture.newRoot)).toEqual(newBefore);

    const full = JSON.parse(await readFile(reportFile(), "utf-8")) as { files: { path: string }[]; trees: { fileCount: number }[]; changedEngine: { files: string[] } };
    const onDisk = (await listTree(fixture.oldRoot)).length;
    expect(full.files.length + full.trees.reduce((sum, tree) => sum + tree.fileCount, 0)).toBe(onDisk);
    expect(full.changedEngine.files).toEqual([".claude/hooks/turn-marker.sh"]);
  });

  it("adds the note only when the report lies inside the new folder and outside its scratch folder, in the dry run", () => {
    const note = (report: string) => archive.run("migrate-instance", { from: fixture.oldRoot, report }).reportNote;
    expect(note(join(fixture.newRoot, "reports", "plan.json"))).toContain("first commit of the new folder would take it");
    expect(note(join(fixture.newRoot, "reports", "plan.json"))).toContain(".ai/scratch");
    expect(note(join(fixture.newRoot, ".ai", "scratch", "plan.json"))).toBeUndefined();
    expect(note(join(archive.base, "reports", "plan.json"))).toBeUndefined();
    expect(archive.run("migrate-instance", { from: fixture.oldRoot }).reportNote).toBeUndefined();
  });

  it("names livedAt and keepName in the short answer and the report", async () => {
    const livedAt = join(archive.base, "lived-here");
    const answer = archive.run("migrate-instance", { from: fixture.oldRoot, livedAt, keepName: true, report: reportFile() });
    expect(answer).toMatchObject({ dryRun: true, from: fixture.oldRoot, livedAt, into: fixture.newRoot, keepName: true });
    expect(JSON.parse(await readFile(reportFile(), "utf-8"))).toMatchObject({ livedAt, keepName: true });
    expect(archive.run("migrate-instance", { from: fixture.oldRoot })).toMatchObject({ livedAt: fixture.oldRoot, keepName: false });
  });

  it("refuses a livedAt that is not absolute or that nests with the new folder, and a keepName that is not a boolean, with nothing written", () => {
    const newBefore = fingerprint(fixture.newRoot);
    const refused = (input: Record<string, unknown>): string => {
      const result = archive.runRaw("migrate-instance", { from: fixture.oldRoot, dryRun: false, ...input });
      expect(result.status).toBe(1);
      return result.stderr;
    };
    expect(refused({ livedAt: "relative/folder" })).toContain("livedAt must be an absolute path");
    expect(refused({ livedAt: 3 })).toContain("livedAt must be an absolute path");
    expect(refused({ livedAt: fixture.newRoot })).toContain("lies inside the folder the instance lived at");
    expect(refused({ livedAt: join(fixture.newRoot, "inner") })).toContain("lies inside the new folder");
    expect(refused({ keepName: "yes" })).toContain("keepName must be true or false");
    expect(fingerprint(fixture.newRoot)).toEqual(newBefore);
    expect(fingerprint(fixture.oldRoot)).toEqual(oldBefore);
  });

  it("applies, leaves the old root's fingerprint unchanged and ends with a check that finds no loss", () => {
    const result = archive.runRaw("migrate-instance", { from: fixture.oldRoot, dryRun: false, report: join(fixture.newRoot, "reports", "apply.json"), ...SAME_FOLDERS });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("codebases: 5 files");
    const answer = JSON.parse(result.stdout);
    expect(answer).toMatchObject({ livedAt: SAME_FOLDERS.livedAt, keepName: false, reportNote: expect.stringContaining("inside the new folder") });
    expect(answer.fingerprint.equal).toBe(true);
    expect(answer.fingerprint.before.digest).toBe(answer.fingerprint.after.digest);
    expect(answer.check).toMatchObject({ ok: true, losses: 0 });
    expect(answer.switch.steps.length).toBeGreaterThan(4);
    expect(fingerprint(fixture.oldRoot)).toEqual(oldBefore);
  });

  it("passes the check run again from the new folder", () => {
    expect(archive.run("migrate-instance", { from: fixture.oldRoot, check: true, ...SAME_FOLDERS })).toMatchObject({ check: true, ok: true, losses: 0 });
  });

  it("leaves nothing waiting in the layers listing and the engine folder equal to its record", () => {
    const layers = archive.run("layers", {}) as { layered: { kind: string; waiting: { items: string[] } }[]; data: { kind: string; waiting: { items: string[] } }[] };
    const waiting = [...layers.layered, ...layers.data].filter((entry) => entry.waiting.items.length > 0);
    expect(waiting).toEqual([]);
    expect(archive.run("engine-verify", {})).toMatchObject({ equal: true });
  });

  it("lists projects, skills, conventions, personas, eval rows and design systems the same in both", () => {
    const old = listings(fixture.oldRoot, fixture.oldRoot);
    expect(old.skills).toContain("stage-test-guide");
    expect(old.learned).toHaveLength(2);
    expect(listings(fixture.newRoot, fixture.engineDir)).toEqual(old);
  });

  it("keeps the conventions base shipped, copies records unchanged and keeps the never-leaves workspace out of the may-sync one", async () => {
    const base = await readFile(join(fixture.engineDir, KINDS.conventions.base), "utf-8");
    expect(base).not.toContain("Learned Conventions");
    expect(await readFile(join(fixture.newRoot, "workspaces/work/memory/note.md"), "utf-8")).toBe(await readFile(join(fixture.oldRoot, "workspaces/work/memory/note.md"), "utf-8"));

    const hashes = async (root: string): Promise<Set<string>> => new Set(await Promise.all((await listTree(root)).map(async (file) => createHash("sha256").update(await readFile(join(root, file.path))).digest("hex"))));
    const never = await hashes(join(fixture.newRoot, "workspaces/work"));
    const mayLeave = await hashes(join(fixture.newRoot, "workspaces/pub"));
    expect([...never].filter((hash) => mayLeave.has(hash))).toEqual([]);
  });

  it("refuses to run again into a finished install and names a file added to the old root after the run", async () => {
    const again = archive.runRaw("migrate-instance", { from: fixture.oldRoot, dryRun: false });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("already holds an instance.yaml");
    await writeFile(join(fixture.oldRoot, "added-later.txt"), "late\n");
    const failed = archive.runRaw("migrate-instance", { from: fixture.oldRoot, check: true });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("added-later.txt");
  });
});
