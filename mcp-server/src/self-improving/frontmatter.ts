import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

// ---------------------------------------------------------------------------
// Frontmatter split — keeps the body byte-for-byte intact across an update.
// ---------------------------------------------------------------------------

const FRONTMATTER_FENCE = "---";

export interface SplitDocument {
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
  const parsed = (parseYaml(rawFrontmatter, { logLevel: "error" }) as Record<string, unknown>) ?? {};
  return { frontmatter: parsed, body };
}

/** Reassemble a frontmatter object and body into a markdown document. */
export function joinFrontmatter(frontmatter: Record<string, unknown>, body: string): string {
  const yaml = stringifyYaml(frontmatter, { indent: 2 }).trimEnd();
  return `${FRONTMATTER_FENCE}\n${yaml}\n${FRONTMATTER_FENCE}\n${body}`;
}
