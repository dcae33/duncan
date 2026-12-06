// summary-decay -> utils/files -> config (import.meta); mocked so the suite loads
// under ts-jest. The functions exercised here are pure and never touch config.
jest.mock("../config.js", () => ({ config: {} }));

import {
  parseSummary,
  resolveCutoffDate,
  classifySections,
  applyDecay,
} from "../utils/summary-decay";

// A realistic summary spanning several minor versions, mirroring the real mixed
// shape: version headers with trailing dates, a milestone header (no version),
// a legacy `### name / **Completed**: DATE` record, and an undatable section.
const SUMMARY = `# Summary

Milestone history (newest first).

## relevance-gated-recall (v1) — 2026-06-30

Recent work in the 0.8 line.

## v0.8.0 — LLM-Agnostic Feature Storage — 2026-06-28

Shipped 0.8.0.

## v0.7.0 — Self-Improving Loop — 2026-06-08

Phase work.

## v0.6.2 — History-Ledger Automation — 2026-06-05

Older.

## v0.5.1 — Report Accuracy — 2026-04-29

Ancient.

### legacy-milestone

**Completed**: 2026-04-01

Undated in the heading but dated in the body.

## mystery-section

No date anywhere here.
`;

describe("parseSummary (FR-001, FR-004)", () => {
  test("preamble is everything before the first heading; sections are captured verbatim", () => {
    const { preamble, sections } = parseSummary(SUMMARY);
    expect(preamble).toBe("# Summary\n\nMilestone history (newest first).\n\n");
    expect(sections).toHaveLength(7);
    // Losslessness at the parse level: preamble + all section texts == the input.
    expect(preamble + sections.map((s) => s.text).join("")).toBe(SUMMARY);
  });

  test("version minor keys parse only from 'vX.Y' headings, not milestone titles or task ids", () => {
    const { sections } = parseSummary(SUMMARY);
    const byHeading = (needle: string) => sections.find((s) => s.heading.includes(needle))!;
    expect(byHeading("v0.8.0").minorKey).toBe(8);
    expect(byHeading("v0.7.0").minorKey).toBe(7);
    expect(byHeading("relevance-gated-recall (v1)").minorKey).toBeNull(); // "v1" has no dot
    expect(byHeading("mystery-section").minorKey).toBeNull();
  });

  test("dates come from the heading, else the body; a dateless section is undatable", () => {
    const { sections } = parseSummary(SUMMARY);
    const byHeading = (needle: string) => sections.find((s) => s.heading.includes(needle))!;
    expect(byHeading("v0.8.0").date).toBe("2026-06-28"); // from heading
    expect(byHeading("legacy-milestone").date).toBe("2026-04-01"); // from **Completed** body line
    expect(byHeading("mystery-section").date).toBeNull();
  });

  test("content with no headings is all preamble", () => {
    const { preamble, sections } = parseSummary("# Just a title\n\nnothing else\n");
    expect(preamble).toBe("# Just a title\n\nnothing else\n");
    expect(sections).toHaveLength(0);
  });
});

describe("resolveCutoffDate (FR-001)", () => {
  test("cutoff is the earliest date of the prior minor (highest version minor below current)", () => {
    const { sections } = parseSummary(SUMMARY);
    // current 0.8 -> prior minor present is 0.7 -> its date is the cutoff
    expect(resolveCutoffDate(sections, "0.8.0")).toBe("2026-06-08");
  });

  test("no prior minor present -> null (keep everything, over-include on uncertainty)", () => {
    const oneVersion = `# Summary\n\n## v0.8.0 — only version — 2026-06-28\n\nbody\n`;
    const { sections } = parseSummary(oneVersion);
    expect(resolveCutoffDate(sections, "0.8.0")).toBeNull();
  });
});

describe("classifySections (FR-001, FR-004)", () => {
  test("older-than-cutoff archived; within-window kept; undatable always kept", () => {
    const { sections } = parseSummary(SUMMARY);
    const { keep, archive } = classifySections(sections, "2026-06-08");
    const headings = (list: typeof sections) => list.map((s) => s.heading);
    expect(headings(keep)).toEqual([
      expect.stringContaining("relevance-gated-recall"),
      expect.stringContaining("v0.8.0"),
      expect.stringContaining("v0.7.0"),
      expect.stringContaining("mystery-section"),
    ]);
    expect(headings(archive)).toEqual([
      expect.stringContaining("v0.6.2"),
      expect.stringContaining("v0.5.1"),
      expect.stringContaining("legacy-milestone"),
    ]);
  });

  test("null cutoff keeps everything", () => {
    const { sections } = parseSummary(SUMMARY);
    const { keep, archive } = classifySections(sections, null);
    expect(keep).toHaveLength(7);
    expect(archive).toHaveLength(0);
  });
});

describe("applyDecay (FR-002, FR-005, FR-006)", () => {
  const today = "2026-07-02";

  test("moves past-retention sections and reports the count", () => {
    const out = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    expect(out.moved).toBe(3);
  });

  test("lossless: every original section lands in exactly one of summary or archive", () => {
    const originals = parseSummary(SUMMARY).sections.map((s) => s.text);
    const out = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    for (const text of originals) {
      const inSummary = out.summary.includes(text);
      const inArchive = out.archive.includes(text);
      expect(inSummary !== inArchive).toBe(true); // present in exactly one
    }
  });

  test("archive is titled once and holds moved sections newest-first", () => {
    const out = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    expect(out.archive.startsWith("# Summary Archive")).toBe(true);
    expect(out.archive).toContain(`Archived ${today} · 3 section(s)`);
    const i062 = out.archive.indexOf("v0.6.2");
    const i051 = out.archive.indexOf("v0.5.1");
    const iLegacy = out.archive.indexOf("legacy-milestone");
    expect(i062).toBeGreaterThan(-1);
    expect(i062).toBeLessThan(i051);
    expect(i051).toBeLessThan(iLegacy);
  });

  test("FR-006: summary gains a single pointer to the archive", () => {
    const out = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    expect(out.summary).toContain("summary-archive.md");
    // one pointer line (the markdown link names the file twice; count the line, not the token)
    const pointerLines = out.summary.split("has been archived to").length - 1;
    expect(pointerLines).toBe(1);
  });

  test("FR-004: an undatable section is never archived", () => {
    const out = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    expect(out.summary).toContain("## mystery-section");
    expect(out.archive).not.toContain("## mystery-section");
  });

  test("FR-005: re-running on the trimmed output is a byte-identical no-op", () => {
    const first = applyDecay({ summary: SUMMARY, archive: "", currentVersion: "0.8.0", today });
    const second = applyDecay({ summary: first.summary, archive: first.archive, currentVersion: "0.8.0", today });
    expect(second.moved).toBe(0);
    expect(second.summary).toBe(first.summary);
    expect(second.archive).toBe(first.archive);
  });

  test("nothing past retention -> no-op returning inputs unchanged", () => {
    const oneVersion = `# Summary\n\n## v0.8.0 — only version — 2026-06-28\n\nbody\n`;
    const out = applyDecay({ summary: oneVersion, archive: "", currentVersion: "0.8.0", today });
    expect(out.moved).toBe(0);
    expect(out.summary).toBe(oneVersion);
    expect(out.archive).toBe("");
  });

  test("subsequent archival prepends a new entry above the prior one, title kept once", () => {
    const priorArchive =
      "# Summary Archive\n\n> Older milestone narratives moved out of `summary.md`, newest-first. `state/history.yaml` remains the structured ledger.\n\n" +
      "<!-- Archived 2026-05-01 · 1 section(s) moved by summary-narrative-decay -->\n\n## v0.3.0 — ancient — 2026-03-01\n\nold\n";
    const out = applyDecay({ summary: SUMMARY, archive: priorArchive, currentVersion: "0.8.0", today });
    expect(out.archive.match(/# Summary Archive/g)).toHaveLength(1); // title not duplicated
    // the new (2026-07-02) entry sits above the pre-existing (2026-05-01) one
    expect(out.archive.indexOf(`Archived ${today}`)).toBeLessThan(out.archive.indexOf("Archived 2026-05-01"));
  });
});
