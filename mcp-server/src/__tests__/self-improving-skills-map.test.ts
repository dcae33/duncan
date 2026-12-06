import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// skills-map -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import {
  INSTANCE_SKILLS_MAP,
  buildLayeredSkillsMap,
  buildSkillsMap,
  renderSkillsMap,
  syncInstanceSkillsMap,
  syncSkillsMap,
  skillsMapPath,
  tokenize,
} from "../self-improving/skills-map";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance";
import { RETIRED_MARKER, resolveNamedItems } from "../workspaces/layers";

describe("skills map", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-skills-map-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeSkill(
    name: string,
    frontmatter: string[],
    body: string,
  ): Promise<void> {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(
      join(dir, name, "SKILL.md"),
      ["---", ...frontmatter, "---", body].join("\n"),
      "utf-8",
    );
  }

  it("builds entries from a skills dir and is rebuildable to the same result", async () => {
    await writeSkill(
      "catchup",
      ["name: catchup", "description: Get caught up on a project", "dedup-key: skill:catchup"],
      "# Catchup\n\nBody.\n",
    );
    await writeSkill(
      "port-check",
      ["dedup-key: skill:port-check"], // auto-accreted: no name/description
      "# Port Check\n\nPort codebases to parent with parity.\n",
    );

    const first = await buildSkillsMap(dir);
    const second = await buildSkillsMap(dir);
    expect(second).toEqual(first); // deterministic / rebuildable

    expect(first.map((entry) => entry.dedupKey).sort()).toEqual([
      "skill:catchup",
      "skill:port-check",
    ]);
    // Tolerant of auto-accreted skills: name falls back to the dir, description to the body.
    const portCheck = first.find((entry) => entry.dedupKey === "skill:port-check");
    expect(portCheck?.name).toBe("port-check");
    expect(portCheck?.description).toContain("Port codebases");
    expect(portCheck?.keywords).toContain("port");
  });

  it("skips archive and underscore directories", async () => {
    await writeSkill("real", ["dedup-key: skill:real"], "# Real\n\nKept.\n");
    await mkdir(join(dir, "_archive", "old"), { recursive: true });
    await writeFile(
      join(dir, "_archive", "old", "SKILL.md"),
      ["---", "dedup-key: skill:old", "---", "# Old\n"].join("\n"),
      "utf-8",
    );
    const entries = await buildSkillsMap(dir);
    expect(entries.map((entry) => entry.dedupKey)).toEqual(["skill:real"]);
  });

  it("syncs a rendered map file listing each skill's key", async () => {
    await writeSkill("catchup", ["name: catchup", "dedup-key: skill:catchup"], "# Catchup\n\nBody.\n");
    const entries = await syncSkillsMap(dir);
    expect(entries).toHaveLength(1);
    const rendered = await readFile(skillsMapPath(dir), "utf-8");
    expect(rendered).toContain("skill:catchup");
    expect(rendered).toContain("catchup");
  });

  it("tolerates malformed frontmatter with a dir-named fallback entry", async () => {
    // Real skills carry e.g. `argument-hint: [project|all] [--fix]` which is invalid YAML.
    await writeSkill(
      "audit-project",
      ["name: audit-project", "argument-hint: [project|all] [--fix]"],
      "# Audit\n\nBody.\n",
    );
    await writeSkill("clean", ["dedup-key: skill:clean"], "# Clean\n\nBody.\n");

    const entries = await buildSkillsMap(dir); // must not throw
    const keys = entries.map((entry) => entry.dedupKey).sort();
    expect(keys).toEqual(["skill:audit-project", "skill:clean"]);
  });

  it("renders nothing authored-only: tokenize drops stopwords", () => {
    expect(tokenize("Use the catchup skill for a project")).toEqual(["catchup", "project"]);
  });
});

describe("the playbook commands with the engine in a folder of its own", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
  let root: string;
  let engine: string;

  function cli(command: string, input: unknown) {
    return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
      timeout: 90_000,
    });
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "skills-map-install-"));
    engine = join(root, "engine", "1.3.0");
    await mkdir(join(root, "workspaces", "main"), { recursive: true });
    await writeFile(join(root, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n", "utf-8");
    await writeFile(
      join(root, "instance.yaml"),
      "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.3.0\n",
      "utf-8",
    );
    await mkdir(join(engine, "domains", "it", "playbooks", "digest"), { recursive: true });
    await writeFile(
      join(engine, "domains", "it", "playbooks", "digest", "SKILL.md"),
      "---\nname: digest\ndescription: Daily digest of project work\ndedup-key: skill:digest\n---\n# Digest\n",
      "utf-8",
    );
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("flag-similar reads the engine's playbooks", () => {
    const result = cli("flag-similar", { candidate: { name: "digest", description: "Daily digest of project work", dedupKey: "skill:digest-two" } });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).matches.map((match: { entry: { name: string } }) => match.entry.name)).toContain("digest");
  }, 90_000);

  async function workspaceSkill(name: string, description: string): Promise<void> {
    await mkdir(join(root, "workspaces", "main", "skills", name), { recursive: true });
    await writeFile(join(root, "workspaces", "main", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, "utf-8");
  }

  it("flag-similar reads a workspace's skills too", async () => {
    await workspaceSkill("garden", "Plan the garden beds for spring");
    const result = cli("flag-similar", { candidate: { name: "garden-beds", description: "Plan garden beds", dedupKey: "skill:garden-beds" } });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).matches.map((match: { entry: { name: string } }) => match.entry.name)).toContain("garden");
  }, 90_000);

  it("skills-map writes the instance's map under assistant/ and leaves the engine as it was", async () => {
    await workspaceSkill("garden", "Plan the garden beds");
    await workspaceSkill("digest", "The install's own digest");
    const result = cli("skills-map", {});
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.map).toBe(join(root, "assistant", "skills-map.md"));
    expect(output.entries.map((entry: { name: string; layer: string; replaces?: string[] }) => [entry.name, entry.layer, entry.replaces])).toEqual([
      ["digest", "main", ["engine"]],
      ["garden", "main", undefined],
    ]);
    const map = await readFile(join(root, "assistant", "skills-map.md"), "utf-8");
    expect(map).toContain("from main, replacing engine: The install's own digest");
    expect(map).toContain("**garden** (`skill:garden`) [unclassified · frontier by default] from main: Plan the garden beds");
    expect(await readdir(join(engine, "domains", "it", "playbooks"))).toEqual(["digest"]);
  }, 90_000);

  it("skills-map refuses an explicit folder inside the engine", async () => {
    const result = cli("skills-map", { skillsDir: join(engine, "domains", "it", "playbooks") });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain(`The engine folder ${engine} is read only`);
    expect(await readdir(join(engine, "domains", "it", "playbooks"))).toEqual(["digest"]);
  }, 90_000);

  it("eval-mine, set-model-tier and flag-similar read the instance's skills, and no command builds the engine's playbooks path for them", () => {
    const source = readFileSync(join(mcpRoot, "src", "cli.ts"), "utf-8");
    expect(source.match(/await instanceSkills\(config\)/g)?.length).toBeGreaterThanOrEqual(4);
    expect(source).not.toMatch(/buildSkillsMap\(playbooksHome\(config\.engineDir\)\)/);
    expect(source).not.toMatch(/join\(config\.rootDir, PLAYBOOKS_HOME\)/);
  });
});

describe("the skills map across layers", () => {
  let base: string;
  let root: string;
  let engine: string;

  async function skill(dir: string, name: string, description: string): Promise<void> {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, "utf-8");
  }

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "skills-map-layers-"));
    root = join(base, "install");
    engine = join(root, "engine", "1.3.0");
    await skill(join(engine, "domains", "it", "playbooks"), "digest", "Daily digest");
    await skill(join(engine, "domains", "it", "playbooks"), "catchup", "Get caught up");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  function instance(): LoadedInstance {
    const workspace = (name: string) => {
      const dir = join(root, "workspaces", name);
      return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
    };
    return { mode: "instance", rootDir: root, default: "work", workspaces: [workspace("work"), workspace("life")] };
  }

  it("adds a workspace skill, replaces an engine skill of the same name and leaves out a retired one", async () => {
    await skill(join(root, "workspaces", "life", "skills"), "garden", "Plan the garden");
    await skill(join(root, "workspaces", "work", "skills"), "digest", "Work digest");
    await mkdir(join(root, "workspaces", "work", "skills", "catchup"), { recursive: true });
    await writeFile(join(root, "workspaces", "work", "skills", "catchup", RETIRED_MARKER), "retired-on: 2026-11-16\nreason: unused\n", "utf-8");

    const resolved = resolveNamedItems(instance(), engine, "skills");
    const entries = await syncInstanceSkillsMap(root, resolved);
    expect(entries.map((entry) => [entry.name, entry.layer, entry.replaces, entry.description])).toEqual([
      ["digest", "work", ["engine"], "Work digest"],
      ["garden", "life", [], "Plan the garden"],
    ]);
    const map = await readFile(join(root, INSTANCE_SKILLS_MAP), "utf-8");
    expect(map).toContain("**digest** (`skill:digest`) [unclassified · frontier by default] from work, replacing engine: Work digest");
    expect(map).toContain("**garden** (`skill:garden`) [unclassified · frontier by default] from life: Plan the garden");
    expect(map).toContain("## Retired\n\n- **catchup** retired by work on 2026-11-16: unused\n");
  });

  it("gives the engine's entries unchanged in legacy mode", async () => {
    const legacyRoot = join(base, "legacy");
    await skill(join(legacyRoot, "domains", "it", "playbooks"), "digest", "Daily digest");
    const resolved = resolveNamedItems(legacyInstance(legacyRoot, "it"), legacyRoot, "skills");
    const layered = await buildLayeredSkillsMap(resolved);
    const plain = await buildSkillsMap(join(legacyRoot, "domains", "it", "playbooks"));
    expect(layered.map(({ layer, replaces, file, ...entry }) => entry)).toEqual(plain);
    expect(layered.map((entry) => entry.layer)).toEqual(["engine"]);
  });
});
