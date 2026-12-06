// placements -> inventory -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { destinationTable, type Destination } from "../instance-migration/destinations";
import { takeInventory, type Inventory } from "../instance-migration/inventory";
import { PlacementError, applyPlacements } from "../instance-migration/placements";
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
