/**
 * Per-line decay items — the line-level half of decay (files are handled by
 * scan-stale reading frontmatter).
 *
 * profile.md and conventions.md's `## Learned Conventions` section accrete
 * append-only *lines* (one fact / one convention per bullet), each carrying
 * inline provenance comments (e.g. `<!-- added: 2026-06-15; complemented:
 * 2026-06-19; dedup-key: convention:... -->`). This parser turns each dated
 * bullet into a decay item whose freshness is the latest of its `added` /
 * `complemented` dates — the signal scan-stale flags on. A bullet with no
 * parseable date contributes no item (no fabricated date). Pure: string in,
 * items out, no IO.
 */

import { sectionBody } from "../validation/stack-rules.js";
import { detectStale, type DecayCandidate, type DetectOptions } from "./decay.js";

export interface LineItem {
  /** Source file (the candidate path is rendered as `${file}#${id}`). */
  file: string;
  /** Stable identifier within the file: the inline dedup-key, else a content slug. */
  id: string;
  /** Freshness date (YYYY-MM-DD) — latest of the bullet's added/complemented provenance. */
  freshness: string;
  /** Bullet text with provenance and the leading marker stripped, for display/archival. */
  text: string;
}

/** Latest `added:`/`complemented:` ISO date on a line, or null if it carries none. */
function provenanceDate(line: string): string | null {
  const dates: string[] = [];
  for (const match of line.matchAll(/\b(?:added|complemented):\s*(\d{4}-\d{2}-\d{2})/g)) {
    dates.push(match[1]);
  }
  if (dates.length === 0) return null;
  // ISO yyyy-mm-dd sorts lexicographically, so the last is the most recent.
  return dates.sort().at(-1) ?? null;
}

/** The inline `dedup-key:` value on a line, or null. */
function dedupKey(line: string): string | null {
  const match = line.match(/dedup-key:\s*([^\s>]+)/);
  return match ? match[1].trim() : null;
}

/** Strip inline HTML provenance comments and the leading list marker. */
function stripProvenance(line: string): string {
  return line.replace(/<!--[\s\S]*?-->/g, "").replace(/^-\s*/, "").trim();
}

/** A stable, readable id derived from a bullet's text when it has no dedup-key. */
function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * The decay identifier for a bullet line — its inline dedup-key, else a content
 * slug — or null if the line is not a bullet. Shared by the parser and the
 * line-archival path so a flagged candidate and its removal target resolve to the
 * same line.
 */
export function lineIdentifier(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line.startsWith("- ")) return null;
  const text = stripProvenance(line);
  if (!text) return null;
  return dedupKey(line) ?? slugOf(text);
}

/**
 * Parse the dated bullets of a markdown body into line items. When `section` is
 * given, only that `## Heading` section is read (e.g. "Learned Conventions");
 * otherwise the whole document is scanned. Bullets without a provenance date are
 * skipped. A missing file/section (empty string) yields no items.
 */
export function parseLineItems(markdown: string, file: string, section?: string): LineItem[] {
  const body = section ? sectionBody(markdown, section) : markdown;
  if (!body) return [];

  const items: LineItem[] = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const freshness = provenanceDate(line);
    if (!freshness) continue; // dateless bullet: no decay signal, never a fabricated date
    const text = stripProvenance(line);
    const id = lineIdentifier(line);
    if (!text || !id) continue;
    items.push({ file, id, freshness, text });
  }
  return items;
}

/**
 * Flag stale line items by reusing the file-decay idle computation (`detectStale`),
 * then relabeling the reason for an un-tracked line. Lines carry no per-line use
 * signal, so each maps to an *established* item (not on a use-earned trial) whose
 * idle is measured from its freshness date — the line is surfaced as a relevance
 * prompt, never a use-based staleness claim. The idle math is reused, not forked.
 */
export function detectStaleLines(items: LineItem[], options: DetectOptions): DecayCandidate[] {
  const byPath = new Map(items.map((item) => [`${item.file}#${item.id}`, item]));
  const staleItems = items.map((item) => ({
    path: `${item.file}#${item.id}`,
    added: item.freshness,
    useCount: 0,
    provisional: false, // a learned line is not on a use-earned trial; judge it as established
  }));
  return detectStale(staleItems, options).map((candidate) => ({
    ...candidate,
    reason: `added/reinforced ${candidate.idleDays}d ago, never reinforced — still relevant?`,
  }));
}
