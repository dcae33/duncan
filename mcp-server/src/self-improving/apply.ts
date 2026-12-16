import { dirname, join, basename } from "node:path";
import { readMarkdown, writeMarkdown, fileExists, ensureDir } from "../utils/files.js";
import { type Proposal } from "./proposal.js";
import { isLayerConsistent } from "./routing.js";
import { checkConstitution } from "./constitution.js";
import {
  joinFrontmatter,
  readMetadata,
  type LifecycleMetadata,
} from "./metadata.js";
import { INSTANCE_SKILLS_MAP, syncInstanceSkillsMap, syncSkillsMap, skillsMapPath } from "./skills-map.js";
import { retireSkill, retireSkillInInstance, archiveFile, archiveLine } from "./retire.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import type { WriteScope } from "../workspaces/personal.js";
import { resolveNamedItems } from "../workspaces/layers.js";
import { generateWrapper, removeWrapper } from "./skill-wrappers.js";
import { MEMORY_HOME, CONVENTIONS_FILE } from "./paths.js";

/**
 * Proposal application — the actuator side of the loop.
 *
 * Persists a single approved proposal to its routed destination. This is the
 * confirm-before-persist keystone: it writes ONLY when `approved` is true, never
 * targets a constitution file, and never lets a personal-typed proposal land in
 * a product layer. Every new file carries Phase 0 provenance frontmatter; patched
 * files have their provenance refreshed in place.
 */

const DEFAULT_SOURCE = "self-improving-loop";
const PROFILE_SECTION = "## Self-Improving (auto-added)";
const CONVENTIONS_SECTION = "## Learned Conventions";

export interface ApplyOptions {
  /** The operator's explicit approval. Without it, nothing is written. */
  approved: boolean;
  /** ISO date to stamp (passed in — no clock here, for determinism). */
  date: string;
  /** Provenance source label. */
  source?: string;
  /**
   * Repo root, used to anchor neutral feature-data homes (e.g. memory). When set,
   * a memory-fact is forced into the repo-owned MEMORY_HOME regardless of the
   * target path — it can never land in a host LLM's storage.
   */
  rootDir?: string;
  /**
   * Absolute memory folder for a memory-fact, chosen by the caller. Workspace mode passes the memory
   * folder of the write target (workspace-apply.ts); it wins over the legacy MEMORY_HOME. It is a
   * folder the caller computed from the instance, never a path a producer supplied.
   */
  memoryHome?: string;
  /**
   * Absolute conventions file for a convention-rule, chosen by the caller. Workspace mode passes the
   * write target's conventions.md (workspace-apply.ts); it wins over the root's conventions file.
   */
  conventionsFile?: string;
  /**
   * Workspace mode: the instance a created or patched skill belongs to (workspace-apply.ts). Its
   * wrappers then point at the skill that wins across the layers, and a create refreshes the
   * instance's map under the root instead of a map beside the skill.
   */
  instance?: LoadedInstance;
  /** The engine folder the instance's skills are resolved with; the root when absent. */
  engineDir?: string;
  /** Workspace mode: the scope that picks the workspace a retired marker is written to. */
  writeScope?: WriteScope;
}

export interface ApplyResult {
  /** Files created or modified. */
  written: string[];
}

/**
 * Build the provenance/lifecycle frontmatter for a newly accreted file. New
 * items are born provisional and earn established status through real usage
 * (see usage.ts).
 */
function provenanceFor(proposal: Proposal, options: ApplyOptions): LifecycleMetadata {
  return {
    source: options.source ?? DEFAULT_SOURCE,
    added: options.date,
    evidence: proposal.evidence.map((reference) => reference.ref),
    "dedup-key": proposal.dedupKey,
    "use-count": 0,
    provisional: true,
  };
}

/** First non-empty line of the change, for a MEMORY.md pointer hook. */
function firstLine(text: string): string {
  const line = text.split("\n").map((value) => value.trim()).find((value) => value.length > 0);
  return line ?? "";
}

/** Refuse what no approval lets through: a target the constitution protects, a mis-routed layer, a skill with no description. */
export function checkApply(proposal: Proposal): void {
  const constitution = checkConstitution(proposal);
  if (!constitution.allowed) {
    throw new Error(`apply refused: ${constitution.reason}`);
  }
  if (!isLayerConsistent(proposal.type, proposal.layer)) {
    throw new Error(
      `apply refused: type "${proposal.type}" cannot resolve to layer "${proposal.layer}" (layer leakage)`,
    );
  }
  if (proposal.type === "skill-create" && !proposal.description?.trim()) {
    throw new Error(`apply refused: skill-create "${proposal.target}" needs a description for the skill list`);
  }
}

/**
 * Persist an approved proposal. Throws (refuses) when approval is missing, the
 * target is constitution-protected, or the declared layer is mis-routed.
 */
export async function applyProposal(
  proposal: Proposal,
  options: ApplyOptions,
): Promise<ApplyResult> {
  if (!options.approved) {
    throw new Error("apply refused: proposal is not approved (confirm-before-persist)");
  }
  checkApply(proposal);

  switch (proposal.type) {
    case "memory-fact":
      return applyMemoryFact(proposal, options);
    case "profile-fact":
      return applyProfileFact(proposal, options);
    case "skill-create":
      return applySkillCreate(proposal, options);
    case "skill-patch":
      return applySkillPatch(proposal, options);
    case "convention-rule":
      return applyConventionRule(proposal, options);
    case "decay":
      return applyDecay(proposal, options);
    default:
      throw new Error(`apply refused: type "${proposal.type}" is not persistable in this phase`);
  }
}

/** memory-fact → a new memory file with frontmatter + a MEMORY.md pointer line. */
async function applyMemoryFact(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  const written: string[] = [];
  // The home is the repo-owned neutral MEMORY_HOME when a rootDir is known; the
  // proposal only names the file. This is what keeps a memory-fact from ever
  // landing in a host LLM's storage, whatever target a producer passes.
  const dir = options.memoryHome ?? (options.rootDir ? join(options.rootDir, MEMORY_HOME) : dirname(proposal.target));
  const filePath = join(dir, basename(proposal.target));
  await ensureDir(dir);
  const document = joinFrontmatter(provenanceFor(proposal, options), proposal.change);
  await writeMarkdown(filePath, document);
  written.push(filePath);

  // Pointer in the adjacent MEMORY.md index.
  const indexPath = join(dir, "MEMORY.md");
  const pointer = `- [${proposal.dedupKey}](${basename(filePath)}) — ${firstLine(proposal.change)}`;
  const existing = (await fileExists(indexPath)) ? await readMarkdown(indexPath) : "";
  const next = existing.trimEnd().length > 0 ? `${existing.trimEnd()}\n${pointer}\n` : `${pointer}\n`;
  await writeMarkdown(indexPath, next);
  written.push(indexPath);

  return { written };
}

/** profile-fact → an appended line with inline provenance under a managed section. */
async function applyProfileFact(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  const source = options.source ?? DEFAULT_SOURCE;
  // Profile facts are lines, not files; carry provenance + trial status inline.
  const provenance = `<!-- source: ${source}; added: ${options.date}; dedup-key: ${proposal.dedupKey}; provisional: true; use-count: 0 -->`;
  const line = `- ${proposal.change.trim()} ${provenance}`;

  let content = (await fileExists(proposal.target)) ? await readMarkdown(proposal.target) : "";
  if (!content.includes(PROFILE_SECTION)) {
    content = `${content.trimEnd()}\n\n${PROFILE_SECTION}\n`;
  }
  content = `${content.trimEnd()}\n${line}\n`;
  await writeMarkdown(proposal.target, content);
  return { written: [proposal.target] };
}

/**
 * decay → archive the target non-destructively (the retire half of decay). A
 * skill directory goes through the skill retire; a single memory file through
 * the generalized file archive. The proposal's change carries the reason.
 * Approval is already enforced by applyProposal; nothing is ever deleted.
 */
async function applyDecay(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  const retireOptions = { approved: true, date: options.date, reason: proposal.change.trim() };
  // A `file#id` target is a single append-only line (profile fact / learned
  // convention): archive just that line, leaving the rest of the file intact.
  if (proposal.target.includes("#")) {
    const result = await archiveLine(proposal.target, retireOptions);
    return { written: [result.archivedTo] };
  }
  if (proposal.target.endsWith("SKILL.md") && options.instance !== undefined) {
    const name = basename(dirname(proposal.target));
    const result = await retireSkillInInstance(options.instance, options.engineDir ?? options.instance.rootDir, name, retireOptions, options.writeScope);
    return { written: [result.archivedTo, result.marker].filter((path): path is string => path !== undefined) };
  }
  if (proposal.target.endsWith("SKILL.md")) {
    const result = await retireSkill(proposal.target, retireOptions);
    // Retiring archives the playbook; also drop the generated Claude wrapper so
    // the skill disappears from the host LLM. Non-destructive to the playbook.
    if (options.rootDir) {
      await removeWrapper(options.rootDir, basename(dirname(proposal.target)));
    }
    return { written: [result.archivedTo] };
  }
  const result = await archiveFile(proposal.target, retireOptions);
  return { written: [result.archivedTo] };
}

/**
 * convention-rule → an appended rule with inline provenance under a managed
 * section of a conventions file: the workspace's one the caller chose, else the
 * root's (the product analog of a profile-fact append). Routed to product; the
 * layer check in applyProposal already refuses a personal-declared convention-rule.
 */
async function applyConventionRule(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  const source = options.source ?? DEFAULT_SOURCE;
  const provenance = `<!-- source: ${source}; added: ${options.date}; dedup-key: ${proposal.dedupKey} -->`;
  const line = `- ${proposal.change.trim()} ${provenance}`;

  // The conventions file is the repo-owned neutral product path when a rootDir
  // is known — never a host LLM's config dir, whatever target a producer passes.
  const file = options.conventionsFile ?? (options.rootDir ? join(options.rootDir, CONVENTIONS_FILE) : proposal.target);
  await ensureDir(dirname(file));
  let content = (await fileExists(file)) ? await readMarkdown(file) : "# Conventions\n";
  if (!content.includes(CONVENTIONS_SECTION)) {
    content = `${content.trimEnd()}\n\n${CONVENTIONS_SECTION}\n`;
  }
  content = `${content.trimEnd()}\n${line}\n`;
  await writeMarkdown(file, content);
  return { written: [file] };
}

/**
 * skill-create → a new skill file with frontmatter + the proposed body, and a
 * refreshed skills map for the skill's directory (the SKILLS analog of the
 * MEMORY.md pointer a memory-fact writes). The skill's `name` is its directory
 * and its `description` comes from the proposal: both are what every host's skill
 * list shows, so a create without a description is refused.
 */
async function applySkillCreate(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  const description = proposal.description?.trim() ?? "";
  await ensureDir(dirname(proposal.target));
  const identity = { name: basename(dirname(proposal.target)), description };
  const document = joinFrontmatter({ ...identity, ...provenanceFor(proposal, options) }, proposal.change);
  await writeMarkdown(proposal.target, document);

  const written = [proposal.target];
  if (options.instance !== undefined && options.rootDir) {
    await syncInstanceSkillsMap(options.rootDir, resolveNamedItems(options.instance, options.engineDir ?? options.rootDir, "skills"));
    written.push(join(options.rootDir, INSTANCE_SKILLS_MAP));
  } else {
    // target = <playbooksDir>/<name>/SKILL.md → playbooksDir is two levels up.
    const skillsDir = dirname(dirname(proposal.target));
    await syncSkillsMap(skillsDir);
    written.push(skillsMapPath(skillsDir));
  }

  // Regenerate the derived wrappers (all host tools) for this skill (when rootDir set).
  written.push(...(await wrappersFor(basename(dirname(proposal.target)), options)));
  return { written };
}

/** The wrappers of one skill, pointing at the file that wins among the instance's skills when apply is given one. */
async function wrappersFor(name: string, options: ApplyOptions): Promise<string[]> {
  if (!options.rootDir) return [];
  if (options.instance === undefined) return generateWrapper(options.rootDir, name);
  const engineDir = options.engineDir ?? options.rootDir;
  return generateWrapper(options.rootDir, name, engineDir, resolveNamedItems(options.instance, engineDir, "skills"));
}

const HEADING_PATTERN = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE_PATTERN = /^\s*(```|~~~)/;
/** A replace may not cut the body below this fraction of its length without `allowShrink`. */
const REPLACE_MIN_RATIO = 0.5;

interface Heading {
  line: number;
  level: number;
  text: string;
}

/** The markdown headings of a body, skipping anything inside a code fence. */
function headingsOf(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let inFence = false;
  lines.forEach((line, index) => {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const match = HEADING_PATTERN.exec(line);
    if (match) headings.push({ line: index, level: match[1].length, text: match[2].trim() });
  });
  return headings;
}

/** Insert `change` at the end of the section headed by `anchor`, before the next same-or-higher heading. */
function insertIntoSection(body: string, anchor: string, change: string, target: string): string {
  const lines = body.split("\n");
  const wanted = anchor.replace(/^#+\s*/, "").trim();
  const headings = headingsOf(lines);
  const matches = headings.filter((heading) => heading.text === wanted);
  if (matches.length === 0) {
    throw new Error(`apply refused: skill-patch anchor "${anchor}" is not a heading in "${target}"`);
  }
  if (matches.length > 1) {
    throw new Error(`apply refused: skill-patch anchor "${anchor}" matches ${matches.length} headings in "${target}"`);
  }
  const [section] = matches;
  const next = headings.find((heading) => heading.line > section.line && heading.level <= section.level);
  let end = next ? next.line : lines.length;
  // Land the change after the section's last non-blank line, not after its trailing gap.
  while (end > section.line + 1 && lines[end - 1].trim() === "") end -= 1;
  const before = lines.slice(0, end);
  const after = lines.slice(end);
  const spacer = after.length > 0 ? [""] : [];
  return [...before, "", change.trim(), ...spacer, ...after].join("\n");
}

/**
 * The patched body. Additive unless the proposal explicitly asks to replace, and a
 * replace that would drop more than half the body is refused without `allowShrink`.
 */
export function patchedBody(proposal: Proposal, body: string): string {
  const mode = proposal.patch?.mode ?? "append";
  if (mode === "section") {
    return insertIntoSection(body, proposal.patch?.anchor ?? "", proposal.change, proposal.target);
  }
  if (mode === "replace") {
    const next = proposal.change;
    if (!proposal.patch?.allowShrink && next.trim().length < body.trim().length * REPLACE_MIN_RATIO) {
      throw new Error(
        `apply refused: skill-patch replace would shrink "${proposal.target}" from ${body.trim().length} to ${next.trim().length} chars; ` +
          "use an append or section patch, or set patch.allowShrink",
      );
    }
    return next;
  }
  return `${body.trimEnd()}\n\n${proposal.change.trim()}\n`;
}

/**
 * skill-patch → add to an existing skill's body (append, or at the end of a named
 * section), preserving + refreshing its frontmatter. Replacing the body is opt-in.
 */
async function applySkillPatch(proposal: Proposal, options: ApplyOptions): Promise<ApplyResult> {
  if (!(await fileExists(proposal.target))) {
    throw new Error(`apply refused: skill-patch target "${proposal.target}" does not exist`);
  }
  const { frontmatter, body } = await readMetadata(proposal.target);
  const nextBody = patchedBody(proposal, body);
  const refreshed = {
    ...frontmatter,
    source: options.source ?? DEFAULT_SOURCE,
    "last-confirmed": options.date,
    "dedup-key": proposal.dedupKey,
    evidence: proposal.evidence.map((reference) => reference.ref),
  };
  await writeMarkdown(proposal.target, joinFrontmatter(refreshed, nextBody));

  // Regenerate the derived wrapper so its discovery frontmatter tracks the skill.
  return { written: [proposal.target, ...(await wrappersFor(basename(dirname(proposal.target)), options))] };
}
