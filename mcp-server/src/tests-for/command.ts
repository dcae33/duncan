import { readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { heavyRunCommandLine } from "../heavy/guard.js";
import { git } from "../knowledge/git.js";
import { type Change, ChangeError, type ChangeRequest, readChange, readState, versionlessState, versionOnlyFiles } from "./change.js";
import { MapError, type MapRepository, type TestMap, checkRepositoryAgainstFiles, readTestMap } from "./map.js";
import { type FileState, type PackageMemory, type Passed, emptyMemory, readPassed } from "./passed.js";
import { type Picks, type Reason, detectRunner, listAllTests, pickTests } from "./pick.js";

/**
 * tests-for: the tests of a project's change, each with the reason it was picked, how many of how
 * many that is, and the command line that runs them. This module answers the question; run.ts runs
 * what it picked and remembers what passed.
 */

export const testsForInputSchema = z.strictObject({
  project: z.string().min(1),
  files: z.array(z.string().min(1)).min(1).optional(),
  since: z.string().min(1).optional(),
  all: z.boolean().optional(),
  run: z.boolean().optional(),
  again: z.boolean().optional(),
});

export type TestsForInput = z.infer<typeof testsForInputSchema>;

export class TestsForRefusal extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = "TestsForRefusal";
  }
}

export interface TestsForContext {
  rootDir: string;
  codebasesDir: string;
  /** The folder of a project of a mounted workspace, or null when there is none. */
  projectDir: (project: string) => string | null;
  /** The built command that the answer's command lines run heavy-run through. */
  cliPath: string;
  now?: () => Date;
}

/** One package, with everything read for it before anything is run. */
export interface PackagePlan {
  /** The package's folder below the codebases folder. */
  path: string;
  packageDir: string;
  repositoryDir: string;
  map?: MapRepository;
  memory: PackageMemory;
  /** The files of the repository as they were read, which a pass keeps. */
  state: FileState;
  /** The second fingerprints of the versioned files at the package's top, which a pass keeps beside the state. */
  withoutVersion: FileState;
  /** The versioned files, from the package's folder, whose only difference is the version. */
  versionOnly: string[];
  change: Change;
  runner: string;
  picks: Picks | null;
  /** The test files to run, or "all" for the whole suite, or null when there is nothing to run. */
  toRun: string[] | "all" | null;
  /** Whether a pass of these picks says the change passed: not when files or a commit were named, nor for the last picks run again. */
  coversChange: boolean;
  /** Set when nothing changed: since the tests last passed on that day, or null since the last commit. */
  nothingChanged: { since: string | null } | null;
}

export interface TestsForPlan {
  project: string;
  packages: PackagePlan[];
  passed: Passed;
}

export function parseTestsForInput(data: unknown): TestsForInput {
  const checked = testsForInputSchema.safeParse(data);
  if (!checked.success) {
    const lines = checked.error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
    throw new TestsForRefusal(`Invalid tests-for input: ${lines.join("; ")}`);
  }
  const input = checked.data;
  if (input.files !== undefined && input.since !== undefined) throw new TestsForRefusal("Invalid tests-for input: name files or a commit with since, not both");
  if (input.all === true && (input.files !== undefined || input.since !== undefined)) {
    throw new TestsForRefusal("Invalid tests-for input: all asks for the whole suite and takes no files or since");
  }
  if (input.again === true && (input.files !== undefined || input.since !== undefined)) {
    throw new TestsForRefusal("Invalid tests-for input: again runs the last picks and takes no files or since");
  }
  return input;
}

const asPath = (path: string): string => path.split("\\").join("/");

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((entry) => entry.isDirectory(), () => false);
}

async function repositoryTop(directory: string): Promise<string | null> {
  const top = await git(directory, ["rev-parse", "--show-toplevel"]);
  return top === null ? null : top.trim();
}

/** The repositories under a project's codebases folder: the folder itself when it is one, else the folders in it that are. */
export async function findRepositories(codebase: string): Promise<string[]> {
  const own = await repositoryTop(codebase);
  if (own !== null && resolve(own) === resolve(codebase)) return [codebase];
  const found: string[] = [];
  for (const entry of await readdir(codebase, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const folder = join(codebase, entry.name);
    const top = await repositoryTop(folder);
    if (top !== null && resolve(top) === resolve(folder)) found.push(folder);
  }
  return found;
}

/** The repositories of the packages a project's test map names, one nested in another among them; none without a map. */
export async function mappedRepositories(project: string, context: Pick<TestsForContext, "codebasesDir" | "projectDir">): Promise<string[]> {
  const projectDir = context.projectDir(project);
  const map = projectDir === null ? null : await readTestMap(projectDir);
  const tops = await Promise.all((map?.repositories ?? []).map(async ({ path }) => (await repositoryTop(join(context.codebasesDir, path))) ?? join(context.codebasesDir, path)));
  return [...new Set(tops.map((top) => resolve(top)))];
}

/** The folders of a repository that hold a package file, outermost first. */
async function packageFolders(repository: string): Promise<string[]> {
  const listing = await git(repository, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "package.json", "**/package.json"]);
  const files = (listing ?? "").split("\0").filter((file) => file !== "" && !file.split("/").includes("node_modules"));
  return [...new Set(files.map((file) => join(repository, dirname(file))))].sort();
}

interface Target {
  path: string;
  packageDir: string;
  repositoryDir: string;
  map?: MapRepository;
}

async function targetsOf(input: Pick<TestsForInput, "project">, codebase: string, context: TestsForContext, map: TestMap | null): Promise<Target[]> {
  if (map !== null) {
    const targets: Target[] = [];
    const problems: string[] = [];
    for (const repository of map.repositories) {
      const packageDir = join(context.codebasesDir, repository.path);
      const top = (await isDirectory(packageDir)) ? await repositoryTop(packageDir) : null;
      const testFiles = top !== null && detectRunner(packageDir) === "jest" ? await listAllTests(packageDir) : null;
      problems.push(...checkRepositoryAgainstFiles(repository, top !== null, testFiles));
      if (top !== null) targets.push({ path: repository.path, packageDir, repositoryDir: top, map: repository });
    }
    if (problems.length > 0) throw new TestsForRefusal(`The map of ${input.project} is wrong: ${problems.join("; ")}`, problems);
    return targets;
  }
  const targets: Target[] = [];
  for (const repositoryDir of await findRepositories(codebase)) {
    for (const packageDir of await packageFolders(repositoryDir)) {
      targets.push({ path: asPath(relative(context.codebasesDir, packageDir)), packageDir, repositoryDir });
    }
  }
  return targets;
}

export interface FoundPackage extends Target {
  project: string;
}

/** The package of a project of a mounted workspace that a folder is, or null when it is none. */
export async function findPackage(folder: string, context: TestsForContext): Promise<FoundPackage | null> {
  const project = asPath(relative(context.codebasesDir, folder)).split("/")[0];
  if (project === "" || project === ".." || isAbsolute(project)) return null;
  const projectDir = context.projectDir(project);
  if (projectDir === null) return null;
  const targets = await targetsOf({ project }, join(context.codebasesDir, project), context, await readTestMap(projectDir));
  const target = targets.find((candidate) => resolve(candidate.packageDir) === resolve(folder));
  return target === undefined ? null : { ...target, project };
}

/** Without a map, a package takes the changed files that lie in it and not in a package nested in it, and those no package holds. */
function ownFiles(target: Target, targets: Target[], change: Change): Change {
  const siblings = targets.filter((other) => other.repositoryDir === target.repositoryDir);
  const owner = (path: string): Target | null => {
    const holders = siblings.filter((other) => {
      const folder = asPath(relative(target.repositoryDir, other.packageDir));
      return folder === "" || path.startsWith(`${folder}/`);
    });
    return holders.length === 0 ? null : holders.reduce((best, other) => (other.packageDir.length > best.packageDir.length ? other : best));
  };
  const keep = (path: string): boolean => {
    const holder = owner(path);
    return holder === null || holder.packageDir === target.packageDir;
  };
  return { ...change, added: change.added.filter(keep), changed: change.changed.filter(keep), removed: change.removed.filter(keep) };
}

/** The whole answer of a project: what changed in each package and what that picks. Reads, runs nothing. */
export async function planTestsFor(input: TestsForInput, context: TestsForContext): Promise<TestsForPlan> {
  const projectDir = context.projectDir(input.project);
  if (projectDir === null) throw new TestsForRefusal(`Unknown project "${input.project}": it is in no mounted workspace`);
  const codebase = join(context.codebasesDir, input.project);
  if (!(await isDirectory(codebase))) throw new TestsForRefusal(`Project "${input.project}" has no codebase: codebases/${input.project} does not exist`);

  let map: TestMap | null;
  try {
    map = await readTestMap(projectDir);
  } catch (error) {
    if (error instanceof MapError) throw new TestsForRefusal(`The map of ${input.project} is wrong: ${error.problems.join("; ")}`, error.problems);
    throw error;
  }
  const targets = await targetsOf(input, codebase, context, map);
  const passed = await readPassed(context.rootDir, input.project);
  const packages: PackagePlan[] = [];

  for (const target of targets) {
    const memory = passed[target.path] ?? emptyMemory();
    const state = await readState(target.repositoryDir);
    const request: ChangeRequest = { current: state };
    if (input.files !== undefined) request.files = input.files.map((file) => resolve(codebase, file)).filter((file) => !relative(target.repositoryDir, file).startsWith(".."));
    else if (input.since !== undefined) request.since = input.since;
    else if (input.all === true && memory.whole !== undefined) request.passed = memory.whole.files;
    else if (input.all !== true && memory.passed !== undefined) request.passed = memory.passed.files;
    let change: Change;
    try {
      change = await readChange(target.repositoryDir, request);
    } catch (error) {
      if (error instanceof ChangeError) throw new TestsForRefusal(error.message);
      throw error;
    }
    if (map === null) change = ownFiles(target, targets, change);
    const runner = detectRunner(target.packageDir);
    const coversChange = input.all === true || (input.files === undefined && input.since === undefined && input.again !== true);
    const withoutVersion = await versionlessState(target.repositoryDir, target.packageDir);
    const kept = request.passed === undefined ? undefined : (input.all === true ? memory.whole : memory.passed)?.withoutVersion;
    const versionOnly =
      change.basis === "named-files" ? []
      : change.basis === "passed" ? await versionOnlyFiles(target.repositoryDir, target.packageDir, change, { kept })
      : await versionOnlyFiles(target.repositoryDir, target.packageDir, change, { commit: input.since ?? "HEAD" });
    const base = { coversChange, path: target.path, packageDir: target.packageDir, repositoryDir: target.repositoryDir, ...(target.map === undefined ? {} : { map: target.map }), memory, state, withoutVersion, versionOnly, change, runner };
    if (input.again === true && input.all !== true) {
      const last = memory.lastPicks;
      packages.push({ ...base, picks: null, toRun: last === undefined ? null : last === null ? "all" : last, nothingChanged: null });
      continue;
    }
    const isEmpty = change.added.length + change.changed.length + change.removed.length === 0;
    // The whole suite is not repeated on files that have not changed since it passed, unless again is given too.
    const wholeStands = input.all === true && input.again !== true && memory.whole !== undefined && isEmpty;
    if (isEmpty && (input.all !== true || wholeStands)) {
      // A package without a map that never passed and has no change is not this call's business.
      if (map === null && memory.passed === undefined) continue;
      packages.push({ ...base, picks: null, toRun: null, nothingChanged: { since: change.basis === "passed" ? ((input.all === true ? memory.whole : memory.passed)?.at ?? null) : null } });
      continue;
    }
    const picks = await pickTests({ repository: target.repositoryDir, packageDir: target.packageDir, change, map: target.map, all: input.all, versionOnly });
    const toRun: string[] | "all" | null = picks.unsupported ? null : picks.whole !== null ? "all" : picks.picks.length > 0 ? picks.picks.map((entry) => entry.test) : null;
    packages.push({ ...base, picks, toRun, nothingChanged: null });
  }
  return { project: input.project, packages, passed };
}

/** The reason as it is printed. */
export function describeReason(reason: Reason): string {
  switch (reason.kind) {
    case "changed": return "changed";
    case "imports": return reason.file === undefined ? "imports a changed file" : `imports ${reason.file}`;
    case "names": return `names ${reason.file}`;
    case "map": return `map line ${reason.line}`;
  }
}

export function describeCause(whole: NonNullable<Picks["whole"]>): string {
  switch (whole.cause) {
    case "shared": return `shared files changed: ${whole.files.join(", ")}`;
    case "configuration": return `the configuration of the tests or the packages changed: ${whole.files.join(", ")}`;
    case "more-than-half": return `${whole.picked} of ${whole.of} test files are picked, more than half`;
    case "asked": return "asked for";
  }
}

/** The command line that runs test files, or the whole suite. */
export function jestCommand(toRun: string[] | "all"): string[] {
  return toRun === "all" ? ["npx", "jest"] : ["npx", "jest", "--runTestsByPath", ...toRun];
}

/** The command line that runs a package's picks: heavy-run's. */
export function runCommand(plan: PackagePlan): string[] | null {
  return plan.toRun === null ? null : jestCommand(plan.toRun);
}

export interface PackageAnswer {
  package: string;
  runner: string;
  status: "picked" | "whole" | "nothing-to-run" | "nothing-changed" | "unsupported" | "again";
  message: string;
  basis?: Change["basis"];
  changed?: { added: string[]; changed: string[]; removed: string[] };
  count?: { picked: number; of: number };
  picks?: { test: string; reasons: string[] }[];
  whole?: { cause: string; because: string };
  noTestFound?: string[];
  /** The changed files, from the package's folder, whose only difference is the version. */
  versionOnly?: string[];
  passedAt?: string;
  command?: string;
}

export function answerFor(plan: PackagePlan, cliPath: string): PackageAnswer {
  const argv = runCommand(plan);
  const command = argv === null ? undefined : heavyRunCommandLine(cliPath, argv, plan.packageDir);
  const head = { package: plan.path, runner: plan.runner };
  if (plan.nothingChanged !== null) {
    const { since } = plan.nothingChanged;
    return {
      ...head,
      status: "nothing-changed",
      message: since === null ? "Nothing changed since the last commit; no tests run" : `Nothing changed since the tests passed on ${since}; none run`,
      ...(since === null ? {} : { passedAt: since }),
    };
  }
  if (plan.picks === null) {
    const what = plan.toRun === "all" ? "the whole suite" : plan.toRun === null ? "nothing" : `${plan.toRun.length} test files`;
    return { ...head, status: "again", message: `The last picks again: ${what}`, ...(command === undefined ? {} : { command }) };
  }
  const { picks } = plan;
  if (picks.unsupported) {
    return { ...head, status: "unsupported", message: `This package runs ${picks.runner}, which tests-for does not run: name its tests by hand` };
  }
  const fromPackage = (paths: string[]): string[] => paths.map((path) => asPath(relative(plan.packageDir, join(plan.repositoryDir, path))));
  const changed = { added: fromPackage(plan.change.added), changed: fromPackage(plan.change.changed), removed: fromPackage(plan.change.removed) };
  const details = {
    basis: plan.change.basis,
    changed,
    count: { picked: plan.toRun === "all" ? picks.totalTests : picks.picks.length, of: picks.totalTests },
    picks: picks.picks.map((entry) => ({ test: entry.test, reasons: entry.reasons.map(describeReason) })),
    ...(picks.unreached.length > 0 ? { noTestFound: picks.unreached } : {}),
    ...(plan.versionOnly.length > 0 ? { versionOnly: plan.versionOnly } : {}),
    ...(command === undefined ? {} : { command }),
  };
  if (picks.whole !== null) {
    return { ...head, status: "whole", message: `The whole suite, ${picks.totalTests} test files: ${describeCause(picks.whole)}`, ...details, whole: { cause: picks.whole.cause, because: describeCause(picks.whole) } };
  }
  if (plan.toRun === null) return { ...head, status: "nothing-to-run", message: "No test was found for the change", ...details };
  return { ...head, status: "picked", message: `${picks.picks.length} of ${picks.totalTests} test files`, ...details };
}

export interface TestsForAnswer {
  project: string;
  packages: PackageAnswer[];
  message?: string;
}

export function answerOf(plan: TestsForPlan, cliPath: string): TestsForAnswer {
  const packages = plan.packages.map((entry) => answerFor(entry, cliPath));
  return { project: plan.project, packages, ...(packages.length === 0 ? { message: "Nothing changed in a package of this project" } : {}) };
}

/** The listing the command prints. */
export async function testsForListing(data: unknown, context: TestsForContext): Promise<TestsForAnswer> {
  const input = parseTestsForInput(data);
  return answerOf(await planTestsFor(input, context), context.cliPath);
}
