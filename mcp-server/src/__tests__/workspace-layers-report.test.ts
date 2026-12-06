import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// layers-report -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import type { LoadedInstance } from "../workspaces/instance";
import { layersReport } from "../workspaces/layers-report";

/** The layers listing on temporary folders: an engine of its own, two workspaces and data in old locations. */

let base: string;
let root: string;
let engineDir: string;
let instance: LoadedInstance;

function workspace(name: string) {
  const dir = join(root, "workspaces", name);
  return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
}

async function file(path: string, text = "text\n"): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text, "utf-8");
}

const skill = (dir: string, name: string) => file(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n\n${name}\n`);

async function listing(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true })).sort();
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "layers-report-"));
  root = join(base, "install");
  engineDir = join(root, "engine", "1.0.0");
  instance = { mode: "instance", rootDir: root, default: "main", workspaces: [workspace("main"), workspace("second")] };
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function populate(): Promise<void> {
  const shipped = join(engineDir, "domains", "it");
  await skill(join(shipped, "playbooks"), "digest");
  await skill(join(shipped, "playbooks"), "catchup");
  await file(join(shipped, "personas", "architect.md"));
  await file(join(shipped, "personas", "README.md"));
  await file(join(shipped, "evals", "rows", "shipped-row.yaml"));
  await file(join(shipped, "conventions.md"), "# Base\n");
  await file(join(shipped, "benchmarks", "configs", "shipped.yaml"));

  await skill(join(root, "workspaces", "main", "skills"), "digest");
  await skill(join(root, "workspaces", "main", "skills"), "garden");
  await skill(join(root, "workspaces", "second", "skills"), "garden");
  await file(join(root, "workspaces", "main", "personas", "architect.md"));
  await file(join(root, "workspaces", "second", "personas", "gardener.md"));
  await file(join(root, "workspaces", "main", "evals", "rows", "own-row.yaml"));
  await file(join(root, "workspaces", "main", "design-systems", "shop", "tokens.json"));
  await file(join(root, "workspaces", "second", "benchmarks", "tasks", "second-task.yaml"));
  await file(join(root, "workspaces", "main", "conventions.md"), "## Learned Conventions\n\n- one <!-- added: 2026-01-01 -->\n- two <!-- added: 2026-01-02 -->\n");

  await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
  await file(join(root, "domains", "it", "design-systems", "acme", "tokens.json"));
  await file(join(root, "domains", "it", "conventions.md"), "# Old\n\n## Learned Conventions\n\n- old rule <!-- added: 2026-01-01 -->\n");
  await file(join(root, "domains", "it", "benchmarks", "tasks", "old-task.yaml"));
  await file(join(root, "domains", "it", "benchmarks", "plans", "round-1.json"));
  await file(join(root, "domains", "it", "benchmarks", "runs", "round-1", "a.json"));
  await file(join(root, "domains", "it", "benchmarks", "checks", "old-task.json"));
  await file(join(root, "domains", "it", ".personal", "launch-registry.yaml"));
}

describe("the layers listing", () => {
  it("gives the order, the counts, the replaced names, the write target and the waiting items of each layered kind", async () => {
    await populate();
    const report = await layersReport({ instance, engineDir });
    const of = (kind: string) => report.layered.find((entry) => entry.kind === kind)!;

    expect(of("skills").layers).toEqual([
      { name: "engine", path: "engine/1.0.0/domains/it/playbooks", count: 2 },
      { name: "main", workspace: "main", path: "workspaces/main/skills", count: 2 },
      { name: "second", workspace: "second", path: "workspaces/second/skills", count: 1 },
    ]);
    expect(of("skills").replaced).toEqual([
      { name: "digest", layer: "main", replaces: ["engine"] },
      { name: "garden", layer: "second", replaces: ["main"] },
    ]);
    expect(of("skills").clashes).toEqual([{ name: "garden", workspaces: ["main", "second"], winner: "second" }]);
    expect(of("skills").writeTarget).toEqual({ path: "workspaces/main/skills", workspace: "main", reason: "default-unscoped" });
    expect(of("skills").items).toBeUndefined();

    expect(of("personas").layers.map((layer) => [layer.name, layer.count])).toEqual([["engine", 1], ["main", 1], ["second", 1]]);
    expect(of("personas").replaced).toEqual([{ name: "architect", layer: "main", replaces: ["engine"] }]);

    expect(of("eval-rows").layers.map((layer) => [layer.name, layer.count])).toEqual([["engine", 1], ["main", 1], ["second", 0]]);
    expect(of("eval-rows").writeTarget.path).toBe("workspaces/main/evals/rows");

    expect(of("conventions").layers.map((layer) => [layer.name, layer.count])).toEqual([["engine", 0], ["main", 2], ["second", 0]]);
    expect(of("conventions").waiting).toEqual({ items: ["domains/it/conventions.md"] });

    expect(of("design-systems").layers.map((layer) => [layer.name, layer.count])).toEqual([["root", 2], ["main", 1], ["second", 0]]);
    expect(of("design-systems").replaced).toEqual([{ name: "shop", layer: "main", replaces: ["root"] }]);
    expect(of("design-systems").waiting).toEqual({ items: ["domains/it/design-systems/acme", "domains/it/design-systems/shop"] });
  });

  it("lists the places of benchmark data, the machine data and what waits beside each", async () => {
    await populate();
    const report = await layersReport({ instance, engineDir });
    const of = (kind: string) => report.data.find((entry) => entry.kind === kind)!;

    expect(of("benchmark-tasks").places).toEqual([
      { path: "domains/it/benchmarks/tasks", workspace: "main", count: 1 },
      { path: "workspaces/main/benchmarks/tasks", workspace: "main", count: 0 },
      { path: "workspaces/second/benchmarks/tasks", workspace: "second", count: 1 },
    ]);
    expect(of("benchmark-tasks").writes).toBe("workspaces/main/benchmarks/tasks");
    expect(of("benchmark-tasks").waiting).toEqual({ items: ["domains/it/benchmarks/tasks/old-task.yaml"] });
    expect(of("benchmark-plans").waiting.items).toEqual(["domains/it/benchmarks/plans/round-1.json"]);
    expect(of("run-records").places.map((place) => [place.path, place.count])).toEqual([["assistant/benchmarks/runs", 0], ["domains/it/benchmarks/runs", 1]]);
    expect(of("run-records").writes).toBe("assistant/benchmarks/runs");
    expect(of("run-records").waiting.items).toEqual(["domains/it/benchmarks/runs/round-1"]);
    expect(of("task-checks").waiting.items).toEqual(["domains/it/benchmarks/checks/old-task.json"]);
    expect(of("benchmark-configs").places.map((place) => place.path)).toEqual([
      "engine/1.0.0/domains/it/benchmarks/configs",
      "domains/it/benchmarks/configs",
      "assistant/benchmarks/configs",
    ]);
    expect(of("launch-registry").writes).toBe("assistant/launch-registry.yaml");
    expect(of("launch-registry").waiting.items).toEqual(["domains/it/.personal/launch-registry.yaml"]);
    expect(of("settings").places).toEqual([{ path: "config.json", count: 0 }]);
    expect(of("host-settings").waiting.items).toEqual([]);
  });

  it("names every item's winning file with items:true, and prints one kind with kind", async () => {
    await populate();
    const report = await layersReport({ instance, engineDir, kind: "skills", items: true });
    expect(report.layered.map((entry) => entry.kind)).toEqual(["skills"]);
    expect(report.data).toEqual([]);
    expect(report.layered[0].items).toEqual([
      { name: "catchup", layer: "engine", file: "engine/1.0.0/domains/it/playbooks/catchup/SKILL.md" },
      { name: "digest", layer: "main", file: "workspaces/main/skills/digest/SKILL.md" },
      { name: "garden", layer: "second", file: "workspaces/second/skills/garden/SKILL.md" },
    ]);
    await expect(layersReport({ instance, engineDir, kind: "nonsense" })).rejects.toThrow('Unknown kind "nonsense"');
  });

  it("lists the engine's items only on an empty install, with nothing waiting", async () => {
    const shipped = join(engineDir, "domains", "it");
    await skill(join(shipped, "playbooks"), "digest");
    await file(join(shipped, "evals", "rows", "shipped-row.yaml"));
    const report = await layersReport({ instance, engineDir });
    const skills = report.layered.find((entry) => entry.kind === "skills")!;
    expect(skills.layers.map((layer) => [layer.name, layer.count])).toEqual([["engine", 1], ["main", 0], ["second", 0]]);
    expect(skills.replaced).toBeUndefined();
    for (const entry of report.layered) expect(entry.waiting.items).toEqual([]);
    for (const entry of report.data) expect(entry.waiting.items).toEqual([]);
  });

  it("changes no file", async () => {
    await populate();
    const before = await listing(base);
    const contents = await readFile(join(root, "domains", "it", "conventions.md"), "utf-8");
    await layersReport({ instance, engineDir, items: true });
    expect(await listing(base)).toEqual(before);
    expect(await readFile(join(root, "domains", "it", "conventions.md"), "utf-8")).toBe(contents);
  });
});

describe("a single root with the manifest", () => {
  it("claims the instance paths the manifest names and says where it cannot tell", async () => {
    await file(join(root, "engine-manifest.yaml"), ["version: 1", "engine:", '  - "domains/it/evals/rows/**"', "instance:", '  - "domains/it/design-systems/**"', '  - "domains/it/benchmarks/tasks/**"', "neutralized: []", ""].join("\n"));
    await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
    await file(join(root, "domains", "it", "evals", "rows", "shipped-row.yaml"));
    await file(join(root, "domains", "it", "benchmarks", "tasks", "old-task.yaml"));
    await file(join(root, "domains", "it", "benchmarks", "checks", "old-task.json"), "{}\n");
    await file(join(root, "mcp-server", "config.json"), "{}\n");
    const report = await layersReport({ instance, engineDir: root });
    expect(report.layered.find((entry) => entry.kind === "design-systems")!.waiting).toEqual({ items: ["domains/it/design-systems/shop"] });
    expect(report.layered.find((entry) => entry.kind === "eval-rows")!.waiting).toEqual({ items: [], cannotTell: true });
    expect(report.data.find((entry) => entry.kind === "benchmark-tasks")!.waiting).toEqual({ items: ["domains/it/benchmarks/tasks/old-task.yaml"] });
    expect(report.data.find((entry) => entry.kind === "task-checks")!.waiting).toEqual({ items: ["domains/it/benchmarks/checks/old-task.json"] });
    expect(report.data.find((entry) => entry.kind === "settings")!.waiting).toEqual({ items: ["mcp-server/config.json"] });
  });
});
