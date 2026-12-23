import { existsSync } from "node:fs";
import { cp, mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// init-files -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import {
  renderInitFile,
  generateInitFiles,
  SUPPORTED_TOOLS,
  INIT_SOURCE_FILE,
  INIT_OVERRIDES_DIR,
  type SupportedTool,
} from "../self-improving/init-files";

describe("init files", () => {
  const SOURCE = [
    "# ai-integrations",
    "",
    "Neutral source. Memory lives in `assistant/memory/`.",
    "Conventions live in `domains/it/conventions.md`.",
  ].join("\n");

  describe("renderInitFile (pure)", () => {
    const tool: SupportedTool = { key: "gemini", outputFile: "GEMINI.md" };

    it("composes the marker, neutral source, and tool override", () => {
      const rendered = renderInitFile(SOURCE, "## Gemini-specific\n\nAgents in `.gemini/agents/`.", tool);
      expect(rendered).toContain("GENERATED");
      expect(rendered).toContain("source: domains/it/init-source.md");
      expect(rendered).toContain("assistant/memory");
      expect(rendered).toContain("domains/it/conventions.md");
      expect(rendered).toContain("Gemini-specific");
      expect(rendered).toContain(".gemini/agents/");
      // Marker leads the file so no one hand-edits it.
      expect(rendered.startsWith("<!-- GENERATED")).toBe(true);
      expect(rendered.endsWith("\n")).toBe(true);
    });

    it("emits an optional leading title when the tool declares one", () => {
      const rendered = renderInitFile(SOURCE, "", { key: "agents", outputFile: "AGENTS.md", title: "# AGENTS" });
      expect(rendered).toContain("# AGENTS");
    });

    it("tolerates an empty override (no trailing override block)", () => {
      const rendered = renderInitFile(SOURCE, "", tool);
      expect(rendered).toContain("assistant/memory");
      // Without an override the file is just marker + source.
      expect(rendered.trimEnd().endsWith("domains/it/conventions.md`.")).toBe(true);
    });

    it("is deterministic for identical inputs", () => {
      const override = "## X\n\nquirk";
      expect(renderInitFile(SOURCE, override, tool)).toBe(renderInitFile(SOURCE, override, tool));
    });
  });

  describe("generateInitFiles (idempotent)", () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "si-init-"));
      await mkdir(join(dir, INIT_OVERRIDES_DIR), { recursive: true });
      await writeFile(join(dir, INIT_SOURCE_FILE), SOURCE, "utf-8");
      for (const tool of SUPPORTED_TOOLS) {
        await writeFile(
          join(dir, INIT_OVERRIDES_DIR, `${tool.key}.md`),
          `## ${tool.key}-specific\n\nquirk for ${tool.key}\n`,
          "utf-8",
        );
      }
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it("writes every file in the set with the pointers and creates nested dirs", async () => {
      const written = await generateInitFiles(dir);
      expect(written).toHaveLength(SUPPORTED_TOOLS.length);
      for (const tool of SUPPORTED_TOOLS) {
        const own = await readFile(join(dir, tool.outputFile), "utf-8");
        // A file that loads another is read with it.
        const content = tool.loads === undefined ? own : `${own}${await readFile(join(dir, tool.loads), "utf-8")}`;
        expect(content).toContain("assistant/memory");
        expect(content).toContain("domains/it/conventions.md");
        expect(content).toContain(`quirk for ${tool.key}`);
        expect(content).toContain("GENERATED");
      }
      // Nested output path (.github/) was created.
      expect(written.some((path) => path.endsWith(".github/copilot-instructions.md"))).toBe(true);
    });

    it("yields byte-identical output on re-run", async () => {
      const first = await generateInitFiles(dir);
      const firstContents = await Promise.all(first.map((path) => readFile(path, "utf-8")));

      const second = await generateInitFiles(dir);
      expect(second).toEqual(first);
      const secondContents = await Promise.all(second.map((path) => readFile(path, "utf-8")));
      expect(secondContents).toEqual(firstContents);
    });

    it("tolerates a missing override (file still generated from source)", async () => {
      await rm(join(dir, INIT_OVERRIDES_DIR, "gemini.md"), { force: true });
      const written = await generateInitFiles(dir);
      const gemini = written.find((path) => path.endsWith("GEMINI.md"))!;
      const content = await readFile(gemini, "utf-8");
      expect(content).toContain("assistant/memory");
      expect(content).not.toContain("gemini-specific");
    });
  });
});

describe("init files of an install", () => {
  it("carry the tool section from the engine's overrides, with the engine paths pointing into the engine folder", async () => {
    const { makeInstallFixture } = await import("./helpers/install-fixture");
    const fixture = await makeInstallFixture("init-install-");
    try {
      expect(existsSync(join(fixture.root, "domains"))).toBe(false);
      fixture.run("gen-init-files");
      const claude = await readFile(join(fixture.root, "CLAUDE.md"), "utf-8");
      expect(claude).toContain("## Claude Code specifics");
      expect(claude).toMatch(/under `\.claude\/skills\/` \(generated thin wrappers over `engine\/[^/]+\/domains\/it\/playbooks\/`\)/);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);
});


describe("the shipped init files name a command for every step of the cycle", () => {
  const shipped = join(__dirname, "..", "..", "..");

  /** The engine's source and overrides copied into the place an engine has in each layout, then generated. */
  async function generateShipped(layout: "root" | "install"): Promise<{ root: string; files: Record<string, string> }> {
    const root = await mkdtemp(join(tmpdir(), "si-init-shipped-"));
    const engineDir = layout === "root" ? root : join(root, "engine", "1.0.0");
    await mkdir(join(engineDir, "domains", "it"), { recursive: true });
    await cp(join(shipped, INIT_SOURCE_FILE), join(engineDir, INIT_SOURCE_FILE));
    await cp(join(shipped, INIT_OVERRIDES_DIR), join(engineDir, INIT_OVERRIDES_DIR), { recursive: true });
    await generateInitFiles(root, engineDir);
    const files: Record<string, string> = {};
    for (const tool of SUPPORTED_TOOLS) files[tool.outputFile] = await readFile(join(root, tool.outputFile), "utf-8");
    return { root, files };
  }

  for (const layout of ["root", "install"] as const) {
    it(`in the layout of ${layout === "root" ? "a root that carries the engine" : "an install"}`, async () => {
      const { root, files } = await generateShipped(layout);
      try {
        for (const [file, own] of Object.entries(files)) {
          // A file that loads another is read with it.
          const loads = SUPPORTED_TOOLS.find((tool) => tool.outputFile === file)?.loads;
          const text = loads === undefined ? own : `${own}\n${files[loads]}`;
          expect({ file, cycle: text.includes("`create-plan` → `next-tasks` → `claim-task`") }).toEqual({ file, cycle: true });
          expect({ file, mcpAlone: /MCP tools\*\* \(only where/.test(text) }).toEqual({ file, mcpAlone: false });
          const toolLines = text.split("\n").filter((line) => line.includes("get_next_tasks"));
          for (const line of toolLines) expect({ file, line: /optional|use the command `next-tasks`/.test(line) }).toEqual({ file, line: true });
          expect(text).toContain(layout === "root" ? "is in `mcp-server/TOOLS.md`" : "is in `engine/1.0.0/mcp-server/TOOLS.md`");
          const reading = "In this install the command line `node mcp-server/dist/cli.js` that a playbook gives is the launcher `./duncan`, and its paths into the engine's shipped folders (`mcp-server/`, `domains/`, `docs/`, `scripts/`) lie under `engine/1.0.0/`. A path `engine/...` with no version, as notes give it, lies there too.";
          expect({ file, reading: text.includes(reading) }).toEqual({ file, reading: layout === "install" });
          if (layout === "install" && loads === undefined) {
            const lines = text.split("\n");
            expect(lines[lines.findIndex((line) => line.startsWith("Full command + tool reference:")) + 2]).toBe(reading);
          }
        }
        expect(files[".github/copilot-instructions.md"]).toContain("use the command `next-tasks`");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});
