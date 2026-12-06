import { readFile, readdir, rm, rmdir } from "node:fs/promises";
import { join, dirname, relative, sep } from "node:path";
import { writeMarkdown, ensureDir, readMarkdown } from "../utils/files.js";
import { ENGINE_LAYER, SKILL_FILE, resolveLayers, type ResolvedItem, type ResolvedItems } from "../workspaces/layers.js";
import { splitFrontmatter, joinFrontmatter } from "./metadata.js";
import { PLAYBOOKS_HOME, enginePathFromRoot, installEngineFolder, installReading, playbooksHome, regenerateCommand } from "./paths.js";

/**
 * Skill wrappers — generated thin adapters that let a host LLM (Claude Code)
 * discover skills whose canonical content lives elsewhere.
 *
 * The source of truth is the skill that wins across the layers: the engine's playbook at
 * `domains/it/playbooks/<name>/SKILL.md`, or a workspace's `skills/<name>/SKILL.md` that adds or
 * replaces one (full frontmatter + body, repo-owned and LLM-neutral). The wrapper at
 * `.claude/skills/<name>/SKILL.md` is DERIVED: it carries only the discovery
 * frontmatter (name/description/argument-hint) plus a `source` pointer, and a
 * body that redirects to the playbook. Wrappers are never authored by hand and
 * never a second source of truth — regenerating yields byte-identical output.
 */

/** Where Claude Code looks for skills, relative to the repo root. */
export const SKILLS_WRAPPER_HOME = ".claude/skills";

/** Where the Gemini CLI looks for custom commands, relative to the repo root. */
export const GEMINI_COMMANDS_HOME = ".gemini/commands";

/** Where Cursor looks for custom commands, relative to the repo root. */
export const CURSOR_COMMANDS_HOME = ".cursor/commands";

/** How the marker of a generated wrapper begins, whatever its source text said when it was written. */
const GENERATED_LINE_START = "<!-- GENERATED — do not edit.";
const GEMINI_GENERATED_LINE_START = "# GENERATED — do not edit.";

/** Marks a wrapper file as generated so no one hand-edits it. */
const generatedMarker = (engineFolder?: string): string =>
  `<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via \`${regenerateCommand(engineFolder)} sync-wrappers\`. -->`;

/**
 * Build a wrapper document from a playbook's frontmatter. Pure: no I/O. Copies
 * only the discovery fields (name/description, and argument-hint when present),
 * adds a `source` pointer, and emits the fixed redirect body. Deterministic
 * field order keeps regeneration byte-identical. `engineFolder` is set in an install only: the body
 * then says how the playbook's lines are read there and the marker names the launcher.
 */
export function renderWrapper(frontmatter: Record<string, unknown>, name: string, playbooks: string = PLAYBOOKS_HOME, engineFolder?: string): string {
  const playbookPath = `${playbooks}/${name}/SKILL.md`;
  const playbookDir = `${playbooks}/${name}/`;

  const discovery: Record<string, unknown> = {
    name: typeof frontmatter["name"] === "string" ? frontmatter["name"] : name,
  };
  if (typeof frontmatter["description"] === "string") {
    discovery["description"] = frontmatter["description"];
  }
  if (frontmatter["argument-hint"] !== undefined) {
    discovery["argument-hint"] = frontmatter["argument-hint"];
  }
  discovery["source"] = playbookPath;

  const reading = engineFolder === undefined ? "" : `\n${installReading(engineFolder)}\n`;
  const body = `${generatedMarker(engineFolder)}\n\nThis skill's instructions live in \`${playbookPath}\`. Read that file and follow it; treat \`${playbookDir}\` as the skill's base directory.\n${reading}`;
  return joinFrontmatter(discovery, body);
}

// ── Gemini CLI + Cursor custom-command wrappers ──
// Same principle as the Claude wrapper: a thin, derived pointer to the canonical
// playbook. Only the surface format differs (Gemini = TOML command, Cursor =
// Markdown command). Neither ever carries the playbook body.

const cursorGeneratedMarker = (engineFolder?: string): string =>
  `<!-- GENERATED — do not edit. Source of truth: the playbook it points to. Regenerate via \`${regenerateCommand(engineFolder)} sync-wrappers\`. -->`;

/** A skill's one-line description, falling back to a generated line when absent. */
function discoveryDescription(frontmatter: Record<string, unknown>, name: string): string {
  const description = frontmatter["description"];
  return typeof description === "string" && description.trim()
    ? description.trim()
    : `Run the ${name} workflow.`;
}

/** Escape a string as a TOML basic (single-line) string, including the quotes. */
function tomlBasicString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Gemini CLI custom command (TOML). A one-line `description` plus a `prompt`
 * that redirects the model to read and follow the canonical playbook, forwarding
 * Gemini's {{args}} placeholder. Deterministic field order → byte-identical regen.
 */
export function renderGeminiCommand(frontmatter: Record<string, unknown>, name: string, playbooks: string = PLAYBOOKS_HOME, engineFolder?: string): string {
  const playbookPath = `${playbooks}/${name}/SKILL.md`;
  const playbookDir = `${playbooks}/${name}/`;
  const prompt =
    `Read ${playbookPath} and follow it as the instructions for this command. ` +
    `Treat ${playbookDir} as the base directory. ${engineFolder === undefined ? "" : `${installReading(engineFolder)} `}Arguments: {{args}}`;
  const marker = `# GENERATED — do not edit. Source of truth: ${playbookPath}. Regenerate via \`${regenerateCommand(engineFolder)} sync-wrappers\`.`;
  return [
    marker,
    `description = ${tomlBasicString(discoveryDescription(frontmatter, name))}`,
    `prompt = ${tomlBasicString(prompt)}`,
    "",
  ].join("\n");
}

/**
 * Cursor custom command (Markdown). The filename is the command name; the body
 * redirects to the canonical playbook and notes that trailing text is the
 * argument (Cursor has no placeholder token).
 */
export function renderCursorCommand(frontmatter: Record<string, unknown>, name: string, playbooks: string = PLAYBOOKS_HOME, engineFolder?: string): string {
  const playbookPath = `${playbooks}/${name}/SKILL.md`;
  const playbookDir = `${playbooks}/${name}/`;
  return [
    cursorGeneratedMarker(engineFolder),
    "",
    `# ${name}`,
    "",
    discoveryDescription(frontmatter, name),
    "",
    `Read \`${playbookPath}\` and follow it as the instructions for this command. ` +
      `Treat \`${playbookDir}\` as the base directory. Any text after the command is the argument.`,
    ...(engineFolder === undefined ? [] : ["", installReading(engineFolder)]),
    "",
  ].join("\n");
}

/**
 * A wrapper target: one host tool's custom-command surface. Each declares where
 * its wrapper file lives (relative to the repo root) and how to render it from a
 * playbook's discovery frontmatter — mirroring init-files.ts SUPPORTED_TOOLS.
 * The playbook stays the single source of truth; every target emits a thin
 * pointer to it.
 */
export interface WrapperTarget {
  key: string;
  /** The folder the host reads, relative to the root. */
  home: string;
  /** The wrapper file's extension, absent when the wrapper is a folder of its own named for the skill. */
  extension?: string;
  /** What a generated wrapper's line starts with; a file without such a line was written by a person. */
  marker: string;
  outputPath: (name: string) => string;
  /** `playbooks` is the playbooks folder as the host reads it from the root, domains/it/playbooks by default; `engineFolder` is the engine folder in use, given in an install only. */
  render: (frontmatter: Record<string, unknown>, name: string, playbooks?: string, engineFolder?: string) => string;
}

export const WRAPPER_TARGETS: readonly WrapperTarget[] = [
  { key: "claude", home: SKILLS_WRAPPER_HOME, marker: GENERATED_LINE_START, outputPath: (name) => `${SKILLS_WRAPPER_HOME}/${name}/SKILL.md`, render: renderWrapper },
  { key: "gemini", home: GEMINI_COMMANDS_HOME, extension: ".toml", marker: GEMINI_GENERATED_LINE_START, outputPath: (name) => `${GEMINI_COMMANDS_HOME}/${name}.toml`, render: renderGeminiCommand },
  { key: "cursor", home: CURSOR_COMMANDS_HOME, extension: ".md", marker: GENERATED_LINE_START, outputPath: (name) => `${CURSOR_COMMANDS_HOME}/${name}.md`, render: renderCursorCommand },
];

const DISCOVERY_FIELDS = ["name", "description", "argument-hint"] as const;

/**
 * Read a playbook's discovery frontmatter. Tolerates malformed YAML the same way
 * buildSkillsMap does: real skills carry an unquoted `argument-hint: [a|b]` that
 * is invalid YAML, so on a parse failure we scrape the discovery fields straight
 * from the raw frontmatter lines (first `key: value` wins). The scraped values
 * are re-emitted by joinFrontmatter, which quotes them into valid YAML.
 */
async function readDiscoveryFrontmatter(filePath: string): Promise<Record<string, unknown>> {
  const content = await readMarkdown(filePath);
  try {
    return splitFrontmatter(content).frontmatter;
  } catch {
    const lines = content.split("\n");
    if (lines[0]?.trim() !== "---") return {};
    const frontmatter: Record<string, unknown> = {};
    for (const line of lines.slice(1)) {
      if (line.trim() === "---") break;
      const separator = line.indexOf(":");
      if (separator === -1) continue;
      const key = line.slice(0, separator).trim();
      if ((DISCOVERY_FIELDS as readonly string[]).includes(key) && !(key in frontmatter)) {
        frontmatter[key] = line.slice(separator + 1).trim();
      }
    }
    return frontmatter;
  }
}

/** The engine's playbooks alone, as one layer: what a caller that passes no resolved skills gets. */
function engineSkills(engineDir: string): ResolvedItems {
  return resolveLayers([{ name: ENGINE_LAYER, path: playbooksHome(engineDir) }]);
}

/**
 * The folder holding a skill's folder as a host reads it from the root, the one place a wrapper's
 * path is computed: the engine's playbooks by the engine path rule, a workspace's skills folder by its
 * path from the root.
 */
function skillsFolderFromRoot(rootDir: string, engineDir: string, item: ResolvedItem): string {
  return item.workspace === undefined ? enginePathFromRoot(rootDir, engineDir, PLAYBOOKS_HOME) : relative(rootDir, dirname(item.dir)).split(sep).join("/");
}

/**
 * Generate (or regenerate) every target's wrapper for a single skill. Reads the discovery frontmatter
 * once from the file that wins among `skills` (the engine's playbooks when none are given) and writes
 * one derived thin-pointer wrapper per WRAPPER_TARGETS entry under the root. Idempotent; returns the
 * paths written.
 */
export async function generateWrapper(
  rootDir: string,
  name: string,
  engineDir: string = rootDir,
  skills: ResolvedItems = engineSkills(engineDir),
): Promise<string[]> {
  const dir = join(playbooksHome(engineDir), name);
  const item = skills.items.find((candidate) => candidate.name === name) ?? { name, layer: ENGINE_LAYER, dir, file: join(dir, SKILL_FILE), replaces: [] };
  const frontmatter = await readDiscoveryFrontmatter(item.file);
  const folder = skillsFolderFromRoot(rootDir, engineDir, item);
  const engineFolder = installEngineFolder(rootDir, engineDir);
  const written: string[] = [];
  for (const target of WRAPPER_TARGETS) {
    const outputPath = join(rootDir, target.outputPath(name));
    await ensureDir(dirname(outputPath));
    await writeMarkdown(outputPath, target.render(frontmatter, name, folder, engineFolder));
    written.push(outputPath);
  }
  return written;
}

/**
 * Regenerate wrappers for every skill of `skills` (the engine's playbooks when none are given), and
 * remove the generated wrappers of a skill that is not among them: a retired one, or one of a workspace
 * no longer mounted. Archive and dot/underscore folders are skipped as everywhere skills are read.
 * Idempotent: same skill state yields byte-identical wrappers and a second run removes nothing. Both
 * lists are absolute paths, sorted for deterministic output.
 */
export async function reconcileWrappers(
  rootDir: string,
  engineDir: string = rootDir,
  skills: ResolvedItems = engineSkills(engineDir),
): Promise<{ written: string[]; removed: string[] }> {
  const written: string[] = [];
  for (const item of skills.items) {
    written.push(...(await generateWrapper(rootDir, item.name, engineDir, skills)));
  }
  const resolved = new Set(skills.items.map((item) => item.name));
  const removed: string[] = [];
  for (const name of await wrapperNames(rootDir)) {
    if (resolved.has(name)) continue;
    removed.push(...(await generatedWrappers(rootDir, name)));
    await removeWrapper(rootDir, name, { generatedOnly: true });
  }

  const byPath = (left: string, right: string): number => left.localeCompare(right);
  return { written: written.sort(byPath), removed: removed.sort(byPath) };
}

export async function syncWrappers(rootDir: string, engineDir: string = rootDir, skills: ResolvedItems = engineSkills(engineDir)): Promise<string[]> {
  return (await reconcileWrappers(rootDir, engineDir, skills)).written;
}

/** The names of the skills any host's folder holds a wrapper for, whoever wrote it. */
async function wrapperNames(rootDir: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const target of WRAPPER_TARGETS) {
    for (const entry of await readdir(join(rootDir, target.home), { withFileTypes: true }).catch(() => [])) {
      if (target.extension === undefined && entry.isDirectory()) names.add(entry.name);
      else if (target.extension !== undefined && entry.isFile() && entry.name.endsWith(target.extension)) names.add(entry.name.slice(0, -target.extension.length));
    }
  }
  return names;
}

/** The wrapper files of one skill that carry their host's generated marker. */
async function generatedWrappers(rootDir: string, name: string): Promise<string[]> {
  const generated: string[] = [];
  for (const target of WRAPPER_TARGETS) {
    const path = join(rootDir, target.outputPath(name));
    const text = await readFile(path, "utf-8").catch(() => null);
    if (text !== null && text.split("\n").some((line) => line.startsWith(target.marker))) generated.push(path);
  }
  return generated;
}

/**
 * Remove a skill's wrappers across every target so it disappears from all host
 * tools (used when a skill is retired). The Claude wrapper is a directory; the
 * Gemini/Cursor wrappers are single files. Non-destructive to the playbook,
 * which is the source of truth. No-op when a wrapper is already absent. With generatedOnly a file
 * without the generated marker is left alone, and the Claude folder goes only when nothing else is in it.
 */
export async function removeWrapper(rootDir: string, name: string, options: { generatedOnly?: boolean } = {}): Promise<void> {
  if (options.generatedOnly) {
    for (const path of await generatedWrappers(rootDir, name)) await rm(path);
    await rmdir(join(rootDir, SKILLS_WRAPPER_HOME, name)).catch(() => undefined);
    return;
  }
  await rm(join(rootDir, SKILLS_WRAPPER_HOME, name), { recursive: true, force: true });
  for (const target of WRAPPER_TARGETS) {
    if (target.key === "claude") continue;
    await rm(join(rootDir, target.outputPath(name)), { force: true });
  }
}
