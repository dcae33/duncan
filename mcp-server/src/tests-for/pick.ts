import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { isAbsoluteLine, programStart, type StartingSystem } from "../utils/windows.js";
import type { Change } from "./change.js";
import { type MapRepository, matchesAny } from "./map.js";

/**
 * Which tests a change calls for, each with its reasons: it changed, a changed file reaches it by
 * import (as the package's own Jest tells), it names a changed file that nothing imports, or a line
 * of the project's map says so. The whole suite is picked when it is due, and the changed files no
 * test was found for are named, never passed over in silence.
 */

export type Reason =
  | { kind: "changed" }
  | { kind: "imports"; file?: string }
  | { kind: "names"; file: string }
  | { kind: "map"; line: number };

export interface Pick {
  /** The test file, from the package's folder. */
  test: string;
  reasons: Reason[];
}

export type WholeCause =
  | { cause: "shared"; files: string[] }
  | { cause: "configuration"; files: string[] }
  | { cause: "more-than-half"; picked: number; of: number }
  | { cause: "asked" };

export interface Picks {
  runner: string;
  /** Set when the package's runner is not Jest: nothing was picked. */
  unsupported: boolean;
  totalTests: number;
  picks: Pick[];
  /** The whole suite and why, or null when the picks stand. */
  whole: WholeCause | null;
  /** The changed files, from the package's folder, that no test was found for. */
  unreached: string[];
}

export interface PickRequest {
  /** The repository's top. */
  repository: string;
  /** The package's folder. */
  packageDir: string;
  change: Change;
  map?: MapRepository;
  all?: boolean;
  /** The versioned files, from the package's folder, whose only difference is the version: no change of the configuration. */
  versionOnly?: string[];
}

/** The most changed files asked of Jest one by one, which is what tells each file's tests apart. */
const ONE_BY_ONE_LIMIT = 12;

const CONFIGURATION_FILES = [/^jest\.config\.[cm]?[jt]s$/, /^jest\.config\.json$/, /^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/];

/** File names that say nothing alone: a folder has to be named with them. */
const COMMON_NAMES = new Set(["index", "readme", "main", "mod", "types", "utils", "util", "helpers", "config", "package", "schema", "constants", "setup", "license", "changelog", "tsconfig", "gitignore"]);

const asPath = (path: string): string => path.split("\\").join("/");

/** The test runner a package names: jest, vitest, or the first word of its test script. */
export function detectRunner(packageDir: string): string {
  let manifest: { dependencies?: object; devDependencies?: object; scripts?: { test?: string }; jest?: unknown };
  try {
    manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8"));
  } catch {
    return "unknown";
  }
  const names = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})]);
  for (const runner of ["jest", "vitest", "mocha", "ava", "tap"]) {
    if (names.has(runner)) return runner;
  }
  if (manifest.jest !== undefined) return "jest";
  const script = manifest.scripts?.test?.trim().split(/\s+/)[0];
  return script === undefined || script === "" ? "unknown" : basename(script);
}

function listWithJest(packageDir: string, asked: string[], system: StartingSystem = {}): Promise<string[]> {
  const { program, args, environment } = programStart(["npx", "--no-install", "jest", "--listTests", ...asked], system);
  return new Promise((resolve, reject) => {
    execFile(program, args, { cwd: packageDir, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: environment }, (error, stdout) => {
      if (error !== null) return reject(new Error(`jest could not list tests in ${packageDir}: ${error.message.split("\n")[0]}`));
      resolve([...new Set(stdout.split(/\r?\n/).filter(isAbsoluteLine).map((line) => asPath(relative(packageDir, line))))].sort());
    });
  });
}

/** The needles that name a file in the text of a test: its path from the package, from the repository, and its name when that says something. */
function needlesFor(repositoryPath: string, packagePath: string): string[] {
  const name = basename(repositoryPath);
  const stem = name.replace(/\.[^.]*$/, "").toLowerCase();
  const folder = basename(dirname(repositoryPath));
  const own = COMMON_NAMES.has(stem) ? (folder === "." ? [] : [`${folder}/${name}`]) : [name];
  return [...new Set([packagePath, repositoryPath, ...own].filter((needle) => !needle.startsWith("../")))];
}

function textNames(text: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w.-])${escaped}(?![\\w])`).test(text);
}

function addReason(picks: Map<string, Reason[]>, test: string, reason: Reason): void {
  const reasons = picks.get(test) ?? [];
  if (!reasons.some((known) => JSON.stringify(known) === JSON.stringify(reason))) reasons.push(reason);
  picks.set(test, reasons);
}

/** Every test file of a package, from its folder, as its Jest lists them. */
export function listAllTests(packageDir: string, system: StartingSystem = {}): Promise<string[]> {
  return listWithJest(packageDir, [], system);
}

export async function pickTests(request: PickRequest): Promise<Picks> {
  const { repository, packageDir, change, map } = request;
  const runner = detectRunner(packageDir);
  if (runner !== "jest") return { runner, unsupported: true, totalTests: 0, picks: [], whole: null, unreached: [] };

  const allTests = await listWithJest(packageDir, []);
  const isTest = new Set(allTests);
  const fromPackage = (path: string): string => asPath(relative(packageDir, join(repository, path)));
  const existing = [...change.added, ...change.changed].map((path) => ({ repositoryPath: path, path: fromPackage(path) }));
  const removed = change.removed.map((path) => ({ repositoryPath: path, path: fromPackage(path) }));
  const everyChanged = [...existing, ...removed];
  const base = { runner, unsupported: false, totalTests: allTests.length };

  const outside = (path: string): boolean => path.startsWith("../");
  const configuration = everyChanged
    .filter(({ path }) => !outside(path) && !path.includes("/") && CONFIGURATION_FILES.some((pattern) => pattern.test(path)) && !(request.versionOnly ?? []).includes(path))
    .map(({ path }) => path);
  const shared = map === undefined ? [] : everyChanged.filter(({ path }) => matchesAny(map.shared, path)).map(({ path }) => path);

  if (request.all === true) return { ...base, picks: [], whole: { cause: "asked" }, unreached: [] };

  const picks = new Map<string, Reason[]>();
  for (const { path } of existing) if (isTest.has(path)) addReason(picks, path, { kind: "changed" });

  // Imports are asked of Jest, one file at a time while there are few, so that each test says which file reaches it.
  const candidates = existing.filter(({ path }) => !isTest.has(path) && !outside(path));
  const reachedBy = new Map<string, string[] | null>();
  if (candidates.length === 1 || (candidates.length > 1 && candidates.length <= ONE_BY_ONE_LIMIT)) {
    for (const { path } of candidates) reachedBy.set(path, (await listWithJest(packageDir, ["--findRelatedTests", path])).filter((test) => test !== path));
  } else if (candidates.length > 1) {
    const related = (await listWithJest(packageDir, ["--findRelatedTests", ...candidates.map(({ path }) => path)])).filter((test) => !candidates.some(({ path }) => path === test));
    for (const { path } of candidates) reachedBy.set(path, related.length === 0 ? [] : null);
    for (const test of related) addReason(picks, test, { kind: "imports" });
  }
  for (const [path, tests] of reachedBy) for (const test of tests ?? []) addReason(picks, test, { kind: "imports", file: path });

  // The lines of the map, for what no import shows.
  const mapped = new Set<string>();
  for (const line of map?.lines ?? []) {
    const hit = everyChanged.filter(({ path }) => matchesAny(line.changed, path));
    if (hit.length === 0) continue;
    for (const { path } of hit) mapped.add(path);
    for (const test of allTests) if (matchesAny(line.tests, test)) addReason(picks, test, { kind: "map", line: line.line });
  }

  // What nothing imports is looked for by name in the text of the tests.
  const isUnreachedByImport = (path: string): boolean => {
    const reached = reachedBy.get(path);
    return reached !== null && (reached === undefined || reached.length === 0);
  };
  const unimported = everyChanged.filter(({ path }) => !isTest.has(path) && isUnreachedByImport(path));
  const named = new Set<string>();
  if (unimported.length > 0) {
    const texts = await Promise.all(allTests.map(async (test) => ({ test, text: await readFile(join(packageDir, test), "utf-8").catch(() => "") })));
    for (const file of unimported) {
      const needles = needlesFor(file.repositoryPath, file.path);
      for (const { test, text } of texts) {
        if (needles.some((needle) => textNames(text, needle))) {
          addReason(picks, test, { kind: "names", file: file.path });
          named.add(file.path);
        }
      }
    }
  }

  const unreached = everyChanged
    .filter(({ path }) => !isTest.has(path) && !named.has(path) && !mapped.has(path) && isUnreachedByImport(path))
    .map(({ path }) => path)
    .sort();

  const list: Pick[] = [...picks].map(([test, reasons]) => ({ test, reasons })).sort((a, b) => a.test.localeCompare(b.test));
  const whole: WholeCause | null =
    shared.length > 0 ? { cause: "shared", files: shared }
    : configuration.length > 0 ? { cause: "configuration", files: configuration }
    : list.length * 2 > allTests.length && allTests.length > 0 ? { cause: "more-than-half", picked: list.length, of: allTests.length }
    : null;
  return { ...base, picks: list, whole, unreached };
}
