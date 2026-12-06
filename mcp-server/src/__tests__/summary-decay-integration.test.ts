// files.ts -> config.js uses import.meta; mock config so the suite loads under ts-jest,
// and point projectsDir at a temp dir the test controls.
jest.mock("../config.js", () => ({ config: { projectsDir: "", codebasesDir: "" } }));

import { config } from "../config.js";
import { decaySummaryFile } from "../utils/summary-decay";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROJECT = "demo";
const TODAY = "2026-07-02";
const VERSION = "0.8.0";

const SUMMARY = `# Summary

Milestone history (newest first).

## v0.8.0 — Recent — 2026-06-28

Recent shipped work.

## v0.7.0 — Prior minor — 2026-06-08

Prior-minor work, kept.

## v0.6.2 — Older — 2026-06-05

Two minors back, archived.

## v0.5.1 — Ancient — 2026-04-29

Archived.

## mystery — no date

Undatable, kept.
`;

let root: string;
let summaryPath: string;
let archivePath: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "summary-decay-"));
  (config as { projectsDir: string }).projectsDir = root;
  await mkdir(join(root, PROJECT), { recursive: true });
  summaryPath = join(root, PROJECT, "summary.md");
  archivePath = join(root, PROJECT, "summary-archive.md");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("decaySummaryFile — end-to-end over the filesystem (FR-001..FR-006)", () => {
  test("FR-003: archives past-retention sections in one call; FR-002 lossless on disk", async () => {
    await writeFile(summaryPath, SUMMARY, "utf-8");

    const result = await decaySummaryFile(PROJECT, TODAY, VERSION);
    expect(result.moved).toBe(2); // v0.6.2 and v0.5.1

    const trimmed = await readFile(summaryPath, "utf-8");
    const archived = await readFile(archivePath, "utf-8");

    // kept
    expect(trimmed).toContain("## v0.8.0");
    expect(trimmed).toContain("## v0.7.0");
    // archived, and no longer in summary
    expect(trimmed).not.toContain("## v0.6.2");
    expect(trimmed).not.toContain("## v0.5.1");
    expect(archived).toContain("## v0.6.2");
    expect(archived).toContain("## v0.5.1");

    // FR-002 lossless: every original section is in exactly one file
    const sections = ["## v0.8.0", "## v0.7.0", "## v0.6.2", "## v0.5.1", "## mystery — no date"];
    for (const heading of sections) {
      expect(trimmed.includes(heading) !== archived.includes(heading)).toBe(true);
    }
  });

  test("FR-006: the trimmed summary points at the archive", async () => {
    const trimmed = await readFile(summaryPath, "utf-8");
    expect(trimmed).toContain("summary-archive.md");
  });

  test("FR-004: the undatable section stays in summary", async () => {
    const trimmed = await readFile(summaryPath, "utf-8");
    expect(trimmed).toContain("## mystery — no date");
  });

  test("FR-005: a second call is a no-op and leaves both files byte-identical", async () => {
    const summaryBefore = await readFile(summaryPath, "utf-8");
    const archiveBefore = await readFile(archivePath, "utf-8");

    const result = await decaySummaryFile(PROJECT, TODAY, VERSION);
    expect(result.moved).toBe(0);

    expect(await readFile(summaryPath, "utf-8")).toBe(summaryBefore);
    expect(await readFile(archivePath, "utf-8")).toBe(archiveBefore);
  });

  test("FR-003 non-fatal: a project with no summary.md returns gracefully, no throw, no file created", async () => {
    const result = await decaySummaryFile("no-such-project", TODAY, VERSION);
    expect(result.moved).toBe(0);
    expect(result.skipped).toBeDefined();
    expect(existsSync(join(root, "no-such-project", "summary-archive.md"))).toBe(false);
  });
});
