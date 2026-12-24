import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type FileState, PASSED_FOLDER } from "./passed.js";

/**
 * The night's whole runs that failed and were not answered: one record for each package and folder,
 * beside them the one line the start of a session prints, so that the hook needs no engine to say it.
 */

export interface NightFailure {
  package: string;
  /** The working copy, or empty for codebases; and the folder as it is named to the person. */
  copy: string;
  folder: string;
  at: string;
  content: string;
  failing: string[];
}

const NAMED_TESTS = 2;

export const contentOf = (state: FileState): string =>
  createHash("sha1").update(Object.keys(state).sort().map((path) => `${path}\0${state[path]}`).join("\n")).digest("hex");

const recordFile = (rootDir: string, project: string): string => join(rootDir, PASSED_FOLDER, project, "night-failed.json");
export const startLineFile = (rootDir: string, project: string): string => join(rootDir, PASSED_FOLDER, project, "night-failed.line");

export async function readNightFailures(rootDir: string, project: string): Promise<NightFailure[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(recordFile(rootDir, project), "utf-8"));
    return Array.isArray(parsed) ? (parsed as NightFailure[]) : [];
  } catch {
    return [];
  }
}

function startLine(project: string, failures: NightFailure[]): string {
  const [first] = [...failures].sort((a, b) => b.at.localeCompare(a.at));
  const named = first.failing.length === 0 ? "no test file was named" : `among them ${first.failing.slice(0, NAMED_TESTS).join(", ")}`;
  const more = failures.length === 1 ? "" : ` and ${failures.length - 1} more`;
  return `The night's whole suite of ${project} failed in ${first.folder} on ${first.at.slice(0, 10)}${more}, ${named}. Said until a whole run there passes, or the person says it is seen: tests-for '{"project":"${project}","seen":true}'.\n`;
}

async function writeNightFailures(rootDir: string, project: string, failures: NightFailure[]): Promise<void> {
  if (failures.length === 0) {
    await rm(recordFile(rootDir, project), { force: true });
    await rm(startLineFile(rootDir, project), { force: true });
    return;
  }
  await mkdir(join(rootDir, PASSED_FOLDER, project), { recursive: true });
  await writeFile(recordFile(rootDir, project), `${JSON.stringify(failures)}\n`);
  await writeFile(startLineFile(rootDir, project), startLine(project, failures));
}

export async function recordNightFailure(rootDir: string, project: string, failure: NightFailure): Promise<void> {
  const others = (await readNightFailures(rootDir, project)).filter((entry) => entry.package !== failure.package || entry.copy !== failure.copy);
  await writeNightFailures(rootDir, project, [...others, failure]);
}

/** A whole run passed: the failures of that folder, and of the same files anywhere, are answered. */
export async function answerNightFailures(rootDir: string, project: string, packagePath: string, copy: string, state: FileState): Promise<void> {
  const failures = await readNightFailures(rootDir, project);
  const content = contentOf(state);
  const open = failures.filter((entry) => entry.package !== packagePath || (entry.copy !== copy && entry.content !== content));
  if (open.length !== failures.length) await writeNightFailures(rootDir, project, open);
}

/** The person saw them; the answer is how many were taken off. */
export async function markNightFailuresSeen(rootDir: string, project: string): Promise<number> {
  const count = (await readNightFailures(rootDir, project)).length;
  await writeNightFailures(rootDir, project, []);
  return count;
}
