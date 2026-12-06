import { cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

// destinations -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { destinationTable, type Destination } from "../instance-migration/destinations";
import { takeInventory, type Inventory } from "../instance-migration/inventory";
import { INSTANCE_FILE, loadInstance, serializeInstanceFile } from "../workspaces/instance";
import { layersReport } from "../workspaces/layers-report";
import { makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

describe("where each instance item goes in the new install", () => {
  let fixture: OldInstanceFixture;
  let inventory: Inventory;
  let table: Destination[];
  const to = (from: string) => table.find((item) => item.from === from)?.to;

  beforeAll(async () => {
    fixture = await makeOldInstance();
    inventory = await takeInventory(fixture.oldRoot, fixture.engineDir);
    table = destinationTable(inventory, fixture.newRoot, fixture.engineDir);
  });
  afterAll(() => fixture.cleanup());

  it("keeps the same path for trees, the local files and the host's own files", () => {
    for (const path of ["workspaces/work", "workspaces/pub", "codebases", "assistant", ".ai/scratch", ".claude/projects"]) expect(to(path)).toBe(path);
    for (const path of [".ai/deny-list.yaml", "CLAUDE.local.md", ".claude/agents/mine.md", ".claude/settings.local.json.pre-fixture.bak", "memory.tmp"]) expect(to(path)).toBe(path);
  });

  it("asks the layers rule for the default workspace's homes", () => {
    expect(to("domains/it/playbooks/stage-test-guide/SKILL.md")).toBe("workspaces/work/skills/stage-test-guide/SKILL.md");
    expect(to("domains/it/design-systems/acme/tokens.json")).toBe("workspaces/work/design-systems/acme/tokens.json");
    expect(to("domains/it/benchmarks/tasks/task-one.yaml")).toBe("workspaces/work/benchmarks/tasks/task-one.yaml");
    expect(to("domains/it/benchmarks/plans/round-1.json")).toBe("workspaces/work/benchmarks/plans/round-1.json");
  });

  it("puts machine data under assistant", () => {
    expect(to("domains/it/benchmarks/runs/round-1/run.json")).toBe("assistant/benchmarks/runs/round-1/run.json");
    expect(to("domains/it/benchmarks/checks/task-one.json")).toBe("assistant/benchmarks/checks/task-one.json");
    expect(to("domains/it/benchmarks/configs/calibration-one.yaml")).toBe("assistant/benchmarks/configs/calibration-one.yaml");
    expect(to("domains/it/.personal/launch-registry.yaml")).toBe("assistant/launch-registry.yaml");
  });

  it("puts instance files of the engine tree with no home of their own under the default workspace with the same folder names", () => {
    expect(to("domains/it/templates/deck.md")).toBe("workspaces/work/templates/deck.md");
    expect(to("domains/it/tools/convert.mjs")).toBe("workspaces/work/tools/convert.mjs");
    expect(to("docs/guides/creating-a-feature-map.md")).toBe("workspaces/work/guides/creating-a-feature-map.md");
  });

  it("marks the split and merged files as carried to their targets", () => {
    const carried = Object.fromEntries(table.filter((item) => item.kind === "carried").map((item) => [item.from, item.to]));
    expect(carried).toEqual({
      "domains/it/conventions.md": "workspaces/work/conventions.md",
      "mcp-server/config.json": "config.json",
      ".claude/settings.json": ".claude/settings.local.json",
      ".claude/settings.local.json": ".claude/settings.local.json",
      "assistant/night-shift/standing.yaml": "assistant/night-shift/standing.yaml",
    });
  });

  it("gives nothing to engine, generated and left files, and nothing inside the engine folder", () => {
    for (const path of ["README.md", "CLAUDE.md", "mcp-server/src/index.ts", ".claude/hooks/turn-marker.sh", "instance.yaml"]) expect(to(path)).toBeUndefined();
    for (const item of table) {
      const absolute = resolve(fixture.newRoot, item.to);
      expect(absolute === fixture.engineDir || absolute.startsWith(fixture.engineDir + sep)).toBe(false);
    }
  });

  it("sends nothing of one workspace into another", () => {
    for (const item of table) {
      const source = ["work", "pub"].find((name) => item.from === `workspaces/${name}` || item.from.startsWith(`workspaces/${name}/`));
      if (source === undefined) continue;
      expect(item.to.startsWith(`workspaces/${source}`)).toBe(true);
    }
  });

  it("leaves nothing waiting in the layers listing once the table is applied by hand", async () => {
    await mkdir(fixture.newRoot, { recursive: true });
    for (const item of table.filter((entry) => entry.kind !== "carried")) {
      await mkdir(dirname(join(fixture.newRoot, item.to)), { recursive: true });
      await cp(join(fixture.oldRoot, item.from), join(fixture.newRoot, item.to), { recursive: true });
    }
    await writeFile(join(fixture.newRoot, INSTANCE_FILE), serializeInstanceFile({ version: 1, default: "work", workspaces: [{ name: "work", path: "workspaces/work" }, { name: "pub", path: "workspaces/pub" }] }));
    const report = await layersReport({ instance: loadInstance(fixture.newRoot, "it"), engineDir: fixture.engineDir });
    const waiting = [...report.layered, ...report.data].map((entry) => ({ kind: entry.kind, items: entry.waiting.items }));
    expect(waiting.filter((entry) => entry.items.length > 0)).toEqual([]);
  });
});
