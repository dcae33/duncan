import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// retire -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { retireSkill, retireSkillInInstance, archiveFile } from "../self-improving/retire";
import { splitFrontmatter } from "../self-improving/metadata";
import { applyInInstance } from "../self-improving/workspace-apply";
import { syncWrappers } from "../self-improving/skill-wrappers";
import { fileExists } from "../utils/files";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import { RETIRED_MARKER, resolveNamedItems } from "../workspaces/layers";

describe("retire", () => {
  let skillsDir: string;

  beforeEach(async () => {
    skillsDir = await mkdtemp(join(tmpdir(), "si-retire-"));
  });
  afterEach(async () => {
    await rm(skillsDir, { recursive: true, force: true });
  });

  async function writeSkill(name: string): Promise<string> {
    const dir = join(skillsDir, name);
    await mkdir(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    await writeFile(
      file,
      ["---", "name: " + name, "dedup-key: skill:" + name, "---", "# " + name + "\n\nOriginal body.\n"].join("\n"),
      "utf-8",
    );
    return file;
  }

  it("archives the skill (preserved, marked retired) and clears the active path", async () => {
    const file = await writeSkill("port-check");
    const result = await retireSkill(file, {
      approved: true,
      date: "2026-06-09",
      reason: "merged into skill:port",
    });

    // Active path no longer holds the skill.
    expect(await fileExists(file)).toBe(false);

    // Archived copy exists, preserved and marked retired.
    const archivedFile = join(result.archivedTo, "SKILL.md");
    expect(await fileExists(archivedFile)).toBe(true);
    const split = splitFrontmatter(await readFile(archivedFile, "utf-8"));
    expect(split.frontmatter["retired"]).toBe(true);
    expect(split.frontmatter["retired-on"]).toBe("2026-06-09");
    expect(split.frontmatter["retired-reason"]).toBe("merged into skill:port");
    expect(split.frontmatter["name"]).toBe("port-check"); // original frontmatter preserved
    expect(split.body).toContain("Original body."); // content preserved
  });

  it("archives under _archive by default", async () => {
    const file = await writeSkill("catchup");
    const result = await retireSkill(file, { approved: true, date: "2026-06-09" });
    expect(result.archivedTo).toContain("_archive");
    expect(result.archivedTo).toContain("catchup");
  });

  it("refuses without approval and leaves the skill in place", async () => {
    const file = await writeSkill("keep");
    await expect(retireSkill(file, { approved: false, date: "2026-06-09" })).rejects.toThrow(
      /approv/,
    );
    expect(await fileExists(file)).toBe(true); // untouched
  });
});

describe("archive (single file)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-archive-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("archives a memory file (preserved, marked retired) and clears the active path", async () => {
    const file = join(dir, "fact.md");
    await writeFile(
      file,
      ["---", "dedup-key: pref:x", "source: operator", "---", "the operator prefers X.\n"].join("\n"),
      "utf-8",
    );
    const result = await archiveFile(file, { approved: true, date: "2026-06-15", reason: "stale" });

    expect(await fileExists(file)).toBe(false); // active path cleared
    expect(result.archivedTo).toContain("_archive");
    const archived = await readFile(result.archivedTo, "utf-8");
    const split = splitFrontmatter(archived);
    expect(split.frontmatter["retired"]).toBe(true);
    expect(split.frontmatter["retired-on"]).toBe("2026-06-15");
    expect(split.frontmatter["dedup-key"]).toBe("pref:x"); // preserved
    expect(split.body).toContain("prefers X."); // content preserved
  });

  it("refuses to archive without approval", async () => {
    const file = join(dir, "keep.md");
    await writeFile(file, "no frontmatter\n", "utf-8");
    await expect(archiveFile(file, { approved: false, date: "2026-06-15" })).rejects.toThrow(/approv/);
    expect(await fileExists(file)).toBe(true);
  });
});

describe("retiring a skill in an instance with workspaces", () => {
  const ENGINE_SKILL = "---\nname: digest\ndescription: Daily digest\n---\n# Digest\n";
  let base: string;
  let root: string;
  let engineDir: string;
  let instance: LoadedInstance;

  const enginePlaybook = (name: string) => join(engineDir, "domains", "it", "playbooks", name, "SKILL.md");
  const decay = (target: string) => ({
    type: "decay" as const,
    target,
    change: "unused for a season",
    evidence: [{ kind: "scan-stale", ref: target }],
    dedupKey: "decay:digest",
    confidence: 0.8,
    layer: "product" as const,
  });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "si-retire-instance-"));
    root = join(base, "install");
    engineDir = join(root, "engine", "1.3.0");
    for (const name of ["digest", "catchup"]) {
      await mkdir(join(engineDir, "domains", "it", "playbooks", name), { recursive: true });
      await writeFile(enginePlaybook(name), ENGINE_SKILL.replaceAll("digest", name), "utf-8");
    }
    const workspace = (name: string) => {
      const folder = join(root, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: folder, projectsDir: join(folder, "projects"), personalDir: folder };
    };
    instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("life")] };
    await syncWrappers(root, engineDir, resolveNamedItems(instance, engineDir, "skills"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("takes an engine skill out with a marker in the workspace, removing its wrappers, with the engine unchanged", async () => {
    const result = await retireSkillInInstance(instance, engineDir, "digest", { approved: true, date: "2026-11-16", reason: "unused" });
    const marker = join(root, "workspaces", "work", "skills", "digest", RETIRED_MARKER);
    expect(result).toEqual({ marker, workspace: "work" });
    expect(await readFile(marker, "utf-8")).toBe("retired-on: 2026-11-16\nreason: unused\n");
    expect(resolveNamedItems(instance, engineDir, "skills").items.map((item) => item.name)).toEqual(["catchup"]);
    expect(await fileExists(join(root, ".claude", "skills", "digest", "SKILL.md"))).toBe(false);
    expect(await fileExists(join(root, ".gemini", "commands", "digest.toml"))).toBe(false);
    expect(await readFile(join(root, "assistant", "skills-map.md"), "utf-8")).toContain("- **digest** retired by work on 2026-11-16: unused");
    expect(await readFile(enginePlaybook("digest"), "utf-8")).toBe(ENGINE_SKILL);
  });

  it("archives a workspace's own skill inside that workspace's skills folder", async () => {
    await mkdir(join(root, "workspaces", "life", "skills", "garden"), { recursive: true });
    await writeFile(join(root, "workspaces", "life", "skills", "garden", "SKILL.md"), "---\nname: garden\n---\n# Garden\n", "utf-8");
    const result = await retireSkillInInstance(instance, engineDir, "garden", { approved: true, date: "2026-11-16" });
    expect(result).toEqual({ archivedTo: join(root, "workspaces", "life", "skills", "_archive", "garden"), workspace: "life" });
    expect(resolveNamedItems(instance, engineDir, "skills").items.map((item) => item.name)).toEqual(["catchup", "digest"]);
  });

  it("archives a workspace's changed copy of an engine skill and marks the name, so the engine's does not come back", async () => {
    await mkdir(join(root, "workspaces", "work", "skills", "digest"), { recursive: true });
    await writeFile(join(root, "workspaces", "work", "skills", "digest", "SKILL.md"), ENGINE_SKILL.replace("Daily", "Weekly"), "utf-8");
    const result = await retireSkillInInstance(instance, engineDir, "digest", { approved: true, date: "2026-11-16", reason: "unused" });
    expect(result).toEqual({
      workspace: "work",
      archivedTo: join(root, "workspaces", "work", "skills", "_archive", "digest"),
      marker: join(root, "workspaces", "work", "skills", "digest", RETIRED_MARKER),
    });
    expect(resolveNamedItems(instance, engineDir, "skills").items.map((item) => item.name)).toEqual(["catchup"]);
    expect(await readFile(enginePlaybook("digest"), "utf-8")).toBe(ENGINE_SKILL);
  });

  it("gives the same result through an approved decay proposal naming the engine's playbook path", async () => {
    const result = await applyInInstance(instance, decay(join(root, "domains", "it", "playbooks", "digest", "SKILL.md")), {
      approved: true,
      date: "2026-11-16",
      rootDir: root,
      engineDir,
    });
    const marker = join(root, "workspaces", "work", "skills", "digest", RETIRED_MARKER);
    expect(result.written).toEqual([marker]);
    expect(await readFile(marker, "utf-8")).toBe("retired-on: 2026-11-16\nreason: unused for a season\n");
    expect(await fileExists(join(root, ".claude", "skills", "digest", "SKILL.md"))).toBe(false);
    expect(await readFile(enginePlaybook("digest"), "utf-8")).toBe(ENGINE_SKILL);
  });

  it("refuses without approval, and a name the instance does not have", async () => {
    await expect(retireSkillInInstance(instance, engineDir, "digest", { approved: false, date: "2026-11-16" })).rejects.toThrow(/approv/);
    await expect(retireSkillInInstance(instance, engineDir, "ghost", { approved: true, date: "2026-11-16" })).rejects.toThrow(/no skill "ghost"/);
  });

  it("archives the playbook in legacy mode, as before", async () => {
    const legacyRoot = join(base, "legacy");
    const playbook = join(legacyRoot, "domains", "it", "playbooks", "digest", "SKILL.md");
    await mkdir(join(playbook, ".."), { recursive: true });
    await writeFile(playbook, ENGINE_SKILL, "utf-8");
    const viaInstance = await applyInInstance(legacyInstance(legacyRoot, "it"), decay(playbook), { approved: true, date: "2026-11-16", rootDir: legacyRoot });
    expect(viaInstance.written).toEqual([join(legacyRoot, "domains", "it", "playbooks", "_archive", "digest")]);
    expect(await fileExists(playbook)).toBe(false);
  });
});
