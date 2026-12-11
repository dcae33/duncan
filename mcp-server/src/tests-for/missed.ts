import { stripAnsi } from "../heavy/results.js";
import { diffStates } from "./change.js";
import type { FileState } from "./passed.js";

/**
 * What the picks missed: after a whole run that fails, the failing test files that no pick since the
 * last whole run that passed had chosen, with the files that differ from that run, so that a line
 * can be added to the map. The runner's summary names failing tests and not their files, so the
 * files are read from its output. The answer says it in one line that the night's findings read.
 */

export interface MissedTests {
  package: string;
  /** The failing test files the picks had left out, from the package's folder. */
  tests: string[];
  /** The files that differ from the last whole run that passed, from the repository's top. */
  changed: string[];
}

export const MISSED_MARKER = "tests-for missed: ";

/** The test files Jest's output marks as failed. */
export function failingTestFiles(output: string): string[] {
  const files = new Set<string>();
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    const match = /^\s*FAIL\s+(\S+)/.exec(line);
    if (match !== null) files.add(match[1]);
  }
  return [...files].sort();
}

export interface MissedRequest {
  package: string;
  output: string;
  /** The test files picked since the last whole run that passed, this change's picks included. */
  pickedSince: readonly string[];
  /** The state of the last whole run that passed; none for a first whole run, which has nothing to name. */
  lastWhole: FileState | undefined;
  /** The state of the files as this run read them. */
  current: FileState;
}

export function findMissed(request: MissedRequest): MissedTests | null {
  if (request.lastWhole === undefined) return null;
  const picked = new Set(request.pickedSince);
  const tests = failingTestFiles(request.output).filter((file) => !picked.has(file));
  if (tests.length === 0) return null;
  const difference = diffStates(request.lastWhole, request.current);
  return { package: request.package, tests, changed: [...difference.added, ...difference.changed, ...difference.removed].sort() };
}

export const missedLine = (missed: MissedTests): string => `${MISSED_MARKER}${JSON.stringify(missed)}`;

/** The missed lines of an output, read back; a line that does not parse is left out. */
export function readMissedLines(output: string): MissedTests[] {
  const found: MissedTests[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith(MISSED_MARKER)) continue;
    try {
      const parsed = JSON.parse(line.slice(MISSED_MARKER.length)) as Partial<MissedTests>;
      if (typeof parsed.package === "string" && Array.isArray(parsed.tests) && Array.isArray(parsed.changed)) {
        found.push({ package: parsed.package, tests: parsed.tests.map(String), changed: parsed.changed.map(String) });
      }
    } catch {
      // A damaged line says nothing.
    }
  }
  return found;
}
