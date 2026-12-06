import { readMetadata } from "./metadata.js";

/**
 * Substrate dedup classification — enforces patch-don't-proliferate.
 *
 * Given a proposal's dedup-key (and the content it would write), decide whether
 * the substrate already carries that key:
 *   - "new":       no existing entry → create a fresh file.
 *   - "patch":     an existing entry carries the key but its body differs → propose
 *                  an in-place change rather than a near-duplicate file.
 *   - "duplicate": an existing entry carries the key and its body already matches →
 *                  nothing to do, skip.
 *
 * The substrate is passed in as a list of files (memory/*.md, profile, skills),
 * so the classifier stays pure and testable and never hard-codes the repo layout.
 */

export type DedupClass = "new" | "patch" | "duplicate";

export interface DedupResult {
  classification: DedupClass;
  /** The existing file carrying the key, when classification is patch/duplicate. */
  match?: string;
}

export interface DedupQuery {
  dedupKey: string;
  /** The body the proposal would write; used to tell patch from duplicate. */
  change: string;
}

/** Normalize body text for an equality check that ignores incidental whitespace. */
function normalizeBody(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Classify a proposal against the given substrate files. The first file whose
 * lifecycle frontmatter carries a matching `dedup-key` is the match; absence of
 * any match is "new".
 */
export async function classifyAgainstSubstrate(
  query: DedupQuery,
  substrateFiles: string[],
): Promise<DedupResult> {
  for (const file of substrateFiles) {
    let frontmatter: Record<string, unknown>;
    let body: string;
    try {
      ({ frontmatter, body } = await readMetadata(file));
    } catch {
      // Unreadable/missing file is simply not a match.
      continue;
    }
    if (frontmatter["dedup-key"] === query.dedupKey) {
      const same = normalizeBody(body) === normalizeBody(query.change);
      return { classification: same ? "duplicate" : "patch", match: file };
    }
    // A topic memory has absorbed several rules and answers for each of their keys.
    const metadata = frontmatter.metadata as { "dedup-keys"?: unknown } | null | undefined;
    const absorbed = metadata?.["dedup-keys"];
    if (Array.isArray(absorbed) && absorbed.includes(query.dedupKey)) {
      return { classification: "patch", match: file };
    }
  }
  return { classification: "new" };
}
