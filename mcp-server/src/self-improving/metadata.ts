import { z } from "zod";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { readMarkdown, writeMarkdown } from "../utils/files.js";

/**
 * Provenance and lifecycle metadata carried in the frontmatter of accreted
 * skills and memory files. One vocabulary powers three concerns: provenance
 * (where it came from), decay (when it was last useful), and analytics
 * (how often it is used).
 *
 * Phase-0 contract only: this defines the schema and the read/update helpers.
 * Nothing here decays, recalls, or prunes — that is later-phase behavior.
 */

const isoDatePattern = /^\d{4}-\d{2}-\d{2}/;

/** Scope within which an accreted item applies (project / domain / stack tags). */
const applicabilitySchema = z.object({
  projects: z.array(z.string()).optional(),
  domains: z.array(z.string()).optional(),
  stacks: z.array(z.string()).optional(),
});

export const lifecycleMetadataSchema = z.object({
  /** Where this item came from (e.g. "self-improving-loop", "operator"). */
  source: z.string().min(1),
  /** ISO date the item was added. */
  added: z.string().regex(isoDatePattern, "added must be an ISO date (YYYY-MM-DD)"),
  /** Evidence references that justified adding it (grounds provenance). */
  evidence: z.array(z.string()).min(1),
  /** ISO date the operator last re-confirmed the item is still wanted. */
  "last-confirmed": z.string().regex(isoDatePattern).optional(),
  /** ISO date the item was last used/applied (drives decay). */
  "last-used": z.string().regex(isoDatePattern).optional(),
  /** How many times the item has been used (drives decay + analytics). */
  "use-count": z.number().int().min(0).default(0),
  /**
   * On-trial marker. Newly accreted items are born provisional and earn
   * established status (provisional cleared) once their use-count crosses the
   * promotion threshold (see usage.ts). Absent/false = established.
   */
  provisional: z.boolean().optional(),
  /** Stable key linking back to the originating proposal (dedupe across sessions). */
  "dedup-key": z.string().min(1),
  /** Where the item applies. */
  applicability: applicabilitySchema.optional(),
});

export type LifecycleMetadata = z.infer<typeof lifecycleMetadataSchema>;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function collectZodErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

/** Validate an unknown value against the lifecycle metadata schema. */
export function validateMetadata(data: unknown): ValidationResult {
  const result = lifecycleMetadataSchema.safeParse(data);
  if (result.success) return { valid: true, errors: [] };
  return { valid: false, errors: collectZodErrors(result.error) };
}

// ---------------------------------------------------------------------------
// Frontmatter split — keeps the body byte-for-byte intact across an update.
// ---------------------------------------------------------------------------

const FRONTMATTER_FENCE = "---";

interface SplitDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

/**
 * Split a markdown document into its YAML frontmatter and the body that follows.
 * A document without a leading `---` fence has empty frontmatter and is all body.
 */
export function splitFrontmatter(content: string): SplitDocument {
  if (!content.startsWith(FRONTMATTER_FENCE)) {
    return { frontmatter: {}, body: content };
  }
  // Find the closing fence on its own line after the opening one.
  const closingIndex = content.indexOf(`\n${FRONTMATTER_FENCE}`, FRONTMATTER_FENCE.length);
  if (closingIndex === -1) {
    return { frontmatter: {}, body: content };
  }
  const rawFrontmatter = content.slice(FRONTMATTER_FENCE.length, closingIndex);
  // The body is everything after the closing fence line (drop the fence and its newline).
  const afterFence = content.slice(closingIndex + 1 + FRONTMATTER_FENCE.length);
  const body = afterFence.startsWith("\n") ? afterFence.slice(1) : afterFence;
  const parsed = (parseYaml(rawFrontmatter) as Record<string, unknown>) ?? {};
  return { frontmatter: parsed, body };
}

/** Reassemble a frontmatter object and body into a markdown document. */
export function joinFrontmatter(frontmatter: Record<string, unknown>, body: string): string {
  const yaml = stringifyYaml(frontmatter, { indent: 2 }).trimEnd();
  return `${FRONTMATTER_FENCE}\n${yaml}\n${FRONTMATTER_FENCE}\n${body}`;
}

/** Read a file and return its parsed frontmatter and body. */
export async function readMetadata(filePath: string): Promise<SplitDocument> {
  const content = await readMarkdown(filePath);
  return splitFrontmatter(content);
}

/**
 * Update lifecycle fields on a file's frontmatter without disturbing its body.
 * Merges the given patch over the existing frontmatter and rewrites atomically.
 */
export async function updateMetadata(
  filePath: string,
  patch: Partial<LifecycleMetadata>,
): Promise<void> {
  const { frontmatter, body } = await readMetadata(filePath);
  const merged = { ...frontmatter, ...patch };
  await writeMarkdown(filePath, joinFrontmatter(merged, body));
}

/**
 * Convenience: record a use — set `last-used` to the given ISO date and
 * increment `use-count`. The date is passed in (no clock here) so callers and
 * tests stay deterministic.
 */
export async function recordUse(filePath: string, isoDate: string): Promise<void> {
  const { frontmatter } = await readMetadata(filePath);
  const current = typeof frontmatter["use-count"] === "number" ? frontmatter["use-count"] : 0;
  await updateMetadata(filePath, {
    "last-used": isoDate,
    "use-count": current + 1,
  });
}
