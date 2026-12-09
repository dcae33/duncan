// placements -> inventory -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkMigration, runMigration } from "../instance-migration/check";
import { planMigration, summarizePlan } from "../instance-migration/plan";
import { destinationTable, type Destination } from "../instance-migration/destinations";
import { takeInventory, type Inventory } from "../instance-migration/inventory";
import { PlacementError, applyPlacements } from "../instance-migration/placements";
import { makeArchiveInstall, type ArchiveInstall } from "./helpers/archive-fixture";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("placements by hand", () => {
  let fixture: OldInstanceFixture;
  let inventory: Inventory;
  let table: Destination[];
  const place = (placements: unknown) => applyPlacements(inventory, table, placements, fixture.newRoot, fixture.engineDir);
  const refusal = async (placements: unknown): Promise<string> => {
    try {
      await place(placements);
    } catch (error) {
      expect(error).toBeInstanceOf(PlacementError);
      return (error as PlacementError).message;
    }
    throw new Error("the placement was accepted");
  };

  beforeAll(async () => {
    fixture = await makeOldInstance();
    inventory = await takeInventory(fixture.oldRoot, fixture.engineDir);
    table = destinationTable(inventory, fixture.newRoot, fixture.engineDir);
  });
  afterAll(() => fixture.cleanup());

  it("changes a file's destination and lists the placement apart", async () => {
    const result = await place([{ path: "domains/it/templates/deck.md", destination: "workspaces/work/decks/deck.md" }]);
    expect(result.table.find((item) => item.from === "domains/it/templates/deck.md")).toMatchObject({ to: "workspaces/work/decks/deck.md", kind: "placed" });
    expect(result.accepted).toEqual([{ path: "domains/it/templates/deck.md", destination: "workspaces/work/decks/deck.md" }]);
  });

  it("keeps a changed engine file where the operator says, and covers what is under a folder", async () => {
    const kept = await place([{ path: ".claude/hooks/turn-marker.sh", destination: "kept/turn-marker.sh" }]);
    expect(kept.table.find((item) => item.from === ".claude/hooks/turn-marker.sh")?.to).toBe("kept/turn-marker.sh");
    const folder = await place([{ path: "domains/it/benchmarks", destination: "workspaces/work/bench" }]);
    expect(folder.table.find((item) => item.from === "domains/it/benchmarks/tasks/task-one.yaml")?.to).toBe("workspaces/work/bench/tasks/task-one.yaml");
  });

  it("puts a left file among those left behind with the reason, and out of the table", async () => {
    const result = await place([{ path: "domains/it/tools/convert.mjs", leave: "not used any more" }]);
    expect(result.left).toEqual([{ path: "domains/it/tools/convert.mjs", reason: "not used any more" }]);
    expect(result.table.some((item) => item.from === "domains/it/tools/convert.mjs")).toBe(false);
  });

  it("takes a path inside a tree out of the whole copy", async () => {
    const result = await place([{ path: "workspaces/work/secret.md", leave: "stays in the old folder" }]);
    expect(result.table.find((item) => item.from === "workspaces/work")?.exclude).toEqual(["workspaces/work/secret.md"]);
  });

  it("marks a settings entry named with leave as left", async () => {
    const result = await place([{ settingsEntry: 'permissions.allow: "Bash(own03:*)"', leave: "names another machine" }]);
    expect(result.leftSettingsEntries).toEqual([{ entry: 'permissions.allow: "Bash(own03:*)"', reason: "names another machine" }]);
  });

  it("lists a placement into a may-sync workspace for a path that is not from a never-leaves workspace", async () => {
    const result = await place([{ path: "domains/it/templates/deck.md", destination: "workspaces/pub/deck.md" }]);
    expect(result.accepted[0]).toMatchObject({ intoMaySync: true });
  });

  it.each([
    [{ path: "nothing/here.txt", leave: "x" }, "is not in the inventory"],
    [{ path: "domains/it/templates/deck.md", destination: "engine/1.0.0/deck.md" }, "inside the engine folder"],
    [{ path: "domains/it/templates/deck.md", destination: "../outside/deck.md" }, "outside the new folder"],
    [{ path: "domains/it/templates/deck.md", leave: " " }, "needs a reason"],
    [{ path: "workspaces/work/secret.md", destination: "workspaces/pub/secret.md" }, "never-leaves workspace work and cannot go into the may-sync workspace pub"],
    [{ path: "README.md", leave: "x" }, "follows its own rule"],
  ])("refuses %j with its reason", async (placement, reason) => {
    expect(await refusal([placement])).toContain(reason);
  });

  it("refuses two placements for one path and a placement inside another", async () => {
    expect(await refusal([{ path: "domains/it/tools/convert.mjs", leave: "a" }, { path: "domains/it/tools/convert.mjs", leave: "b" }])).toContain("has two placements");
    expect(await refusal([{ path: "domains/it/benchmarks", destination: "x" }, { path: "domains/it/benchmarks/tasks/task-one.yaml", leave: "b" }])).toContain("ambiguous");
  });

  it("refuses a malformed list", async () => {
    expect(await refusal([{ path: "a", leave: "b", destination: "c" }])).toContain("placements.0");
  });
});

describe("placements for files that match no rule", () => {
  let fixture: OldInstanceFixture;
  const plan = (placements?: unknown) => planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, placements });
  const refusal = async (placements?: unknown): Promise<Error & { unclassified?: string[] }> => plan(placements).then(() => Promise.reject(new Error("the plan was made")), (error: Error) => error);

  beforeEach(async () => {
    fixture = await makeOldInstance();
    await fixture.put("domains/it/mystuff/notes.txt", "own folder\n");
    await fixture.put("domains/it/mystuff/more/data.csv", "a,b\n");
    await fixture.put("stray/unknown.dat", "x");
  });
  afterEach(() => fixture.cleanup());

  it("stops the plan, names the files and says that a placement settles each", async () => {
    const error = await refusal();
    expect(error.message).toContain("3 files");
    expect(error.message).toContain("domains/it/mystuff/more/data.csv, domains/it/mystuff/notes.txt, stray/unknown.dat");
    expect(error.message).toContain("A placement settles each");
    expect(error.message).toContain("destination");
    expect(error.message).toContain("leave with a reason");
    expect(error.unclassified).toEqual(["domains/it/mystuff/more/data.csv", "domains/it/mystuff/notes.txt", "stray/unknown.dat"]);
  });

  it("names the first five and the count when there are more", async () => {
    for (const name of ["a", "b", "c", "d"]) await fixture.put(`stray/${name}.dat`, "x");
    const error = await refusal();
    expect(error.message).toContain("7 files");
    expect(error.message.match(/\(for example ([^)]*)\)/)![1].split(", ")).toHaveLength(5);
    expect(error.unclassified).toHaveLength(7);
  });

  it("holds a file with a destination as placed and a file that is left as left with the reason", async () => {
    const placements = [
      { path: "stray/unknown.dat", destination: "workspaces/work/misc/unknown.dat" },
      { path: "domains/it/mystuff", leave: "scratch of an old experiment" },
    ];
    const made = await plan(placements);
    const answers = Object.fromEntries(made.files.map((file) => [file.path, file]));
    expect(answers["stray/unknown.dat"]).toMatchObject({ answer: "placed", to: "workspaces/work/misc/unknown.dat" });
    expect(answers["domains/it/mystuff/notes.txt"]).toMatchObject({ answer: "left", reason: "scratch of an old experiment" });
    expect(answers["domains/it/mystuff/more/data.csv"]).toMatchObject({ answer: "left", reason: "scratch of an old experiment" });
    expect(summarizePlan(made).left).toEqual(expect.arrayContaining([{ path: "domains/it/mystuff/notes.txt", reason: "scratch of an old experiment" }]));
  });

  it("covers two files with one placement on their folder", async () => {
    const made = await plan([{ path: "domains/it/mystuff", destination: "workspaces/work/mystuff" }, { path: "stray", leave: "not needed" }]);
    const to = (path: string) => made.files.find((file) => file.path === path)?.to;
    expect(to("domains/it/mystuff/notes.txt")).toBe("workspaces/work/mystuff/notes.txt");
    expect(to("domains/it/mystuff/more/data.csv")).toBe("workspaces/work/mystuff/more/data.csv");
  });

  it("still stops for the files that no placement answers", async () => {
    const error = await refusal([{ path: "stray/unknown.dat", leave: "not needed" }]);
    expect(error.unclassified).toEqual(["domains/it/mystuff/more/data.csv", "domains/it/mystuff/notes.txt"]);
  });

  it("refuses a destination inside the engine folder or in a may-sync workspace for a never-leaves file, as for any placement", async () => {
    await fixture.put("workspaces/work/odd/file.xyz", "x");
    const rest = [{ path: "domains/it/mystuff", leave: "a" }, { path: "stray", leave: "b" }];
    expect((await refusal([...rest, { path: "workspaces/work/odd/file.xyz", destination: "workspaces/pub/file.xyz" }])).message).toContain("never-leaves");
    const inEngine = (await refusal([{ path: "domains/it/mystuff", destination: `engine/${fixture.engineDir.split("/").pop()}/mystuff` }, { path: "stray", leave: "b" }])).message;
    expect(inEngine).toContain("inside the engine folder");
  });
});

/** Needs the checkout to be built (npm run build), as the other archive tests do. */
describe("the apply and the check with placements for files that match no rule", () => {
  let archive: ArchiveInstall;
  let fixture: OldInstanceFixture;
  const placements = [
    { path: "stray/unknown.dat", destination: "workspaces/work/misc/unknown.dat" },
    { path: "domains/it/mystuff/notes.txt", destination: "workspaces/work/mystuff/notes.txt" },
    { path: "domains/it/mystuff/more", leave: "not needed" },
  ];

  beforeAll(async () => {
    archive = await makeArchiveInstall("duncan-placements-");
    fixture = await makeOldInstance({ archive });
    await fixture.put("domains/it/mystuff/notes.txt", "own folder\n");
    await fixture.put("domains/it/mystuff/more/data.csv", "a,b\n");
    await fixture.put("stray/unknown.dat", "x");
    await fixture.put(".env", "BILLING_KEY=invented\n");
    await fixture.put(".env.local", "BILLING_KEY=invented-local\n");
  }, 120_000);
  afterAll(() => archive.cleanup());

  it("copies a placed file and an environment file, leaves the left one, and finds no loss", async () => {
    const run = await runMigration(await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, placements }));
    expect(run.fingerprint.equal).toBe(true);
    expect(run.check).toMatchObject({ ok: true, losses: [] });
    expect(run.check.left).toEqual(expect.arrayContaining([{ path: "domains/it/mystuff/more/data.csv", reason: "not needed" }]));
    expect(await readFile(join(fixture.newRoot, "workspaces/work/misc/unknown.dat"), "utf-8")).toBe("x");
    expect(await readFile(join(fixture.newRoot, ".env.local"), "utf-8")).toBe("BILLING_KEY=invented-local\n");
    expect(existsSync(join(fixture.newRoot, "workspaces/work/mystuff/more"))).toBe(false);
    expect((await checkMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, placements })).ok).toBe(true);
  });
});
