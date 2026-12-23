import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import {
  renderWrapper,
  generateWrapper,
  reconcileWrappers,
  syncWrappers,
  removeWrapper,
  WRAPPER_TARGETS,
} from "../self-improving/skill-wrappers";
import { splitFrontmatter } from "../self-improving/metadata";
import { fileExists } from "../utils/files";
import type { LoadedInstance } from "../workspaces/instance";
import { RETIRED_MARKER, resolveNamedItems } from "../workspaces/layers";

describe("skill wrappers", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-wrappers-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writePlaybook(name: string, frontmatter: string[], body: string): Promise<void> {
    const playbookDir = join(dir, "domains", "it", "playbooks", name);
    await mkdir(playbookDir, { recursive: true });
    await writeFile(
      join(playbookDir, "SKILL.md"),
      ["---", ...frontmatter, "---", body].join("\n"),
      "utf-8",
    );
  }

  function wrapperPath(name: string): string {
    return join(dir, ".claude", "skills", name, "SKILL.md");
  }

  describe("renderWrapper (pure)", () => {
    it("carries only the discovery frontmatter + source, plus the pointer body", () => {
      const wrapper = renderWrapper(
        { name: "digest", description: "Daily digest", "argument-hint": "[date]", "use-count": 5, source: "x" },
        "digest",
      );
      const split = splitFrontmatter(wrapper);
      expect(split.frontmatter["name"]).toBe("digest");
      expect(split.frontmatter["description"]).toBe("Daily digest");
      expect(split.frontmatter["argument-hint"]).toBe("[date]");
      expect(split.frontmatter["source"]).toBe("domains/it/playbooks/digest/SKILL.md");
      // Non-discovery provenance fields are NOT copied into the wrapper.
      expect(split.frontmatter["use-count"]).toBeUndefined();
      // Body redirects to the playbook and names the base directory.
      expect(split.body).toContain("domains/it/playbooks/digest/SKILL.md");
      expect(split.body).toContain("domains/it/playbooks/digest/");
      expect(split.body).toContain("base directory");
      // Marked generated.
      expect(wrapper).toContain("GENERATED");
    });

    it("omits argument-hint when the playbook lacks one", () => {
      const wrapper = renderWrapper({ name: "report", description: "A report" }, "report");
      const split = splitFrontmatter(wrapper);
      expect(split.frontmatter["argument-hint"]).toBeUndefined();
      expect(split.frontmatter["name"]).toBe("report");
    });

    it("falls back to the directory name when frontmatter has no name", () => {
      const wrapper = renderWrapper({}, "orphan");
      expect(splitFrontmatter(wrapper).frontmatter["name"]).toBe("orphan");
    });
  });

  function geminiPath(name: string): string {
    return join(dir, ".gemini", "commands", `${name}.toml`);
  }
  function cursorPath(name: string): string {
    return join(dir, ".cursor", "commands", `${name}.md`);
  }

  describe("generateWrapper (all targets, round-trip)", () => {
    it("reads a playbook once and writes one wrapper per target tool", async () => {
      await writePlaybook(
        "digest",
        ["name: digest", "description: Daily digest", "argument-hint: [date]"],
        "# Digest\n\nFull instructions here.\n",
      );
      const written = await generateWrapper(dir, "digest");
      expect(written).toEqual(
        expect.arrayContaining([wrapperPath("digest"), geminiPath("digest"), cursorPath("digest")]),
      );
      // The Claude wrapper still carries discovery frontmatter + a source pointer.
      const claude = splitFrontmatter(await readFile(wrapperPath("digest"), "utf-8"));
      expect(claude.frontmatter["source"]).toBe("domains/it/playbooks/digest/SKILL.md");
      // No target embeds the playbook body; every target points at the canonical playbook.
      for (const path of written) {
        const content = await readFile(path, "utf-8");
        expect(content).toContain("domains/it/playbooks/digest/SKILL.md");
        expect(content).not.toContain("Full instructions here");
      }
    });

    it("keeps the Claude wrapper byte-identical to renderWrapper (no regression)", async () => {
      // Frontmatter that round-trips cleanly through YAML (no flow-sequence ambiguity),
      // so the on-disk Claude wrapper must equal renderWrapper of the same fields.
      await writePlaybook("digest", ["name: digest", "description: Daily digest"], "# D\n");
      await generateWrapper(dir, "digest");
      const onDisk = await readFile(wrapperPath("digest"), "utf-8");
      const expected = renderWrapper({ name: "digest", description: "Daily digest" }, "digest");
      expect(onDisk).toBe(expected);
    });

    it("tolerates a playbook with an unquoted argument-hint (invalid YAML)", async () => {
      // Real skills carry `argument-hint: [project|all] [--fix]` which YAML rejects.
      await writePlaybook(
        "audit-project",
        ["name: audit-project", "description: Audit a project", "argument-hint: [project|all] [--fix]"],
        "# Audit\n\nBody.\n",
      );
      await generateWrapper(dir, "audit-project"); // must not throw
      const split = splitFrontmatter(await readFile(wrapperPath("audit-project"), "utf-8"));
      expect(split.frontmatter["name"]).toBe("audit-project");
      expect(split.frontmatter["description"]).toBe("Audit a project");
      expect(split.frontmatter["argument-hint"]).toBe("[project|all] [--fix]");
    });
  });

  describe("syncWrappers (all targets, idempotent)", () => {
    it("regenerates every playbook's wrappers for every tool and is byte-identical on re-run", async () => {
      await writePlaybook("digest", ["name: digest", "description: D"], "# D\n");
      await writePlaybook("report", ["name: report", "description: R"], "# R\n");

      const first = await syncWrappers(dir);
      expect(first).toHaveLength(6); // 2 playbooks × 3 targets
      const firstContents = await Promise.all(first.map((path) => readFile(path, "utf-8")));

      const second = await syncWrappers(dir);
      expect(second).toEqual(first); // same paths, sorted
      const secondContents = await Promise.all(second.map((path) => readFile(path, "utf-8")));
      expect(secondContents).toEqual(firstContents); // byte-identical
    });

    it("skips archive and dot/underscore directories", async () => {
      await writePlaybook("real", ["name: real", "description: kept"], "# Real\n");
      await mkdir(join(dir, "domains", "it", "playbooks", "_archive", "old"), { recursive: true });
      await writeFile(
        join(dir, "domains", "it", "playbooks", "_archive", "old", "SKILL.md"),
        ["---", "name: old", "---", "# Old\n"].join("\n"),
        "utf-8",
      );
      const written = await syncWrappers(dir);
      // Only "real", across all three targets.
      expect(written).toEqual(
        [wrapperPath("real"), geminiPath("real"), cursorPath("real")].sort((a, b) => a.localeCompare(b)),
      );
    });

    it("returns nothing when there are no playbooks", async () => {
      expect(await syncWrappers(dir)).toEqual([]);
    });
  });

  describe("with the engine in a folder of its own", () => {
    const engineFiles = async (engineDir: string): Promise<string[]> =>
      (await readdir(engineDir, { recursive: true })).map(String).sort();

    it("writes in one folder exactly what each target renders with the playbooks at the root", async () => {
      await writePlaybook("digest", ["name: digest", "description: Daily digest"], "# D\n");
      const written = await syncWrappers(dir, dir);
      expect(written).toEqual(await syncWrappers(dir));
      for (const target of WRAPPER_TARGETS) {
        expect(await readFile(join(dir, target.outputPath("digest")), "utf-8")).toBe(
          target.render({ name: "digest", description: "Daily digest" }, "digest"),
        );
      }
      expect(await readFile(wrapperPath("digest"), "utf-8")).toContain("source: domains/it/playbooks/digest/SKILL.md\n");
    });

    it("reads the engine's playbooks, writes under the root, names the playbook by its path from the root and writes nothing in the engine", async () => {
      const engineDir = join(dir, "engine", "1.3.0");
      const playbookDir = join(engineDir, "domains", "it", "playbooks", "digest");
      await mkdir(playbookDir, { recursive: true });
      await writeFile(join(playbookDir, "SKILL.md"), "---\nname: digest\ndescription: Daily digest\n---\n# D\n", "utf-8");
      const before = await engineFiles(engineDir);

      const written = await syncWrappers(dir, engineDir);
      expect(written).toHaveLength(3);
      expect(written.every((path) => path.startsWith(dir) && !path.startsWith(engineDir))).toBe(true);
      const wrapper = splitFrontmatter(await readFile(wrapperPath("digest"), "utf-8"));
      expect(wrapper.frontmatter["source"]).toBe("engine/1.3.0/domains/it/playbooks/digest/SKILL.md");
      expect(await fileExists(join(dir, wrapper.frontmatter["source"] as string))).toBe(true);
      for (const path of written) {
        expect(await readFile(path, "utf-8")).toContain("engine/1.3.0/domains/it/playbooks/digest/");
      }
      // Nothing is read from the root's own playbooks folder, which does not exist here.
      expect(await fileExists(join(dir, "domains", "it", "playbooks"))).toBe(false);
      expect(await engineFiles(engineDir)).toEqual(before);
    });
  });

  describe("where the engine is the root", () => {
    const frontmatter = { name: "digest", description: "Daily digest" };

    it("says nothing of an install and writes what it wrote before", async () => {
      await writePlaybook("digest", ["name: digest", "description: Daily digest"], "# D\n");
      await syncWrappers(dir, dir);
      const claude = await readFile(wrapperPath("digest"), "utf-8");
      expect(claude).toContain("<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->\n\nThis skill's instructions live in `domains/it/playbooks/digest/SKILL.md`. Read that file and follow it; treat `domains/it/playbooks/digest/` as the skill's base directory.\n");
      expect(claude.endsWith("base directory.\n")).toBe(true);
      const gemini = await readFile(join(dir, WRAPPER_TARGETS[1].outputPath("digest")), "utf-8");
      expect(gemini).toBe(
        [
          "# GENERATED — do not edit. Source of truth: domains/it/playbooks/digest/SKILL.md. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`.",
          'description = "Daily digest"',
          'prompt = "Read domains/it/playbooks/digest/SKILL.md and follow it as the instructions for this command. Treat domains/it/playbooks/digest/ as the base directory. Arguments: {{args}}"',
          "",
        ].join("\n"),
      );
      const cursor = await readFile(join(dir, WRAPPER_TARGETS[2].outputPath("digest")), "utf-8");
      expect(cursor).toBe(
        [
          "<!-- GENERATED — do not edit. Source of truth: the playbook it points to. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->",
          "",
          "# digest",
          "",
          "Daily digest",
          "",
          "Read `domains/it/playbooks/digest/SKILL.md` and follow it as the instructions for this command. Treat `domains/it/playbooks/digest/` as the base directory. Any text after the command is the argument.",
          "",
        ].join("\n"),
      );
      for (const target of WRAPPER_TARGETS) expect(target.render(frontmatter, "digest")).not.toContain("In this install");
    });
  });

  describe("across the engine and the workspaces", () => {
    let engineDir: string;
    let instance: LoadedInstance;

    async function skillAt(folder: string, name: string, description: string): Promise<void> {
      await mkdir(join(folder, name), { recursive: true });
      await writeFile(join(folder, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, "utf-8");
    }
    const workspaceSkills = (name: string) => join(dir, "workspaces", name, "skills");

    beforeEach(async () => {
      engineDir = join(dir, "engine", "1.3.0");
      await skillAt(join(engineDir, "domains", "it", "playbooks"), "digest", "Daily digest");
      await skillAt(join(engineDir, "domains", "it", "playbooks"), "catchup", "Get caught up");
      const workspace = (name: string) => {
        const folder = join(dir, "workspaces", name);
        return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: folder, projectsDir: join(folder, "projects"), personalDir: folder };
      };
      instance = { mode: "instance", rootDir: dir, default: "work", workspaces: [workspace("work"), workspace("life")] };
    });

    const READING = "In this install the command line `node mcp-server/dist/cli.js` that a playbook gives is the launcher `./duncan`, and its paths into the engine's shipped folders (`mcp-server/`, `domains/`, `docs/`, `scripts/`) lie under `engine/1.3.0/`. A path `engine/...` with no version, as notes give it, lies there too.";

    it("says how a playbook's lines are read in the wrapper of every skill and host, engine and workspace alike, with a marker that names the launcher", async () => {
      await skillAt(workspaceSkills("life"), "garden", "Plan the garden");
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      for (const name of ["digest", "catchup", "garden"]) {
        for (const target of WRAPPER_TARGETS) {
          const text = await readFile(join(dir, target.outputPath(name)), "utf-8");
          expect({ name, host: target.key, reading: text.includes(READING) }).toEqual({ name, host: target.key, reading: true });
          expect(text).toContain("Regenerate via `./duncan sync-wrappers`");
          expect(text).not.toContain("node mcp-server/dist/cli.js sync-wrappers");
          expect(text.split("\n").some((line) => line.startsWith(target.marker))).toBe(true);
        }
      }
    });

    it("replaces a wrapper written by an earlier version and still removes one of a retired skill", async () => {
      const earlier = "<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->\n";
      for (const name of ["digest", "retired"]) {
        await mkdir(join(dir, ".claude", "skills", name), { recursive: true });
        await writeFile(wrapperPath(name), `---\nname: ${name}\n---\n${earlier}`, "utf-8");
      }
      const { removed } = await reconcileWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      expect(removed).toEqual([wrapperPath("retired")]);
      const replaced = await readFile(wrapperPath("digest"), "utf-8");
      expect(replaced).toContain(READING);
      expect(replaced).not.toContain(earlier);
    });

    it("points every host's wrapper of a workspace skill into the workspace", async () => {
      await skillAt(workspaceSkills("life"), "garden", "Plan the garden");
      const written = await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      expect(written).toHaveLength(9);
      for (const target of WRAPPER_TARGETS) {
        const text = await readFile(join(dir, target.outputPath("garden")), "utf-8");
        expect(text).toContain("workspaces/life/skills/garden/SKILL.md");
        expect(text).toBe(target.render({ name: "garden", description: "Plan the garden" }, "garden", "workspaces/life/skills", "engine/1.3.0"));
      }
    });

    it("points a replaced engine skill's wrappers at the workspace copy, read from its frontmatter", async () => {
      await skillAt(workspaceSkills("work"), "digest", "The install's digest");
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      const wrapper = splitFrontmatter(await readFile(wrapperPath("digest"), "utf-8"));
      expect(wrapper.frontmatter).toMatchObject({ source: "workspaces/work/skills/digest/SKILL.md", description: "The install's digest" });
      expect(await readFile(wrapperPath("catchup"), "utf-8")).toContain("source: engine/1.3.0/domains/it/playbooks/catchup/SKILL.md\n");
    });

    it("writes none for a retired skill and removes the ones it had", async () => {
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      expect(await fileExists(wrapperPath("catchup"))).toBe(true);
      await mkdir(join(workspaceSkills("work"), "catchup"), { recursive: true });
      await writeFile(join(workspaceSkills("work"), "catchup", RETIRED_MARKER), "retired-on: 2026-11-16\nreason: unused\n", "utf-8");
      const written = await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      expect(written.some((path) => path.includes("catchup"))).toBe(false);
      for (const target of WRAPPER_TARGETS) expect(await fileExists(join(dir, target.outputPath("catchup")))).toBe(false);
    });

    it("removes exactly the three wrappers of a workspace skill that is no longer resolved, and lists them", async () => {
      await skillAt(workspaceSkills("life"), "garden", "Plan the garden");
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      const gardenPaths = WRAPPER_TARGETS.map((target) => join(dir, target.outputPath("garden")));
      for (const path of gardenPaths) expect(await fileExists(path)).toBe(true);

      const unmounted: LoadedInstance = { ...instance, workspaces: instance.workspaces.filter((workspace) => workspace.name !== "life") };
      const { written, removed } = await reconcileWrappers(dir, engineDir, resolveNamedItems(unmounted, engineDir, "skills"));
      expect(removed).toEqual([...gardenPaths].sort((left, right) => left.localeCompare(right)));
      expect(written).toHaveLength(6);
      for (const path of gardenPaths) expect(await fileExists(path)).toBe(false);
      expect(await fileExists(join(dir, ".claude", "skills", "garden"))).toBe(false);
      expect(await fileExists(wrapperPath("digest"))).toBe(true);
    });

    it("leaves a skill folder and command files written by a person, whatever their names", async () => {
      await mkdir(join(dir, ".claude", "skills", "mine"), { recursive: true });
      await writeFile(join(dir, ".claude", "skills", "mine", "SKILL.md"), "---\nname: mine\n---\nMy own skill.\n", "utf-8");
      await mkdir(join(dir, ".gemini", "commands"), { recursive: true });
      await writeFile(join(dir, ".gemini", "commands", "mine.toml"), 'prompt = "mine"\n', "utf-8");
      await mkdir(join(dir, ".cursor", "commands"), { recursive: true });
      await writeFile(join(dir, ".cursor", "commands", "mine.md"), "# mine\n", "utf-8");
      // The same name as a skill the engine ships, but written by hand.
      await mkdir(join(dir, ".claude", "skills", "retired-one"), { recursive: true });
      await writeFile(join(dir, ".claude", "skills", "retired-one", "SKILL.md"), "by hand\n", "utf-8");

      const { removed } = await reconcileWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      expect(removed).toEqual([]);
      for (const path of [".claude/skills/mine/SKILL.md", ".gemini/commands/mine.toml", ".cursor/commands/mine.md", ".claude/skills/retired-one/SKILL.md"]) expect(await fileExists(join(dir, path))).toBe(true);
    });

    it("removes nothing on a second run", async () => {
      await skillAt(workspaceSkills("life"), "garden", "Plan the garden");
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      const unmounted: LoadedInstance = { ...instance, workspaces: instance.workspaces.filter((workspace) => workspace.name !== "life") };
      const skills = resolveNamedItems(unmounted, engineDir, "skills");
      expect((await reconcileWrappers(dir, engineDir, skills)).removed).toHaveLength(3);
      expect((await reconcileWrappers(dir, engineDir, skills)).removed).toEqual([]);
    });

    it("removes the empty Claude folder with the wrapper, and keeps a folder that holds anything else", async () => {
      await skillAt(workspaceSkills("life"), "garden", "Plan the garden");
      await skillAt(workspaceSkills("life"), "pond", "Plan the pond");
      await syncWrappers(dir, engineDir, resolveNamedItems(instance, engineDir, "skills"));
      await writeFile(join(dir, ".claude", "skills", "pond", "notes.md"), "kept\n", "utf-8");

      const unmounted: LoadedInstance = { ...instance, workspaces: instance.workspaces.filter((workspace) => workspace.name !== "life") };
      await reconcileWrappers(dir, engineDir, resolveNamedItems(unmounted, engineDir, "skills"));
      expect(await fileExists(join(dir, ".claude", "skills", "garden"))).toBe(false);
      expect(await fileExists(join(dir, ".claude", "skills", "pond", "SKILL.md"))).toBe(false);
      expect(await fileExists(join(dir, ".claude", "skills", "pond", "notes.md"))).toBe(true);
    });

    it("writes for the later listed workspace on a clash, which the resolution reports", async () => {
      await skillAt(workspaceSkills("work"), "garden", "Work garden");
      await skillAt(workspaceSkills("life"), "garden", "Life garden");
      const skills = resolveNamedItems(instance, engineDir, "skills");
      await syncWrappers(dir, engineDir, skills);
      expect(skills.clashes).toEqual([{ name: "garden", workspaces: ["work", "life"], winner: "life" }]);
      expect(await readFile(wrapperPath("garden"), "utf-8")).toContain("source: workspaces/life/skills/garden/SKILL.md\n");
    });
  });

  describe("removeWrapper", () => {
    it("deletes the wrapper but leaves the playbook intact", async () => {
      await writePlaybook("doomed", ["name: doomed", "description: x"], "# Doomed\n");
      await generateWrapper(dir, "doomed");
      expect(await fileExists(wrapperPath("doomed"))).toBe(true);

      await removeWrapper(dir, "doomed");
      expect(await fileExists(wrapperPath("doomed"))).toBe(false);
      // The playbook (source of truth) is untouched.
      const playbook = join(dir, "domains", "it", "playbooks", "doomed", "SKILL.md");
      expect(await fileExists(playbook)).toBe(true);
    });

    it("is a no-op when the wrapper is already absent", async () => {
      await expect(removeWrapper(dir, "never-existed")).resolves.toBeUndefined();
    });
  });
});

describe("the product's own wrappers", () => {
  const productRoot = join(__dirname, "..", "..", "..");
  const playbooks = readdirSync(join(productRoot, "domains", "it", "playbooks"), { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(productRoot, "domains", "it", "playbooks", entry.name, "SKILL.md"))).map((entry) => entry.name);

  it("has a wrapper for each host for every playbook, the review's included", () => {
    expect(playbooks).toContain("review-change");
    for (const name of playbooks) {
      for (const wrapper of [join(".claude", "skills", name, "SKILL.md"), join(".gemini", "commands", `${name}.toml`), join(".cursor", "commands", `${name}.md`)]) {
        expect(existsSync(join(productRoot, wrapper))).toBe(true);
      }
    }
  });

  it("lists the review in the skills map with its line", async () => {
    const map = await readFile(join(productRoot, "domains", "it", "playbooks", "SKILLS.md"), "utf-8");
    expect(map).toContain("- **review-change** (`skill:review-change`) [judgement");
    expect(map.split("\n").filter((line) => line.startsWith("- **")).length).toBe(playbooks.length);
  });
});
