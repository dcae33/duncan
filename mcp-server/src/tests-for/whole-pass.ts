import { existsSync, readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HeavyRunRequest, RememberedPass, RunSummary } from "../heavy/run.js";
import { type ProgramRun, readCommand } from "../rules/command.js";
import { programName } from "../utils/windows.js";
import { heavyRunOf } from "../validation/verify-quality.js";
import { readState, versionlessState } from "./change.js";
import { type FoundPackage, type PackagePlan, type TestsForContext, findPackage } from "./command.js";
import { filesChangedSince } from "./judge.js";
import { clearKnownFailures } from "./known-failures.js";
import { matchesAny, readTestMap } from "./map.js";
import { type FileState, type PackageMemory, emptyMemory, memoryFor, readPassed, updatePassed, withOwn, withWhole } from "./passed.js";
import { workingCopyOf } from "./copies.js";
import { answerNightFailures } from "./night-failed.js";
import { detectRunner } from "./pick.js";

/**
 * What a run of a package's whole suite is and what its pass means, in one place for every way it is
 * run: the judgement whether a command is the whole suite, the writing of a pass, and the door of the
 * heavy-run command, which runs what it is given every time and remembers a whole pass when it is
 * certain what passed.
 */

/** The words jest is given in a package's test script that change neither which tests run nor how they end. */
const PLAIN_JEST_OPTIONS = /^(--runInBand|-i|--silent|--maxWorkers=\S+)$/;
const JEST_CONFIG_NAMES = new Set(["jest.config.js", "jest.config.ts", "jest.config.mjs", "jest.config.cjs", "jest.config.json"]);

/** Whether the package's own test script runs what the suite's `npx jest` runs there, and nothing more. */
function testScriptIsTheSuite(packageDir: string): boolean {
  let scripts: Record<string, unknown>;
  try {
    scripts = (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return false;
  }
  if (scripts.pretest !== undefined || scripts.posttest !== undefined || typeof scripts.test !== "string") return false;
  const [program, ...options] = scripts.test.trim().split(/\s+/);
  if (program !== "jest") return false;
  for (let index = 0; index < options.length; index++) {
    if (PLAIN_JEST_OPTIONS.test(options[index])) continue;
    const config = options[index] === "--config" || options[index] === "-c" ? options[++index] : /^--config=(.+)$/.exec(options[index])?.[1];
    // The file jest finds alone in the folder, so that naming it changes nothing.
    if (config === undefined || !JEST_CONFIG_NAMES.has(basename(config)) || dirname(resolve(packageDir, config)) !== packageDir || !existsSync(resolve(packageDir, config))) return false;
  }
  return true;
}

/** The words a run gives a package's tests, and the folder it gives them in, a heavy-run looked through. */
function testRunOf(run: ProgramRun, rootDir: string): { words: string[]; folder: string } | null {
  if (run.through.length > 0 || run.inputs !== undefined) return null;
  const folder = run.folder ?? rootDir;
  const heavy = heavyRunOf(run);
  if (heavy !== null) return { words: [programName(heavy.command[0]), ...heavy.command.slice(1)], folder: resolve(folder, heavy.cwd ?? ".") };
  return { words: [run.program, ...run.arguments], folder };
}

/** The folder of the package whose whole suite the words run when given in a folder, and nothing more: `npx jest`, or the package's own `npm test`, there or by `--prefix`. */
function suiteFolderOf(given: { words: string[]; folder: string }): string | undefined {
  const [program, ...words] = given.words;
  const isSuiteItself = program === "npx" && words.join(" ") === "jest";
  const prefix = program !== "npm" || words.length !== 3 ? undefined : words[0] === "test" && words[1] === "--prefix" ? words[2] : words[0] === "--prefix" && words[2] === "test" ? words[1] : undefined;
  const isTestScript = program === "npm" && (words.join(" ") === "test" || prefix !== undefined);
  if (!isSuiteItself && !isTestScript) return undefined;
  const folder = prefix === undefined ? resolve(given.folder) : resolve(given.folder, prefix);
  return isSuiteItself || testScriptIsTheSuite(folder) ? folder : undefined;
}

/**
 * The package whose whole suite a command runs again, when the suite of the close already ran that package
 * whole and passed on the same work: `npx jest` or the package's own `npm test` in its folder, reached by one
 * `cd` or by `--prefix`, alone or through heavy-run. Undefined whenever the command could run anything more.
 */
export function suiteRunOf(command: string, rootDir: string, wholePassed: readonly string[]): string | undefined {
  const reading = readCommand(command.trim(), rootDir);
  if (reading.unreadable.length > 0 || reading.redirections.length > 0 || Object.keys(reading.values).length > 0) return undefined;
  const list = reading.list;
  const last = list[list.length - 1];
  const leading = list.slice(0, -1);
  if (last?.run === undefined || last.negated || last.operator !== null || last.keywords !== undefined) return undefined;
  if (leading.length > 1 || leading.some((part) => part.run?.program !== "cd" || part.operator !== "&&" || part.negated || part.keywords !== undefined)) return undefined;
  const run = testRunOf(last.run, rootDir);
  if (run === null) return undefined;
  const folder = suiteFolderOf(run);
  return folder === undefined ? undefined : wholePassed.find((packageDir) => resolve(packageDir) === folder);
}

/** What a command ran of a package's tests: every test file, or those it names, from the package's folder. */
export interface CommandTests {
  folder: string;
  tests: "all" | string[];
}

/** The words that run jest, and what is given to it. */
function jestWordsOf(given: { words: string[]; folder: string }): { words: string[]; folder: string } | null {
  const [program, ...words] = given.words;
  if (program === "npx" && words[0] === "jest") return { words: words.slice(1), folder: resolve(given.folder) };
  if (program === "jest") return { words, folder: resolve(given.folder) };
  if (program !== "npm") return null;
  const prefixed = words[0] === "--prefix" && words.length > 2;
  const [verb, ...rest] = prefixed ? words.slice(2) : words;
  const folder = resolve(given.folder, prefixed ? words[1] : ".");
  if (verb !== "test" || (rest.length > 0 && rest[0] !== "--") || !testScriptIsTheSuite(folder)) return null;
  return { words: rest.slice(1), folder };
}

/** The test files the words name, "all" for none, or null when an option may change which tests run. */
function testsNamed(words: readonly string[], folder: string): "all" | string[] | null {
  const named: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (PLAIN_JEST_OPTIONS.test(word) || word === "--ci" || word === "--runTestsByPath") continue;
    const config = word === "--config" || word === "-c" ? words[++index] : /^--config=(.+)$/.exec(word)?.[1];
    if (config !== undefined) {
      if (!JEST_CONFIG_NAMES.has(basename(config)) || dirname(resolve(folder, config)) !== folder) return null;
      continue;
    }
    if (word.startsWith("-")) return null;
    named.push(relative(folder, resolve(folder, word)).split("\\").join("/"));
  }
  return named.length === 0 ? "all" : named;
}

/**
 * The tests a command ran and passed, when it ended well: only of runs joined by `&&` on a line that can
 * be read whole, so that what cannot be read counts as not run.
 */
export function testsRunBy(command: string, rootDir: string): CommandTests[] {
  const reading = readCommand(command.trim(), rootDir);
  if (reading.unreadable.length > 0 || reading.redirections.length > 0 || Object.keys(reading.values).length > 0) return [];
  if (reading.list.some((part) => part.negated || part.keywords !== undefined || part.run === undefined || (part.operator !== null && part.operator !== "&&"))) return [];
  return reading.list.flatMap((part) => {
    const run = part.run === undefined ? null : testRunOf(part.run, rootDir);
    const jest = run === null ? null : jestWordsOf(run);
    if (jest === null) return [];
    const tests = testsNamed(jest.words, jest.folder);
    return tests === null ? [] : [{ folder: jest.folder, tests }];
  });
}

/** The newest change time of a file, or null when it cannot be read. */
export const modifiedTime = async (path: string): Promise<number | null> => stat(path).then((entry) => entry.mtimeMs, () => null);

/** Whether the build is due: none was made, or a file it builds from changed after the last one. */
export async function buildIsDue(plan: Pick<PackagePlan, "map" | "memory" | "state" | "packageDir" | "repositoryDir">, modifiedAt: (path: string) => Promise<number | null>): Promise<boolean> {
  const build = plan.map?.build;
  if (build === undefined) return false;
  if (plan.memory.builtAt === undefined) return true;
  const builtAt = Date.parse(plan.memory.builtAt);
  if (Number.isNaN(builtAt)) return true;
  const sources = Object.keys(plan.state).filter((file) => {
    const fromPackage = relative(plan.packageDir, join(plan.repositoryDir, file)).split("\\").join("/");
    return !fromPackage.startsWith("..") && matchesAny(plan.map?.from ?? [], fromPackage);
  });
  for (const file of sources) {
    const time = await modifiedAt(join(plan.repositoryDir, file));
    if (time !== null && time > builtAt) return true;
  }
  return false;
}

/**
 * Keep a whole run that passed: the state stands for the change and for the suite, no pick is left to
 * compare with, and the package's known failures are taken off; the answer is the test files taken off.
 */
export async function rememberWholePass(rootDir: string, project: string, packagePath: string, state: NonNullable<PackageMemory["whole"]>, copy?: string): Promise<string[]> {
  await updatePassed(rootDir, project, packagePath, (memory) => ({ ...withOwn(withWhole(memory, state), copy, { lastPicks: null }), picksSinceWhole: [] }));
  await answerNightFailures(rootDir, project, packagePath, copy ?? "", state.files);
  return clearKnownFailures(rootDir, project, packagePath);
}

export const clearedLine = (packagePath: string, cleared: readonly string[]): string =>
  `${packagePath}: a whole run passed, so these are no longer known failures: ${cleared.join(", ")}`;

export interface HeavyDoorContext extends TestsForContext {
  /** The hook's variables this process has set: a run that inherits one may give another result than a person's. */
  hookVariables: readonly string[];
  /** Where the lines about the record go, never the summary's stream. */
  say: (line: string) => void;
  modifiedAt?: (path: string) => Promise<number | null>;
}

/** What is known of a run before it starts: the package's files when it is a whole suite, or why there is nothing to remember. */
type BeforeRun = { found: FoundPackage; state: FileState; withoutVersion: FileState; refusal?: string } | { refusal: string };

const wordsOf = (command: readonly string[]): string[] => [programName(command[0]), ...command.slice(1)];

async function beforeSuite(request: HeavyRunRequest, context: HeavyDoorContext): Promise<BeforeRun> {
  const folder = suiteFolderOf({ words: wordsOf(request.command), folder: request.cwd });
  if (folder === undefined) return { refusal: "the command is not the whole suite of its package and nothing more" };
  const found = await findPackage(folder, context);
  if (found === null) return { refusal: `${folder} is not a package of a project's codebase` };
  const runner = detectRunner(found.packageDir);
  const state = await readState(found.repositoryDir);
  const withoutVersion = await versionlessState(found.repositoryDir, found.packageDir);
  const memory = memoryFor((await readPassed(context.rootDir, found.project))[found.path] ?? emptyMemory(), state, found.copy);
  const refusal =
    runner !== "jest" ? `the package runs ${runner}, which tests-for does not run`
    : context.hookVariables.length > 0 ? `${context.hookVariables.join(", ")} is set, which a hook sets and a person's terminal does not`
    : (await buildIsDue({ ...found, state, memory }, context.modifiedAt ?? modifiedTime)) ? `the build is due, so the tests may have run on an old one; run ${found.map?.build?.join(" ")} through heavy-run first`
    : undefined;
  return { found, state, withoutVersion, ...(refusal === undefined ? {} : { refusal }) };
}

/** Why a run that ended cannot stand for a whole pass, or undefined when every planned shard ran and passed. */
function notWhole(summary: RunSummary): string | undefined {
  if (summary.outcome === "interrupted") return "the run was interrupted";
  if (summary.outcome !== "ran") return "the run did not start";
  if (summary.ended !== undefined) return "heavy-run ended the run, so it is no pass";
  const failed = summary.shards.find((shard) => shard.exitCode !== 0);
  if (failed !== undefined) return failed.shard === null ? `the run ended with ${failed.exitCode}` : `shard ${failed.shard} ended with ${failed.exitCode}`;
  if (summary.shardsRun !== summary.shardsPlanned) return `${summary.shardsRun} of ${summary.shardsPlanned} planned shards ran`;
  return summary.exitCode === 0 ? undefined : `the run ended with ${summary.exitCode}`;
}

async function changedWhileRunning(repositoryDir: string, state: FileState): Promise<string | undefined> {
  const changed = await filesChangedSince(repositoryDir, state);
  if (changed === null) return "the files could not be read after the tests ran";
  return changed.length === 0 ? undefined : `${changed.length} file${changed.length === 1 ? "" : "s"} changed while the tests ran, among them ${changed[0]}`;
}

/** The package whose map names this very command as its build, run in the package's folder, in codebases or in a working copy. */
async function builtPackage(request: HeavyRunRequest, context: HeavyDoorContext): Promise<{ project: string; path: string; copy?: string } | null> {
  const cwd = resolve(request.cwd);
  const found = await workingCopyOf(cwd, context);
  const home = found === null ? cwd : join(found.repository, relative(found.copy, await realpath(cwd)));
  const project = relative(context.codebasesDir, home).split(/[\\/]/)[0];
  if (project === "" || project === ".." || isAbsolute(project)) return null;
  const projectDir = context.projectDir(project);
  const map = projectDir === null ? null : await readTestMap(projectDir);
  const entry = map?.repositories.find((repository) => resolve(context.codebasesDir, repository.path) === home);
  if (entry?.build === undefined || JSON.stringify(entry.build) !== JSON.stringify(request.command)) return null;
  return { project, path: entry.path, ...(found === null ? {} : { copy: found.copy }) };
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The heavy-run command at its door: the run happens whatever is on record, and nothing about the
 * record can stop it. A whole run that passed is written as tests-for writes its own, a build the map
 * names is remembered from its start, and one line says whether a test run was remembered.
 */
export async function runAndRemember(request: HeavyRunRequest, run: () => Promise<RunSummary>, context: HeavyDoorContext): Promise<RunSummary> {
  const now = context.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const built = await builtPackage(request, context).catch(() => null);
  if (built !== null) {
    const summary = await run();
    if (summary.outcome === "ran" && summary.exitCode === 0) {
      await updatePassed(context.rootDir, built.project, built.path, (memory) => withOwn(memory, built.copy, { builtAt: startedAt })).catch((error: unknown) => context.say(`heavy-run: the build was not remembered: ${reasonOf(error)}`));
    }
    return summary;
  }

  const before: BeforeRun = await beforeSuite(request, context).catch((error: unknown) => ({ refusal: reasonOf(error) }));
  const summary = await run();
  if (!("found" in before)) {
    if (summary.kind === "test") context.say(notRememberedLine(summary, before.refusal));
    return summary;
  }

  const { found, state, withoutVersion } = before;
  let reason = notWhole(summary) ?? before.refusal ?? (await changedWhileRunning(found.repositoryDir, state));
  let cleared: string[] = [];
  if (reason === undefined) {
    const passed = { at: now().toISOString(), files: state, ...(Object.keys(withoutVersion).length === 0 ? {} : { withoutVersion }) };
    try {
      cleared = await rememberWholePass(context.rootDir, found.project, found.path, passed, found.copy);
    } catch (error) {
      reason = `the record could not be written: ${reasonOf(error)}`;
    }
  }
  const remembered: RememberedPass = { package: found.path, written: reason === undefined, ...(reason === undefined ? {} : { reason }) };
  context.say(reason === undefined ? `heavy-run: the pass of the whole suite of ${found.path} is remembered: tests-for and a close do not run it again while the files stay the same` : notRememberedLine(summary, reason));
  if (cleared.length > 0) context.say(`heavy-run: ${clearedLine(found.path, cleared)}`);
  return { ...summary, remembered };
}

const notRememberedLine = (summary: RunSummary, reason: string): string =>
  `heavy-run: ${summary.exitCode === 0 ? "the tests passed, and this is not remembered as a pass of the whole suite" : "no pass of the whole suite is remembered"}: ${reason}`;
