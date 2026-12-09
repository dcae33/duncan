import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Runner } from "../release/archive";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";
import { UnknownWorkspaceError } from "../workspaces/resolve";
import { ToolPackagesError, applyToolPackages, planToolPackages } from "../workspaces/tool-packages";

let root: string;
let workspaceDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "tool-packages-"));
  await initWorkspace(root, { name: "main", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "home", sphere: "life", boundary: "may-sync" });
  workspaceDir = join(root, "workspaces", "main");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const instance = () => loadInstance(root, "it");
const exists = (path: string) => stat(path).then(() => true, () => false);

interface Call {
  command: string;
  args: string[];
  cwd?: string;
}

/** A package manager that records its calls and writes what a real one would: declared packages and their folders. */
function standIn(options: { fail?: { status: number | null; stderr: string } } = {}): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = (command, args, runOptions) => {
    calls.push({ command, args, cwd: runOptions?.cwd });
    if (options.fail) return { status: options.fail.status, stdout: "", stderr: options.fail.stderr };
    const cwd = runOptions?.cwd as string;
    const file = join(cwd, "package.json");
    const manifest = JSON.parse(readFileSync(file, "utf-8"));
    const saved = args.includes("--save") ? args.slice(args.indexOf("--save") + 1).filter((entry) => !entry.startsWith("--")) : [];
    for (const entry of saved) {
      const at = entry.lastIndexOf("@");
      const name = at > 0 ? entry.slice(0, at) : entry;
      manifest.dependencies[name] = at > 0 ? entry.slice(at + 1) : "^2.0.0";
    }
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(cwd, "package-lock.json"), `${JSON.stringify({ lockfileVersion: 3, packages: {} })}\n`);
    for (const name of Object.keys(manifest.dependencies)) {
      mkdirSync(join(cwd, "node_modules", name), { recursive: true });
      writeFileSync(join(cwd, "node_modules", name, "package.json"), JSON.stringify({ name, version: "2.3.4" }));
    }
    return { status: 0, stdout: "added packages", stderr: "" };
  };
  return { run, calls };
}

describe("planToolPackages", () => {
  it("names the file, the command and the ignore case for a workspace with no package file and no ignore file", async () => {
    const plan = planToolPackages(instance(), { workspace: "main" });
    expect(plan).toEqual({
      status: "dry-run",
      workspace: "main",
      dir: workspaceDir,
      packageFile: { path: join(workspaceDir, "package.json"), exists: false },
      lockFile: { path: join(workspaceDir, "package-lock.json"), exists: false },
      declared: {},
      adding: [],
      command: ["npm", "install", "--no-audit", "--no-fund"],
      cwd: workspaceDir,
      ignore: "would-create",
    });
    expect(await exists(join(workspaceDir, "package.json"))).toBe(false);
    expect(await exists(join(workspaceDir, "node_modules"))).toBe(false);
  });

  it("uses the default workspace when none is named and saves the packages to add", () => {
    const plan = planToolPackages(instance(), { add: ["sample-kit@^1.2.0", "@scope/other-kit"] });
    expect(plan.workspace).toBe("main");
    expect(plan.adding).toEqual(["sample-kit@^1.2.0", "@scope/other-kit"]);
    expect(plan.command).toEqual(["npm", "install", "--save", "sample-kit@^1.2.0", "@scope/other-kit", "--no-audit", "--no-fund"]);
  });

  it("reports what the package file declares", async () => {
    await writeFile(join(workspaceDir, "package.json"), JSON.stringify({ name: "main-tools", dependencies: { "sample-kit": "^1.0.0" } }));
    const plan = planToolPackages(instance(), { workspace: "main" });
    expect(plan.packageFile.exists).toBe(true);
    expect(plan.declared).toEqual({ "sample-kit": "^1.0.0" });
  });

  it("refuses an unknown workspace", () => {
    expect(() => planToolPackages(instance(), { workspace: "nowhere" })).toThrow(UnknownWorkspaceError);
  });

  it.each([
    ["an option", "--global"],
    ["an option after a name", "-g"],
    ["a relative path", "./local-kit"],
    ["a parent path", "../local-kit"],
    ["an absolute path", "/tmp/local-kit"],
    ["an address", "https://example.com/kit.tgz"],
    ["a git address", "git+ssh://example.com/kit.git"],
    ["a colon", "file:local-kit"],
    ["a slash outside the scope form", "scope/kit"],
    ["a space", "sample-kit @1.0.0"],
    ["a version with a colon", "sample-kit@git:x"],
    ["an upper-case name", "Sample-Kit"],
    ["an empty name", ""],
  ])("refuses a package name that is %s", (_label, name) => {
    expect(() => planToolPackages(instance(), { workspace: "main", add: [name] })).toThrow(ToolPackagesError);
  });
});

describe("applyToolPackages", () => {
  it("names the lock file as absent in the dry run, present after the apply and found by a second dry run, writing none itself", async () => {
    expect(planToolPackages(instance(), { workspace: "main" }).lockFile).toEqual({ path: join(workspaceDir, "package-lock.json"), exists: false });

    const throughout: boolean[] = [];
    const { run } = standIn();
    const watching: Runner = (command, args, options) => {
      throughout.push(existsSync(join(workspaceDir, "package-lock.json")));
      return run(command, args, options);
    };
    const answer = await applyToolPackages(instance(), { workspace: "main" }, { run: watching });

    expect(throughout).toEqual([false]);
    expect(answer.lockFile).toEqual({ path: join(workspaceDir, "package-lock.json"), exists: true });
    expect(planToolPackages(instance(), { workspace: "main" }).lockFile.exists).toBe(true);
  });

  it("answers an applied run whose package manager wrote no lock file with exists false", async () => {
    const run: Runner = (_command, _args, options) => {
      writeFileSync(join(options?.cwd as string, "package.json"), `${JSON.stringify({ name: "main-tools", private: true, dependencies: {} })}\n`);
      return { status: 0, stdout: "", stderr: "" };
    };
    expect((await applyToolPackages(instance(), { workspace: "main" }, { run })).lockFile.exists).toBe(false);
  });

  it("makes the package file and the ignore file, calls the package manager once in the workspace and reads back the versions", async () => {
    const { run, calls } = standIn();
    const answer = await applyToolPackages(instance(), { workspace: "main", add: ["sample-kit@^2.0.0"] }, { run });

    expect(calls).toEqual([{ command: "npm", args: ["install", "--save", "sample-kit@^2.0.0", "--no-audit", "--no-fund"], cwd: workspaceDir }]);
    expect(answer).toMatchObject({
      status: "installed",
      workspace: "main",
      packageFile: { exists: true },
      lockFile: { path: join(workspaceDir, "package-lock.json"), exists: true },
      declared: { "sample-kit": "^2.0.0" },
      adding: ["sample-kit@^2.0.0"],
      ignore: "created",
      installed: [{ name: "sample-kit", version: "2.3.4" }],
    });
    expect(await readFile(join(workspaceDir, ".gitignore"), "utf-8")).toBe("node_modules/\n");
  });

  it("writes the package file with exactly a name, private true and empty dependencies before the package manager runs", async () => {
    let seen = "";
    const run: Runner = (_command, _args, options) => {
      seen = readFileSync(join(options?.cwd as string, "package.json"), "utf-8");
      return { status: 0, stdout: "", stderr: "" };
    };
    const answer = await applyToolPackages(instance(), { workspace: "main" }, { run });
    expect(JSON.parse(seen)).toEqual({ name: "main-tools", private: true, dependencies: {} });
    expect(Object.keys(JSON.parse(seen))).toEqual(["name", "private", "dependencies"]);
    expect(answer.installed).toEqual([]);
  });

  it("leaves an existing package file to the package manager", async () => {
    const original = `${JSON.stringify({ name: "custom", private: true, scripts: { x: "y" }, dependencies: { "sample-kit": "^1.0.0" } }, null, 4)}\n`;
    await writeFile(join(workspaceDir, "package.json"), original);
    let seen = "";
    const run: Runner = (_command, _args, options) => {
      seen = readFileSync(join(options?.cwd as string, "package.json"), "utf-8");
      return { status: 0, stdout: "", stderr: "" };
    };
    const answer = await applyToolPackages(instance(), { workspace: "main" }, { run });
    expect(seen).toBe(original);
    expect(await readFile(join(workspaceDir, "package.json"), "utf-8")).toBe(original);
    expect(answer.declared).toEqual({ "sample-kit": "^1.0.0" });
    expect(answer.installed).toEqual([{ name: "sample-kit", version: null }]);
  });

  it("runs a second time without changing what the first made", async () => {
    const { run, calls } = standIn();
    await applyToolPackages(instance(), { workspace: "main", add: ["sample-kit"] }, { run });
    const manifest = await readFile(join(workspaceDir, "package.json"), "utf-8");
    const second = await applyToolPackages(instance(), { workspace: "main" }, { run });
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toEqual(["install", "--no-audit", "--no-fund"]);
    expect(await readFile(join(workspaceDir, "package.json"), "utf-8")).toBe(manifest);
    expect(second.ignore).toBe("present");
    expect(second.installed).toEqual([{ name: "sample-kit", version: "2.3.4" }]);
  });

  it("reads the version of a scoped package", async () => {
    const { run } = standIn();
    const answer = await applyToolPackages(instance(), { workspace: "main", add: ["@scope/other-kit@1.0.0"] }, { run });
    expect(answer.installed).toEqual([{ name: "@scope/other-kit", version: "2.3.4" }]);
  });

  describe("the ignore rule", () => {
    it("is added to a file that lacks it and keeps every other line", async () => {
      await writeFile(join(workspaceDir, ".gitignore"), "*.log\n.env");
      const answer = await applyToolPackages(instance(), { workspace: "main" }, { run: standIn().run });
      expect(answer.ignore).toBe("added");
      expect(await readFile(join(workspaceDir, ".gitignore"), "utf-8")).toBe("*.log\n.env\nnode_modules/\n");
    });

    it.each(["node_modules/\n", "# machine data\n/node_modules\n*.log\n", "node_modules"])("leaves a file that has it byte for byte (%j)", async (text) => {
      await writeFile(join(workspaceDir, ".gitignore"), text);
      const plan = planToolPackages(instance(), { workspace: "main" });
      expect(plan.ignore).toBe("present");
      const answer = await applyToolPackages(instance(), { workspace: "main" }, { run: standIn().run });
      expect(answer.ignore).toBe("present");
      expect(await readFile(join(workspaceDir, ".gitignore"), "utf-8")).toBe(text);
    });

    it("is named by the dry run for each of the three cases", async () => {
      expect(planToolPackages(instance(), { workspace: "main" }).ignore).toBe("would-create");
      await writeFile(join(workspaceDir, ".gitignore"), "*.log\n");
      expect(planToolPackages(instance(), { workspace: "main" }).ignore).toBe("would-add");
      await writeFile(join(workspaceDir, ".gitignore"), "node_modules/\n");
      expect(planToolPackages(instance(), { workspace: "main" }).ignore).toBe("present");
    });
  });

  it("fails with the last lines of the package manager when it fails", async () => {
    const { run, calls } = standIn({ fail: { status: 1, stderr: `${Array.from({ length: 30 }, (_value, index) => `line ${index + 1}`).join("\n")}\nnpm error network unreachable` } });
    const failure = await applyToolPackages(instance(), { workspace: "main", add: ["sample-kit"] }, { run }).catch((error) => error);
    expect(failure).toBeInstanceOf(ToolPackagesError);
    expect(failure.message).toContain("npm error network unreachable");
    expect(failure.message).toContain("line 30");
    expect(failure.message).not.toContain("line 1\n");
    expect(calls).toHaveLength(1);
  });

  it("says so when the package manager cannot be started", async () => {
    const { run } = standIn({ fail: { status: null, stderr: "spawnSync npm ENOENT" } });
    await expect(applyToolPackages(instance(), { workspace: "main" }, { run })).rejects.toThrow(/could not be started.*ENOENT/s);
  });

  it("refuses a bad name or an unknown workspace before writing or running anything", async () => {
    const { run, calls } = standIn();
    await expect(applyToolPackages(instance(), { workspace: "main", add: ["--global"] }, { run })).rejects.toThrow(ToolPackagesError);
    await expect(applyToolPackages(instance(), { workspace: "nowhere", add: ["sample-kit"] }, { run })).rejects.toThrow(UnknownWorkspaceError);
    expect(calls).toEqual([]);
    expect(await exists(join(workspaceDir, "package.json"))).toBe(false);
    expect(await exists(join(workspaceDir, ".gitignore"))).toBe(false);
  });
});
