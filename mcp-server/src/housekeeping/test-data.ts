import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { NOTES_END } from "../notes/working-notes.js";

/**
 * The test data a project's active milestones recorded: the lines under a "Test data" heading in the agent
 * part of each milestone's working notes. The convention gives each line as
 * `store: <database or URL>; records: <ids or name prefix>; by: <what created them>; at: <when>`; a line
 * in another form is kept as written with no store.
 */

export interface TestDataEntry {
  /** The line as written, without its list marker. */
  line: string;
  /** The database or store the line names, when it follows the convention. */
  store: string | null;
}

export interface TestDataReport {
  milestone: string;
  /** The notes file, from the repo root. */
  notesPath: string;
  entries: TestDataEntry[];
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

function storeOf(line: string): string | null {
  const field = line.split(/;\s*/).find((part) => /^store\s*:/i.test(part.trim()));
  const value = field?.trim().replace(/^store\s*:\s*/i, "").replace(/^`(.*)`$/, "$1");
  return value ? value : null;
}

/** The entries under each "Test data" heading after the checkpoint block, up to the next heading of the same or a higher level. */
export function parseTestData(notes: string): TestDataEntry[] {
  const endIndex = notes.indexOf(NOTES_END);
  const agentPart = endIndex === -1 ? notes : notes.slice(endIndex + NOTES_END.length);
  const entries: TestDataEntry[] = [];
  let sectionLevel: number | null = null;
  for (const raw of agentPart.split("\n")) {
    const heading = raw.match(HEADING);
    if (heading !== null) {
      const level = heading[1].length;
      if (/^test data$/i.test(heading[2])) sectionLevel = level;
      else if (sectionLevel !== null && level <= sectionLevel) sectionLevel = null;
      continue;
    }
    if (sectionLevel === null) continue;
    const line = raw.trim().replace(/^[-*+]\s+/, "");
    if (line === "") continue;
    entries.push({ line, store: storeOf(line) });
  }
  return entries;
}

/** Test data recorded in the notes of each active milestone of the project; milestones with none are left out. */
export async function listTestData(rootDir: string, projectDir: string): Promise<TestDataReport[]> {
  const metaText = await readFile(join(projectDir, "state", "meta.yaml"), "utf-8").catch(() => null);
  const meta = metaText === null ? null : (parseYaml(metaText) as { activeMilestones?: unknown } | null);
  const active = Array.isArray(meta?.activeMilestones) ? meta.activeMilestones.filter((name): name is string => typeof name === "string") : [];
  const reports: TestDataReport[] = [];
  for (const milestone of active) {
    const notesFile = join(projectDir, "state", "notes", `${milestone}.md`);
    const notes = await readFile(notesFile, "utf-8").catch(() => null);
    if (notes === null) continue;
    const entries = parseTestData(notes);
    if (entries.length > 0) reports.push({ milestone, notesPath: relative(rootDir, notesFile), entries });
  }
  return reports;
}
