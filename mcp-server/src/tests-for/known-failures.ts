import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PASSED_FOLDER } from "./passed.js";

/**
 * Known failures: machine data under assistant/tests/{project}/, never tracked. Each test file Duncan
 * judged as failing for a reason outside a task, with the judgement, the task and the commit it was
 * judged against, the door that judged it, and when. Only the judgement adds to it and a whole run of a
 * package that passes takes the package's entries off; the generated settings deny a session the
 * write. It is written whole or not at all, and one that cannot be read counts as none.
 */

const KNOWN_FAILURES_FORMAT = 1;

/** The checks that judge a failing test: the close of a task, the close of a plan and the send-back hook's check. */
export const KNOWN_FAILURE_DOORS = ["task", "plan", "hook"] as const;
export type KnownFailureDoor = (typeof KNOWN_FAILURE_DOORS)[number];

const entrySchema = z.object({
  package: z.string(),
  /** The test file, from the package's folder. */
  test: z.string(),
  names: z.array(z.string()).default([]),
  judgement: z.enum(["flaky", "broken-before"]),
  task: z.string().optional(),
  /** The check that wrote the entry; an entry written before doors were named has none. */
  door: z.enum(KNOWN_FAILURE_DOORS).optional(),
  commit: z.string(),
  at: z.string(),
});

const fileSchema = z.object({ format: z.literal(KNOWN_FAILURES_FORMAT), failures: z.array(entrySchema) });

export type KnownFailure = z.infer<typeof entrySchema>;

export function knownFailuresFile(rootDir: string, project: string): string {
  return join(rootDir, PASSED_FOLDER, project, "known-failures.json");
}

export async function readKnownFailures(rootDir: string, project: string): Promise<KnownFailure[]> {
  try {
    const checked = fileSchema.safeParse(JSON.parse(await readFile(knownFailuresFile(rootDir, project), "utf-8")));
    return checked.success ? checked.data.failures : [];
  } catch {
    return [];
  }
}

async function writeKnownFailures(rootDir: string, project: string, failures: KnownFailure[]): Promise<void> {
  const file = knownFailuresFile(rootDir, project);
  await mkdir(join(file, ".."), { recursive: true });
  // Written beside the file and renamed over it, so a reader never sees half of it.
  const beside = `${file}.${process.pid}.tmp`;
  await writeFile(beside, `${JSON.stringify({ format: KNOWN_FAILURES_FORMAT, failures })}\n`);
  await rename(beside, file);
}

/** Keep one entry per test file of a package: a new judgement replaces the earlier one. */
export async function recordKnownFailure(rootDir: string, project: string, failure: KnownFailure): Promise<void> {
  const kept = (await readKnownFailures(rootDir, project)).filter((entry) => entry.package !== failure.package || entry.test !== failure.test);
  await writeKnownFailures(rootDir, project, [...kept, failure]);
}

/** Take every entry of a package off, after a whole run of it passed; the test files taken off, none when it had none. */
export async function clearKnownFailures(rootDir: string, project: string, packagePath: string): Promise<string[]> {
  const all = await readKnownFailures(rootDir, project);
  const cleared = all.filter((entry) => entry.package === packagePath).map((entry) => entry.test);
  if (cleared.length > 0) await writeKnownFailures(rootDir, project, all.filter((entry) => entry.package !== packagePath));
  return cleared;
}
