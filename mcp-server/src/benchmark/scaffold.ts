import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { parsePlanTasks } from "../tools/get-next-tasks.js";
import { git } from "../utils/run-git.js";
import { BenchmarkError, headCommit } from "./run-dir.js";
import { TASKS_DIR, placesOf, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import { HEAD_COMMIT, parseTask } from "./schema.js";

/**
 * Turning a closed plan task into a code task. It reads a plan and a repository, starts no agent and
 * spends no model token.
 */

export interface ScaffoldContext {
  benchmarksDir: BenchmarkLocation;
  /** The workspace of the project the task is made from; its benchmarks folder receives the task. Absent means the default workspace. */
  workspace?: string;
  /** Where a project's directory lives: `<projectsDir>/<project>/plans/<plan>`. */
  projectsDir: string;
  codebasesDir: string;
  /**
   * The harness root. When the codebase under test is the harness itself, as Duncan is, the
   * harness exported at head already holds the shipped change, so its copies are left out of the run.
   */
  harnessDir?: string;
}

export interface ScaffoldInput {
  project?: unknown;
  /** The plan's file name. */
  plan?: unknown;
  /** The plan task id, such as P1.1. */
  task?: unknown;
  shippedCommit?: unknown;
  /** The commit the task was started from. */
  base?: unknown;
  /** The codebase key; duncan by default. */
  repo?: unknown;
}

export interface ScaffoldResult {
  taskId: string;
  path: string;
  hiddenTests: string[];
  command: string;
  linkDependencies: string[];
  /** Harness copies of the files the shipped commit changed, left out of every run of the task. */
  omit: string[];
}

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

const TEST_RUNNERS = /\b(?:jest|vitest|mocha|pytest)\b/;

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new BenchmarkError(`Missing required: ${field}`);
  return value.trim();
}

const slugOf = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** Whether a repository holds a commit, so a mistyped sha is refused by name before anything is written. */
async function assertCommit(repositoryDir: string, commit: string, field: string): Promise<void> {
  try {
    await git(repositoryDir, ["cat-file", "-e", `${commit}^{commit}`]);
  } catch {
    throw new BenchmarkError(`${field} ${commit} is not a commit in ${repositoryDir}.`);
  }
}

/**
 * The test files at a commit that a verify command names. After a test runner its words are patterns
 * over the paths, as the runner reads them; a command with no runner names its test files by path.
 */
async function namedTestFiles(repositoryDir: string, commit: string, verify: string): Promise<string[]> {
  const runner = TEST_RUNNERS.exec(verify);
  const words = (runner === null ? verify : verify.slice(runner.index + runner[0].length))
    .split(/\s+/)
    .filter((word) => word !== "" && !word.startsWith("-") && !/^(?:&&|\|\||;|\|)$/.test(word));
  const files = (await git(repositoryDir, ["ls-tree", "-r", "--name-only", commit])).split("\n").filter((file) => TEST_FILE.test(file));
  if (runner === null) return files.filter((file) => words.some((word) => file === word || file.endsWith(`/${word}`)));
  const patterns = words.map((word) => new RegExp(word));
  return files.filter((file) => patterns.some((pattern) => pattern.test(file)));
}

/** The directory a verify command changes into first, or the repository root. */
const verifyDirectory = (verify: string): string => /^\s*cd\s+(\S+)\s*&&/.exec(verify)?.[1] ?? ".";

/** Write tasks/<id>.yaml for a closed plan task: a code task over the codebase at its base, the harness at head. */
export async function scaffoldTask(input: ScaffoldInput, context: ScaffoldContext): Promise<ScaffoldResult> {
  const project = text(input.project, "project");
  const plan = text(input.plan, "plan");
  const taskId = text(input.task, "task");
  const shippedCommit = text(input.shippedCommit, "shippedCommit");
  const base = text(input.base, "base");
  const repo = input.repo === undefined ? "duncan" : text(input.repo, "repo");

  if (!/^[\w.-]+$/.test(plan) || !/^[\w.-]+$/.test(project)) throw new BenchmarkError("Invalid project or plan: expected a name, not a path.");
  let planText: string;
  try {
    planText = await readFile(join(context.projectsDir, project, "plans", plan), "utf-8");
  } catch {
    throw new BenchmarkError(`Unknown plan "${plan}" in project "${project}".`);
  }
  const planTask = parsePlanTasks(planText).find((entry) => entry.task === taskId);
  if (planTask === undefined) throw new BenchmarkError(`Plan ${plan} has no task ${taskId}.`);

  const repositoryDir = join(context.codebasesDir, repo);
  await assertCommit(repositoryDir, base, "base");
  await assertCommit(repositoryDir, shippedCommit, "shippedCommit");
  const resolved = async (commit: string): Promise<string> => (await git(repositoryDir, ["rev-parse", `${commit}^{commit}`])).trim();
  if ((await resolved(base)) === (await resolved(shippedCommit))) {
    throw new BenchmarkError("base and shippedCommit are the same commit; there is no change to ask for.");
  }

  const hiddenTests = await namedTestFiles(repositoryDir, shippedCommit, planTask.verify);
  if (hiddenTests.length === 0) {
    throw new BenchmarkError(`No test file named by the verify of ${taskId} exists at ${shippedCommit}: ${planTask.verify}`);
  }

  const directory = verifyDirectory(planTask.verify);
  const dependencies = join(directory, "node_modules");
  const linkDependencies = existsSync(join(repositoryDir, dependencies)) ? [dependencies] : [];

  // A file the shipped commit changed that the harness also holds at the same path is the answer in
  // plain sight: in a self-hosting harness at head, the change has already landed there.
  const changed = (await git(repositoryDir, ["diff", "--name-only", base, shippedCommit])).split("\n").filter(Boolean);
  const omit = context.harnessDir === undefined ? [] : changed.filter((path) => existsSync(join(context.harnessDir!, path))).sort();

  const milestone = plan.replace(/\.md$/, "").replace(/^\d{8}-/, "");
  const id = slugOf(`${milestone}-${taskId}`);
  const task = {
    id,
    kind: "code",
    description: planTask.done === "" ? planTask.name : planTask.done,
    instruction: `${planTask.name}. ${planTask.action}`,
    sources: [
      { repo: "harness", commit: HEAD_COMMIT, at: "." },
      { repo, commit: base, at: `codebases/${repo}` },
    ],
    tags: [],
    ...(omit.length === 0 ? {} : { omit }),
    grader: { repo, shippedCommit, hiddenTests, command: planTask.verify },
    linkDependencies,
  };

  const content = stringify(task);
  const parsed = parseTask(content, `${id}.yaml`);
  if (parsed.item === undefined) throw new BenchmarkError(`The scaffolded task is not valid:\n${parsed.problems.join("\n")}`);

  const places = placesOf(context.benchmarksDir);
  const path = join(places.home(context.workspace), TASKS_DIR, `${id}.yaml`);
  const held = places.tasks.map((folder) => join(folder.dir, `${id}.yaml`)).find((file) => existsSync(file));
  if (held !== undefined) throw new BenchmarkError(`Task file ${held} already exists; the scaffold never overwrites a task.`);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(path, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new BenchmarkError(`Task file ${path} already exists; the scaffold never overwrites a task.`);
    }
    throw error;
  }
  return { taskId: id, path, hiddenTests, command: planTask.verify, linkDependencies, omit };
}
