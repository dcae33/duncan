import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import { ROOT_LAYER, layersOf, resolveNamedItems } from "../workspaces/layers";
import { readClassifier, waitingOfKind, waitingPaths } from "../workspaces/old-locations";

/** What waits in an old location, on temporary folders. Nothing here may write. */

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

const MANIFEST = [
  "version: 1",
  "engine:",
  '  - "domains/it/evals/rows/**"',
  "instance:",
  '  - "domains/it/design-systems/**"',
  '  - "domains/it/benchmarks/configs/calibration-*.yaml"',
  "neutralized: []",
  "",
].join("\n");

async function listing(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true })).sort();
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "workspace-old-locations-"));
  root = join(base, "install");
  engineDir = join(root, "engine", "1.0.0");
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("second")] };
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("an install with an engine folder of its own", () => {
  it("finds a design system in the old location, reports it waiting, and lets a workspace one replace it", async () => {
    await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
    await file(join(root, "workspaces", "work", "design-systems", "shop", "tokens.json"));
    await file(join(root, "domains", "it", "design-systems", "acme", "tokens.json"));
    expect(layersOf(instance, engineDir, "design-systems")[0].name).toBe(ROOT_LAYER);
    const resolved = resolveNamedItems(instance, engineDir, "design-systems");
    expect(resolved.items.map((item) => [item.name, item.layer, item.replaces])).toEqual([
      ["acme", ROOT_LAYER, []],
      ["shop", "work", [ROOT_LAYER]],
    ]);
    expect(resolved.clashes).toEqual([]);
    expect(waitingOfKind(instance, engineDir, "design-systems")).toEqual({
      items: ["domains/it/design-systems/acme", "domains/it/design-systems/shop"],
    });
  });

  it("counts the learned section of the root's conventions file as waiting, and nothing for a bare file", async () => {
    await file(join(root, "domains", "it", "conventions.md"), "# Base\n");
    expect(waitingOfKind(instance, engineDir, "conventions")).toEqual({ items: [] });
    await file(join(root, "domains", "it", "conventions.md"), "# Base\n\n## Learned Conventions\n\n- a rule <!-- added: 2026-01-02 -->\n");
    expect(waitingOfKind(instance, engineDir, "conventions")).toEqual({ items: ["domains/it/conventions.md"] });
  });
});

describe("a single-root tree", () => {
  it("claims the paths the manifest classes as instance and not a shipped row", async () => {
    await file(join(root, "engine-manifest.yaml"), MANIFEST);
    await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
    await file(join(root, "domains", "it", "evals", "rows", "shipped.yaml"));
    const legacy = legacyInstance(root, "it");
    const classify = readClassifier(root);
    expect(waitingOfKind(legacy, root, "design-systems", classify)).toEqual({ items: ["domains/it/design-systems/shop"] });
    expect(waitingOfKind(legacy, root, "eval-rows", classify)).toEqual({ items: [], cannotTell: true });
    const paths = ["domains/it/benchmarks/configs/calibration-a.yaml", "domains/it/benchmarks/configs/shipped.yaml"];
    expect(waitingPaths(legacy, root, classify, paths, "domains/it/benchmarks/configs/calibration-probe.yaml")).toEqual({
      items: ["domains/it/benchmarks/configs/calibration-a.yaml"],
    });
  });

  it("claims nothing and says so with no manifest", async () => {
    await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
    const legacy = legacyInstance(root, "it");
    expect(readClassifier(root)).toBeUndefined();
    expect(waitingOfKind(legacy, root, "design-systems", readClassifier(root))).toEqual({ items: [], cannotTell: true });
  });

  it("writes no file", async () => {
    await file(join(root, "engine-manifest.yaml"), MANIFEST);
    await file(join(root, "domains", "it", "design-systems", "shop", "tokens.json"));
    const before = await listing(base);
    waitingOfKind(legacyInstance(root, "it"), root, "design-systems", readClassifier(root));
    waitingOfKind(instance, engineDir, "conventions");
    expect(await listing(base)).toEqual(before);
  });
});
