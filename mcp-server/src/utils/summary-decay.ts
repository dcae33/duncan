import { projectPath, fileExists, readMarkdown, writeMarkdown, withFileLock } from "./files.js";

/**
 * summary-narrative-decay — keep a project's summary.md short by relocating
 * milestone narratives older than the current + prior minor version into a
 * lossless sibling summary-archive.md. history.yaml stays the structured ledger;
 * this only moves human-readable prose, never the canonical facts.
 *
 * Everything here is pure string-in/string-out except decaySummaryFile, the thin
 * file-IO orchestrator invoked by the complete command (best-effort, non-fatal).
 */

/** One newest-first narrative section of a summary, captured verbatim. */
export interface SummarySection {
  /** The heading line, trimmed (for diagnostics only). */
  heading: string;
  /** major*1000 + minor when the heading is a version header (e.g. v0.8.x -> 8); else null. */
  minorKey: number | null;
  /** First ISO date found in the section (heading date, else a body date); null if none. */
  date: string | null;
  /** The section text verbatim, from its heading up to (not including) the next heading. */
  text: string;
}

export interface ParsedSummary {
  /** Everything before the first heading — the file title/intro; always kept. */
  preamble: string;
  sections: SummarySection[];
}

const HEADING_LINE = /^#{2,3} .*$/gm;
const ISO_DATE = /\d{4}-\d{2}-\d{2}/;
// A version token requires the leading 'v' so task ids like "P1.2" never read as versions.
const VERSION_IN_HEADING = /\bv(\d+)\.(\d+)/;

const POINTER_MARKER = "summary-archive.md";
const POINTER_LINE =
  "> \u{1F5C4}️ Older milestone history has been archived to [summary-archive.md](summary-archive.md) — `state/history.yaml` remains the structured ledger.";
const ARCHIVE_TITLE =
  "# Summary Archive\n\n> Older milestone narratives moved out of `summary.md`, newest-first. `state/history.yaml` remains the structured ledger.\n\n";

/** Split a summary into its always-kept preamble and ordered newest-first sections. */
export function parseSummary(content: string): ParsedSummary {
  const starts: number[] = [];
  for (const match of content.matchAll(HEADING_LINE)) starts.push(match.index ?? 0);

  if (starts.length === 0) return { preamble: content, sections: [] };

  const preamble = content.slice(0, starts[0]);
  const sections: SummarySection[] = [];
  for (let index = 0; index < starts.length; index++) {
    const text = content.slice(starts[index], starts[index + 1] ?? content.length);
    const heading = text.split("\n", 1)[0].trim();
    const dateMatch = text.match(ISO_DATE);
    const versionMatch = heading.match(VERSION_IN_HEADING);
    sections.push({
      heading,
      minorKey: versionMatch ? Number(versionMatch[1]) * 1000 + Number(versionMatch[2]) : null,
      date: dateMatch ? dateMatch[0] : null,
      text,
    });
  }
  return { preamble, sections };
}

/**
 * The cutoff date: the earliest date of the prior minor version (the highest
 * version minor strictly below the current one that appears in the summary).
 * Sections dated before it are archived. Returns null — meaning keep everything
 * — whenever the boundary can't be resolved (over-include on uncertainty).
 */
export function resolveCutoffDate(sections: SummarySection[], currentVersion: string): string | null {
  const current = currentVersion.match(/(\d+)\.(\d+)/);
  if (!current) return null;
  const currentMinorKey = Number(current[1]) * 1000 + Number(current[2]);

  let priorMinorKey = -1;
  for (const section of sections) {
    if (section.minorKey != null && section.minorKey < currentMinorKey && section.minorKey > priorMinorKey) {
      priorMinorKey = section.minorKey;
    }
  }
  if (priorMinorKey < 0) return null;

  let cutoff: string | null = null;
  for (const section of sections) {
    if (section.minorKey === priorMinorKey && section.date && (!cutoff || section.date < cutoff)) {
      cutoff = section.date;
    }
  }
  return cutoff;
}

/** Partition sections into keep vs archive. Undatable sections are always kept. */
export function classifySections(
  sections: SummarySection[],
  cutoff: string | null,
): { keep: SummarySection[]; archive: SummarySection[] } {
  const keep: SummarySection[] = [];
  const archive: SummarySection[] = [];
  for (const section of sections) {
    if (cutoff === null || section.date === null || section.date >= cutoff) keep.push(section);
    else archive.push(section);
  }
  return { keep, archive };
}

function ensurePointer(preamble: string): string {
  if (preamble.includes(POINTER_MARKER)) return preamble;
  return `${preamble.trimEnd()}\n\n${POINTER_LINE}\n\n`;
}

export interface DecayInput {
  summary: string;
  archive: string;
  currentVersion: string;
  today: string;
}
export interface DecayOutput {
  summary: string;
  archive: string;
  moved: number;
}

/**
 * Pure trim: compute what's past retention and produce the rewritten summary
 * (kept sections + an archive pointer) and archive (moved sections prepended
 * newest-first under a dated banner). A no-op (moved: 0, inputs returned as-is)
 * when nothing is past retention — so re-running is idempotent. Lossless: the
 * union of the returned summary's and archive's sections equals the input's.
 */
export function applyDecay({ summary, archive, currentVersion, today }: DecayInput): DecayOutput {
  const { preamble, sections } = parseSummary(summary);
  const cutoff = resolveCutoffDate(sections, currentVersion);
  const { keep, archive: toArchive } = classifySections(sections, cutoff);

  if (toArchive.length === 0) return { summary, archive, moved: 0 };

  const newSummary = ensurePointer(preamble) + keep.map((section) => section.text).join("");

  const banner = `<!-- Archived ${today} · ${toArchive.length} section(s) moved by summary-narrative-decay -->\n\n`;
  const entry = banner + toArchive.map((section) => section.text).join("");
  let newArchive: string;
  if (!archive.trim()) newArchive = ARCHIVE_TITLE + entry;
  else if (archive.startsWith(ARCHIVE_TITLE)) newArchive = ARCHIVE_TITLE + entry + archive.slice(ARCHIVE_TITLE.length);
  else newArchive = ARCHIVE_TITLE + entry + archive;

  return { summary: newSummary, archive: newArchive, moved: toArchive.length };
}

/**
 * File-IO orchestrator invoked by the complete command. Total by contract — it
 * never throws (any failure returns { moved: 0, skipped }), so completion is
 * never blocked by a trim problem. currentVersion is passed in (the CLI reads
 * package.json) to keep this module free of import.meta and fully testable.
 */
export async function decaySummaryFile(
  project: string,
  today: string,
  currentVersion: string,
): Promise<{ moved: number; skipped?: string }> {
  try {
    const summaryPath = projectPath(project, "summary.md");
    if (!(await fileExists(summaryPath))) return { moved: 0, skipped: "no summary.md" };
    const archivePath = projectPath(project, "summary-archive.md");

    // The summary's lock covers the archive too.
    return await withFileLock(summaryPath, async () => {
      const summary = await readMarkdown(summaryPath);
      const archive = (await fileExists(archivePath)) ? await readMarkdown(archivePath) : "";

      const result = applyDecay({ summary, archive, currentVersion, today });
      if (result.moved === 0) return { moved: 0 };

      await writeMarkdown(archivePath, result.archive);
      await writeMarkdown(summaryPath, result.summary);
      return { moved: result.moved };
    });
  } catch (error) {
    return { moved: 0, skipped: (error as Error)?.message ?? String(error) };
  }
}
