import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, readFile, readlink, rm, rmdir, symlink, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, relative, sep } from "node:path";
import { realPathOf } from "../sandbox/rules.js";
import { removeTree } from "../utils/remove-tree.js";
import { copyPlain, InterruptedError, type CopyLimits } from "./copy-run.js";
import { git } from "../utils/run-git.js";
import { gradedParts, type CodeTask } from "./grade.js";
import { runOpen, runSandboxed, type CommandEnd, type CommandRun, type CommandView } from "../sandbox/command.js";
import { interruption } from "../utils/process-group.js";
import { BenchmarkError, GIT_WITHOUT_SETTINGS, START_TREE_FILE, keptLinks, startOfRun, type PlacedLink } from "./run-dir.js";
import { readPlain } from "../utils/plain-read.js";
import { writePlain } from "../utils/plain-write.js";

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
  /** What the command did not have, or what was done for it, in plain words; absent when there is nothing to say. */
  notes?: string[];
}

/** Where a grader's command runs: inside, seeing the folder it may write and the packages linked into it, or outside for the product's tests. */
export type GraderView = { isOpen: true } | { isOpen?: false; writable: string; readable: readonly string[] };

export async function runGraderCommand(command: string, directory: string, timeoutMs: number, view: GraderView, pidFile?: string): Promise<CommandResult> {
  let output = "";
  const run: CommandRun = {
    timeoutMs,
    ...(pidFile === undefined ? {} : { pidFile }),
    output: (chunk) => {
      if (output.length < MAX_OUTPUT_CHARS) output += chunk.toString("utf-8");
    },
  };
  const argv = ["/bin/sh", "-c", command];
  const end = view.isOpen === true ? await runOpen(argv, directory, run) : await runSandboxed(argv, { workingFolder: directory, writable: [view.writable], readable: view.readable, ownCopy: view.writable }, run);
  const note = end.spawnError !== undefined ? `\ncould not start the command: ${end.spawnError}` : end.timedOut ? `\nkilled at the ${timeoutMs} ms timeout` : "";
  const exitCode = note === "" ? (end.exitCode ?? -1) : -1;
  const notes = view.isOpen === true ? [] : [...emptiedNotes(end.emptied ?? [], view.writable), ...(exitCode === 0 ? [] : lackNotes(output))];
  return { exitCode, outputTail: `${output}${note}`.slice(-OUTPUT_TAIL_CHARS), ...(notes.length === 0 ? {} : { notes }) };
}

const NAMED_AT_MOST = 10;

/** The files of the graded copy that were empty to the command for their name. */
function emptiedNotes(emptied: readonly string[], copy: string): string[] {
  const root = String(realPathOf(copy));
  const names = emptied.map((path) => relative(root, path));
  if (names.length === 0) return [];
  const more = names.length > NAMED_AT_MOST ? ` and ${names.length - NAMED_AT_MOST} more` : "";
  return [`These files read as empty here, because their names are on the list of secrets files: ${names.slice(0, NAMED_AT_MOST).join(", ")}${more}.`];
}

const NOT_FOUND = /(?:^|: )([\w.+-]+): (?:command )?not found\b|env: .?([\w.+-]+).?: No such file/gm;
const NO_IDENTITY = /Please tell me who you are|Author identity unknown|unable to auto-detect email/;

/** What a command that failed said it did not find, told with where it is. */
function lackNotes(output: string): string[] {
  const notes: string[] = [];
  const home = `${process.env.HOME ?? homedir()}${sep}`;
  for (const name of new Set([...output.matchAll(NOT_FOUND)].map((match) => match[1] ?? match[2]))) {
    const folder = (process.env.PATH ?? "").split(delimiter).find((entry) => entry !== "" && existsSync(join(entry, name)));
    if (folder?.startsWith(home) === true) notes.push(`The program "${name}" lies in your home folder (${folder}), which the command is not shown: install it outside the home, or grade with a program the system has.`);
  }
  if (NO_IDENTITY.test(output)) notes.push("git has no name or address here: a test that commits has to give them itself, as with git -c user.name=test -c user.email=test@localhost.");
  return notes;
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
    writePlain(join(directory, path), content, { within: directory });
  }
}

export const AGENT_DIFF_FILE = "agent.diff";

/** Holds the process group id of whatever is live in a run directory. */
export const AGENT_PID_FILE = "agent.pid";

/** What the grader commands made of the agent's work: of the first repository that failed, or of the first. */
export interface CodeGrade extends CommandResult {
  kind: "code";
  pass: boolean;
  hiddenTests: string[];
  /** How the commands ran. A grade without it was made outside the sandbox. */
  sandbox?: "sandboxed" | "open";
  /** Each repository's own result, for a task graded in several. */
  parts?: (CommandResult & { repo: string; pass: boolean; hiddenTests: string[] })[];
}

export interface CodeGradeRequest {
  task: CodeTask;
  /** The run directory, whose start is kept beside the rounds. Only its process file is written, and folders closed to their owner are opened. */
  runDir: string;
  /** Where a graded repository's source lies in the run directory. */
  placeOf: (repo: string) => string;
  /** The repository the hidden tests are read from at the shipped commit. */
  repositoryFor: (repo: string) => string;
  /** The folders of packages the run was shown, which its grading sees too. */
  dependencies?: readonly string[];
  /** For the product's own tests only, as the starter's switch of the same kind. */
  isOpen?: boolean;
  /** How long git may read the change. */
  changeTimeoutMs?: number;
  copyLimits?: CopyLimits;
}

const GRADING_DIR = ".grading";

/** Where a run is graded: beside the rounds, outside every run directory, so no agent is shown it. */
export const gradingCopyOf = (runDir: string): string => {
  const round = dirname(runDir);
  return join(dirname(round), GRADING_DIR, basename(round), basename(runDir));
};

const CHANGE_TIMEOUT_MS = 120_000;

const CHANGE_LIMIT_MB = 16;

export interface GitRead {
  output: string;
  /** Why git's answer is not to be had; absent when the output is whole. */
  failure?: string;
}

/** One command of git that reads what a session left, inside the sandbox, or outside for the product's tests. */
export async function readByGit(words: readonly string[], view: CommandView, { isOpen = false, timeoutMs = CHANGE_TIMEOUT_MS, pidFile }: { isOpen?: boolean; timeoutMs?: number; pidFile?: string } = {}): Promise<GitRead> {
  const chunks: Buffer[] = [];
  let size = 0;
  let complaint = "";
  const run: CommandRun = {
    timeoutMs,
    ...(pidFile === undefined ? {} : { pidFile }),
    output: (chunk, stream) => {
      if (stream === "stderr") {
        if (complaint.length < 4096) complaint += chunk.toString("utf-8");
        return;
      }
      size += chunk.length;
      if (size <= CHANGE_LIMIT_MB * 1024 * 1024) chunks.push(chunk);
    },
  };
  const start = (command: string[]): Promise<CommandEnd> => (isOpen ? runOpen(command, view.workingFolder, run, view.environment) : runSandboxed(command, view, run));
  const end = await start(["git", ...words]);
  if (interruption.requested) throw new InterruptedError();
  const failure = end.timedOut
    ? `git did not end within ${timeoutMs} ms`
    : size > CHANGE_LIMIT_MB * 1024 * 1024
      ? `it is larger than ${CHANGE_LIMIT_MB} MB`
      : end.exitCode === 0
        ? undefined
        : `git could not read it: ${end.spawnError ?? (complaint.trim().split("\n")[0] || "it was ended")}`;
  return { output: Buffer.concat(chunks).toString("utf-8"), ...(failure === undefined ? {} : { failure }) };
}

export { copyPlain, InterruptedError };

/** Take a copy away, whatever was written in it. What cannot go stays, and changes nothing about a grade. */
export const removeCopy = (folder: string): Promise<void> => removeTree(folder).catch(() => undefined);

/** Lay what the task put in place anew, and answer which of it was no longer as laid. No link on the way is written through. */
async function layLinks(copy: string, links: readonly PlacedLink[]): Promise<string[]> {
  const changed: string[] = [];
  for (const { at, target } of links) {
    const path = join(copy, at);
    let isAsLaid = true;
    let folder = copy;
    for (const part of dirname(at).split("/").filter((name) => name !== "" && name !== ".")) {
      folder = join(folder, part);
      const found = await lstat(folder).catch(() => undefined);
      if (found !== undefined && !found.isDirectory()) {
        await removeTree(folder);
        isAsLaid = false;
      }
    }
    if (isAsLaid && (await readlink(path).catch(() => undefined)) === target) continue;
    await removeTree(path);
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path, "dir");
    changed.push(at);
  }
  return changed;
}

/** A hidden test stands where the task says: a link or a file on the way to it is taken away, and a folder in its place. */
async function clearWay(copy: string, path: string): Promise<void> {
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  let at = copy;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const found = await lstat(at).catch(() => undefined);
    if (found === undefined) return;
    if (index === parts.length - 1 ? found.isDirectory() : !found.isDirectory()) return rm(at, { recursive: true, force: true });
  }
}

/** What the run changed against its start, read with the copy read-only and in a git folder made for this read. */
async function readChange(request: CodeGradeRequest, copy: string): Promise<{ diff: string } | { changeNotKept: string }> {
  const start = startOfRun(request.runDir);
  const reading = `${copy}.change`;
  try {
    await mkdir(join(reading, "refs"), { recursive: true });
    await mkdir(join(reading, "objects", "info"), { recursive: true });
    for (const name of ["HEAD", "config", "index"]) writePlain(join(reading, name), await readFile(join(start, name)));
    writePlain(join(reading, "objects", "info", "alternates"), `${join(start, "objects")}\n`);
    const tree = readPlain(join(start, START_TREE_FILE)).trim();
    const view: CommandView = {
      workingFolder: copy,
      isReadOnly: true,
      writable: [reading],
      readable: [join(start, "objects")],
      environment: { ...GIT_WITHOUT_SETTINGS, GIT_DIR: reading, GIT_WORK_TREE: copy },
      isShowingSecrets: true,
    };
    const options = { isOpen: request.isOpen === true, pidFile: join(request.runDir, AGENT_PID_FILE), ...(request.changeTimeoutMs === undefined ? {} : { timeoutMs: request.changeTimeoutMs }) };
    const added = await readByGit(["add", "-A"], view, options);
    if (added.failure !== undefined) return { changeNotKept: added.failure };
    const read = await readByGit(["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", tree], view, options);
    return read.failure === undefined ? { diff: read.output } : { changeNotKept: read.failure };
  } finally {
    await removeCopy(reading);
  }
}

/**
 * Grade the agent's change by tests it never saw, in a copy of its run directory, so that an agent
 * that goes on working there finds no trace of them. The change is read first; then each repository's
 * hidden tests are written into the copy, over any file of the same name, and its command is run.
 */
export async function gradeCode(request: CodeGradeRequest): Promise<{ grade: CodeGrade; diff?: string; changeNotKept?: string }> {
  const { task } = request;
  const copy = gradingCopyOf(request.runDir);
  try {
    await removeCopy(copy);
    const { leftOut, ownLinks } = await copyPlain(request.runDir, copy, request.copyLimits === undefined ? {} : { limits: request.copyLimits });
    const change = leftOut === undefined ? await readChange(request, copy) : { changeNotKept: leftOut };
    // Only now, since the change says what the session wrote.
    for (const [at, said] of ownLinks) {
      await unlink(at);
      await symlink(said, at);
    }
    const links = keptLinks(request.runDir);
    const laidAnew = new Set<string>();

    const parts: NonNullable<CodeGrade["parts"]> = [];
    for (const part of gradedParts(task)) {
      const directory = join(copy, request.placeOf(part.repo));
      for (const path of part.hiddenTests) await clearWay(copy, join(request.placeOf(part.repo), path));
      await mkdir(directory, { recursive: true });
      await writeHiddenTests(request.repositoryFor(part.repo), part.shippedCommit, directory, part.hiddenTests);
      for (const at of await layLinks(copy, links)) laidAnew.add(at);
      if (interruption.requested) throw new InterruptedError();
      const view: GraderView = request.isOpen === true ? { isOpen: true } : { writable: copy, readable: request.dependencies ?? [] };
      const result = await runGraderCommand(part.command, directory, task.grader.timeoutMinutes * 60 * 1000, view, join(request.runDir, AGENT_PID_FILE));
      if (interruption.requested) throw new InterruptedError();
      parts.push({ repo: part.repo, pass: result.exitCode === 0, ...result, hiddenTests: part.hiddenTests });
    }
    if (laidAnew.size > 0) {
      const told = `The run had changed what the task put in place, which was laid anew for the grading: ${[...laidAnew].join(", ")}.`;
      for (const part of parts) part.notes = [...(part.notes ?? []), told];
    }
    const { repo: _repo, ...told } = parts.find((part) => !part.pass) ?? parts[0];
    return { grade: { kind: "code", ...told, sandbox: request.isOpen === true ? "open" : "sandboxed", ...(parts.length === 1 ? {} : { parts }) }, ...change };
  } finally {
    await removeCopy(copy);
    // Taken away while empty: another round may be grading beside this one.
    for (const folder of [dirname(copy), dirname(dirname(copy))]) await rmdir(folder).catch(() => undefined);
  }
}
