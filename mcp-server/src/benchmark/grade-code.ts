import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git } from "../utils/run-git.js";
import type { CodeTask } from "./grade.js";
import { interruption, killGroup, trackGroup, untrackGroup } from "../utils/process-group.js";
import { BenchmarkError } from "./run-dir.js";

/**
 * Running a code task's grader command. It is shared by the task check, which runs it at the base and
 * at the shipped commit, and by the runner, which runs it on the agent's work: one way of running and
 * reading a command, so the check measures what the grade will.
 */

export const OUTPUT_TAIL_CHARS = 2000;

/** The longest output kept while a command runs, so a runaway test cannot fill memory. */
const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;

export interface CommandResult {
  /** -1 when the command was killed at its timeout or could not start. */
  exitCode: number;
  outputTail: string;
}

export function runGraderCommand(command: string, directory: string, timeoutMs: number, environment: NodeJS.ProcessEnv = {}, pidFile?: string): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: directory,
      env: { ...process.env, ...environment },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    let timedOut = false;
    const collect = (chunk: Buffer): void => {
      if (output.length < MAX_OUTPUT_CHARS) output += chunk.toString("utf-8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    const group = child.pid;
    if (group !== undefined) void trackGroup(group, pidFile);

    const timer = setTimeout(() => {
      timedOut = true;
      // The whole group: a test runner's children would otherwise hold the pipes open past the timeout.
      if (group !== undefined) void killGroup(group);
    }, timeoutMs);

    const finish = async (exitCode: number, note = ""): Promise<void> => {
      clearTimeout(timer);
      if (group !== undefined) await untrackGroup(group, pidFile);
      resolve({ exitCode, outputTail: `${output}${note}`.slice(-OUTPUT_TAIL_CHARS) });
    };
    child.on("error", (error) => void finish(-1, `\ncould not start the command: ${error.message}`));
    child.on("close", (exitCode) =>
      void (timedOut ? finish(-1, `\nkilled at the ${timeoutMs} ms timeout`) : finish(exitCode ?? -1)),
    );
  });
}

/** Write each hidden test, as it is at the shipped commit, into a directory holding the graded source. */
export async function writeHiddenTests(repositoryDir: string, shippedCommit: string, directory: string, paths: string[]): Promise<void> {
  for (const path of paths) {
    let content: string;
    try {
      content = await git(repositoryDir, ["show", `${shippedCommit}:${path}`]);
    } catch {
      throw new BenchmarkError(`Hidden test ${path} does not exist at ${shippedCommit} in ${repositoryDir}.`);
    }
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
}

export const AGENT_DIFF_FILE = "agent.diff";

/** Holds the process group id of whatever is live in a run directory. */
export const AGENT_PID_FILE = "agent.pid";

/** The runner was interrupted while grading: the run is recorded as interrupted, not graded. */
export class InterruptedError extends Error {}

/** What the grader command made of the agent's work. */
export interface CodeGrade extends CommandResult {
  kind: "code";
  pass: boolean;
  hiddenTests: string[];
}

export interface CodeGradeRequest {
  task: CodeTask;
  /** The run directory, with its own baseline commit. */
  runDir: string;
  baselineCommit: string;
  /** The graded source inside the run directory. */
  sourceDir: string;
  /** The repository the hidden tests are read from at the shipped commit. */
  repositoryDir: string;
}

/**
 * Grade the agent's change by tests it never saw. The change is stored as agent.diff first, so it can
 * be read on its own once the hidden tests are in the tree; then the hidden tests are written, over
 * any file of the same name, and the task's command is run with its timeout.
 */
export async function gradeCode(request: CodeGradeRequest): Promise<CodeGrade> {
  const { task } = request;
  await git(request.runDir, ["add", "-A"]);
  await writeFile(join(request.runDir, AGENT_DIFF_FILE), await git(request.runDir, ["diff", "--cached", "--binary", request.baselineCommit]));

  await writeHiddenTests(request.repositoryDir, task.grader.shippedCommit, request.sourceDir, task.grader.hiddenTests);
  const result = await runGraderCommand(task.grader.command, request.sourceDir, task.grader.timeoutMinutes * 60 * 1000, {}, join(request.runDir, AGENT_PID_FILE));
  if (interruption.requested) throw new InterruptedError();
  return { kind: "code", pass: result.exitCode === 0, ...result, hiddenTests: task.grader.hiddenTests };
}
