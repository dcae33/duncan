import { join, relative } from "node:path";
import { CHECK_RUNNING, type ChecksField, checkChange, type CloseChecksDeps, checkMilestone, checkRunning } from "../tasks/close-checks.js";
import { type PreparedReview, ReviewChangeError } from "./plan.js";
import type { ReviewChecks } from "./record.js";
import { DOCUMENT } from "./risk.js";

/**
 * The checks before a session of a review with marks: what the close of the plan runs, through the same
 * code, or with a spec alone the tests of the change in the review's own folder.
 */

const TESTS_UNNAMED = "the tests of the change";

const isTests = (check: string): boolean => check === "suite" || check === "tests";

/** The checks the close would have run and did not, since it gives up at the first one that cannot start. */
function notTriedOf(checks: ChecksField, hasTests: boolean, commands: readonly { check: string; command: string }[]): ReviewChecks["notTried"] {
  const why = checks.notStarted;
  if (why === undefined) return [];
  const done = [...checks.passed, ...checks.failed];
  const unique = commands.filter((entry, index) => commands.findIndex((other) => other.command.trim() === entry.command.trim()) === index);
  return [
    ...(hasTests && !done.some((entry) => isTests(entry.check)) ? [{ check: "tests", command: checks.ran.find((entry) => isTests(entry.check))?.command ?? TESTS_UNNAMED, why }] : []),
    ...unique.filter((entry) => !done.some((other) => !isTests(other.check) && other.command.trim() === entry.command.trim())).map((entry) => ({ check: entry.check, command: entry.command, why })),
  ];
}

export async function runReviewChecks(prepared: PreparedReview, project: string, codebasesDir: string, deps: CloseChecksDeps): Promise<ReviewChecks> {
  const { marks, files } = prepared;
  const changed = files.flatMap((file) => (file.earlierPath === null ? [file.path] : [file.earlierPath, file.path]));
  const request = marks?.checks;
  const there: CloseChecksDeps = { ...deps, context: { ...deps.context, copies: request?.copies?.[0] ?? new Map() } };
  const running = checkRunning(there, project);
  if (running !== null) throw new ReviewChangeError(`Refusing to review: ${running}`);
  const codebase = join(codebasesDir, project);
  const { checks } =
    request === undefined
      ? await checkChange(project, there, changed.map((path) => join(relative(codebase, marks?.home ?? codebase), path)))
      : await checkMilestone(request, deps);
  if (checks.notStarted?.startsWith(CHECK_RUNNING)) throw new ReviewChangeError(`Refusing to review: ${checks.notStarted}`);
  const hasTests = request === undefined || request.files.length > 0 || (request.copies?.some((copies) => copies.size > 0) ?? false);
  const ran = {
    passed: checks.passed.map(({ check, command, provenBy }) => ({ check, command, ...(provenBy === undefined ? {} : { provenBy }) })),
    failed: checks.failed.map(({ check, command, exitCode, failing }) => ({ check, command, exitCode, failing })),
    notTried: notTriedOf(checks, hasTests, request?.commands ?? []),
    ...(checks.wholeSuite === undefined ? {} : { wholeSuite: checks.wholeSuite }),
  };
  // Where nothing at all ran, that is a check that could not be tried; a change of documents has none to bear on it.
  const isUnchecked = ran.passed.length + ran.failed.length + ran.notTried.length === 0 && changed.some((path) => !DOCUMENT.test(path));
  return isUnchecked ? { ...ran, notTried: [{ check: "tests", command: TESTS_UNNAMED, why: "no test runner is known for the changed files or no test was found for them, and no command of the plan ran" }] } : ran;
}
