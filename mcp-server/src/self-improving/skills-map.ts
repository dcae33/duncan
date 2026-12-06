import { tokenize } from "./tokenize.js";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readMarkdown, writeMarkdown, fileExists, ensureDir } from "../utils/files.js";
import { readMetadata } from "./metadata.js";
import type { ResolvedItems, RetiredItem } from "../workspaces/layers.js";

/**
 * Skills map — a derived, rebuildable index of the skills directory.
 *
 * The SKILLS analog of MEMORY.md: a lookup cache over file-canonical truth (each
 * SKILL.md's frontmatter + description), never a second authoritative copy. It is
 * appended on skill-create (via apply) and fully rebuildable from the directory
 * via syncSkillsMap. It holds nothing that cannot be regenerated from the skills,
 * so it can never drift into a parallel source of truth.
 *
 * An instance with workspaces has its own map at assistant/skills-map.md, built from the resolved
 * layers (the engine's playbooks and each workspace's skills); the engine's index beside its
 * playbooks lists the engine's alone.
 */

export const SKILLS_MAP_FILENAME = "SKILLS.md";

/**
 * The model tiers, capability-relative rather than named after models.
 *
 * `haiku-class` would be obsolete the week a generation ships; `light` still means the cheapest thing
 * that can do the job, whatever that is this month. Which concrete model a tier maps to is the
 * session's business, not the repo's — this repo is a swappable loader and cannot bind a host LLM's
 * hand, so it declares intent and says so plainly rather than pretending to enforce.
 */
export const MODEL_TIERS = ["light", "standard", "frontier"] as const;

export type ModelTier = (typeof MODEL_TIERS)[number];

/**
 * What an undeclared skill reads as: today's behaviour exactly. The whole declaration is additive —
 * a repo that ignores model tiers entirely gets the workflow it already had.
 */
export const DEFAULT_MODEL_TIER: ModelTier = "frontier";

/**
 * Recall-shaped or judgement-shaped: whether the skill looks things up or decides something.
 *
 * The split is what makes routing arguable at all — a lookup a small model gets right is a lookup, and
 * a plan review a small model gets plausibly wrong is a review nobody caught. Judgement skills stay on
 * frontier in this milestone regardless of what their frontmatter declares.
 */
export const SKILL_CLASSIFICATIONS = ["recall", "judgement"] as const;

export type SkillClassification = (typeof SKILL_CLASSIFICATIONS)[number];

/** An undeclared skill is unclassified — not recall by default, because "not yet decided" is a fact. */
export const UNCLASSIFIED = "unclassified";

export { tokenize };

export interface SkillEntry {
  /** Skill name (frontmatter `name`, else the directory name). */
  name: string;
  /** Stable dedup-key (frontmatter `dedup-key`, else `skill:{dir}`). */
  dedupKey: string;
  /** One-line description (frontmatter `description`, else first body line). */
  description: string;
  /** Tokens for the similarity flagger, derived from name + description. */
  keywords: string[];
  /** Declared tier, or the frontier default. Never absent — a reader should not have to know the rule. */
  modelTier: ModelTier;
  /** Whether the tier was declared or defaulted. The gate cares which; a renderer does not. */
  tierDeclared: boolean;
  /** `recall`, `judgement`, or `unclassified` when the skill has not been classified yet. */
  classification: SkillClassification | typeof UNCLASSIFIED;
  /** The one sentence of why. Empty exactly when unclassified. */
  classificationReason: string;
  /**
   * What was refused in this skill's frontmatter, each naming the rule it broke.
   *
   * Carried on the entry rather than thrown: one skill with a mistyped tier must not take the whole
   * index down, and a refusal nobody can see is a refusal that reads as an absent declaration. The
   * entry falls back to the defaults, so a refused declaration behaves as if it were never made.
   */
  refusals: string[];
}



/**
 * Best one-line description from a body: the first prose line, skipping a leading
 * markdown heading; falls back to the heading text if the body is only headings.
 */
function firstDescriptionLine(body: string): string {
  const lines = body.split("\n").map((value) => value.trim()).filter((value) => value.length > 0);
  const prose = lines.find((value) => !value.startsWith("#"));
  if (prose) return prose;
  const heading = lines.find((value) => value.startsWith("#"));
  return heading ? heading.replace(/^#+\s*/, "") : "";
}

/** The tier, classification and reason a frontmatter declares — and what it got wrong saying so. */
interface Routing {
  modelTier: ModelTier;
  tierDeclared: boolean;
  classification: SkillClassification | typeof UNCLASSIFIED;
  classificationReason: string;
  refusals: string[];
}

/** What an undeclared (or wholly refused) skill reads as. */
function unrouted(refusals: string[] = []): Routing {
  return {
    modelTier: DEFAULT_MODEL_TIER,
    tierDeclared: false,
    classification: UNCLASSIFIED,
    classificationReason: "",
    refusals,
  };
}

/**
 * Read the routing declaration out of one skill's frontmatter.
 *
 * The parsing lives here, beside the index that already reads this frontmatter, because the spec asks
 * for one authoritative index and a second parser is how two readers come to disagree about what a
 * skill declared. Every refusal names the rule rather than the field alone: an author who mistyped a
 * tier needs the closed set, and an author who classified without saying why needs to be told that the
 * reason is the point — a taxonomy of bare labels records what someone believed, not what a skill does.
 */
function readRouting(frontmatter: Record<string, unknown>): Routing {
  const refusals: string[] = [];

  const declaredTier = frontmatter["model-tier"];
  let modelTier: ModelTier = DEFAULT_MODEL_TIER;
  let tierDeclared = false;
  if (declaredTier !== undefined) {
    if (typeof declaredTier === "string" && (MODEL_TIERS as readonly string[]).includes(declaredTier)) {
      modelTier = declaredTier as ModelTier;
      tierDeclared = true;
    } else {
      refusals.push(
        `model-tier ${JSON.stringify(declaredTier)} is not one of ${MODEL_TIERS.join(", ")} — ` +
          `tiers are capability-relative so the vocabulary survives model generations; read as ${DEFAULT_MODEL_TIER}`,
      );
    }
  }

  const declaredClass = frontmatter["classification"];
  const declaredReason = frontmatter["classification-reason"];
  let classification: SkillClassification | typeof UNCLASSIFIED = UNCLASSIFIED;
  let classificationReason = "";

  if (declaredClass !== undefined) {
    if (typeof declaredClass !== "string" || !(SKILL_CLASSIFICATIONS as readonly string[]).includes(declaredClass)) {
      refusals.push(
        `classification ${JSON.stringify(declaredClass)} is not one of ${SKILL_CLASSIFICATIONS.join(", ")} — ` +
          `read as ${UNCLASSIFIED}`,
      );
    } else if (typeof declaredReason !== "string" || declaredReason.trim() === "") {
      refusals.push(
        `classification "${declaredClass}" needs classification-reason — a classification without its ` +
          `reasoning cites nothing, and the taxonomy is meant to record what the skill does; read as ${UNCLASSIFIED}`,
      );
    } else {
      classification = declaredClass as SkillClassification;
      classificationReason = declaredReason.trim();
    }
  } else if (typeof declaredReason === "string" && declaredReason.trim() !== "") {
    refusals.push("classification-reason without a classification says why about nothing");
  }

  return { modelTier, tierDeclared, classification, classificationReason, refusals };
}

/**
 * One skill's entry from its SKILL.md. Tolerant of both authored skills (name/description in
 * frontmatter) and auto-accreted ones (provenance frontmatter only).
 */
async function readSkillEntry(folderName: string, skillFile: string): Promise<SkillEntry> {
  // Tolerate malformed frontmatter (e.g. an unquoted `argument-hint: [a|b]`):
  // fall back to a directory-named entry rather than crashing the whole scan.
  let frontmatter: Record<string, unknown>;
  let body: string;
  try {
    ({ frontmatter, body } = await readMetadata(skillFile));
  } catch {
    return {
      name: folderName,
      dedupKey: `skill:${folderName}`,
      description: "",
      keywords: tokenize(folderName),
      ...unrouted(["frontmatter did not parse — any routing declaration in it is unread"]),
    };
  }
  const name = typeof frontmatter["name"] === "string" ? frontmatter["name"] : folderName;
  const dedupKey =
    typeof frontmatter["dedup-key"] === "string"
      ? frontmatter["dedup-key"]
      : `skill:${folderName}`;
  const description =
    typeof frontmatter["description"] === "string"
      ? frontmatter["description"]
      : firstDescriptionLine(body);

  return {
    name,
    dedupKey,
    description,
    keywords: tokenize(`${name} ${description}`),
    ...readRouting(frontmatter),
  };
}

/**
 * Build the skills map of one skills directory by reading each skill's frontmatter + description.
 * Sorted by name for deterministic output. Skips archive and dot/underscore directories.
 */
export async function buildSkillsMap(skillsDir: string): Promise<SkillEntry[]> {
  let dirents;
  try {
    dirents = await readdir(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const entries: SkillEntry[] = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith("_") || dirent.name.startsWith(".")) {
      continue;
    }
    const skillFile = join(skillsDir, dirent.name, "SKILL.md");
    if (!(await fileExists(skillFile))) continue;
    entries.push(await readSkillEntry(dirent.name, skillFile));
  }

  entries.sort((left, right) => left.name.localeCompare(right.name));
  return entries;
}

/** A skill of an instance: its entry, the layer it comes from, and the layers it replaces. */
export interface LayeredSkillEntry extends SkillEntry {
  layer: string;
  replaces: string[];
  /** Absolute path of the SKILL.md that wins. */
  file: string;
}

/**
 * The instance's skills from the resolved layers (workspaces/layers.ts): the engine's playbooks plus
 * each workspace's skills, one entry per name, a retired name left out. Sorted by name.
 */
export async function buildLayeredSkillsMap(resolved: ResolvedItems): Promise<LayeredSkillEntry[]> {
  const entries: LayeredSkillEntry[] = [];
  for (const item of resolved.items) {
    entries.push({ ...(await readSkillEntry(item.name, item.file)), layer: item.layer, replaces: item.replaces, file: item.file });
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  return entries;
}

function routingBadge(entry: SkillEntry): string {
  return `[${entry.classification} · ${entry.modelTier}${entry.tierDeclared ? "" : " by default"}]`;
}

/**
 * Render the skills map as a human-and-machine readable index.
 *
 * The routing badge carries the tier and the classification but not the reason: the reason is a
 * sentence, and seventeen sentences turn an index into a document nobody scans. The reason lives in
 * the frontmatter it was written in and reaches a reader through the command's output.
 */
export function renderSkillsMap(entries: SkillEntry[]): string {
  const lines = entries.map((entry) => `- **${entry.name}** (\`${entry.dedupKey}\`) ${routingBadge(entry)} — ${entry.description}`);
  return `# Skills Map\n\n> Derived index, rebuildable from the skills' frontmatter. Do not hand-edit.\n\n${lines.join("\n")}\n`;
}

/** The instance's map, relative to the root: no host reads it, so it sits with the other machine data. */
export const INSTANCE_SKILLS_MAP = "assistant/skills-map.md";

/** Render the instance's map: every skill with the layer it comes from, then the names a workspace retired. */
export function renderLayeredSkillsMap(entries: LayeredSkillEntry[], retired: RetiredItem[]): string {
  const lines = entries.map((entry) => {
    const from = entry.replaces.length > 0 ? `from ${entry.layer}, replacing ${entry.replaces.join(", ")}` : `from ${entry.layer}`;
    return `- **${entry.name}** (\`${entry.dedupKey}\`) ${routingBadge(entry)} ${from}: ${entry.description}`;
  });
  const retiredLines = retired.map((item) => `- **${item.name}** retired by ${item.workspace}${item.date ? ` on ${item.date}` : ""}${item.reason ? `: ${item.reason}` : ""}`);
  const retiredSection = retiredLines.length > 0 ? `\n## Retired\n\n${retiredLines.join("\n")}\n` : "";
  return (
    "# Skills Map\n\n> Derived index of this instance's skills: the engine's playbooks and each workspace's skills. " +
    `Rebuilt by the skills-map command. Do not hand-edit.\n\n${lines.join("\n")}\n${retiredSection}`
  );
}

/** Absolute path of the map file for a skills directory. */
export function skillsMapPath(skillsDir: string): string {
  return join(skillsDir, SKILLS_MAP_FILENAME);
}

/**
 * Rebuild the skills map from the directory and write it. Returns the entries.
 * Idempotent: same directory state yields the same map.
 */
export async function syncSkillsMap(skillsDir: string): Promise<SkillEntry[]> {
  const entries = await buildSkillsMap(skillsDir);
  await writeMarkdown(skillsMapPath(skillsDir), renderSkillsMap(entries));
  return entries;
}

/** Rebuild the instance's map from the resolved layers and write it under the root. Returns the entries. */
export async function syncInstanceSkillsMap(rootDir: string, resolved: ResolvedItems): Promise<LayeredSkillEntry[]> {
  const entries = await buildLayeredSkillsMap(resolved);
  const path = join(rootDir, INSTANCE_SKILLS_MAP);
  await ensureDir(dirname(path));
  await writeMarkdown(path, renderLayeredSkillsMap(entries, resolved.retired));
  return entries;
}

/** Read the rendered map text if it exists (for callers that want the raw index). */
export async function readSkillsMap(skillsDir: string): Promise<string> {
  const path = skillsMapPath(skillsDir);
  return (await fileExists(path)) ? readMarkdown(path) : "";
}
