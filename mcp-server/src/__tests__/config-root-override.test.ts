import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT_OVERRIDE_ENV, commandEngine, commandEngineDir, detectRootDir, instanceDirs, loadSettings, resolveEngineDir, resolveRootDir, rootDirs } from "../config-root";
import { loadInstance } from "../workspaces/instance";

let other: string;
let unmarked: string;
const walk = (): string => "/walked/root";
const warnings: string[] = [];
const warn = (message: string): void => {
  warnings.push(message);
};

beforeEach(async () => {
  other = await mkdtemp(join(tmpdir(), "root-override-"));
  await mkdir(join(other, "domains"));
  unmarked = await mkdtemp(join(tmpdir(), "root-unmarked-"));
  warnings.length = 0;
});
afterEach(async () => {
  await rm(other, { recursive: true, force: true });
  await rm(unmarked, { recursive: true, force: true });
});

describe("the root override", () => {
  it("is named DUNCAN_ROOT", () => {
    expect(ROOT_OVERRIDE_ENV).toBe("DUNCAN_ROOT");
  });

  it("wins over the file's rootDir and the upward walk", () => {
    expect(resolveRootDir(other, "/from/config.json", walk, warn)).toBe(other);
    expect(resolveRootDir(other, null, walk, warn)).toBe(other);
    expect(resolveRootDir(` ${other} `, undefined, walk, warn)).toBe(other);
    expect(warnings).toEqual([]);
  });

  it("accepts any of the root markers the upward walk looks for", async () => {
    await writeFile(join(unmarked, "CLAUDE.md"), "", "utf-8");
    expect(resolveRootDir(unmarked, null, walk, warn)).toBe(unmarked);
    await rm(join(unmarked, "CLAUDE.md"));
    await mkdir(join(unmarked, ".ai"));
    expect(resolveRootDir(unmarked, null, walk, warn)).toBe(unmarked);
    expect(warnings).toEqual([]);
  });

  it("falls back silently when unset or empty", () => {
    for (const unset of [undefined, "", "   "]) {
      expect(resolveRootDir(unset, "/from/config.json", walk, warn)).toBe("/from/config.json");
      expect(resolveRootDir(unset, null, walk, warn)).toBe("/walked/root");
    }
    expect(warnings).toEqual([]);
  });

  it("refuses a set value that is not a marked directory, with one warning, and falls back", async () => {
    const file = join(other, "a-file");
    await writeFile(file, "", "utf-8");
    // A domains file is not the domains/ directory.
    await writeFile(join(unmarked, "domains"), "", "utf-8");
    for (const unusable of [join(other, "does-not-exist"), file, unmarked]) {
      warnings.length = 0;
      expect(resolveRootDir(unusable, "/from/config.json", walk, warn)).toBe("/from/config.json");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("ignoring DUNCAN_ROOT");
      expect(warnings[0]).toContain(unusable);
      warnings.length = 0;
      expect(resolveRootDir(unusable, null, walk, warn)).toBe("/walked/root");
      expect(warnings).toHaveLength(1);
    }
  });

  it("carries the projects and codebases directories with it", () => {
    const root = resolveRootDir(other, "/from/config.json", walk);
    expect(rootDirs(root, "it")).toEqual({
      projectsDir: join(other, "domains", "it", "projects"),
      codebasesDir: join(other, "codebases"),
    });
  });

  it("is what config.ts resolves its root through, ahead of the file and the walk", () => {
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(source).toContain("resolveRootDir(process.env[ROOT_OVERRIDE_ENV], engineFile.rootDir as string | null | undefined,");
    expect(source).toContain("...rootDirs(rootDir, domain)");
    // The soft cap keeps its own resolution, untouched.
    expect(source).toContain("resolveContextSoftCap(\n      overrides.contextSoftCap,\n      process.env[CONTEXT_SOFT_CAP_ENV],\n    )");
  });
});

describe("the instance case", () => {
  async function mountTwo(root: string): Promise<void> {
    for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
      await mkdir(join(root, "workspaces", name), { recursive: true });
      await writeFile(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
    }
    await writeFile(
      join(root, "instance.yaml"),
      "version: 1\ndefault: life\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
      "utf-8",
    );
  }

  it("takes a root holding instance.yaml as a root, like one holding CLAUDE.md", async () => {
    await writeFile(join(unmarked, "instance.yaml"), "version: 1\n", "utf-8");
    expect(resolveRootDir(unmarked, null, walk, warn)).toBe(unmarked);
    expect(warnings).toEqual([]);
  });

  it("exposes the instance and the mounted workspaces, with projectsDir the default workspace's projects folder", async () => {
    await mountTwo(other);
    const dirs = instanceDirs(loadInstance(other, "it"));
    expect(dirs.instance.mode).toBe("instance");
    expect(dirs.workspaces.map((ws) => [ws.name, ws.boundary, ws.isDefault])).toEqual([
      ["work", "never-leaves", false],
      ["life", "may-sync", true],
    ]);
    expect(dirs.projectsDir).toBe(join(other, "workspaces", "life", "projects"));
    // Codebases stay at the root whatever the workspaces are.
    expect(rootDirs(other, "it").codebasesDir).toBe(join(other, "codebases"));
  });

  it("leaves the legacy values exactly as rootDirs gives them", () => {
    const dirs = instanceDirs(loadInstance(other, "it"));
    expect(dirs.instance.mode).toBe("legacy");
    expect(dirs.projectsDir).toBe(rootDirs(other, "it").projectsDir);
    expect(dirs.workspaces).toHaveLength(1);
    expect(dirs.workspaces[0]).toMatchObject({ name: "main", boundary: "never-leaves", isDefault: true });
  });

  it("is loaded by config.ts after the directories, so the default workspace's folder wins", () => {
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(source.indexOf("...rootDirs(rootDir, domain)")).toBeLessThan(source.indexOf("...instanceDirs(instance)"));
    expect(source).toContain("detectRootDir(resolve(__dirname, \"..\"))");
  });
});

describe("the engine folder", () => {
  async function install(root: string, engine: string): Promise<void> {
    await mkdir(join(root, "workspaces", "main"), { recursive: true });
    await writeFile(join(root, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n", "utf-8");
    await writeFile(
      join(root, "instance.yaml"),
      `version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n${engine}`,
      "utf-8",
    );
  }

  it("is the root when the root holds mcp-server, whatever version instance.yaml names", async () => {
    await mkdir(join(other, "mcp-server"));
    expect(resolveEngineDir(loadInstance(other, "it"))).toBe(other);
    await install(other, "engine:\n  version: 1.3.0\n");
    expect(resolveEngineDir(loadInstance(other, "it"))).toBe(other);
  });

  it("is engine/{version} under a root without mcp-server", async () => {
    await install(other, "engine:\n  version: 1.3.0\n");
    await mkdir(join(other, "engine", "1.3.0"), { recursive: true });
    expect(resolveEngineDir(loadInstance(other, "it"))).toBe(join(other, "engine", "1.3.0"));
  });

  it("is refused, naming the folder looked for, when no version is named", async () => {
    await install(other, "");
    expect(() => resolveEngineDir(loadInstance(other, "it"))).toThrow(
      `Could not find the engine at ${join(other, "engine", "{version}")}: the root has no mcp-server folder and instance.yaml names no engine version.`,
    );
    // A legacy root with no engine is refused the same way.
    expect(() => resolveEngineDir(loadInstance(unmarked, "it"))).toThrow(join(unmarked, "engine", "{version}"));
  });

  it("is refused, naming the folder looked for, when the version's folder is missing", async () => {
    await install(other, "engine:\n  version: 1.3.0\n");
    await mkdir(join(other, "engine", "1.2.0"), { recursive: true });
    expect(() => resolveEngineDir(loadInstance(other, "it"))).toThrow(
      `Could not find the engine at ${join(other, "engine", "1.3.0")}: the root has no mcp-server folder and that folder does not exist.`,
    );
  });

  it("is resolved by config.ts from the loaded instance", () => {
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(source).toContain("get engineDir() {\n      return resolveEngineDir(instance);");
  });
});

describe("the upward walk", () => {
  it("returns the install from deep inside its engine folder, even when the engine carries a root marker", async () => {
    await writeFile(join(other, "instance.yaml"), "version: 1\n", "utf-8");
    const engine = join(other, "engine", "1.3.0");
    await mkdir(join(engine, "mcp-server", "dist"), { recursive: true });
    await writeFile(join(engine, "CLAUDE.md"), "", "utf-8");
    expect(detectRootDir(join(engine, "mcp-server", "dist"))).toBe(other);
    expect(detectRootDir(join(engine, "mcp-server"))).toBe(other);
  });

  it("returns a single-root tree as before", async () => {
    await writeFile(join(other, "CLAUDE.md"), "", "utf-8");
    await mkdir(join(other, "mcp-server", "dist"), { recursive: true });
    expect(detectRootDir(join(other, "mcp-server", "dist"))).toBe(other);
  });

  it("changes nothing for a folder merely named engine with no instance.yaml above it", async () => {
    const engine = join(other, "engine", "1.3.0");
    await mkdir(join(engine, "mcp-server"), { recursive: true });
    await writeFile(join(engine, "CLAUDE.md"), "", "utf-8");
    await writeFile(join(other, "CLAUDE.md"), "", "utf-8");
    expect(detectRootDir(join(engine, "mcp-server"))).toBe(engine);
  });

  it("is still overridden by DUNCAN_ROOT", async () => {
    await writeFile(join(unmarked, "instance.yaml"), "version: 1\n", "utf-8");
    const engine = join(unmarked, "engine", "1.3.0");
    await mkdir(engine, { recursive: true });
    await writeFile(join(engine, "CLAUDE.md"), "", "utf-8");
    expect(resolveRootDir(other, null, () => detectRootDir(engine), warn)).toBe(other);
    expect(resolveRootDir(undefined, null, () => detectRootDir(engine), warn)).toBe(unmarked);
  });
});

describe("the settings file", () => {
  const write = (path: string, content: string): Promise<void> => writeFile(path, content, "utf-8");

  it("is the root's own file in an install, and the engine's file is not read for it", async () => {
    await mkdir(join(other, "engine", "1.0.0", "mcp-server"), { recursive: true });
    await write(join(other, "engine", "1.0.0", "mcp-server", "config.json"), '{"contextSoftCap": 111, "domain": "engine"}');
    await write(join(other, "config.json"), '{"contextSoftCap": 222}');
    expect(loadSettings(other)).toEqual({ contextSoftCap: 222 });
  });

  it("reads the engine's file in the single-root layout, with the root's key winning per key", async () => {
    await mkdir(join(other, "mcp-server"));
    await write(join(other, "mcp-server", "config.json"), '{"domain": "it", "contextSoftCap": 111, "heavyHeadroomMb": 512}');
    expect(loadSettings(other)).toEqual({ domain: "it", contextSoftCap: 111, heavyHeadroomMb: 512 });
    await write(join(other, "config.json"), '{"contextSoftCap": 222}');
    expect(loadSettings(other)).toEqual({ domain: "it", contextSoftCap: 222, heavyHeadroomMb: 512 });
  });

  it("gives the defaults for a missing or unreadable file", async () => {
    expect(loadSettings(other)).toEqual({});
    await write(join(other, "config.json"), "{not json");
    expect(loadSettings(other)).toEqual({});
    await rm(join(other, "config.json"));
    await mkdir(join(other, "config.json"));
    expect(loadSettings(other)).toEqual({});
    await rm(join(other, "config.json"), { recursive: true });
    await write(join(other, "config.json"), "[1, 2]");
    expect(loadSettings(other)).toEqual({});
  });

  it("ignores rootDir, which only helps find the root", async () => {
    await write(join(other, "config.json"), '{"rootDir": "/elsewhere", "domain": "ops"}');
    expect(loadSettings(other)).toEqual({ domain: "ops" });
  });

  it("is loaded by config.ts through the resolved root", () => {
    const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");
    expect(source).toContain("loadSettings(rootDir)");
  });
});

describe("the engine folder a command sits in", () => {
  const commandIn = (engine: string): string => join(engine, "mcp-server", "dist", "cli.js");

  it("is two folders above dist/cli.js", () => {
    expect(commandEngineDir(commandIn("/somewhere/engine/1.3.0"))).toBe("/somewhere/engine/1.3.0");
  });

  it("lies in the root's engine folder for a command inside it, under the version folder's name", () => {
    expect(commandEngine(commandIn(join(other, "engine", "1.3.0")), other)).toEqual({
      engineDir: join(other, "engine", "1.3.0"),
      inRootEngineFolder: true,
      name: "1.3.0",
    });
  });

  it("does not lie in the root's engine folder for a checkout pointed at another root", () => {
    const answer = commandEngine(commandIn("/work/checkout"), other);
    expect(answer).toEqual({ engineDir: "/work/checkout", inRootEngineFolder: false, name: "checkout" });
  });

  it("does not lie in the root's engine folder when the root carries the engine itself", () => {
    expect(commandEngine(commandIn(other), other)).toMatchObject({ engineDir: other, inRootEngineFolder: false });
  });

  it("does not take a folder deeper than the root's engine folder or in another root's", () => {
    expect(commandEngine(commandIn(join(other, "engine", "1.3.0", "nested")), other).inRootEngineFolder).toBe(false);
    expect(commandEngine(commandIn(join(unmarked, "engine", "1.3.0")), other).inRootEngineFolder).toBe(false);
  });
});
