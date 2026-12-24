import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { lockDeadline, releaseLock, tryLock } from "../heavy/registry.js";

/**
 * What passed: machine data under assistant/tests/{project}/, never tracked. For each package, the
 * state of its repository's files when its tests last passed, the same for the last whole run that
 * passed, and the test files picked since that whole run. A pass belongs to the content of the files,
 * so the last few are kept and each folder is read against the nearest; what was built and last picked
 * is kept for each folder by itself. It is written whole or not at all, and one that cannot be read
 * counts as none.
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
  /** When this command last started a build that went through, in the folder under codebases. */
  builtAt: z.string().optional(),
  /** The passes of picks and of the whole suite kept by their content, newest first; a record from before has none. */
  passes: z.array(stateSchema).optional(),
  wholes: z.array(stateSchema).optional(),
  /** The last picks and the last build of each working copy, by its folder. */
  copies: z.record(z.string(), z.object({ lastPicks: z.array(z.string()).nullable().optional(), builtAt: z.string().optional() })).optional(),
});

const fileSchema = z.object({ format: z.literal(PASSED_FORMAT), packages: z.record(z.string(), packageSchema) });

export type PackageMemory = z.infer<typeof packageSchema>;
export type Passed = Record<string, PackageMemory>;

export const emptyMemory = (): PackageMemory => ({ picksSinceWhole: [] });

type State = z.infer<typeof stateSchema>;

/** How many passes are kept of each kind; an older one is let go. */
const KEPT_PASSES = 8;

/** The number of files that two states do not share. */
function distance(a: FileState, b: FileState): number {
  let count = 0;
  for (const path of Object.keys(a)) if (a[path] !== b[path]) count += 1;
  for (const path of Object.keys(b)) if (!(path in a)) count += 1;
  return count;
}

const keptWith = (state: State, before: (State | undefined)[]): State[] =>
  [state, ...before.filter((other): other is State => other !== undefined && distance(other.files, state.files) !== 0)]
    .filter((entry, at, all) => all.findIndex((other) => distance(other.files, entry.files) === 0) === at)
    .slice(0, KEPT_PASSES);

export const withPass = (memory: PackageMemory, state: State): PackageMemory => ({ ...memory, passed: state, passes: keptWith(state, [...(memory.passes ?? []), memory.passed]) });

export const withWhole = (memory: PackageMemory, state: State): PackageMemory => ({ ...withPass(memory, state), whole: state, wholes: keptWith(state, [...(memory.wholes ?? []), memory.whole]) });

const nearest = (current: FileState, states: (State | undefined)[]): State | undefined => {
  let best: { state: State; apart: number } | undefined;
  for (const state of states) {
    if (state === undefined) continue;
    const apart = distance(state.files, current);
    if (best === undefined || apart < best.apart) best = { state, apart };
  }
  return best?.state;
};

/** A package's memory as a folder reads it: the passes nearest to its files, and its own picks and build. */
export function memoryFor(memory: PackageMemory, current: FileState, copy: string | undefined): PackageMemory {
  const own = copy === undefined ? memory : (memory.copies?.[copy] ?? {});
  const passed = nearest(current, [memory.passed, ...(memory.passes ?? [])]);
  const whole = nearest(current, [memory.whole, ...(memory.wholes ?? [])]);
  return { ...memory, passed, whole, lastPicks: own.lastPicks, builtAt: own.builtAt };
}

export function withOwn(memory: PackageMemory, copy: string | undefined, change: { lastPicks?: string[] | null; builtAt?: string }): PackageMemory {
  if (copy === undefined) return { ...memory, ...change };
  return { ...memory, copies: { ...memory.copies, [copy]: { ...memory.copies?.[copy], ...change } } };
}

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
  // Two sessions may test two copies at once, so the reading and the writing hold one lock.
  const file = passedFile(rootDir, project);
  await mkdir(join(file, ".."), { recursive: true });
  const lock = `${file}.lock`;
  const deadline = lockDeadline();
  while (!tryLock(lock, deadline)) await new Promise((wake) => setTimeout(wake, 20));
  try {
    const all = await readPassed(rootDir, project);
    const next = change(all[packagePath] ?? emptyMemory());
    await writePassed(rootDir, project, { ...all, [packagePath]: next });
    return next;
  } finally {
    releaseLock(lock);
  }
}
