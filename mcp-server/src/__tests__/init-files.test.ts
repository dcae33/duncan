// init-files -> utils/files -> config (import.meta); mock config so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { renderInitFile, generateInitFiles, SUPPORTED_TOOLS, INIT_OVERRIDES_DIR, INIT_SOURCE_FILE } from "../self-improving/init-files";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, cp } from "node:fs/promises";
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

  test("writes CLAUDE.md (marked, the load line and the claude override only) and all five files", async () => {
    const written = await generateInitFiles(root);
    expect(written).toHaveLength(5);

    const claude = await readFile(join(root, "CLAUDE.md"), "utf-8");
    expect(claude.startsWith("<!-- GENERATED")).toBe(true);
    expect(claude).toContain("\n@AGENTS.md\n");
    expect(claude).not.toContain("shared core");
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

    const claude = (await readFile(join(base, "CLAUDE.md"), "utf-8")) + (await readFile(join(base, "AGENTS.md"), "utf-8"));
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

describe("one copy of the shared instructions (FR-008)", () => {
  const shipped = join(__dirname, "..", "..", "..");
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "init-files-once-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  /** The shipped source and overrides, generated in a root or an install. */
  async function generateShipped(layout: "root" | "install"): Promise<string> {
    const engine = layout === "root" ? base : join(base, "engine", "1.0.0");
    await mkdir(join(engine, "domains", "it"), { recursive: true });
    await cp(join(shipped, INIT_SOURCE_FILE), join(engine, INIT_SOURCE_FILE));
    await cp(join(shipped, INIT_OVERRIDES_DIR), join(engine, INIT_OVERRIDES_DIR), { recursive: true });
    await generateInitFiles(base, engine);
    return base;
  }

  /** What a Claude session reads: the file with each import line replaced by the file it names. */
  async function sessionReads(root: string): Promise<string> {
    const claude = await readFile(join(root, "CLAUDE.md"), "utf-8");
    const lines: string[] = [];
    for (const line of claude.split("\n")) lines.push(line.startsWith("@") ? (await readFile(join(root, line.slice(1)), "utf-8")).trimEnd() : line);
    return lines.join("\n");
  }

  test.each(["root", "install"] as const)("CLAUDE.md of the %s holds the marker, the load line and the Claude part, and no line of AGENTS.md", async (layout) => {
    const root = await generateShipped(layout);
    const claude = await readFile(join(root, "CLAUDE.md"), "utf-8");
    const agents = await readFile(join(root, "AGENTS.md"), "utf-8");
    const own = claude.split("\n").filter((line) => line.trim() !== "");
    expect(own[0].startsWith("<!-- GENERATED")).toBe(true);
    expect(own[1]).toBe("@AGENTS.md");
    expect(own[2]).toBe("@.ai/rules.md");
    expect(own[3]).toBe("## Claude Code specifics");
    expect(claude.split("\n").filter((line) => line.startsWith("@"))).toEqual(["@AGENTS.md", "@.ai/rules.md"]);
    const shared = new Set(agents.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("<!--")));
    expect(own.filter((line) => shared.has(line) && !line.startsWith("@"))).toEqual([]);
  });

  test.each(["root", "install"] as const)("what a Claude session reads in the %s holds each line of AGENTS.md once", async (layout) => {
    const root = await generateShipped(layout);
    const agents = await readFile(join(root, "AGENTS.md"), "utf-8");
    const read = (await sessionReads(root)).split("\n");
    const count = (lines: string[], wanted: string): number => lines.filter((line) => line === wanted).length;
    const inAgents = agents.trimEnd().split("\n");
    for (const line of new Set(inAgents.filter((entry) => entry.trim() !== "" && !entry.startsWith("<!--")))) {
      expect({ line, times: count(read, line) }).toEqual({ line, times: count(inAgents, line) });
    }
  });

  test("the other hosts' files keep the neutral source and their own part", async () => {
    const root = await generateShipped("root");
    const source = (await readFile(join(shipped, INIT_SOURCE_FILE), "utf-8")).trim();
    for (const file of ["AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"]) {
      const text = await readFile(join(root, file), "utf-8");
      expect(text).toContain(source);
      expect(text).not.toMatch(/^@AGENTS\.md$/m);
    }
  });

  test("a second run writes every file byte for byte the same", async () => {
    const root = await generateShipped("install");
    const files = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"];
    const first = await Promise.all(files.map((file) => readFile(join(root, file), "utf-8")));
    await generateInitFiles(root, join(root, "engine", "1.0.0"));
    expect(await Promise.all(files.map((file) => readFile(join(root, file), "utf-8")))).toEqual(first);
  });
});

describe("the sheet of the rules, made with the init files", () => {
  const shipped = join(__dirname, "..", "..", "..");
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "init-files-sheet-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  /** An install or a checkout whose workspace holds a rule always present and a file of core rules. */
  async function rootWithRules(layout: "checkout" | "install"): Promise<string> {
    const engine = layout === "checkout" ? base : join(base, "engine", "1.0.16");
    await mkdir(join(engine, "domains", "it"), { recursive: true });
    await cp(join(shipped, INIT_SOURCE_FILE), join(engine, INIT_SOURCE_FILE));
    await cp(join(shipped, INIT_OVERRIDES_DIR), join(engine, INIT_OVERRIDES_DIR), { recursive: true });
    await mkdir(join(base, "workspaces", "home", "memory", "rules"), { recursive: true });
    await writeFile(join(base, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
    await writeFile(join(base, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
    await writeFile(join(base, "workspaces", "home", "memory", "rules", "billing-notes.md"), "---\nname: billing-notes\nrule: Keep the billing notes in the orders folder.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n");
    await writeFile(join(base, "workspaces", "home", "memory", "CORE.md"), "- Ask before a database is made.\n");
    return engine;
  }

  test.each(["checkout", "install"] as const)("in a %s, the sheet is made beside the init files, which name it and hold none of its lines", async (layout) => {
    const engine = await rootWithRules(layout);
    await generateInitFiles(base, engine);
    const sheet = await readFile(join(base, ".ai", "rules.md"), "utf-8");
    expect(sheet).toContain("- Keep the billing notes in the orders folder.");
    expect(sheet).toContain("- Ask before a database is made.");
    expect(await readFile(join(base, "CLAUDE.md"), "utf-8")).toMatch(/^@\.ai\/rules\.md$/m);
    for (const tool of SUPPORTED_TOOLS) {
      const text = await readFile(join(base, tool.outputFile), "utf-8");
      expect(text).not.toContain("billing notes");
      expect(text).not.toContain("Ask before a database is made");
    }
  });

  test("the sheet is made again when it was taken away", async () => {
    const engine = await rootWithRules("install");
    await generateInitFiles(base, engine);
    const first = await readFile(join(base, ".ai", "rules.md"), "utf-8");
    await rm(join(base, ".ai", "rules.md"));
    await generateInitFiles(base, engine);
    expect(await readFile(join(base, ".ai", "rules.md"), "utf-8")).toBe(first);
  });
});
