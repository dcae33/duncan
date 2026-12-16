import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { readCommand, type CommandReading, type ProgramRun } from "./command.js";
import type { Check } from "./record.js";
import { runTextCheck } from "./text-checks.js";

/**
 * The checks a rule can name, over what an agent is about to do. Each answers that the act is clear,
 * that it breaks the rule and on what, or that it could not judge. A check compares the rule's plain
 * values with the act; nothing in a rule is ever run or compiled.
 */

export type CheckAnswer =
  | { answer: "clear" }
  /** `named` is what it broke on without the rest of the step's words, for what is kept after the step. */
  | { answer: "breaks"; on: string; named?: string }
  | { answer: "cannot-judge"; why: string };

/** What an agent is about to do, as a hook is given it. */
export type Act =
  | { kind: "command"; command: string; cwd: string }
  | { kind: "write"; tool: string; path: string; cwd: string; content?: string; oldText?: string; newText?: string }
  | { kind: "agent"; prompt: string; model?: string; agentType?: string };

export interface CheckContext {
  rootDir: string;
  home?: string;
  /** What a file held before the act; read from the disk when not given, which a past step cannot be judged by. */
  textBefore?: (path: string) => string;
}

const CLEAR: CheckAnswer = { answer: "clear" };

/** Whether a value matches a pattern in which a star stands for anything, a slash included. */
export function matchesStar(pattern: string, value: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) return pattern === value;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!value.startsWith(first) || !value.endsWith(last) || value.length < first.length + last.length) return false;
  let position = first.length;
  const end = value.length - last.length;
  for (const middle of parts.slice(1, -1)) {
    const found = value.indexOf(middle, position);
    if (found === -1 || found + middle.length > end) return false;
    position = found + middle.length;
  }
  return true;
}

/** The subcommand of a run: git's own reading, else its first word that is no option. */
export function subcommandOf(run: ProgramRun): string | null {
  if (run.git !== undefined) return run.git.subcommand;
  return run.arguments.find((argument) => !argument.startsWith("-")) ?? null;
}

/** The words after the subcommand, the part a rule's options and arguments are about. */
function wordsAfterSubcommand(run: ProgramRun, hasSubcommands: boolean): string[] {
  if (run.git !== undefined) return run.git.arguments;
  if (!hasSubcommands) return run.arguments;
  const index = run.arguments.findIndex((argument) => !argument.startsWith("-"));
  return index === -1 ? [] : run.arguments.slice(index + 1);
}

/** Whether an option is among the words: an exact or starred match, a long option with its value, or a letter in a bundle of short ones. */
export function hasOption(words: string[], pattern: string): boolean {
  const end = words.indexOf("--");
  const options = (end === -1 ? words : words.slice(0, end)).filter((word) => word.startsWith("-") && word !== "-");
  return options.some((word) => {
    if (matchesStar(pattern, word)) return true;
    if (word.startsWith("--") && word.includes("=") && matchesStar(pattern, word.slice(0, word.indexOf("=")))) return true;
    return /^-[A-Za-z]$/.test(pattern) && /^-[A-Za-z]{2,}$/.test(word) && word.includes(pattern[1]);
  });
}

function nonOptions(words: string[]): string[] {
  const end = words.indexOf("--");
  return [...(end === -1 ? words : words.slice(0, end)).filter((word) => !word.startsWith("-")), ...(end === -1 ? [] : words.slice(end + 1))];
}

function shown(run: ProgramRun): string {
  return [run.path, ...run.arguments].join(" ");
}

type CommandValues = Extract<Check, { kind: "command" }>;

/** The runs of a reading that a command check is about: its program, and its subcommand when it names some. */
export function runsOf(reading: CommandReading, program: string, subcommands?: string[]): ProgramRun[] {
  return reading.runs.filter((run) => {
    if (!matchesStar(program, run.program)) return false;
    if (subcommands === undefined || subcommands.length === 0) return true;
    const subcommand = subcommandOf(run);
    return subcommand !== null && subcommands.some((pattern) => matchesStar(pattern, subcommand));
  });
}

function checkCommand(check: CommandValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir());
  const hasSubcommands = check.subcommands !== undefined && check.subcommands.length > 0;
  const forbidsWords = (check.options?.length ?? 0) > 0 || (check.arguments?.length ?? 0) > 0;
  for (const run of runsOf(reading, check.program, check.subcommands)) {
    const words = wordsAfterSubcommand(run, hasSubcommands);
    const command = hasSubcommands ? `${run.program} ${subcommandOf(run)}` : run.program;
    const option = check.options?.find((pattern) => hasOption(words, pattern));
    if (option !== undefined) return { answer: "breaks", on: `${shown(run)} (the option ${option})`, named: `${command} with the option ${option}` };
    const argument = check.arguments?.find((pattern) => nonOptions(words).some((word) => matchesStar(pattern, word)));
    if (argument !== undefined) return { answer: "breaks", on: `${shown(run)} (the argument ${argument})`, named: `${command} with the argument ${argument}` };
    const missing = check.required?.find((pattern) => !hasOption(words, pattern));
    if (missing !== undefined) return { answer: "breaks", on: `${shown(run)} (without the option ${missing})`, named: `${command} without the option ${missing}` };
    if (!forbidsWords && (check.required?.length ?? 0) === 0) return { answer: "breaks", on: shown(run), named: command };
  }
  if (reading.unreadable.length > 0) return { answer: "cannot-judge", why: `part of the line could not be read: ${reading.unreadable.map((part) => `${part.text} (${part.reason})`).join("; ")}` };
  return CLEAR;
}

/** Programs that only read the files they are given, so naming a protected path is no write. */
const READING_PROGRAMS = new Set(["cd", "pushd", "cat", "less", "more", "head", "tail", "grep", "egrep", "fgrep", "rg", "ag", "ls", "wc", "diff", "cmp", "stat", "file", "du", "md5sum", "sha1sum", "sha256sum", "realpath", "readlink", "basename", "dirname", "test", "[", "echo", "printf", "bat", "tree", "jq", "yq", "column", "nl", "od", "xxd", "hexdump", "strings"]);
const READING_GIT = new Set(["log", "show", "diff", "status", "blame", "grep", "ls-files", "cat-file", "rev-parse", "describe", "shortlog", "whatchanged"]);
/** Steps of git that record or send files and leave each as it is on disk. */
const LEAVING_GIT = new Set(["add", "commit", "push", "fetch", "tag", "branch"]);
const WRITING_REDIRECTIONS = new Set([">", ">>", ">|", "<>", "&>", "&>>"]);

export function onlyReads(run: ProgramRun): boolean {
  if (run.program === "git") return READING_GIT.has(run.git?.subcommand ?? "") || LEAVING_GIT.has(run.git?.subcommand ?? "");
  if (run.program === "sed") return !run.arguments.some((argument) => /^-[A-Za-z]*i/.test(argument) || argument.startsWith("--in-place"));
  if (run.program === "sort") return !run.arguments.some((argument) => argument === "-o" || argument.startsWith("--output"));
  if (run.program === "find") return !run.arguments.some((argument) => ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fls"].includes(argument));
  return READING_PROGRAMS.has(run.program);
}

export interface ProtectedPaths {
  /** Each protected pattern as an absolute pattern. */
  patterns: string[];
}

export function protectedPaths(paths: string[], context: CheckContext): ProtectedPaths {
  const home = context.home ?? homedir();
  return {
    patterns: paths.map((path) => {
      if (path === "~" || path.startsWith("~/")) return join(home, path.slice(1));
      return isAbsolute(path) ? path : join(context.rootDir, path);
    }),
  };
}

/**
 * Whether a path is protected, or is the folder that holds protected files. With `ancestors`, a folder
 * above them counts too, for a program that removes or moves what it is given whole.
 */
export function isProtected(path: string, guarded: ProtectedPaths, ancestors = false): boolean {
  const normal = normalize(path).replace(/\/+$/, "") || "/";
  return guarded.patterns.some((pattern) => {
    if (matchesStar(pattern, normal) || matchesStar(pattern, `${normal}/`)) return true;
    return ancestors && couldMatchBelow(pattern, normal === "/" ? "/" : `${normal}/`);
  });
}

/** Whether some value that starts with the prefix matches the pattern. */
function couldMatchBelow(pattern: string, prefix: string): boolean {
  const closure = (positions: Set<number>): Set<number> => {
    for (const position of positions) if (pattern[position] === "*") positions.add(position + 1);
    return positions;
  };
  let positions = closure(new Set([0]));
  for (const character of prefix) {
    const next = new Set<number>();
    for (const position of positions) {
      if (pattern[position] === "*") next.add(position);
      else if (pattern[position] === character) next.add(position + 1);
    }
    positions = closure(next);
    if (positions.size === 0) return false;
  }
  return true;
}

/** Programs that remove or move a folder with all it holds. */
const WHOLE_FOLDER_PROGRAMS = new Set(["rm", "rmdir", "mv", "rsync", "find", "shred", "trash", "trash-put"]);

const PATH_DELIMITERS = /[\s'"`;|&<>(){}[\],=:]+/;

/** The words of an argument that could be paths, each as the path it names from the folder. */
export function namedPaths(argument: string, folder: string | undefined, home: string): string[] {
  return argument
    .split(PATH_DELIMITERS)
    .filter((token) => token !== "" && !token.startsWith("-") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(token))
    .flatMap((token) => {
      if (token === "~" || token.startsWith("~/")) return [join(home, token.slice(1))];
      if (isAbsolute(token)) return [token];
      return folder === undefined ? [] : [resolve(folder, token)];
    });
}

function namesProtected(text: string, folder: string | undefined, home: string, guarded: ProtectedPaths, ancestors = false): string | undefined {
  return namedPaths(text, folder, home).find((path) => isProtected(path, guarded, ancestors));
}

type PathValues = Extract<Check, { kind: "path" }>;

function checkPath(check: PathValues, act: Act, context: CheckContext): CheckAnswer {
  const guarded = protectedPaths(check.paths, context);
  if (act.kind === "write") return checkWritePath(act, guarded);
  if (act.kind !== "command") return CLEAR;
  return checkCommandPaths(readCommand(act.command, act.cwd, context.home ?? homedir()), act.cwd, guarded, context.home ?? homedir());
}

export function checkWritePath(act: Extract<Act, { kind: "write" }>, guarded: ProtectedPaths): CheckAnswer {
  const path = resolve(act.cwd, act.path);
  return isProtected(path, guarded) ? { answer: "breaks", on: `${act.tool} ${path}` } : CLEAR;
}

/** Whether a read line writes a protected path; `skip` leaves out the runs a guard answers for itself. */
export function checkCommandPaths(reading: CommandReading, cwd: string, guarded: ProtectedPaths, home: string, skip: (run: ProgramRun) => boolean = () => false): CheckAnswer {
  for (const redirection of reading.redirections) {
    if (!WRITING_REDIRECTIONS.has(redirection.operator)) continue;
    if (redirection.path !== undefined && isProtected(redirection.path, guarded)) return { answer: "breaks", on: `${redirection.operator} ${redirection.target}`, named: redirection.path };
  }
  for (const part of reading.unreadable) {
    const named = namesProtected(part.text, cwd, home, guarded);
    if (named !== undefined) return { answer: "breaks", on: `${part.text} (could not be read, and names ${named})`, named };
  }
  let unknownFolder: ProgramRun | undefined;
  for (const run of reading.runs) {
    if (onlyReads(run) || skip(run)) continue;
    const folder = run.git?.folder ?? run.folder;
    for (const argument of run.arguments) {
      const named = namesProtected(argument, folder, home, guarded, WHOLE_FOLDER_PROGRAMS.has(run.program));
      if (named !== undefined) return { answer: "breaks", on: `${shown(run)} (names ${named})`, named };
    }
    if (folder === undefined && run.arguments.some((argument) => !argument.startsWith("-") && !isAbsolute(argument))) unknownFolder = run;
  }
  if (unknownFolder !== undefined) return { answer: "cannot-judge", why: `the folder ${shown(unknownFolder)} runs in is only known when the line runs` };
  if (reading.redirections.some((redirection) => WRITING_REDIRECTIONS.has(redirection.operator) && redirection.path === undefined)) return { answer: "cannot-judge", why: "a redirection's target is only known when the line runs" };
  return CLEAR;
}

/** Whether a file matching a path pattern exists, a star standing for anything within one folder's name. */
export function recordExists(pattern: string, rootDir: string): boolean {
  const absolute = isAbsolute(pattern) ? pattern : join(rootDir, pattern);
  const parts = absolute.split("/").filter((part) => part !== "");
  const walk = (folder: string, index: number): boolean => {
    if (index === parts.length) return true;
    const part = parts[index];
    if (!part.includes("*")) return walkInto(folder, part, index);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
      throw error;
    }
    return names.some((name) => matchesStar(part, name) && walk(join(folder, name), index + 1));
  };
  const walkInto = (folder: string, name: string, index: number): boolean => {
    const next = join(folder, name);
    if (index === parts.length - 1) {
      try {
        return readdirSync(folder).includes(name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
        throw error;
      }
    }
    return walk(next, index + 1);
  };
  return walk("/", 0);
}

type StepValues = Extract<Check, { kind: "step-before" }>;

function checkStepBefore(check: StepValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir());
  const runs = runsOf(reading, check.program, check.subcommand === undefined ? undefined : [check.subcommand]);
  if (runs.length === 0) {
    return reading.unreadable.length > 0 ? { answer: "cannot-judge", why: "part of the line could not be read" } : CLEAR;
  }
  try {
    return recordExists(check.needs, context.rootDir) ? CLEAR : { answer: "breaks", on: `${shown(runs[0])} (no ${check.needs} yet)` };
  } catch (error) {
    return { answer: "cannot-judge", why: `${check.needs} could not be looked for (${(error as NodeJS.ErrnoException).code ?? "unknown error"})` };
  }
}

/** Run one check on one act. */
export function runCheck(check: Check, act: Act, context: CheckContext): CheckAnswer {
  switch (check.kind) {
    case "command":
      return checkCommand(check, act, context);
    case "path":
      return checkPath(check, act, context);
    case "step-before":
      return checkStepBefore(check, act, context);
    case "message":
    case "text":
    case "agent-order":
      return runTextCheck(check, act, context);
  }
}
