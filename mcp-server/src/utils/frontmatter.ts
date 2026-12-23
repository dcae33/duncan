export interface FrontmatterEdit {
  readonly text: string;
  /** What the field was before — absent when the skill had not declared one. */
  readonly previous: string | null;
}

/**
 * Set one frontmatter field, touching nothing else.
 *
 * A line edit rather than parse-and-reserialise, because reserialising rewrites quoting, key order and
 * block style across the whole block — and a tier change that reflows an unrelated `argument-hint` has
 * made the diff unreadable and the review worthless. Every other byte of the file, frontmatter and
 * body alike, comes through unchanged.
 */
export function setFrontmatterField(text: string, key: string, value: string): FrontmatterEdit {
  if (!text.startsWith("---\n")) {
    throw new Error("no frontmatter fence — a skill without frontmatter declares nothing to change");
  }
  const close = text.indexOf("\n---", 3);
  if (close < 0) {
    throw new Error("frontmatter is never closed — refusing to guess where it ends");
  }

  const head = text.slice(4, close + 1);
  const rest = text.slice(close + 1);
  const lines = head.split("\n");
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));

  if (at < 0) {
    // Appended last so an existing block's ordering is preserved exactly as it was written.
    return { text: `---\n${head}${key}: ${value}\n${rest}`, previous: null };
  }

  const previous = lines[at].slice(key.length + 1).trim();
  lines[at] = `${key}: ${value}`;
  return { text: `---\n${lines.join("\n")}${rest}`, previous: previous === "" ? null : previous };
}
