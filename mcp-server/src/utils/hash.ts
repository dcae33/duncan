import { createHash } from "node:crypto";

/**
 * Short, stable content fingerprint used to detect whether a spec changed since a
 * plan was authored. Content-based (not a git SHA) so it works on uncommitted
 * files — the repo commits manually, so specs are frequently not yet in git.
 * Whitespace at line ends and trailing blank lines are normalized so trivial
 * reformatting doesn't read as drift.
 */
export function contentHash(content: string): string {
  const normalized = content
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}
