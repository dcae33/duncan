import { existsSync, readFileSync, readdirSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { git } from "../knowledge/git.js";
import { GitWithheld } from "../utils/own-git.js";
import { readState } from "./change.js";
import { type PackagePlan, type TestsForContext, TestsForRefusal, planTestsFor } from "./command.js";
import { type Copies, findRepositories } from "./copies.js";
import { failingTestFiles } from "./missed.js";
import { contentOf, recordNightFailure } from "./night-failed.js";
import { type RunContext, runPlan } from "./run.js";

/**
 * The night's whole runs: every working copy of a project whose files have no remembered whole pass, the
 * one with the newest work first, inside the night's own time. What was tested and what was left is
 * printed, one line for each, which the night's report reads.
 */

export const NIGHT_LINE_MARKER = "tests-for night: ";

/** The script of a package that checks the types of its tests, where the test run itself does not. */
const TYPE_CHECK = "test:types";

function hasTypeCheck(packageDir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as { scripts?: Record<string, string> }).scripts?.[TYPE_CHECK] !== undefined;
  } catch {
    return false;
  }
}

interface Place {
  folder: string;
  copy?: string;
  copies: Copies;
  newest: number;
}

export interface NightRunOutcome {
  exitCode: number;
  lines: string[];
}

async function newestWork(repository: string): Promise<number> {
  let newest = 0;
  for (const path of Object.keys(await readState(repository))) {
    newest = Math.max(newest, await lstat(join(repository, path)).then((entry) => entry.mtimeMs, () => 0));
  }
  return newest;
}

/** The checkout in codebases and each worktree of its repositories that is still there. */
async function placesOf(codebase: string): Promise<Place[]> {
  const repositories = await findRepositories(codebase);
  const places: Place[] = [{ folder: codebase, copies: new Map(), newest: 0 }];
  for (const repository of repositories) {
    places[0].newest = Math.max(places[0].newest, await newestWork(repository));
    const listing = (await git(repository, ["worktree", "list", "--porcelain"])) ?? "";
    for (const line of listing.split("\n").filter((entry) => entry.startsWith("worktree "))) {
      const folder = line.slice("worktree ".length);
      if (resolve(folder) === resolve(repository) || !existsSync(join(folder, ".git"))) continue;
      places.push({ folder, copy: folder, copies: new Map([[repository, folder]]), newest: await newestWork(folder) });
    }
  }
  return places.sort((a, b) => b.newest - a.newest);
}

/** Whether modules are installed at a copy's top or in a folder directly in it; a worktree starts with none. */
function isInstalled(folder: string): boolean {
  return [".", ...readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)].some((name) => existsSync(join(folder, name, "node_modules")));
}

export async function runNight(project: string, context: TestsForContext, runner: Omit<RunContext, "rootDir" | "cliPath">, ends: number): Promise<NightRunOutcome> {
  const now = runner.now ?? (() => new Date());
  const codebase = join(context.codebasesDir, project);
  if (context.projectDir(project) === null || !existsSync(codebase)) throw new TestsForRefusal(`Project "${project}" has no codebase to test`);
  const lines: string[] = [];
  const say = (line: string): void => void lines.push(`${NIGHT_LINE_MARKER}${line}`);
  let longest = 0;
  let exitCode = 0;
  for (const place of await placesOf(codebase)) {
    const name = relative(context.rootDir, place.folder) || ".";
    if (now().getTime() + longest >= ends) {
      say(`left ${name}: the night's time does not reach for it`);
      continue;
    }
    // Asked before anything is planned, since the picking itself asks Jest.
    if (place.copy !== undefined && !isInstalled(place.copy)) {
      say(`left ${name}: its modules are not installed`);
      continue;
    }
    try {
      const plan = await planTestsFor({ project, all: true }, { ...context, copies: place.copies });
      const own = plan.packages.filter((entry) => entry.copy === place.copy);
      const pending = own.filter((entry) => entry.toRun !== null);
      if (pending.length === 0) {
        const since = own.find((entry) => entry.nothingChanged?.since != null)?.nothingChanged?.since;
        say(`left ${name}: ${since === undefined || since === null ? "nothing to test" : `its files passed the whole suite on ${since}`}`);
        continue;
      }
      const started = now().getTime();
      const outcome = await runPlan({ ...plan, packages: pending }, { rootDir: context.rootDir, cliPath: context.cliPath, ...runner });
      longest = Math.max(longest, now().getTime() - started);
      for (const result of outcome.packages.filter((entry) => !entry.passed)) {
        const tested = pending.find((entry) => entry.path === result.package) as PackagePlan;
        const failing = result.build === "failed" ? [] : failingTestFiles(outcome.outputs.get(result.package) ?? "");
        await recordNightFailure(context.rootDir, project, { package: result.package, copy: place.copy ?? "", folder: name, at: now().toISOString(), content: contentOf(tested.state), failing });
      }
      // After the suite, so that a failed check of types is not answered by the pass of the same run.
      let typesFailed = false;
      for (const tested of pending.filter((entry) => hasTypeCheck(entry.packageDir))) {
        if ((await runner.runJob(["npm", "run", TYPE_CHECK], tested.packageDir, "build")).exitCode === 0) continue;
        typesFailed = true;
        await recordNightFailure(context.rootDir, project, { package: `${tested.path} (types)`, copy: place.copy ?? "", folder: name, at: now().toISOString(), content: contentOf(tested.state), failing: ["the check of the tests' types"] });
      }
      exitCode = exitCode || outcome.exitCode || (typesFailed ? 1 : 0);
      say(`tested ${name}: ${outcome.exitCode === 0 ? "passed" : "failed"}${typesFailed ? ", and the check of the tests' types failed" : ""}`);
    } catch (error) {
      // A place that was not looked at was not tested, which is no pass.
      if (error instanceof GitWithheld) exitCode = exitCode || 1;
      say(`left ${name}: ${(error as Error).message}`);
    }
  }
  return { exitCode, lines };
}

/** The lines of a night's output, read back without their marker. */
export const readNightLines = (output: string): string[] => output.split(/\r?\n/).filter((line) => line.startsWith(NIGHT_LINE_MARKER)).map((line) => line.slice(NIGHT_LINE_MARKER.length));
