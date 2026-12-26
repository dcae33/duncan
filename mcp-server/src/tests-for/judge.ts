import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { EXIT_ENDED, EXIT_WAIT_FAILED } from "../heavy/run.js";
import { git, resolveCommit } from "../knowledge/git.js";
import { GitWithheld } from "../utils/own-git.js";
import { diffStates, readState } from "./change.js";
import { jestCommand } from "./command.js";
import { type KnownFailureDoor, readKnownFailures, recordKnownFailure } from "./known-failures.js";
import { failingTestFiles } from "./missed.js";
import type { FileState } from "./passed.js";
import type { JobRunner } from "./run.js";

/**
 * The judgement of a failing test of a change: whether the change caused it. The test runs once
 * more, and a pass is flaky. Then it runs on the code the work started from, the last commit, which
 * is taken out of git with git archive into a folder under the scratch folder and removed again: that
 * leaves no worktree entry or ref in the repository and nothing to prune when a run is cut short.
 * A failure there too is broken before the change; a pass there, or a test file the starting commit
 * does not hold, is the change's. Anything that cannot be judged is the change's too, so a doubt
 * keeps a task open. After each run the files are read again: when they differ from what the first
 * run tested, no verdict is given at all.
 */

const archive = promisify(execFile);

export interface FailedTest {
  /** The test file, from the package's folder. */
  test: string;
  names?: string[];
}

export interface JudgeRequest {
  rootDir: string;
  project: string;
  task?: string;
  /** The check that asks for the judgement, which an entry it writes names. */
  door: KnownFailureDoor;
  package: string;
  packageDir: string;
  repositoryDir: string;
  failed: FailedTest[];
  /** The state of the repository's files as it was read before the first run. */
  state: FileState;
  /** The package's build before its tests, which the starting code needs too. */
  build?: string[];
  /** The folder under which the starting code is taken out for the length of the judgement. */
  scratchDir: string;
}

export interface JudgeDeps {
  runJob: JobRunner;
  /** The commit the work started from, or null when the repository has none. */
  startingCommit?: (repositoryDir: string) => Promise<string | null>;
  /** Puts the files of a commit into a folder; false when it cannot. */
  extract?: (repositoryDir: string, commit: string, folder: string) => Promise<boolean>;
  now?: () => Date;
}

export type Verdict = "flaky" | "broken-before" | "own";

export interface TestJudgement {
  test: string;
  verdict: Verdict;
  evidence: string;
}

/** Not started: the runner could not start, or the files listed in changed moved while the tests ran. */
export type Judgement = { started: true; commit: string | null; tests: TestJudgement[] } | { started: false; reason: string; changed?: string[] };

/** Whether every failure is outside the task: there is at least one, and none is the change's. */
export const isOutsideTask = (judgement: Judgement): boolean =>
  judgement.started && judgement.tests.length > 0 && judgement.tests.every((entry) => entry.verdict !== "own");

const lastCommit = (repositoryDir: string): Promise<string | null> => resolveCommit(repositoryDir, "HEAD");

/** Puts the files of a commit or a tree into a folder; false when it cannot. */
export async function extractWithGit(repositoryDir: string, commit: string, folder: string): Promise<boolean> {
  const tarFile = `${folder}.tar`;
  try {
    if ((await git(repositoryDir, ["archive", "--format=tar", "-o", tarFile, commit])) === null) return false;
    await archive("tar", ["-xf", tarFile, "-C", folder]);
    return true;
  } catch (error) {
    // Not taken out for a reason the person can end is no property of the commit.
    if (error instanceof GitWithheld) throw error;
    return false;
  } finally {
    await rm(tarFile, { force: true });
  }
}

/** The installed packages of a repository, at its top and in each package folder given (from the top), are linked into the same places of another folder, so code taken out of the repository runs as the change does. */
export async function linkInstalled(repositoryDir: string, folder: string, packageFolders: Iterable<string>): Promise<void> {
  for (const part of new Set(["", ...packageFolders])) {
    const installed = join(repositoryDir, part, "node_modules");
    const target = join(folder, part, "node_modules");
    if (existsSync(installed) && !existsSync(target)) await symlink(installed, target);
  }
}

const cannotStart = (): string => "the heavy-job runner could not start for lack of memory";

const NAMED_AT_MOST = 10;

/** The answer when the files moved since the first run: no verdict, and the files that differ. */
function filesMoved(changed: string[]): Judgement {
  const named = changed.slice(0, NAMED_AT_MOST).join(", ");
  const files = changed.length <= NAMED_AT_MOST ? named : `${named} (the first ${NAMED_AT_MOST} of ${changed.length})`;
  return { started: false, changed, reason: `these files changed while the tests ran, so no failing test was judged: ${files}; run the close again when the change is at rest` };
}

/** The files that differ from a state read before, sorted; null when the state cannot be read now. */
export async function filesChangedSince(repositoryDir: string, state: FileState): Promise<string[] | null> {
  try {
    const difference = diffStates(state, await readState(repositoryDir));
    return [...difference.added, ...difference.changed, ...difference.removed].sort();
  } catch {
    return null;
  }
}

/** Null when the files are as the first run read them; a state that cannot be read counts as moved. */
async function movedSinceFirstRun(request: JudgeRequest): Promise<Judgement | null> {
  const changed = await filesChangedSince(request.repositoryDir, request.state);
  if (changed === null) {
    return { started: false, reason: "the state of the repository's files could not be read after the tests ran, so no failing test was judged; run the close again when the change is at rest" };
  }
  return changed.length === 0 ? null : filesMoved(changed);
}

export async function judgeFailures(request: JudgeRequest, deps: JudgeDeps): Promise<Judgement> {
  const commit = await (deps.startingCommit ?? lastCommit)(request.repositoryDir);
  const known = await readKnownFailures(request.rootDir, request.project);
  const tests: TestJudgement[] = [];
  let pending = request.failed;

  for (const failed of request.failed) {
    const recorded = known.find((entry) => entry.package === request.package && entry.test === failed.test);
    if (recorded?.judgement === "broken-before" && commit !== null && recorded.commit === commit) {
      tests.push({ test: failed.test, verdict: "broken-before", evidence: `already recorded as broken before, on ${commit.slice(0, 10)}, at ${recorded.at}` });
      pending = pending.filter((entry) => entry !== failed);
    }
  }

  if (pending.length > 0) {
    const again = await deps.runJob(jestCommand(pending.map((entry) => entry.test)), request.packageDir, "test");
    if (again.exitCode === EXIT_WAIT_FAILED) return { started: false, reason: cannotStart() };
    const moved = await movedSinceFirstRun(request);
    if (moved !== null) return moved;
    const failedAgain = new Set(again.exitCode === 0 ? [] : failingTestFiles(again.output));
    // A failed run that names no test file says nothing of the rest, so none is judged flaky.
    // A run that was ended is no pass, whatever its tests said.
    const unreadable = again.exitCode === EXIT_ENDED || (again.exitCode !== 0 && failedAgain.size === 0);
    for (const failed of pending.filter((entry) => !unreadable && !failedAgain.has(entry.test))) {
      tests.push({ test: failed.test, verdict: "flaky", evidence: "failed once and passed on the second run" });
    }
    pending = pending.filter((entry) => unreadable || failedAgain.has(entry.test));
  }

  if (pending.length > 0) {
    const started = await judgeOnStartingCode(request, deps, commit, pending);
    if (!started.started) return started;
    tests.push(...started.tests);
  }

  const at = (deps.now ?? (() => new Date()))().toISOString();
  for (const entry of tests) {
    if (entry.verdict === "own") continue;
    const failed = request.failed.find((candidate) => candidate.test === entry.test);
    await recordKnownFailure(request.rootDir, request.project, {
      package: request.package,
      test: entry.test,
      names: failed?.names ?? [],
      judgement: entry.verdict,
      ...(request.task === undefined ? {} : { task: request.task }),
      door: request.door,
      commit: commit ?? "none",
      at,
    });
  }
  return { started: true, commit, tests: request.failed.map((failed) => tests.find((entry) => entry.test === failed.test) as TestJudgement) };
}

/** The failures that stayed after the second run, run on the starting code. */
async function judgeOnStartingCode(request: JudgeRequest, deps: JudgeDeps, commit: string | null, pending: FailedTest[]): Promise<Judgement> {
  const own = (evidence: string, only: FailedTest[] = pending): TestJudgement[] => only.map((failed) => ({ test: failed.test, verdict: "own", evidence }));
  if (commit === null) return { started: true, commit, tests: own("the repository has no starting commit to run the test on") };

  await mkdir(request.scratchDir, { recursive: true });
  const folder = await mkdtemp(join(request.scratchDir, "judge-"));
  try {
    if (!(await (deps.extract ?? extractWithGit)(request.repositoryDir, commit, folder))) {
      return { started: true, commit, tests: own(`the starting commit ${commit.slice(0, 10)} could not be taken out of git`) };
    }
    await linkInstalled(request.repositoryDir, folder, [relative(request.repositoryDir, request.packageDir)]);
    const packageDir = join(folder, relative(request.repositoryDir, request.packageDir));
    const absent = pending.filter((failed) => !existsSync(join(packageDir, failed.test)));
    const present = pending.filter((failed) => !absent.includes(failed));
    const tests = own("the test file is not in the starting commit", absent);
    if (present.length === 0) return { started: true, commit, tests };

    if (request.build !== undefined) {
      const built = await deps.runJob(request.build, packageDir, "build");
      if (built.exitCode === EXIT_WAIT_FAILED) return { started: false, reason: cannotStart() };
      if (built.exitCode !== 0) return { started: true, commit, tests: [...tests, ...own("the starting code does not build, so the test cannot be tried on it", present)] };
    }
    const result = await deps.runJob(jestCommand(present.map((failed) => failed.test)), packageDir, "test");
    if (result.exitCode === EXIT_WAIT_FAILED) return { started: false, reason: cannotStart() };
    const moved = await movedSinceFirstRun(request);
    if (moved !== null) return moved;
    const failedThere = new Set(result.exitCode === 0 ? [] : failingTestFiles(result.output));
    const unreadable = result.exitCode !== 0 && failedThere.size === 0;
    for (const failed of present) {
      const broken = !unreadable && failedThere.has(failed.test);
      if (!broken && result.exitCode === EXIT_ENDED) {
        tests.push({ test: failed.test, verdict: "own", evidence: "the run on the starting code was ended, which is no pass" });
        continue;
      }
      tests.push(
        broken
          ? { test: failed.test, verdict: "broken-before", evidence: `fails on the starting code ${commit.slice(0, 10)} too` }
          : { test: failed.test, verdict: "own", evidence: unreadable ? "the run on the starting code named no failing test file" : `passes on the starting code ${commit.slice(0, 10)}` },
      );
    }
    return { started: true, commit, tests };
  } catch (error) {
    if (!(error instanceof GitWithheld)) throw error;
    return { started: false, reason: error.message };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
