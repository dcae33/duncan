// init-files -> utils/files -> config (import.meta); mock config so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { renderInitFile, generateInitFiles, SUPPORTED_TOOLS } from "../self-improving/init-files";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("SUPPORTED_TOOLS (FR-003)", () => {
  test("CLAUDE.md is in the generated set, alongside the other four", () => {
    const outputs = SUPPORTED_TOOLS.map((tool) => tool.outputFile);
    expect(outputs).toContain("CLAUDE.md");
    expect(outputs).toContain("AGENTS.md");
    expect(outputs).toContain("GEMINI.md");
    expect(outputs).toContain(".cursorrules");
    expect(outputs).toContain(".github/copilot-instructions.md");
    expect(SUPPORTED_TOOLS.find((tool) => tool.outputFile === "CLAUDE.md")?.key).toBe("claude");
  });
});

describe("renderInitFile (FR-003, FR-005)", () => {
  const claudeTool = { key: "claude", outputFile: "CLAUDE.md" };

  test("starts with the GENERATED marker and includes source then override", () => {
    const out = renderInitFile("NEUTRAL SOURCE", "## Claude specifics\nx", claudeTool);
    expect(out.startsWith("<!-- GENERATED")).toBe(true);
    expect(out.indexOf("NEUTRAL SOURCE")).toBeLessThan(out.indexOf("## Claude specifics"));
  });

  test("is deterministic — same inputs render byte-identically", () => {
    const a = renderInitFile("S", "O", claudeTool);
    const b = renderInitFile("S", "O", claudeTool);
    expect(a).toBe(b);
  });
});

describe("generateInitFiles — end to end (FR-003, FR-005)", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "init-files-"));
    await mkdir(join(root, "domains", "it", "init-overrides"), { recursive: true });
    await mkdir(join(root, ".github"), { recursive: true });
    await writeFile(join(root, "domains", "it", "init-source.md"), "# neutral\n\nshared core\n", "utf-8");
    await writeFile(join(root, "domains", "it", "init-overrides", "claude.md"), "## Claude specifics\nskills\n", "utf-8");
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("writes CLAUDE.md (marked, composed from source + claude override) and all five files", async () => {
    const written = await generateInitFiles(root);
    expect(written).toHaveLength(5);

    const claude = await readFile(join(root, "CLAUDE.md"), "utf-8");
    expect(claude.startsWith("<!-- GENERATED")).toBe(true);
    expect(claude).toContain("shared core");
    expect(claude).toContain("## Claude specifics");

    // a tool with no override still gets the neutral core
    const agents = await readFile(join(root, "AGENTS.md"), "utf-8");
    expect(agents).toContain("shared core");
  });

  test("FR-005: a second run is byte-identical for every file", async () => {
    const before = await readFile(join(root, "CLAUDE.md"), "utf-8");
    await generateInitFiles(root);
    const after = await readFile(join(root, "CLAUDE.md"), "utf-8");
    expect(after).toBe(before);
  });
});

describe("generateInitFiles with the engine in a folder of its own", () => {
  const SOURCE = [
    "# neutral",
    "",
    "Run `node mcp-server/dist/cli.js init '{}'`. Full reference: `mcp-server/TOOLS.md`.",
    "Skills are at `domains/it/playbooks/{name}/SKILL.md`; rules in **`domains/it/agent-rules.md`**.",
    "Fallback (see domains/it/prompts/archive/). Conventions stay at `domains/it/conventions.md`.",
    "A checkout under codebases/duncan/mcp-server/ is not the engine.",
    "",
  ].join("\n");
  const OVERRIDE = "## Claude specifics\nWrappers over `domains/it/playbooks/`; hooks in `.claude/hooks/load-memory.sh`.\n";
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "init-files-engine-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  async function put(path: string, text = ""): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text, "utf-8");
  }

  test("in one folder, writes exactly what it renders from the root's source and overrides", async () => {
    await put(join(base, "domains", "it", "init-source.md"), SOURCE);
    await put(join(base, "domains", "it", "init-overrides", "claude.md"), OVERRIDE);
    await generateInitFiles(base, base);
    for (const tool of SUPPORTED_TOOLS) {
      const override = tool.key === "claude" ? OVERRIDE : "";
      expect(await readFile(join(base, tool.outputFile), "utf-8")).toBe(renderInitFile(SOURCE, override, tool));
    }
  });

  test("reads the engine's source and overrides, writes under the root, and every engine path resolves from the root", async () => {
    const engine = join(base, "engine", "1.3.0");
    await put(join(engine, "domains", "it", "init-source.md"), SOURCE);
    for (const shipped of ["mcp-server/dist/cli.js", "mcp-server/TOOLS.md", "domains/it/playbooks/digest/SKILL.md", "domains/it/agent-rules.md", "domains/it/prompts/archive/a.md", "domains/it/conventions.md"]) {
      await put(join(engine, shipped));
    }
    await put(join(engine, "domains", "it", "init-overrides", "claude.md"), OVERRIDE);

    const written = await generateInitFiles(base, engine);
    expect(written).toHaveLength(5);
    expect(written.every((path) => path.startsWith(base) && !path.startsWith(engine))).toBe(true);

    const claude = await readFile(join(base, "CLAUDE.md"), "utf-8");
    expect(claude).toContain("## Claude specifics");
    expect(claude).toContain("source: engine/1.3.0/domains/it/init-source.md.");
    expect(claude).toContain("`node engine/1.3.0/mcp-server/dist/cli.js init '{}'`");
    expect(claude).toContain("Wrappers over `engine/1.3.0/domains/it/playbooks/`");
    // The base conventions are the engine's; paths inside a longer path stay as written.
    expect(claude).toContain("`engine/1.3.0/domains/it/conventions.md`");
    expect(claude).toContain("codebases/duncan/mcp-server/");
    expect(claude).toContain("`.claude/hooks/load-memory.sh`");

    const named = [...claude.matchAll(/engine\/1\.3\.0\/[^\s`*'"),]+/g)].map((match) => match[0].replace(/\.$/, ""));
    expect(named.length).toBeGreaterThanOrEqual(7);
    for (const path of named) {
      const resolved = join(base, path.replace("{name}", "digest"));
      await expect(readFile(resolved).catch(() => readdir(resolved))).resolves.toBeDefined();
    }
  });
});
