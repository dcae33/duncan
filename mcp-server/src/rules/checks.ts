import { readdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, parse } from "node:path";
import { programName, systemPaths, type SystemPaths } from "../utils/windows.js";
import { NAMING_PROGRAMS, readCommand, SUBSTITUTED, type CommandReading, type ProgramRun } from "./command.js";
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
  /** With lookedAtAfter, the look after the step judges the files the line names. */
  | { answer: "cannot-judge"; why: string; lookedAtAfter?: true };

/** What an agent is about to do, as a hook is given it. */
export type Act =
  /** The line in the form the readers know, and as it was typed when that is another shell's; `unread` says why such a line could not be read. */
  | { kind: "command"; command: string; cwd: string; typed?: string; unread?: string }
  | { kind: "write"; tool: string; path: string; cwd: string; content?: string; oldText?: string; newText?: string }
  | { kind: "agent"; prompt: string; model?: string; agentType?: string };

export interface CheckContext {
  rootDir: string;
  home?: string;
  /** What a file held before the act; read from the disk when not given, which a past step cannot be judged by. */
  textBefore?: (path: string) => string;
  /** The system the step is taken on; this one when not given. */
  platform?: NodeJS.Platform;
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
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir(), context.platform);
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
const READING_PROGRAMS = new Set(["cd", "pushd", "cat", "less", "more", "head", "tail", "grep", "egrep", "fgrep", "rg", "ag", "ls", "wc", "diff", "cmp", "stat", "file", "du", "md5sum", "sha1sum", "sha256sum", "realpath", "readlink", "basename", "dirname", "test", "[", "[[", "echo", "printf", "bat", "tree", "jq", "column", "nl", "od", "xxd", "hexdump", "strings", "cut", "tac", "rev", "tr", "comm", "paste", "fold", "fmt", "cksum", "shasum", "sha512sum", "md5", "true", "false", ...NAMING_PROGRAMS]);
const READING_GIT = new Set(["log", "show", "diff", "status", "blame", "grep", "ls-files", "cat-file", "rev-parse", "describe", "shortlog", "whatchanged"]);
/** Steps of git that record or send files and leave each as it is on disk. */
const LEAVING_GIT = new Set(["add", "commit", "push", "fetch", "tag", "branch"]);
export const WRITING_REDIRECTIONS = new Set([">", ">>", ">|", "<>", "&>", "&>>"]);

const AWKS = new Set(["awk", "gawk", "mawk", "nawk"]);

/** The programs find runs for what it finds. */
function programsOfFind(run: ProgramRun): ProgramRun[] {
  return run.arguments.flatMap((argument, index) => {
    const path = run.arguments[index + 1];
    if (!["-exec", "-execdir", "-ok", "-okdir"].includes(argument) || path === undefined) return [];
    const end = run.arguments.findIndex((word, position) => position > index && (word === ";" || word === "+"));
    return [{ ...run, program: programName(path), path, arguments: run.arguments.slice(index + 2, end === -1 ? undefined : end) }];
  });
}

export function onlyReads(run: ProgramRun): boolean {
  if (run.program === "git") return READING_GIT.has(run.git?.subcommand ?? "") || LEAVING_GIT.has(run.git?.subcommand ?? "");
  if (run.program === "sed") return !run.arguments.some((argument) => /^-[A-Za-z]*i/.test(argument) || argument.startsWith("--in-place"));
  if (run.program === "sort") return !run.arguments.some((argument) => argument === "-o" || argument.startsWith("--output"));
  if (run.program === "find") return !run.arguments.some((argument) => ["-delete", "-fprint", "-fprintf", "-fls"].includes(argument)) && programsOfFind(run).every(onlyReads);
  if (run.program === "yq") return !run.arguments.some((argument) => argument === "-i" || argument === "--inplace");
  if (run.program === "uniq") return run.arguments.filter((argument) => !argument.startsWith("-")).length < 2;
  if (AWKS.has(run.program)) return !run.arguments.some((argument) => argument === "-i" || /[>|]|system\s*\(/.test(argument));
  if (run.program === "gh") return !run.arguments.some((argument) => ["download", "clone", "checkout"].includes(argument));
  return READING_PROGRAMS.has(run.program);
}

export interface ProtectedPaths {
  /** Each protected pattern as an absolute pattern. */
  patterns: string[];
  /** Set where a star stands for one folder's name, and as the last part for all below. */
  byFolder?: true;
  /** How the system the paths are of reads one; this one's when not given. */
  paths?: SystemPaths;
}

export function protectedPaths(paths: string[], context: CheckContext): ProtectedPaths {
  const home = context.home ?? homedir();
  const system = systemPaths(context.platform);
  return {
    patterns: paths.map((path) => {
      if (path === "~" || path.startsWith("~/")) return system.join(home, path.slice(1));
      return system.isAbsolute(path) ? path : system.join(context.rootDir, path);
    }),
    paths: system,
  };
}

/** The same patterns by the root's real place too, when it was opened through a link. */
export function throughLinks(rootDir: string, patterns: string[]): string[] {
  let real: string;
  try {
    real = realpathSync(rootDir);
  } catch {
    return patterns;
  }
  const { slashed } = systemPaths();
  return real === rootDir ? patterns : [...patterns, ...patterns.filter((pattern) => slashed(pattern).startsWith(`${slashed(rootDir)}/`)).map((pattern) => `${real}${pattern.slice(rootDir.length)}`)];
}

/**
 * Whether a path is protected, or is the folder that holds protected files. With `ancestors`, a folder
 * above them counts too, for a program that removes or moves what it is given whole.
 */
export function isProtected(path: string, guarded: ProtectedPaths, ancestors = false): boolean {
  const { comparable, isWindows } = guarded.paths ?? systemPaths();
  const normal = comparable(path).replace(/\/+$/, "") || "/";
  return guarded.patterns.some((written) => {
    const pattern = isWindows ? comparable(written) : written;
    if (guarded.byFolder !== true && (matchesStar(pattern, normal) || matchesStar(pattern, `${normal}/`))) return true;
    const reached = reachOf(pattern, normal);
    return reached === "inside" ? guarded.byFolder === true : reached === "above" && ancestors;
  });
}

const partsOf = (path: string): string[] => path.split("/").filter((part) => part !== "");

/** Whether one part of a path, which may hold stars of its own, can be the part of a pattern. */
const partFits = (pattern: string, part: string): boolean => matchesStar(pattern, part) || (/[*?]/.test(part) && (pattern.includes("*") || matchesStar(part.replace(/\?/g, "*"), pattern)));

/** Where a path lies to a pattern read folder by folder, the last star standing for all below: inside what it names, above it, or neither. */
function reachOf(pattern: string, path: string): "inside" | "above" | "neither" {
  const wanted = partsOf(pattern);
  const given = partsOf(path);
  const isWhole = wanted[wanted.length - 1] === "*";
  const named = isWhole ? wanted.slice(0, -1) : wanted;
  for (const [index, part] of given.entries()) {
    // Two stars reach what lies below, told only from close above it: the same two are a mark in many a text.
    if (part === "**") return index >= named.length - 2 ? "inside" : "neither";
    if (index >= named.length) return isWhole ? "inside" : "neither";
    if (!partFits(named[index], part)) return "neither";
  }
  return given.length === named.length ? "inside" : "above";
}

/** Programs that remove or move a folder with all it holds. */
const WHOLE_FOLDER_PROGRAMS = new Set(["rm", "rmdir", "mv", "rsync", "find", "shred", "trash", "trash-put"]);

const PATH_DELIMITERS = /[\s'"`;|&<>(){}[\],=:]+/;
/** The same where a path may begin with a drive: the colon after a single letter and before a slash parts nothing. */
const WINDOWS_PATH_DELIMITERS = /(?:[\s'"`;|&<>(){}[\],=]|(?<!(?<![A-Za-z0-9])[A-Za-z]):|:(?![\\/]))+/;

/** The words of an argument that could be paths, each as the path it names from the folder. */
export function namedPaths(argument: string, folder: string | undefined, home: string, paths: SystemPaths = systemPaths()): string[] {
  // Folders of Windows hold spaces more often than not, so an argument with one is taken whole too.
  const whole = paths.isWindows && /^[^\s"'][^\n"']* [^\n"']*$/.test(argument) ? [argument] : [];
  return [...argument.split(paths.isWindows ? WINDOWS_PATH_DELIMITERS : PATH_DELIMITERS), ...whole]
    .filter((token) => token !== "" && !token.startsWith("-") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(token))
    .flatMap((token) => {
      if (token === "~" || token.startsWith("~/")) return [paths.join(home, token.slice(1))];
      if (paths.isAbsolute(token)) return [paths.isWindows ? paths.resolve(folder ?? "/", token) : token];
      return folder === undefined ? [] : [paths.resolve(folder, token)];
    });
}

function namesProtected(text: string, folder: string | undefined, home: string, guarded: ProtectedPaths, ancestors = false): string | undefined {
  return namedPaths(text, folder, home, guarded.paths).find((path) => isProtected(path, guarded, ancestors));
}

/** Programs given a source and a place: only the place is written. */
const COPYING_PROGRAMS = new Set(["cp", "scp", "rsync"]);
/** Programs that run a text they are given on the line or on standard input. */
const INTERPRETERS = /^(python|node|ruby|perl|php|deno|bun)[0-9.]*$/;
const CODE_OPTIONS = new Set(["-c", "-e", "-p", "-pe", "--eval", "--print"]);
/** What a text in a language says when it changes a file: the name of such an act, or the letter that opens a file for writing. */
const CHANGES_FILES = /write|append|unlink|rename|remove|rmtree|rmSync|rmdir|copy|move|truncate|touch|mkdir|symlink|chmod|dump|delete|["'](?:[wax]b?\+?|r\+)["']/i;

/** The paths a text in a language could change: each word it holds in quotes by itself, when it changes files at all. */
function pathsInCode(code: string): string[] {
  return CHANGES_FILES.test(code) ? [...code.matchAll(/(["'])([^"'\s]+)\1/g)].map((match) => match[2]).filter((word) => /[./]/.test(word) && !word.includes("*")) : [];
}

/** The words of a run that it could write to. */
export function writtenWords(run: ProgramRun): string[] {
  if (COPYING_PROGRAMS.has(run.program) && !run.arguments.includes("--remove-source-files")) {
    const target = run.arguments.find((argument, index) => ["-t", "--target-directory"].includes(run.arguments[index - 1]) || argument.startsWith("--target-directory="));
    const places = run.arguments.filter((argument) => !argument.startsWith("-"));
    return target !== undefined ? [target] : places.slice(-1);
  }
  if (run.program === "tar" && /^-{0,2}[A-Za-z]*c/.test(run.arguments[0] ?? "") && !/^--?(extract|get)/.test(run.arguments[0] ?? "")) return run.arguments.slice(1, 2);
  if (!INTERPRETERS.test(run.program)) return run.arguments;
  const isCode = (index: number): boolean => CODE_OPTIONS.has(run.arguments[index - 1]);
  return [...run.arguments.filter((_argument, index) => !isCode(index)), ...[...run.arguments.filter((_argument, index) => isCode(index)), ...(run.inputs ?? [])].flatMap(pathsInCode)];
}

/** A word with each name the line gives a value put in place, once for each value. */
export function withValues(word: string, values: Record<string, string[]>): string[] {
  const name = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/.exec(word);
  const known = name === null ? undefined : values[name[1]];
  if (name === null || known === undefined) return [word];
  return [word, ...known.map((value) => word.replace(name[0], () => value))];
}

/** What xargs hands to a run, as the rest of the line names it. */
const handedOn = (run: ProgramRun, reading: CommandReading): string[] => (run.through.includes("xargs") ? reading.runs.filter((other) => other !== run).flatMap((other) => other.arguments) : []);

type PathValues = Extract<Check, { kind: "path" }>;

function checkPath(check: PathValues, act: Act, context: CheckContext): CheckAnswer {
  const guarded = protectedPaths(check.paths, context);
  if (act.kind === "write") return checkWritePath(act, guarded);
  if (act.kind !== "command") return CLEAR;
  return checkCommandPaths(readCommand(act.command, act.cwd, context.home ?? homedir(), context.platform), act.cwd, guarded, context.home ?? homedir());
}

export function checkWritePath(act: Extract<Act, { kind: "write" }>, guarded: ProtectedPaths): CheckAnswer {
  const path = (guarded.paths ?? systemPaths()).resolve(act.cwd, act.path);
  return isProtected(path, guarded) ? { answer: "breaks", on: `${act.tool} ${path}` } : CLEAR;
}

/** Whether a read line writes a protected path; `skip` leaves out the runs a guard answers for itself. */
export function checkCommandPaths(reading: CommandReading, cwd: string, guarded: ProtectedPaths, home: string, skip: (run: ProgramRun) => boolean = () => false): CheckAnswer {
  for (const redirection of reading.redirections) {
    if (!WRITING_REDIRECTIONS.has(redirection.operator)) continue;
    const path = redirection.path ?? withValues(redirection.target, reading.values).flatMap((target) => namedPaths(target, redirection.run?.folder, home, reading.paths)).find((named) => isProtected(named, guarded));
    if (path !== undefined && isProtected(path, guarded)) return { answer: "breaks", on: `${redirection.operator} ${redirection.target}`, named: path };
  }
  for (const part of reading.unreadable) {
    const named = namesProtected(part.text, cwd, home, guarded);
    if (named !== undefined) return { answer: "breaks", on: `${part.text} (could not be read, and names ${named})`, named };
  }
  let unknownFolder: ProgramRun | undefined;
  for (const run of reading.runs) {
    if (onlyReads(run) || skip(run)) continue;
    const folder = run.git?.folder ?? run.folder;
    for (const argument of [...writtenWords(run).flatMap((word) => withValues(word, reading.values)), ...handedOn(run, reading)]) {
      const named = namesProtected(argument, folder, home, guarded, WHOLE_FOLDER_PROGRAMS.has(run.program));
      if (named !== undefined) return { answer: "breaks", on: `${shown(run)} (names ${named})`, named };
    }
    if (folder === undefined && run.arguments.some((argument) => !argument.startsWith("-") && !reading.paths.isAbsolute(argument))) unknownFolder = run;
  }
  if (unknownFolder !== undefined) return { answer: "cannot-judge", why: `the folder ${shown(unknownFolder)} runs in is only known when the line runs` };
  if (reading.redirections.some((redirection) => WRITING_REDIRECTIONS.has(redirection.operator) && redirection.path === undefined)) return { answer: "cannot-judge", why: "a redirection's target is only known when the line runs" };
  return CLEAR;
}

type DeleteValues = Extract<Check, { kind: "delete" }>;

const DELETING_PROGRAMS = new Set(["rm", "rmdir", "unlink", "shred", "trash", "trash-put"]);
/** The system's folders for what may go at any time. */
const TEMPORARY_FOLDERS = [...new Set([tmpdir(), "/tmp", "/var/tmp"])];

/** The words of a run that name what it deletes: all of a deleting program's, and the folders find starts from when it deletes. */
function deletedWords(run: ProgramRun): string[] {
  if (DELETING_PROGRAMS.has(run.program)) return nonOptions(run.arguments);
  const deletes = run.program === "find" && (run.arguments.includes("-delete") || programsOfFind(run).some(({ program }) => DELETING_PROGRAMS.has(program)));
  if (!deletes) return [];
  const end = run.arguments.findIndex((argument) => /^[-(!]/.test(argument));
  const folders = run.arguments.slice(0, end === -1 ? undefined : end);
  return folders.length === 0 ? ["."] : folders;
}

/** A word as the values the line gives its name make it, or as it is written. */
function namedBy(word: string, values: Record<string, string[]>): string[] {
  const [written, ...made] = withValues(word, values);
  return made.length === 0 ? [written] : made;
}

/** A word with each list in braces written out, as the shell reads it. */
function withoutBraces(word: string): string[] {
  const found = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/.exec(word);
  return found === null ? [word] : found[2].split(",").flatMap((each) => withoutBraces(`${found[1]}${each}${found[3]}`));
}

function isWithin(path: string, folder: string, { comparable }: SystemPaths): boolean {
  const [inner, outer] = [comparable(path), comparable(folder).replace(/\/+$/, "")];
  return inner === outer || inner.startsWith(`${outer}/`);
}

/** Whether a step deletes something in one of the places, where each path leads, and not how it is written. */
function checkDelete(check: DeleteValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const home = context.home ?? homedir();
  const reading = readCommand(act.command, act.cwd, home, context.platform);
  const { paths } = reading;
  const guarded: ProtectedPaths = { patterns: throughLinks(context.rootDir, protectedPaths(check.paths ?? [], context).patterns), byFolder: true, paths };
  const free = [...throughLinks(context.rootDir, [context.rootDir]), ...TEMPORARY_FOLDERS];
  let unknown: string | undefined;
  for (const run of reading.runs) {
    if (DELETING_PROGRAMS.has(run.program) && run.through.includes("xargs")) {
      const named = handedOn(run, reading).map((word) => namesProtected(word, run.folder, home, guarded)).find((path) => path !== undefined);
      if (named !== undefined) return { answer: "breaks", on: `${shown(run)} (deletes ${named}, handed on by xargs)`, named };
      unknown ??= `what xargs hands to ${shown(run)} is only known when the line runs`;
    }
    for (const word of deletedWords(run).flatMap(withoutBraces).flatMap((each) => namedBy(each, reading.values))) {
      const written = word === "~" || word.startsWith("~/") ? paths.join(home, word.slice(1)) : word;
      // What find hands to the program it runs is named by its own folders.
      if (written === "{}") continue;
      if (written.includes("$") || written.includes(SUBSTITUTED) || (run.folder === undefined && !paths.isAbsolute(written))) {
        unknown ??= `what ${shown(run)} deletes is only known when the line runs`;
        continue;
      }
      const path = paths.resolve(run.folder ?? "/", written);
      if (isProtected(path, guarded, true)) return { answer: "breaks", on: `${shown(run)} (deletes ${path})`, named: path };
      if (check.outside === true && !free.some((folder) => isWithin(path, folder, paths))) return { answer: "breaks", on: `${shown(run)} (deletes ${path}, outside ${context.rootDir})`, named: path };
    }
  }
  if (unknown === undefined && reading.unreadable.some(({ text }) => /\b(rm|rmdir|unlink|shred|trash)\b/.test(text))) unknown = "part of the line could not be read";
  return unknown === undefined ? CLEAR : { answer: "cannot-judge", why: unknown };
}

/** Whether a file matching a path pattern exists, a star standing for anything within one folder's name. */
export function recordExists(pattern: string, rootDir: string): boolean {
  const absolute = isAbsolute(pattern) ? pattern : join(rootDir, pattern);
  const top = parse(absolute).root;
  const parts = systemPaths().slashed(absolute.slice(top.length)).split("/").filter((part) => part !== "");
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
  return walk(top, 0);
}

type StepValues = Extract<Check, { kind: "step-before" }>;

function checkStepBefore(check: StepValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir(), context.platform);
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
    case "delete":
      return checkDelete(check, act, context);
    case "step-before":
      return checkStepBefore(check, act, context);
    case "message":
    case "text":
    case "agent-order":
      return runTextCheck(check, act, context);
  }
}
