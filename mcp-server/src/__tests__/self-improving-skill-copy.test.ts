import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// skill-copy -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { COPIED_FROM_FINGERPRINT, COPIED_FROM_VERSION, copyEngineSkill } from "../self-improving/skill-copy";
import { splitFrontmatter } from "../self-improving/metadata";
import { contentHash } from "../utils/hash";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import { LayerClashError } from "../workspaces/layers";

/**
 * Copying an engine skill into a workspace before it changes: the whole folder, the two recorded
 * values, nothing copied twice, and the engine folder untouched.
 */

const SKILL = "---\nname: digest\ndescription: Daily digest\nargument-hint: [date]\n---\n# Digest\n\nBody.\n";

let base: string;
let root: string;
let engineDir: string;
let instance: LoadedInstance;

/** Every file under a folder with a hash of its content. */
function fingerprint(dir: string, prefix = ""): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory()
        ? fingerprint(path, `${prefix}${name}/`)
        : [`${prefix}${name} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`];
    });
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "skill-copy-"));
  root = join(base, "install");
  engineDir = join(root, "engine", "1.3.0");
  const skillDir = join(engineDir, "domains", "it", "playbooks", "digest");
  await mkdir(join(skillDir, "references"), { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), SKILL, "utf-8");
  await writeFile(join(skillDir, "references", "format.md"), "# Format\n", "utf-8");
  const workspace = (name: string) => {
    const dir = join(root, "workspaces", name);
    return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
  };
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("life")], engine: { version: "1.3.0" } };
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("copying an engine skill into a workspace", () => {
  it("copies every file of the skill's folder and records the engine version and fingerprint, changing nothing else", async () => {
    const before = fingerprint(engineDir);
    const copy = await copyEngineSkill(instance, engineDir, "digest");
    const copyDir = join(root, "workspaces", "work", "skills", "digest");
    expect(copy).toEqual({ file: join(copyDir, "SKILL.md"), workspace: "work", reason: "default-unscoped", copied: true });
    expect(fingerprint(copyDir).map((line) => line.split(" ")[0])).toEqual(["SKILL.md", "references/format.md"]);
    expect(await readFile(join(copyDir, "references", "format.md"), "utf-8")).toBe("# Format\n");

    const text = await readFile(copy.file, "utf-8");
    expect(splitFrontmatter(text).frontmatter).toMatchObject({ [COPIED_FROM_VERSION]: "1.3.0", [COPIED_FROM_FINGERPRINT]: contentHash(SKILL) });
    const recorded = `${COPIED_FROM_VERSION}: 1.3.0\n${COPIED_FROM_FINGERPRINT}: ${contentHash(SKILL)}\n`;
    expect(text).toBe(SKILL.replace("argument-hint: [date]\n", `argument-hint: [date]\n${recorded}`));
    expect(fingerprint(engineDir)).toEqual(before);
  });

  it("copies nothing the second time and returns the copy", async () => {
    const first = await copyEngineSkill(instance, engineDir, "digest");
    await writeFile(first.file, `${await readFile(first.file, "utf-8")}\nChanged.\n`, "utf-8");
    const second = await copyEngineSkill(instance, engineDir, "digest");
    expect(second).toMatchObject({ file: first.file, copied: false });
    expect(await readFile(second.file, "utf-8")).toContain("Changed.");
  });

  it("copies into the workspace of a scoped project", async () => {
    await mkdir(join(root, "workspaces", "life", "projects", "garden"), { recursive: true });
    const copy = await copyEngineSkill(instance, engineDir, "digest", { scope: { project: "garden" } });
    expect(copy).toMatchObject({ file: join(root, "workspaces", "life", "skills", "digest", "SKILL.md"), workspace: "life", reason: "project" });
  });

  it("follows the clash rule when another workspace already holds the skill", async () => {
    await copyEngineSkill(instance, engineDir, "digest", { scope: { workspace: "life" } });
    await expect(copyEngineSkill(instance, engineDir, "digest")).rejects.toThrow(LayerClashError);
    const accepted = await copyEngineSkill(instance, engineDir, "digest", { replace: true });
    expect(accepted.clash).toEqual({ name: "digest", workspaces: ["work", "life"], winner: "life" });
  });

  it("returns the playbook itself in legacy mode", async () => {
    const legacyRoot = join(base, "legacy");
    await mkdir(join(legacyRoot, "domains", "it", "playbooks", "digest"), { recursive: true });
    await writeFile(join(legacyRoot, "domains", "it", "playbooks", "digest", "SKILL.md"), SKILL, "utf-8");
    const copy = await copyEngineSkill(legacyInstance(legacyRoot, "it"), legacyRoot, "digest");
    expect(copy).toEqual({ file: join(legacyRoot, "domains", "it", "playbooks", "digest", "SKILL.md"), copied: false });
  });
});
