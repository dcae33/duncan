import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { heavyRunCommandLine } from "../heavy/guard.js";
import { git } from "../knowledge/git.js";
import { type Copies, findRepositories, inCopy, isWithin, openPlaces, workingCopyOf } from "./copies.js";
import { type Change, ChangeError, type ChangeRequest, diffStates, readChange, readState, versionlessState, versionOnlyFiles } from "./change.js";
import { treeOfFiles } from "../tasks/claimed-state.js";
import { MapError, type MapRepository, type TestMap, checkRepositoryAgainstFiles, readTestMap } from "./map.js";
import { type FileState, type PackageMemory, type Passed, emptyMemory, memoryFor, readPassed } from "./passed.js";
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
  folder: z.string().min(1).optional(),
  seen: z.boolean().optional(),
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
  /** The working copies to read, as a close takes them from the plan; without them those of the tasks in progress. */
  copies?: Copies;
  /**
   * For each repository folder, the tree of its files at a plan's first claim: where the map runs the whole
   * suite at night and at a release, a close picks the tests of what differs from it in place of all.
   */
  since?: ReadonlyMap<string, string>;
}

/** One package, with everything read for it before anything is run. */
export interface PackagePlan {
  /** The package's folder below the codebases folder, which names it in every copy. */
  path: string;
  /** The top of the working copy it is read in, when that is not codebases. */
  copy?: string;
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
  /** The picked test files that something else ran and passed on the same files, so they are left out of the run. */
  proven?: string[];
  /** Set when nothing changed: since the tests last passed on that day, or null since the last commit. */
  nothingChanged: { since: string | null } | null;
  /** Set where the whole suite was asked for and only the plan's change is picked, as the map says. */
  planChange?: true;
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
  if (input.seen === true && Object.keys(input).some((key) => key !== "project" && key !== "seen")) {
    throw new TestsForRefusal("Invalid tests-for input: seen only marks the night's failed runs as seen and takes nothing beside the project");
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

export { findRepositories };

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
  copy?: string;
  packageDir: string;
  repositoryDir: string;
  map?: MapRepository;
}

async function targetsOf(input: Pick<TestsForInput, "project">, codebase: string, context: TestsForContext, map: TestMap | null): Promise<Target[]> {
  const copyHolding = (folder: string): { copy?: string } => {
    const found = [...(context.copies ?? [])].find(([, copy]) => isWithin(copy, folder));
    return found === undefined ? {} : { copy: found[1] };
  };
  if (map !== null) {
    const targets: Target[] = [];
    const problems: string[] = [];
    for (const repository of map.repositories) {
      const packageDir = inCopy(join(context.codebasesDir, repository.path), context.copies);
      const top = (await isDirectory(packageDir)) ? await repositoryTop(packageDir) : null;
      const testFiles = top !== null && detectRunner(packageDir) === "jest" ? await listAllTests(packageDir) : null;
      problems.push(...checkRepositoryAgainstFiles(repository, top !== null, testFiles));
      if (top !== null) targets.push({ path: repository.path, ...copyHolding(packageDir), packageDir, repositoryDir: top, map: repository });
    }
    if (problems.length > 0) throw new TestsForRefusal(`The map of ${input.project} is wrong: ${problems.join("; ")}`, problems);
    return targets;
  }
  const targets: Target[] = [];
  for (const home of await findRepositories(codebase)) {
    const repositoryDir = inCopy(home, context.copies);
    for (const packageDir of await packageFolders(repositoryDir)) {
      const path = asPath(relative(context.codebasesDir, join(home, relative(repositoryDir, packageDir))));
      targets.push({ path, ...copyHolding(packageDir), packageDir, repositoryDir });
    }
  }
  return targets;
}

export interface FoundPackage extends Target {
  project: string;
}

/** The package of a project of a mounted workspace that a folder is, in codebases or in a working copy, or null when it is none. */
export async function findPackage(folder: string, context: TestsForContext): Promise<FoundPackage | null> {
  const found = await workingCopyOf(folder, context);
  const project = found?.project ?? asPath(relative(context.codebasesDir, folder)).split("/")[0];
  if (project === "" || project === ".." || isAbsolute(project)) return null;
  const projectDir = context.projectDir(project);
  if (projectDir === null) return null;
  const copies: Copies = found === null ? new Map() : new Map([[found.repository, found.copy]]);
  const targets = await targetsOf({ project }, join(context.codebasesDir, project), { ...context, copies }, await readTestMap(projectDir));
  const real = await realpath(folder).catch(() => resolve(folder));
  const target = targets.find((candidate) => resolve(candidate.packageDir) === resolve(folder) || resolve(candidate.packageDir) === real);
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
  const passed = await readPassed(context.rootDir, input.project);
  const packages: PackagePlan[] = [];
  for (const copies of await placesAsked(input, context)) {
    packages.push(...(await planPlace(input, codebase, { ...context, copies }, map, passed)));
  }
  return { project: input.project, packages, passed };
}

/** The sets of working copies a call reads: the one named, those a close takes from its plan, or those of the tasks in progress. */
async function placesAsked(input: TestsForInput, context: TestsForContext): Promise<Copies[]> {
  if (input.folder !== undefined) {
    const folder = resolve(context.rootDir, input.folder);
    const found = await workingCopyOf(folder, context, input.project);
    if (found !== null) return [new Map([[found.repository, found.copy]])];
    if (isWithin(join(context.codebasesDir, input.project), folder)) return [new Map()];
    throw new TestsForRefusal(`${input.folder} is no working copy of a repository of "${input.project}"`);
  }
  return context.copies === undefined ? openPlaces(input.project, context) : [context.copies];
}

async function planPlace(input: TestsForInput, codebase: string, context: TestsForContext, map: TestMap | null, passed: Passed): Promise<PackagePlan[]> {
  const targets = await targetsOf(input, codebase, context, map);
  const packages: PackagePlan[] = [];

  for (const target of targets) {
    const state = await readState(target.repositoryDir);
    const memory = memoryFor(passed[target.path] ?? emptyMemory(), state, target.copy);
    const tree = input.all === true && target.map?.wholeSuite !== undefined ? context.since?.get(target.repositoryDir) : undefined;
    if (tree !== undefined) {
      packages.push(await planSince(tree, target, context, { state, memory }));
      continue;
    }
    const request: ChangeRequest = { current: state };
    if (input.files !== undefined) request.files = input.files.map((file) => inCopy(resolve(codebase, file), context.copies)).filter((file) => !relative(target.repositoryDir, file).startsWith(".."));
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
    const base = { coversChange, path: target.path, ...(target.copy === undefined ? {} : { copy: target.copy }), packageDir: target.packageDir, repositoryDir: target.repositoryDir, ...(target.map === undefined ? {} : { map: target.map }), memory, state, withoutVersion, versionOnly, change, runner };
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
  return packages;
}

/** The picks of what differs from the tree of a plan's first claim; a pass of them is no pass of the change since any other. */
async function planSince(tree: string, target: Target, context: TestsForContext, read: { state: FileState; memory: PackageMemory }): Promise<PackagePlan> {
  const now = await treeOfFiles(target.repositoryDir);
  const listing = now === null ? null : await git(target.repositoryDir, ["diff", "--name-status", "--no-renames", "-z", tree, now]);
  if (listing === null) throw new TestsForRefusal(`The files of ${target.path} could not be compared with the plan's first claim`);
  const change: Change = { added: [], changed: [], removed: [], basis: "named-files" };
  const parts = listing.split("\0").filter((part) => part !== "");
  for (let at = 0; at + 1 < parts.length; at += 2) (parts[at] === "D" ? change.removed : parts[at] === "A" ? change.added : change.changed).push(parts[at + 1]);
  const withoutVersion = await versionlessState(target.repositoryDir, target.packageDir);
  const versionOnly = await versionOnlyFiles(target.repositoryDir, target.packageDir, change, { commit: tree });
  const base = {
    ...read,
    coversChange: false,
    planChange: true as const,
    path: target.path,
    ...(target.copy === undefined ? {} : { copy: target.copy }),
    packageDir: target.packageDir,
    repositoryDir: target.repositoryDir,
    ...(target.map === undefined ? {} : { map: target.map }),
    withoutVersion,
    versionOnly,
    change,
    runner: detectRunner(target.packageDir),
  };
  const wholeStands = read.memory.whole !== undefined && Object.values(diffStates(read.memory.whole.files, read.state)).every((paths) => paths.length === 0);
  if (wholeStands || change.added.length + change.changed.length + change.removed.length === 0) {
    return { ...base, picks: null, toRun: null, nothingChanged: { since: wholeStands ? (read.memory.whole?.at ?? null) : null } };
  }
  const picks = await pickTests({ repository: target.repositoryDir, packageDir: target.packageDir, change, map: target.map, versionOnly });
  const toRun: string[] | "all" | null = picks.unsupported ? null : picks.whole !== null ? "all" : picks.picks.length > 0 ? picks.picks.map((entry) => entry.test) : null;
  return { ...base, picks, toRun, nothingChanged: null };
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
  /** The working copy the package was read in, when that is not codebases. */
  copy?: string;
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
  const head = { package: plan.path, ...(plan.copy === undefined ? {} : { copy: plan.copy }), runner: plan.runner };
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
