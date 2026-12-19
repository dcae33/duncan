import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/**
 * What passed: machine data under assistant/tests/{project}/, never tracked. For each package, the
 * state of its repository's files when its tests last passed, the same for the last whole run that
 * passed, and the test files picked since that whole run. It is written whole or not at all, and one
 * that cannot be read counts as none.
 */

export const PASSED_FOLDER = "assistant/tests";
const PASSED_FORMAT = 1;

/** The hash of every file git does not ignore, by its path from the repository's top. */
export type FileState = Record<string, string>;

/** withoutVersion: the second fingerprints of package.json and package-lock.json at the package's top, made without their version fields; a record from before has none. */
const stateSchema = z.object({ at: z.string(), files: z.record(z.string(), z.string()), withoutVersion: z.record(z.string(), z.string()).optional() });

const packageSchema = z.object({
  passed: stateSchema.optional(),
  whole: stateSchema.optional(),
  picksSinceWhole: z.array(z.string()).default([]),
  /** The picks of the last change, which `again` runs once more: test files, or null for the whole suite. */
  lastPicks: z.array(z.string()).nullable().optional(),
  /** When this command last started a build that went through. */
  builtAt: z.string().optional(),
});

const fileSchema = z.object({ format: z.literal(PASSED_FORMAT), packages: z.record(z.string(), packageSchema) });

export type PackageMemory = z.infer<typeof packageSchema>;
export type Passed = Record<string, PackageMemory>;

export const emptyMemory = (): PackageMemory => ({ picksSinceWhole: [] });

export function passedFile(rootDir: string, project: string): string {
  return join(rootDir, PASSED_FOLDER, project, "passed.json");
}

export async function readPassed(rootDir: string, project: string): Promise<Passed> {
  try {
    const checked = fileSchema.safeParse(JSON.parse(await readFile(passedFile(rootDir, project), "utf-8")));
    return checked.success ? checked.data.packages : {};
  } catch {
    return {};
  }
}

export async function writePassed(rootDir: string, project: string, packages: Passed): Promise<void> {
  const file = passedFile(rootDir, project);
  await mkdir(join(file, ".."), { recursive: true });
  // Written beside the file and renamed over it, so a reader never sees half of it.
  const beside = `${file}.${process.pid}.tmp`;
  await writeFile(beside, `${JSON.stringify({ format: PASSED_FORMAT, packages })}\n`);
  await rename(beside, file);
}

/** Change one package's memory and keep the rest as it was found. */
export async function updatePassed(rootDir: string, project: string, packagePath: string, change: (memory: PackageMemory) => PackageMemory): Promise<PackageMemory> {
  const all = await readPassed(rootDir, project);
  const next = change(all[packagePath] ?? emptyMemory());
  await writePassed(rootDir, project, { ...all, [packagePath]: next });
  return next;
}
