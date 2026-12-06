import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import {
  ENGINE_LAYER,
  LayerClashError,
  RETIRED_MARKER,
  ROOT_LAYER,
  assertNotInEngine,
  checkNameFree,
  layerWriteTarget,
  layersOf,
  readEntryFiles,
  readEntryLayers,
  resolveNamedItems,
} from "../workspaces/layers";

/**
 * The rule for layers on temporary folders: an engine folder of its own and two workspaces, work
 * listed before life, and a legacy root beside them.
 */

let base: string;
let root: string;
let engineDir: string;
let instance: LoadedInstance;

function workspace(name: string) {
  const dir = join(root, "workspaces", name);
  return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
}

async function skill(dir: string, name: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n\n${name} body.\n`, "utf-8");
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "workspace-layers-"));
  root = join(base, "install");
  engineDir = join(root, "engine", "1.0.0");
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("life")] };
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("the reading order", () => {
  it("is the engine's base, then each workspace as the instance lists them", () => {
    expect(layersOf(instance, engineDir, "skills")).toEqual([
      { name: ENGINE_LAYER, path: join(engineDir, "domains", "it", "playbooks") },
      { name: "work", workspace: "work", path: join(root, "workspaces", "work", "skills") },
      { name: "life", workspace: "life", path: join(root, "workspaces", "life", "skills") },
    ]);
    expect(layersOf(instance, engineDir, "conventions").map((layer) => layer.path)).toEqual([
      join(engineDir, "domains", "it", "conventions.md"),
      join(root, "workspaces", "work", "conventions.md"),
      join(root, "workspaces", "life", "conventions.md"),
    ]);
  });

  it("is the root's own single layer in legacy mode", () => {
    const legacy = legacyInstance(root, "it");
    expect(layersOf(legacy, root, "skills")).toEqual([{ name: ENGINE_LAYER, path: join(root, "domains", "it", "playbooks") }]);
    expect(layersOf(legacy, root, "conventions")).toEqual([{ name: ENGINE_LAYER, path: join(root, "domains", "it", "conventions.md") }]);
  });
});

describe("a kind of entries", () => {
  it("returns the entries of every layer that has a file, in reading order", async () => {
    await mkdir(join(engineDir, "domains", "it"), { recursive: true });
    await writeFile(join(engineDir, "domains", "it", "conventions.md"), "# Base\n", "utf-8");
    await mkdir(join(root, "workspaces", "life"), { recursive: true });
    await writeFile(join(root, "workspaces", "life", "conventions.md"), "## Learned Conventions\n- life rule\n", "utf-8");
    const layers = readEntryLayers(instance, engineDir, "conventions");
    expect(layers.map((layer) => [layer.name, layer.text])).toEqual([
      [ENGINE_LAYER, "# Base\n"],
      ["life", "## Learned Conventions\n- life rule\n"],
    ]);
  });

  it("gives empty layers and no error when nothing exists", () => {
    expect(readEntryLayers(instance, engineDir, "conventions")).toEqual([]);
    expect(resolveNamedItems(instance, engineDir, "skills")).toEqual({ items: [], retired: [], clashes: [] });
  });
});

describe("a kind of named items", () => {
  it("adds a workspace's new name and replaces an engine item of the same name without a clash", async () => {
    await skill(join(engineDir, "domains", "it", "playbooks"), "digest");
    await skill(join(engineDir, "domains", "it", "playbooks"), "catchup");
    await skill(join(root, "workspaces", "work", "skills"), "digest");
    await skill(join(root, "workspaces", "life", "skills"), "garden");
    const resolved = resolveNamedItems(instance, engineDir, "skills");
    expect(resolved.items.map((item) => [item.name, item.layer, item.replaces])).toEqual([
      ["catchup", ENGINE_LAYER, []],
      ["digest", "work", [ENGINE_LAYER]],
      ["garden", "life", []],
    ]);
    expect(resolved.items.find((item) => item.name === "digest")?.file).toBe(join(root, "workspaces", "work", "skills", "digest", "SKILL.md"));
    expect(resolved.clashes).toEqual([]);
  });

  it("reports a name two workspaces hold as a clash, the later listed one winning", async () => {
    await skill(join(engineDir, "domains", "it", "playbooks"), "digest");
    await skill(join(root, "workspaces", "work", "skills"), "digest");
    await skill(join(root, "workspaces", "life", "skills"), "digest");
    const resolved = resolveNamedItems(instance, engineDir, "skills");
    expect(resolved.items).toHaveLength(1);
    expect(resolved.items[0]).toMatchObject({ name: "digest", layer: "life", replaces: [ENGINE_LAYER, "work"] });
    expect(resolved.clashes).toEqual([{ name: "digest", workspaces: ["work", "life"], winner: "life" }]);
  });

  it("leaves out a name a workspace marks retired, and says which workspace and why", async () => {
    await skill(join(engineDir, "domains", "it", "playbooks"), "digest");
    await skill(join(engineDir, "domains", "it", "playbooks"), "catchup");
    await mkdir(join(root, "workspaces", "work", "skills", "digest"), { recursive: true });
    const marker = join(root, "workspaces", "work", "skills", "digest", RETIRED_MARKER);
    await writeFile(marker, "retired-on: 2026-11-16\nreason: unused\n", "utf-8");
    const resolved = resolveNamedItems(instance, engineDir, "skills");
    expect(resolved.items.map((item) => item.name)).toEqual(["catchup"]);
    expect(resolved.retired).toEqual([{ name: "digest", workspace: "work", date: "2026-11-16", reason: "unused", marker }]);
  });

  it("skips archived and hidden folders and folders with no skill file", async () => {
    await skill(join(root, "workspaces", "work", "skills", "_archive"), "old");
    await skill(join(root, "workspaces", "work", "skills"), ".hidden");
    await mkdir(join(root, "workspaces", "work", "skills", "empty"), { recursive: true });
    expect(resolveNamedItems(instance, engineDir, "skills").items).toEqual([]);
  });

  it("reads the root's playbooks as the one layer in legacy mode", async () => {
    await skill(join(root, "domains", "it", "playbooks"), "digest");
    await skill(join(root, "workspaces", "work", "skills"), "garden");
    const resolved = resolveNamedItems(legacyInstance(root, "it"), root, "skills");
    expect(resolved.items.map((item) => [item.name, item.layer])).toEqual([["digest", ENGINE_LAYER]]);
  });
});

describe("where a new item is written", () => {
  it("is the project's workspace for a scoped project, the default for none, and a named workspace when given", async () => {
    await mkdir(join(root, "workspaces", "life", "projects", "garden"), { recursive: true });
    expect(layerWriteTarget(instance, "conventions", { project: "garden" })).toEqual({
      path: join(root, "workspaces", "life", "conventions.md"),
      workspace: "life",
      reason: "project",
    });
    expect(layerWriteTarget(instance, "skills")).toEqual({ path: join(root, "workspaces", "work", "skills"), workspace: "work", reason: "default-unscoped" });
    expect(layerWriteTarget(instance, "skills", { workspace: "life" })).toEqual({ path: join(root, "workspaces", "life", "skills"), workspace: "life", reason: "workspace" });
  });

  it("is today's place in legacy mode", () => {
    expect(layerWriteTarget(legacyInstance(root, "it"), "conventions", { project: "garden" })).toEqual({ path: join(root, "domains", "it", "conventions.md") });
    expect(layerWriteTarget(legacyInstance(root, "it"), "skills")).toEqual({ path: join(root, "domains", "it", "playbooks") });
  });

  it("refuses a write into an engine folder of its own, and allows one where the engine is the root", () => {
    const playbook = join(engineDir, "domains", "it", "playbooks", "digest", "SKILL.md");
    expect(() => assertNotInEngine(instance, engineDir, playbook, "a tier change")).toThrow(
      `The engine folder ${engineDir} is read only, so a tier change is refused in this install. Write it into a workspace instead.`,
    );
    expect(() => assertNotInEngine(instance, engineDir, join(root, "workspaces", "work", "skills"), "a tier change")).not.toThrow();
    expect(() => assertNotInEngine(instance, root, join(root, "domains", "it", "playbooks"), "a tier change")).not.toThrow();
    expect(() => assertNotInEngine(legacyInstance(root, "it"), engineDir, playbook, "a tier change")).not.toThrow();
  });
});

describe("a name another workspace holds", () => {
  it("is refused with the three ways out, and accepted with replace:true carrying the clash", async () => {
    await skill(join(root, "workspaces", "work", "skills"), "garden");
    let refusal: unknown;
    try {
      checkNameFree(instance, "skills", "garden", "life");
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(LayerClashError);
    const message = (refusal as Error).message;
    expect(message).toContain('already held by workspace "work"');
    expect(message).toContain('Write it into "work" instead');
    expect(message).toContain("choose another name");
    expect(message).toContain("replace:true");
    expect(checkNameFree(instance, "skills", "garden", "life", true)).toEqual({ name: "garden", workspaces: ["work", "life"], winner: "life" });
  });

  it("is free when only the engine or the same workspace holds it", async () => {
    await skill(join(engineDir, "domains", "it", "playbooks"), "digest");
    await skill(join(root, "workspaces", "work", "skills"), "garden");
    expect(checkNameFree(instance, "skills", "digest", "work")).toBeUndefined();
    expect(checkNameFree(instance, "skills", "garden", "work")).toBeUndefined();
  });
});

describe("a settled clash", () => {
  const settle = (winner: string, name = "digest", kind = "skills"): LoadedInstance => ({ ...instance, settledClashes: [{ kind, name, winner }] });

  async function holdDigestEverywhere(): Promise<void> {
    await skill(join(engineDir, "domains", "it", "playbooks"), "digest");
    await skill(join(root, "workspaces", "work", "skills"), "digest");
    await skill(join(root, "workspaces", "life", "skills"), "digest");
  }

  it("resolves to the recorded winner whichever workspace is listed later, and is marked settled", async () => {
    await holdDigestEverywhere();
    const earlier = resolveNamedItems(settle("work"), engineDir, "skills");
    expect(earlier.items[0]).toMatchObject({ name: "digest", layer: "work", workspace: "work", replaces: [ENGINE_LAYER, "life"] });
    expect(earlier.items[0].file).toBe(join(root, "workspaces", "work", "skills", "digest", "SKILL.md"));
    expect(earlier.clashes).toEqual([{ name: "digest", workspaces: ["work", "life"], winner: "work", settled: true }]);
    const later = resolveNamedItems(settle("life"), engineDir, "skills");
    expect(later.items[0]).toMatchObject({ layer: "life", replaces: [ENGINE_LAYER, "work"] });
    expect(later.clashes).toEqual([{ name: "digest", workspaces: ["work", "life"], winner: "life", settled: true }]);
    expect(later.staleSettled).toBeUndefined();
  });

  it("leaves an unsettled clash as before", async () => {
    await holdDigestEverywhere();
    const resolved = resolveNamedItems(settle("work", "garden"), engineDir, "skills");
    expect(resolved.items[0]).toMatchObject({ layer: "life" });
    expect(resolved.clashes).toEqual([{ name: "digest", workspaces: ["work", "life"], winner: "life" }]);
  });

  it("reports a record whose winner no longer holds the name, or is not mounted, as stale and changes nothing", async () => {
    await skill(join(root, "workspaces", "work", "skills"), "digest");
    await skill(join(root, "workspaces", "life", "skills"), "digest");
    await rm(join(root, "workspaces", "work", "skills", "digest"), { recursive: true });
    const gone = resolveNamedItems(settle("work"), engineDir, "skills");
    expect(gone.items.map((item) => [item.name, item.layer])).toEqual([["digest", "life"]]);
    expect(gone.staleSettled).toEqual([{ kind: "skills", name: "digest", winner: "work" }]);
    const unmounted = resolveNamedItems(settle("travel"), engineDir, "skills");
    expect(unmounted.staleSettled).toEqual([{ kind: "skills", name: "digest", winner: "travel" }]);
    expect(unmounted.items[0]).toMatchObject({ layer: "life" });
  });

  it("ignores a record of another kind", async () => {
    await holdDigestEverywhere();
    const resolved = resolveNamedItems(settle("work", "digest", "personas"), engineDir, "skills");
    expect(resolved.clashes[0].settled).toBeUndefined();
    expect(resolved.staleSettled).toBeUndefined();
  });

  it("does not refuse creating an item on a settled name", async () => {
    await skill(join(root, "workspaces", "work", "skills"), "garden");
    await skill(join(root, "workspaces", "life", "skills"), "garden");
    expect(checkNameFree(settle("work", "garden"), "skills", "garden", "life")).toEqual({
      name: "garden",
      workspaces: ["work", "life"],
      winner: "work",
      settled: true,
    });
  });

  it("names the settling command in the refusal", async () => {
    await skill(join(root, "workspaces", "work", "skills"), "garden");
    expect(() => checkNameFree(instance, "skills", "garden", "life")).toThrow('settle-clash {"kind":"skills","name":"garden"');
  });
});

describe("the remaining kinds", () => {
  async function file(path: string, text = "text\n"): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text, "utf-8");
  }

  it("replaces an engine persona by a workspace persona of the same name and adds a new one", async () => {
    await file(join(engineDir, "domains", "it", "personas", "architect.md"));
    await file(join(engineDir, "domains", "it", "personas", "README.md"));
    await file(join(root, "workspaces", "work", "personas", "architect.md"));
    await file(join(root, "workspaces", "life", "personas", "gardener.md"));
    const resolved = resolveNamedItems(instance, engineDir, "personas");
    expect(resolved.items.map((item) => [item.name, item.layer, item.replaces])).toEqual([
      ["architect", "work", [ENGINE_LAYER]],
      ["gardener", "life", []],
    ]);
    expect(resolved.items[0].file).toBe(join(root, "workspaces", "work", "personas", "architect.md"));
    expect(layerWriteTarget(instance, "personas", { workspace: "life" }).path).toBe(join(root, "workspaces", "life", "personas"));
  });

  it("reports a design system two workspaces hold as a clash that a settled record decides", async () => {
    await file(join(root, "workspaces", "work", "design-systems", "shop", "tokens.json"));
    await file(join(root, "workspaces", "life", "design-systems", "shop", "tokens.json"));
    expect(resolveNamedItems(instance, engineDir, "design-systems").clashes).toEqual([{ name: "shop", workspaces: ["work", "life"], winner: "life" }]);
    const settled: LoadedInstance = { ...instance, settledClashes: [{ kind: "design-systems", name: "shop", winner: "work" }] };
    const resolved = resolveNamedItems(settled, engineDir, "design-systems");
    expect(resolved.clashes).toEqual([{ name: "shop", workspaces: ["work", "life"], winner: "work", settled: true }]);
    expect(resolved.items[0].dir).toBe(join(root, "workspaces", "work", "design-systems", "shop"));
    expect(() => checkNameFree(instance, "design-systems", "shop", "life")).toThrow(LayerClashError);
  });

  it("lists the root's old location and the workspaces for a kind the engine does not ship, and the root's folder in legacy mode", async () => {
    expect(layersOf(instance, engineDir, "design-systems").map((layer) => layer.name)).toEqual([ROOT_LAYER, "work", "life"]);
    expect(layersOf(legacyInstance(root, "it"), root, "design-systems")).toEqual([{ name: ENGINE_LAYER, path: join(root, "domains", "it", "design-systems") }]);
  });

  it("returns eval rows of the engine and two workspaces in reading order, never replacing", async () => {
    await file(join(engineDir, "domains", "it", "evals", "rows", "b-row.yaml"));
    await file(join(engineDir, "domains", "it", "evals", "rows", "a-row.yaml"));
    await file(join(root, "workspaces", "work", "evals", "rows", "own.yaml"));
    await file(join(root, "workspaces", "life", "evals", "rows", "other.yaml"));
    await file(join(root, "workspaces", "life", "evals", "rows", "notes.md"));
    const layers = readEntryFiles(instance, engineDir, "eval-rows");
    expect(layers.map((layer) => [layer.name, layer.files.map((entry) => entry.slice(layer.path.length + 1))])).toEqual([
      [ENGINE_LAYER, ["a-row.yaml", "b-row.yaml"]],
      ["work", ["own.yaml"]],
      ["life", ["other.yaml"]],
    ]);
    expect(layerWriteTarget(instance, "eval-rows").path).toBe(join(root, "workspaces", "work", "evals", "rows"));
  });
});
