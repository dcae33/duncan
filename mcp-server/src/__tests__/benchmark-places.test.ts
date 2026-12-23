import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BENCHMARKS_HOME, benchmarkPlaces, placesOf } from "../workspaces/benchmark-places";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";

let base: string;
let root: string;

function workspace(name: string) {
  const dir = join(root, "workspaces", name);
  return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
}
const install = (): LoadedInstance => ({ mode: "instance", rootDir: root, default: "main", workspaces: [workspace("main"), workspace("second")] });

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "benchmark-places-"));
  root = join(base, "install");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("an install with an engine folder of its own", () => {
  it("reads the engine's two files from the engine, tasks and plans from each workspace and the old folder, machine data from assistant", () => {
    const engineDir = join(root, "engine", "1.0.0");
    const places = benchmarkPlaces(install(), engineDir);
    expect(places.pillarsFile).toBe(join(engineDir, BENCHMARKS_HOME, "pillars.yaml"));
    expect(places.configs).toEqual([join(engineDir, BENCHMARKS_HOME, "configs"), join(root, BENCHMARKS_HOME, "configs"), join(root, "assistant", "benchmarks", "configs")]);
    expect(places.tasks).toEqual([
      { dir: join(root, BENCHMARKS_HOME, "tasks"), workspace: "main" },
      { dir: join(root, "workspaces", "main", "benchmarks", "tasks"), workspace: "main" },
      { dir: join(root, "workspaces", "second", "benchmarks", "tasks"), workspace: "second" },
    ]);
    expect(places.plans.map((folder) => folder.dir)).toEqual([
      join(root, BENCHMARKS_HOME, "plans"),
      join(root, "workspaces", "main", "benchmarks", "plans"),
      join(root, "workspaces", "second", "benchmarks", "plans"),
    ]);
    expect(places.runs).toEqual([join(root, "assistant", "benchmarks", "runs"), join(root, BENCHMARKS_HOME, "runs")]);
    expect(places.checks).toEqual([join(root, "assistant", "benchmarks", "checks"), join(root, BENCHMARKS_HOME, "checks")]);
    expect(places.runsWrite).toBe(join(root, "assistant", "benchmarks", "runs"));
    expect(places.checksWrite).toBe(join(root, "assistant", "benchmarks", "checks"));
    expect(places.home("second")).toBe(join(root, "workspaces", "second", "benchmarks"));
    expect(places.home()).toBe(join(root, "workspaces", "main", "benchmarks"));
    expect(() => places.home("ghost")).toThrow('Unknown workspace "ghost"');
  });
});

describe("a single-root instance, where the engine is the root", () => {
  it("lists the shared old folder once for configurations, and writes new plans to the default workspace and records under assistant", () => {
    const places = benchmarkPlaces(install(), root);
    expect(places.pillarsFile).toBe(join(root, BENCHMARKS_HOME, "pillars.yaml"));
    expect(places.configs).toEqual([join(root, BENCHMARKS_HOME, "configs"), join(root, "assistant", "benchmarks", "configs")]);
    expect(places.home()).toBe(join(root, "workspaces", "main", "benchmarks"));
    expect(places.runsWrite).toBe(join(root, "assistant", "benchmarks", "runs"));
    expect(places.runs).toContain(join(root, BENCHMARKS_HOME, "runs"));
  });
});

describe("a single benchmarks folder", () => {
  it("is the layout where every kind sits under it, for a bare folder and for legacy mode", () => {
    const folder = join(root, "domains", "it", "benchmarks");
    for (const places of [placesOf(folder), benchmarkPlaces(legacyInstance(root, "it"), root)]) {
      expect(places.pillarsFile).toBe(join(folder, "pillars.yaml"));
      expect(places.configs).toEqual([join(folder, "configs")]);
      expect(places.tasks).toEqual([{ dir: join(folder, "tasks") }]);
      expect(places.plans).toEqual([{ dir: join(folder, "plans") }]);
      expect(places.runs).toEqual([join(folder, "runs")]);
      expect(places.runsWrite).toBe(join(folder, "runs"));
      expect(places.checksWrite).toBe(join(folder, "checks"));
      expect(places.home()).toBe(folder);
    }
  });

  it("passes places through unchanged and writes nothing", async () => {
    const places = benchmarkPlaces(install(), join(root, "engine", "1.0.0"));
    expect(placesOf(places)).toBe(places);
    await mkdir(root, { recursive: true });
    expect(await readdir(root)).toEqual([]);
    await writeFile(join(root, "marker"), "x");
    benchmarkPlaces(install(), root);
    expect(await readdir(root)).toEqual(["marker"]);
  });
});
