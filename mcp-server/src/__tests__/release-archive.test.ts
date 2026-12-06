import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtCommand } from "./helpers/built-command";
import { fingerprint } from "./helpers/install-fixture";
import { makeArchiveInstall, type ArchiveInstall } from "./helpers/archive-fixture";

/**
 * The first success criterion: from an archive of this checkout, unpacked into the engine folder of an
 * empty folder, an install is made and used, started from the command inside that engine folder with no
 * root override, no checkout and no package feed.
 */

let install: ArchiveInstall;
let before: string[];

beforeAll(async () => {
  builtCommand();
  install = await makeArchiveInstall("release-archive-");
  before = fingerprint(install.engineDir);
}, 180_000);
afterAll(() => install.cleanup());

describe("an install made from an archive", () => {
  it("holds the built command and the packages and no source and no development package", () => {
    const mcp = join(install.engineDir, "mcp-server");
    expect(existsSync(join(mcp, "dist", "cli.js"))).toBe(true);
    expect(existsSync(join(mcp, "node_modules", "yaml"))).toBe(true);
    for (const missing of ["src", "tsconfig.json", "jest.config.cjs", "node_modules/jest", "node_modules/typescript", "node_modules/ts-jest"]) {
      expect(existsSync(join(mcp, missing))).toBe(false);
    }
  });

  it("is engine-verified as equal to its record before anything runs", () => {
    expect(install.run("engine-verify")).toMatchObject({ compared: true, equal: true, missing: [], changed: [], added: [] });
  }, 120_000);

  it("is made an install by install-init, and workspaces reports the engine in its own folder with the release it carries", () => {
    expect(install.run("install-init", { name: "main", boundary: "never-leaves" })).toMatchObject({ root: install.root, workspace: "main" });
    const report = install.run("workspaces");
    expect(report.engine).toEqual({ dir: install.engineDir, version: install.version, layout: "own-folder", release: { version: install.version, commit: "checkout" } });
  }, 120_000);

  it("creates and lists a project once the first-run state is complete", () => {
    install.run("setup", { action: "complete" });
    install.run("init", { name: "garden", vision: "Grow things.", stack: "soil" });
    expect(install.run("where", { project: "garden" })).toMatchObject({ workspace: "main", path: "workspaces/main/projects/garden" });
    expect(install.run("workspaces").workspaces[0]).toMatchObject({ name: "main", projects: 1 });
  }, 120_000);

  it("gives the same answers through the launcher", () => {
    const launcher = join(install.root, "duncan");
    for (const [command, input] of [["workspaces", {}], ["where", { project: "garden" }]] as const) {
      const result = spawnSync(launcher, [command, JSON.stringify(input)], { cwd: tmpdir(), encoding: "utf-8", env: install.environment() });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(install.run(command, input));
    }
    expect(readFileSync(launcher, "utf-8")).toContain("instance.yaml");
  }, 120_000);

  it("generates the host files into the root and leaves the engine folder as it was unpacked", () => {
    install.run("gen-init-files");
    install.run("sync-wrappers");
    expect(readFileSync(join(install.root, "AGENTS.md"), "utf-8")).toContain(`engine/${install.version}/`);
    expect(fingerprint(install.engineDir)).toEqual(before);
    expect(install.run("engine-verify")).toMatchObject({ equal: true });
  }, 120_000);

  it("holds no init file and no command wrapper in the engine folder, and the root has its own with wrappers pointing into the engine folder's playbooks", () => {
    for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", join(".github", "copilot-instructions.md"), join(".claude", "skills"), join(".cursor", "commands"), join(".gemini", "commands")]) {
      expect({ path, inEngine: existsSync(join(install.engineDir, path)) }).toEqual({ path, inEngine: false });
      expect({ path, atRoot: existsSync(join(install.root, path)) }).toEqual({ path, atRoot: true });
    }
    for (const path of [join(".claude", "skills", "catchup", "SKILL.md"), join(".cursor", "commands", "catchup.md"), join(".gemini", "commands", "catchup.toml")]) {
      expect(readFileSync(join(install.root, path), "utf-8")).toContain(`engine/${install.version}/domains/it/playbooks/catchup/SKILL.md`);
    }
    expect(existsSync(join(install.engineDir, "domains", "it", "playbooks", "catchup", "SKILL.md"))).toBe(true);
    expect(existsSync(join(install.engineDir, ".claude", "hooks"))).toBe(true);
  }, 120_000);
});
