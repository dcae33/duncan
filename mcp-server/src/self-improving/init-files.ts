import { join, dirname } from "node:path";
import { writeMarkdown, readMarkdown, ensureDir, fileExists } from "../utils/files.js";
import { SHEET_FILE, writeSheet } from "../rules/sheet.js";
import { generateLauncher } from "./launcher.js";
import { CONVENTIONS_FILE, PLAYBOOKS_HOME, enginePathFromRoot, installEngineFolder, installReading } from "./paths.js";

/**
 * Per-LLM init files — generated entry points that compose the LLM-neutral
 * source (`domains/it/init-source.md`) with a small per-tool override
 * (`domains/it/init-overrides/<tool>.md`).
 *
 * The source + overrides are the only authored content; each tool's init file
 * is DERIVED, so regenerating yields byte-identical output. CLAUDE.md is part of
 * this set — generated from the same neutral source as every other tool (thin
 * core + pointers), keeping the repo LLM-agnostic.
 */

/** LLM-neutral source, relative to the engine folder. */
export const INIT_SOURCE_FILE = "domains/it/init-source.md";

/** Per-tool override directory, relative to the engine folder: it ships with the engine, like the source. */
export const INIT_OVERRIDES_DIR = "domains/it/init-overrides";

/** Marks a generated init file so no one hand-edits it. */
const GENERATED_MARKER =
  "<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->";

export interface SupportedTool {
  /** Override key — names `domains/it/init-overrides/<key>.md`. */
  key: string;
  /** Output path of the generated init file, relative to the repo root. */
  outputFile: string;
  /** Optional leading title/marker line emitted above the neutral source. */
  title?: string;
  /** Another init file of the set, which the host loads through its own import line; the file then holds that line and the tool's override only. */
  loads?: string;
  /** The host loads the sheet of the rules always present through an import line too, which carries it whole. */
  importsSheet?: boolean;
}

/**
 * The generated set. CLAUDE.md is generated like the rest (from the neutral
 * source + a Claude override). AGENTS.md is the cross-tool / OpenAI-Codex
 * neutral standard.
 */
export const SUPPORTED_TOOLS: readonly SupportedTool[] = [
  { key: "claude", outputFile: "CLAUDE.md", loads: "AGENTS.md", importsSheet: true },
  { key: "agents", outputFile: "AGENTS.md" },
  { key: "gemini", outputFile: "GEMINI.md" },
  { key: "cursor", outputFile: ".cursorrules" },
  { key: "copilot", outputFile: ".github/copilot-instructions.md" },
];

/**
 * Compose a tool's init file from the neutral source + its override. Pure: no
 * I/O. Order is fixed (marker → optional title → source → override) so output
 * is deterministic and regeneration is byte-identical. A tool that loads another
 * file gets that file's import line in place of the source, so its text is read once.
 */
export function renderInitFile(
  sourceContent: string,
  overrideContent: string,
  tool: SupportedTool,
): string {
  const sections = [GENERATED_MARKER];
  if (tool.title) sections.push(tool.title);
  sections.push(tool.loads === undefined ? sourceContent.trim() : `@${tool.loads}`);
  if (tool.importsSheet === true) sections.push(`@${SHEET_FILE}`);
  const override = overrideContent.trim();
  if (override) sections.push(override);
  return sections.join("\n\n") + "\n";
}

/**
 * The engine files an init file names by path. In an install each is rewritten to its path from the
 * root, so a host that reads the init file is led into the engine folder.
 */
const ENGINE_PATHS_NAMED = ["mcp-server/", `${PLAYBOOKS_HOME}/`, "domains/it/agent-rules.md", "domains/it/prompts/", CONVENTIONS_FILE, INIT_SOURCE_FILE];

// A path counts where it starts a word, so one already inside a longer path is left alone.
const ENGINE_PATH_PATTERN = new RegExp(`(?<=^|[\\s\`'"(])(?:${ENGINE_PATHS_NAMED.map((path) => path.replaceAll(".", "\\.")).join("|")})`, "gm");

function pointIntoEngine(text: string, rootDir: string, engineDir: string): string {
  return rootDir === engineDir ? text : text.replace(ENGINE_PATH_PATTERN, (path) => enginePathFromRoot(rootDir, engineDir, path));
}

const COMMAND_REFERENCE_LINE = /^Full command \+ tool reference:.*$/m;

/** In an install, the statement of how a playbook's lines are read goes beside the workflow's command line; where there is no such line it closes the text. */
function addInstallReading(text: string, engineFolder: string | undefined): string {
  if (engineFolder === undefined) return text;
  const reading = installReading(engineFolder);
  return COMMAND_REFERENCE_LINE.test(text) ? text.replace(COMMAND_REFERENCE_LINE, (line) => `${line}\n\n${reading}`) : `${text.trimEnd()}\n\n${reading}\n`;
}

/** Absolute override path for a tool key in the engine folder (missing → empty). */
function overrideFile(engineDir: string, key: string): string {
  return join(engineDir, INIT_OVERRIDES_DIR, `${key}.md`);
}

/**
 * Generate every init file in SUPPORTED_TOOLS from the engine's source and
 * per-tool overrides, written under the root, with the sheet of the rules an
 * init file imports, and the launcher beside them in an install. Idempotent: same inputs yield byte-identical files. Returns the init
 * file paths written, sorted for deterministic output.
 */
export async function generateInitFiles(rootDir: string, engineDir: string = rootDir): Promise<string[]> {
  const sourceContent = await readMarkdown(join(engineDir, INIT_SOURCE_FILE));
  // Made first, so no init file ever imports a sheet that is not there.
  writeSheet({ rootDir, engineDir });

  const written: string[] = [];
  for (const tool of SUPPORTED_TOOLS) {
    const overridePath = overrideFile(engineDir, tool.key);
    const overrideContent = (await fileExists(overridePath))
      ? await readMarkdown(overridePath)
      : "";
    const outputPath = join(rootDir, tool.outputFile);
    await ensureDir(dirname(outputPath));
    const rendered = pointIntoEngine(renderInitFile(sourceContent, overrideContent, tool), rootDir, engineDir);
    // The statement of how a playbook's lines are read is in the loaded file already.
    await writeMarkdown(outputPath, tool.loads === undefined ? addInstallReading(rendered, installEngineFolder(rootDir, engineDir)) : rendered);
    written.push(outputPath);
  }

  await generateLauncher(rootDir, engineDir);

  written.sort((left, right) => left.localeCompare(right));
  return written;
}
