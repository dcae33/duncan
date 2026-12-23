import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";

// plan -> host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { listTree } from "../instance-migration/inventory";
import { MigrationRefusal, assertReportOutside, fullReport, planMigration, reportNote, summarizePlan } from "../instance-migration/plan";
import { RECEIPT_FILE } from "../workspaces/instance";
import { fingerprint } from "./helpers/install-fixture";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("the plan of a migration", () => {
  let fixture: OldInstanceFixture;
  beforeEach(async () => {
    fixture = await makeOldInstance();
  });
  afterEach(() => fixture.cleanup());

  const plan = () => planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
  const refusal = async (promise: Promise<unknown>): Promise<string> => {
    const error = await promise.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MigrationRefusal);
    return (error as Error).message;
  };

  it("accounts for every file of the old root and writes nothing in either folder", async () => {
    const before = [...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)];
    const result = await plan();
    expect([...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)]).toEqual(before);
    const onDisk = (await listTree(fixture.oldRoot)).length;
    const accounted = result.files.length + result.trees.reduce((sum, tree) => sum + tree.fileCount, 0);
    expect(accounted).toBe(onDisk);
    expect(result.conflicts).toEqual([]);
  });

  it("gives each file its answer and each carried file its target", async () => {
    const answers = Object.fromEntries((await plan()).files.map((file) => [file.path, file.answer]));
    expect(answers).toMatchObject({
      "README.md": "engine",
      ".claude/hooks/turn-marker.sh": "changed-engine",
      "mcp-server/src/index.ts": "left-by-release-rule",
      "CLAUDE.md": "generated",
      "domains/it/templates/deck.md": "copy",
      "domains/it/conventions.md": "carried",
      "assistant/night-shift/standing.yaml": "carried",
    });
    const writes = (await plan()).writes.map((write) => write.to);
    expect(writes).toEqual(["workspaces/work/conventions.md", "config.json", ".claude/settings.local.json", "assistant/night-shift/standing.yaml"]);
  });

  it("refuses a new folder that already holds an instance.yaml, unless the receipt of its own unfinished run lies there", async () => {
    await writeFile(join(fixture.newRoot, "instance.yaml"), "x");
    expect(await refusal(plan())).toContain("already holds an instance.yaml");
    await writeFile(join(fixture.newRoot, RECEIPT_FILE), stringify({ status: "finished", from: fixture.oldRoot }));
    expect(await refusal(plan())).toContain("finished");
    await writeFile(join(fixture.newRoot, RECEIPT_FILE), stringify({ status: "unfinished", from: "/another/old/root" }));
    expect(await refusal(plan())).toContain("was taken from /another/old/root");
    await writeFile(join(fixture.newRoot, RECEIPT_FILE), stringify({ status: "unfinished", from: fixture.oldRoot }));
    expect((await plan()).resumes).toBe(true);
  });

  it("refuses an old root that is not an instance with the engine at its root", async () => {
    await mkdir(join(fixture.base, "plain"));
    await expect(planMigration({ oldRoot: join(fixture.base, "plain"), engineDir: fixture.engineDir })).rejects.toThrow(/not an instance with the engine at its root/);
  });

  it("refuses a new folder inside the old root and the old root inside the new folder", async () => {
    const inner = join(fixture.oldRoot, "inner", "engine", "1.0.0");
    await mkdir(join(fixture.oldRoot, "inner", "engine"), { recursive: true });
    await cp(fixture.engineDir, inner, { recursive: true });
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: inner }))).toContain("lies inside the old root");

    const outer = join(fixture.base, "engine", "1.0.0");
    await mkdir(join(fixture.base, "engine"), { recursive: true });
    await cp(fixture.engineDir, outer, { recursive: true });
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: outer }))).toContain("lies inside the new folder");
  });

  it("takes the lived-at folder from the source and keeps the name unless told otherwise", async () => {
    const result = await plan();
    expect(result).toMatchObject({ oldRoot: fixture.oldRoot, livedAt: fixture.oldRoot, keepName: false });
    const given = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: join(fixture.base, "lived-here"), keepName: true });
    expect(given).toMatchObject({ oldRoot: fixture.oldRoot, livedAt: join(fixture.base, "lived-here"), keepName: true });
  });

  it("names the lived-at folder and keepName beside the source and the new folder, and keeps the fields of 1.0.5", async () => {
    const livedAt = join(fixture.base, "lived-here");
    const short = summarizePlan(await plan());
    expect(Object.keys(short)).toEqual(
      expect.arrayContaining(["from", "into", "engine", "resumes", "files", "trees", "written", "changedEngineFolders", "placements", "left", "stale", "standingJobsLeftOut", "settingsEntriesLeft", "conflicts"]),
    );
    expect(short).toMatchObject({ from: fixture.oldRoot, livedAt: fixture.oldRoot, into: fixture.newRoot, keepName: false });
    const given = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt, keepName: true });
    expect(summarizePlan(given)).toMatchObject({ from: fixture.oldRoot, livedAt, into: fixture.newRoot, keepName: true });
    expect(fullReport(given)).toMatchObject({ livedAt, keepName: true, summary: { livedAt, keepName: true } });
  });

  it("refuses a lived-at folder that holds the new folder or lies inside it, with nothing written", async () => {
    const before = [...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)];
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: fixture.base }))).toContain("lies inside the folder the instance lived at");
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: fixture.newRoot }))).toContain("lies inside the folder the instance lived at");
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, livedAt: join(fixture.engineDir, "inner") }))).toContain("lies inside the new folder");
    expect([...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)]).toEqual(before);
  });

  it("counts the worktrees of the source in the short answer, none when there is no worktree", async () => {
    expect(summarizePlan(await plan())).toMatchObject({ worktrees: { count: 0, pointerFiles: 0, namedRoots: {}, namingNeither: [], rewritten: false } });
    await fixture.put("codebases/orders-api-fix/.git", `gitdir: ${fixture.oldRoot}/codebases/orders-api/.git/worktrees/fix\n`);
    await fixture.put("codebases/orders-api/.git/worktrees/fix/gitdir", `${fixture.oldRoot}/codebases/orders-api-fix/.git\n`);
    const withKeepName = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, keepName: true });
    expect(summarizePlan(withKeepName)).toMatchObject({ worktrees: { count: 1, pointerFiles: 2, namedRoots: { [fixture.oldRoot]: 2 }, rewritten: true } });
  });

  it("puts the ignore lines and the flagged settings entries, empty when there are none, in the short answer", async () => {
    expect(summarizePlan(await plan())).toMatchObject({ ignoreLines: ["old ignore list"], settingsEntriesFlagged: [] });
  });

  it("refuses an engine folder with no release record", async () => {
    const bare = join(fixture.base, "bare", "engine", "1.0.0");
    await mkdir(bare, { recursive: true });
    expect(await refusal(planMigration({ oldRoot: fixture.oldRoot, engineDir: bare }))).toContain("no release record");
  });

  it("lists a file of the new folder that differs from what it would write as a conflict, and a same one as none", async () => {
    await mkdir(join(fixture.newRoot, "workspaces", "work"), { recursive: true });
    await writeFile(join(fixture.newRoot, "workspaces", "work", "secret.md"), "Only for the never-leaves workspace.\n");
    expect((await plan()).conflicts).toEqual([]);
    await writeFile(join(fixture.newRoot, "workspaces", "work", "secret.md"), "planted\n");
    await writeFile(join(fixture.newRoot, "config.json"), "{}\n");
    expect((await plan()).conflicts.map((conflict) => conflict.path).sort()).toEqual(["config.json", "workspaces/work/secret.md"]);
  });

  it("keeps the changed engine files in the full report and only their folders in the short form", async () => {
    const result = await plan();
    expect(fullReport(result)).toMatchObject({ changedEngine: { files: [".claude/hooks/turn-marker.sh"] } });
    expect(summarizePlan(result)).toMatchObject({ changedEngineFolders: [{ folder: ".claude/hooks", count: 1 }] });
    expect(summarizePlan(result)).not.toHaveProperty("changedEngine");
    expect(fullReport(result)).not.toHaveProperty("inventory");
  });

  it("has a note for a report inside the new folder and outside its scratch folder, and none for the other places", () => {
    const { newRoot, base } = fixture;
    expect(reportNote(newRoot, join(newRoot, "reports", "plan.json"))).toContain("first commit of the new folder would take it");
    expect(reportNote(newRoot, join(newRoot, "plan.json"))).toBeDefined();
    expect(reportNote(newRoot, join(newRoot, ".ai", "scratch", "plan.json"))).toBeUndefined();
    expect(reportNote(newRoot, join(newRoot, ".ai", "scratch", "deeper", "plan.json"))).toBeUndefined();
    expect(reportNote(newRoot, join(newRoot, ".ai", "other", "plan.json"))).toBeDefined();
    expect(reportNote(newRoot, join(base, "plan.json"))).toBeUndefined();
    expect(reportNote(newRoot, `${newRoot}-reports/plan.json`)).toBeUndefined();
  });

  it("refuses a report file inside the old root", () => {
    expect(() => assertReportOutside(fixture.oldRoot, join(fixture.oldRoot, "report.json"))).toThrow(/inside the old root/);
    expect(assertReportOutside(fixture.oldRoot, join(fixture.base, "report.json"))).toBe(join(fixture.base, "report.json"));
  });
});
