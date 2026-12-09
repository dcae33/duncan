import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
// inventory -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { InventoryError, takeInventory, type Inventory } from "../instance-migration/inventory";
import { fingerprint } from "./helpers/install-fixture";
import { makeOldInstance, mountOutside, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("the inventory of an old instance", () => {
  let fixture: OldInstanceFixture;
  let inventory: Inventory;
  let before: string[];
  const answer = (path: string) => inventory.files.find((file) => file.path === path);

  beforeAll(async () => {
    fixture = await makeOldInstance();
    before = [...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)];
    inventory = await takeInventory(fixture.oldRoot, fixture.engineDir);
  });
  afterAll(() => fixture.cleanup());

  it("classes an engine file equal to the release as engine and a different one as changed engine", () => {
    expect(answer("README.md")?.class).toBe("engine");
    expect(answer(".claude/hooks/load-memory.sh")?.class).toBe("engine");
    expect(answer(".claude/hooks/turn-marker.sh")).toMatchObject({ class: "changed-engine", reason: "differs from the released file" });
  });

  it("lists changed engine files grouped by folder with the full list kept", () => {
    expect(inventory.changedEngine.files).toEqual([".claude/hooks/turn-marker.sh"]);
    expect(inventory.changedEngine.folders).toEqual([{ folder: ".claude/hooks", count: 1 }]);
  });

  it("leaves the source and the build settings by the release's rule", () => {
    expect(answer("mcp-server/src/index.ts")?.class).toBe("left-by-release-rule");
    expect(answer("mcp-server/tsconfig.json")?.class).toBe("left-by-release-rule");
  });

  it("classes generated files, mixed files and instance files", () => {
    for (const path of ["CLAUDE.md", ".gitignore", ".claude/skills/wrap-up/SKILL.md", "domains/it/playbooks/SKILLS.md", "instance.yaml"]) expect(answer(path)?.class).toBe("generated");
    expect(answer("domains/it/conventions.md")).toMatchObject({ class: "carried", carried: "conventions" });
    expect(answer("mcp-server/config.json")).toMatchObject({ class: "carried", carried: "settings" });
    expect(answer(".claude/settings.json")).toMatchObject({ class: "carried", carried: "host-settings" });
    expect(answer(".claude/settings.local.json")).toMatchObject({ class: "carried", carried: "local-settings" });
    expect(answer("assistant/night-shift/standing.yaml")).toMatchObject({ class: "carried", carried: "standing-jobs" });
    for (const path of ["domains/it/design-systems/acme/tokens.json", "domains/it/templates/deck.md", "CLAUDE.local.md", ".claude/agents/mine.md", "domains/it/benchmarks/checks/task-one.json", "domains/it/.personal/launch-registry.yaml"]) {
      expect(answer(path)?.class).toBe("instance");
    }
  });

  it("leaves the host's lock file behind with its reason", () => {
    expect(answer(".claude/scheduled_tasks.lock")).toMatchObject({ class: "left", reason: expect.stringContaining("lock") });
  });

  it("holds the trees copied whole as one entry each with their count and size, and the left trees with their reason", () => {
    const tree = (path: string) => inventory.trees.find((entry) => entry.path === path);
    expect(tree("workspaces/work")).toMatchObject({ kind: "workspace", workspace: "work", boundary: "never-leaves" });
    expect(tree("workspaces/work")?.fileCount).toBeGreaterThan(5);
    expect(tree("workspaces/pub")).toMatchObject({ kind: "workspace", boundary: "may-sync" });
    expect(tree("codebases")?.fileCount).toBe(5);
    expect(tree("assistant")?.fileCount).toBe(2);
    expect(tree(".git")).toMatchObject({ kind: "left" });
    expect(tree("mcp-server/dist")?.reason).toContain("built command");
    expect(tree("mcp-server/node_modules")?.reason).toContain("packages");
    expect(inventory.files.some((file) => file.path.startsWith("workspaces/") || file.path.startsWith("codebases/"))).toBe(false);
  });

  it("writes nothing in either folder", () => {
    expect([...fingerprint(fixture.oldRoot), ...fingerprint(fixture.newRoot)]).toEqual(before);
  });

  it("marks a workspace mounted from outside the root as staying where it is", async () => {
    const outside = await mountOutside(fixture, "pub");
    try {
      const again = await takeInventory(fixture.oldRoot, fixture.engineDir);
      expect(again.trees.find((entry) => entry.path === "workspaces/pub")).toMatchObject({ kind: "workspace", staysWhereItIs: expect.stringContaining(outside) });
    } finally {
      await rm(join(fixture.oldRoot, "workspaces", "pub"), { force: true });
    }
  });
});

describe("Python's compiled cache", () => {
  it("is answered as left in the engine tree, left out of a workspace's tree with its count, and copied in codebases", async () => {
    const fixture = await makeOldInstance();
    try {
      await fixture.put("domains/it/templates/__pycache__/render.cpython-311.pyc", "binary");
      await fixture.put("domains/it/templates/__pycache__/other.cpython-311.pyc", "binary");
      await fixture.put("domains/it/tools/helper.pyc", "binary");
      await fixture.put("workspaces/work/projects/shop/tools/__pycache__/build.cpython-311.pyc", "binary");
      await fixture.put("workspaces/work/projects/shop/tools/__pycache__/more.cpython-311.pyc", "binary");
      await fixture.put("workspaces/work/projects/shop/deck/old.pyc", "binary");
      await fixture.put("codebases/shop/__pycache__/app.cpython-311.pyc", "binary");
      const found = await takeInventory(fixture.oldRoot, fixture.engineDir);
      for (const path of ["domains/it/templates/__pycache__/render.cpython-311.pyc", "domains/it/templates/__pycache__/other.cpython-311.pyc", "domains/it/tools/helper.pyc"]) {
        expect(found.files.find((file) => file.path === path)).toMatchObject({ class: "left", reason: "a compiled cache the interpreter writes again" });
      }
      const work = found.trees.find((tree) => tree.path === "workspaces/work")!;
      expect(work.compiledCache).toEqual(["workspaces/work/projects/shop/deck/old.pyc", "workspaces/work/projects/shop/tools/__pycache__"]);
      expect(work.compiledCacheFiles).toBe(3);
      expect(found.trees.find((tree) => tree.path === "codebases")).not.toHaveProperty("compiledCache");
      expect(found.trees.find((tree) => tree.path === "workspaces/pub")).not.toHaveProperty("compiledCache");
    } finally {
      await fixture.cleanup();
    }
  });
});

describe("an environment file at the root", () => {
  it("is an instance file with the reason that an install ignores it, and a look-alike is not", async () => {
    const fixture = await makeOldInstance();
    try {
      for (const name of [".env", ".env.local", ".env.production.eu"]) await fixture.put(name, "BILLING_KEY=invented\n");
      for (const name of [".envrc", "env.local", "stray/.env"]) await fixture.put(name, "x\n");
      const found = await takeInventory(fixture.oldRoot, fixture.engineDir);
      for (const name of [".env", ".env.local", ".env.production.eu"]) expect(found.files.find((file) => file.path === name)).toMatchObject({ class: "instance", reason: expect.stringContaining("an install ignores") });
      expect(found.files.filter((file) => file.class === "unmatched").map((file) => file.path)).toEqual([".envrc", "env.local", "stray/.env"]);
    } finally {
      await fixture.cleanup();
    }
  });
});

describe("a file that matches no rule", () => {
  it("is returned as unmatched, for the placements to settle, and no longer stops the inventory", async () => {
    const fixture = await makeOldInstance();
    try {
      await fixture.put("stray/unknown.dat", "x");
      await fixture.put("domains/it/mystuff/notes.txt", "own folder\n");
      const found = await takeInventory(fixture.oldRoot, fixture.engineDir);
      expect(found.files.filter((file) => file.class === "unmatched").map((file) => file.path)).toEqual(["domains/it/mystuff/notes.txt", "stray/unknown.dat"]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("names a pipe in a copied tree and plans nothing", async () => {
    const fixture = await makeOldInstance();
    try {
      execFileSync("mkfifo", [join(fixture.oldRoot, "assistant", "a-pipe")]);
      await expect(takeInventory(fixture.oldRoot, fixture.engineDir)).rejects.toThrow(/a-pipe is neither a file, a link nor a folder/);
    } finally {
      await fixture.cleanup();
    }
  });

  it("refuses a folder that is not an instance with the engine at its root, and an engine folder with no record", async () => {
    const fixture = await makeOldInstance();
    try {
      await expect(takeInventory(fixture.base, fixture.engineDir)).rejects.toBeInstanceOf(InventoryError);
      await expect(takeInventory(fixture.base, fixture.engineDir)).rejects.toThrow(/docs\/guides\/upgrading\.md gives the route/);
      await expect(takeInventory(fixture.base, fixture.engineDir)).rejects.toThrow(/"Moving an instance from before workspaces"/);
      await rm(join(fixture.engineDir, "release.yaml"));
      await expect(takeInventory(fixture.oldRoot, fixture.engineDir)).rejects.toThrow(/no release record/);
    } finally {
      await fixture.cleanup();
    }
  });
});
