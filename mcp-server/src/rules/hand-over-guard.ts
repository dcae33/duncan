import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { realOf, SECRET_INSTALL_FOLDERS } from "../secrets/install-folders.js";
import type { Act } from "./checks.js";
import { onlyReads, withValues, WRITING_REDIRECTIONS, writtenWords } from "./checks.js";
import { readCommand, type CommandReading, type ProgramRun } from "./command.js";
import { workspaceFolders } from "../workspaces/folders.js";

/**
 * What a shell line or a write reaches of the two things a hand-over rests on: the tables, which turn
 * stand-ins back into names, and the files that say how far a workspace's data may travel.
 */

const isDirectory = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

function braced(word: string, depth = 0): string[] {
  const found = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (found === null || depth > 3) return [word];
  return found[1].split(",").flatMap((part) => braced(word.replace(found[0], () => part), depth + 1));
}

/** More words than this a line's patterns are not opened into: opening them all takes longer than the host waits for the hook. */
const OPENED_AT_MOST = 300;

function opensTooWide(line: string): boolean {
  let total = 0;
  for (const word of line.split(/[\s;|&<>()]+/)) {
    const groups = [...word.matchAll(/\{([^{}]*,[^{}]*)\}/g)];
    if (groups.length > 0) total += groups.reduce((count, [, parts]) => count * parts.split(",").length, 1);
    if (total > OPENED_AT_MOST) return true;
  }
  return false;
}

/** What such a line is refused by, where it names what the guard is for. */
const tooWide = (line: string): string | undefined => (/assistant|hand-over|workspace\.yaml/.test(line) ? "a pattern that opens into too many words to read" : undefined);

/** The paths a pattern of the shell stands for on this disk; itself where it matches nothing. */
function globbed(path: string): string[] {
  if (!/[*?[]/.test(path)) return [path];
  let found: string[] = [sep];
  for (const part of path.split(sep).filter((each) => each !== "")) {
    if (!/[*?[]/.test(part)) {
      found = found.map((folder) => join(folder, part));
      continue;
    }
    const escaped = part.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    let pattern: RegExp;
    try {
      pattern = new RegExp(`^${part.startsWith(".") ? "" : "(?!\\.)"}${escaped}$`);
    } catch {
      return [path];
    }
    found = found
      .flatMap((folder) => {
        try {
          return readdirSync(folder)
            .filter((name) => pattern.test(name))
            .map((name) => join(folder, name));
        } catch {
          return [];
        }
      })
      .slice(0, 500);
  }
  return found.length === 0 ? [path] : found;
}

interface Place {
  reading: CommandReading;
  cwd: string;
  home: string;
}

/** The real paths a word of a line names, read from the folder the line has gone to. */
function pathsOf(word: string, folder: string | undefined, { reading, cwd, home }: Place): string[] {
  const from = folder ?? cwd;
  const written = word.replace(/^(?:--?[\w-]+|if|of)=/, "").replace(/^\$\{?PWD\}?/, () => from).replace(/^(?:~|\$\{?HOME\}?)(?=\/|$)/, () => home);
  return withValues(written, reading.values)
    .flatMap((value) => braced(value))
    .flatMap((value) => globbed(resolve(from, value)))
    .map(realOf);
}

/** Programs that copy, pack, move or link what they are given, a folder with all in it. */
const CARRYING = new Set(["cp", "mv", "rsync", "scp", "ln", "tar", "zip", "7z", "7za", "cpio", "dd"]);
/** Those among them whose last word is the place written to. */
const INTO_A_PLACE = new Set(["cp", "mv", "rsync", "scp", "ln"]);

/** Whether a run unpacks what it finds in a folder it is given: the tables are packed, and these open them on the way. */
const unpacksFolders = (run: ProgramRun): boolean =>
  (["zcat", "gzip", "gunzip", "zgrep"].includes(run.program) && run.arguments.some((argument) => /^-[A-Za-z]*r|^--recursive$/.test(argument))) ||
  (run.program === "rg" && run.arguments.some((argument) => /^-[A-Za-z]*z|^--search-zip$/.test(argument)));

const operands = (run: ProgramRun): string[] => run.arguments.filter((argument) => !argument.startsWith("-") || argument.includes("="));

/** The words of a run that name what is taken from where it lies. */
function sourcesOf(run: ProgramRun): string[] {
  const words = operands(run);
  const hasTarget = run.arguments.some((argument) => argument === "-t" || argument.startsWith("--target-directory"));
  return INTO_A_PLACE.has(run.program) && !hasTarget && words.length > 1 ? words.slice(0, -1) : words;
}

/** Whether a table lies in the folder; one that cannot be looked into counts as holding one. */
function holdsTable(folder: string): boolean {
  try {
    return readdirSync(join(folder, "tables")).length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** The folder of the tables as an option that leaves it out may name it. */
const THE_FOLDER = /^(?:\.\/|\*\*?\/)?(?:assistant\/)?\*?hand-over\*?(?:\/(?:\*\*?)?)?$/;

/** The arguments of a run that leave something out by the program's own option, each with the pattern it names. */
function exclusionsOf({ program, arguments: given }: ProgramRun): { words: string[]; pattern: string }[] {
  return given.flatMap((argument, at) => {
    const next = given[at + 1] ?? "";
    const one = (pattern: string, ...words: string[]) => [{ words: [argument, ...words], pattern }];
    if (program === "tar" || program === "rsync") {
      if (argument === "--exclude") return one(next, next);
      return argument.startsWith("--exclude=") ? one(argument.slice("--exclude=".length)) : [];
    }
    if (program === "zip" && argument.startsWith("-x")) {
      if (argument !== "-x") return one(argument.slice(2));
      const end = given.findIndex((each, index) => index > at && each.startsWith("-"));
      return given.slice(at + 1, end === -1 ? undefined : end).map((pattern) => ({ words: [argument, pattern], pattern }));
    }
    if (program === "7z" || program === "7za") return /^-xr?!/.test(argument) ? one(argument.replace(/^-xr?!/, "")) : [];
    if (program === "find" && ["-path", "-wholename", "-name"].includes(argument)) {
      return given[at + 2] === "-prune" || ["!", "-not"].includes(given[at - 1] ?? "") ? one(next, next) : [];
    }
    return [];
  });
}

/** The run without what leaves the folder of the tables out, and whether anything did. */
function withoutExclusion(run: ProgramRun): { run: ProgramRun; isLeftOut: boolean } {
  const exclusions = exclusionsOf(run);
  const dropped = new Set(exclusions.flatMap(({ words }) => words));
  return { run: { ...run, arguments: run.arguments.filter((argument) => !dropped.has(argument)) }, isLeftOut: exclusions.some(({ pattern }) => THE_FOLDER.test(pattern)) };
}

const readingOf = (act: Extract<Act, { kind: "command" }>, home: string, platform?: NodeJS.Platform): Place => ({ reading: readCommand(act.command, act.cwd, home, platform), cwd: act.cwd, home });

/** The word by which a line reaches the tables: into their folder by any program, or a folder above it that is carried off whole. */
export function reachedTables(act: Act, rootDir: string, home: string = homedir(), platform?: NodeJS.Platform): string | undefined {
  if (act.kind !== "command") return undefined;
  if (opensTooWide(act.command)) return tooWide(act.command);
  const place = readingOf(act, home, platform);
  const root = realOf(rootDir);
  const tables = SECRET_INSTALL_FOLDERS.map((folder) => realOf(join(root, folder)));
  const handsOn = place.reading.runs.some((run) => run.through.includes("xargs"));
  const reaches = (path: string, carried: boolean): boolean =>
    tables.some((folder) => isWithin(path, folder) || (carried && path !== root && isWithin(path, root) && isWithin(folder, path) && holdsTable(folder)));
  for (const each of place.reading.runs) {
    const { run, isLeftOut } = withoutExclusion(each);
    const carries = !isLeftOut && (CARRYING.has(run.program) || unpacksFolders(run) || handsOn || (run.program === "find" && run.arguments.some((argument) => /^-(exec|ok)/.test(argument))));
    const sources = new Set(carries ? sourcesOf(run) : []);
    const word = operands(run).find((each) => pathsOf(each, run.folder, place).some((path) => reaches(path, sources.has(each))));
    if (word !== undefined) return word;
  }
  return place.reading.redirections.find((redirection) => pathsOf(redirection.target, redirection.run?.folder, place).some((path) => reaches(path, false)))?.target;
}

const MARK_FILE = "workspace.yaml";
/** The fields a workspace's file of Duncan has: a file of another tool that only has a line "boundary" is none. */
const MARK_FIELDS = ["name", "sphere", "boundary"].map((field) => new RegExp(`^\\s*["']?${field}["']?\\s*:`, "m"));

const hasMarkForm = (text: string): boolean => MARK_FIELDS.every((field) => field.test(text));

function holdsMark(path: string): boolean {
  try {
    return hasMarkForm(readFileSync(path, "utf-8"));
  } catch {
    return false;
  }
}

/** A mounted workspace's mark, one of Duncan's form wherever it lies, or the file that says which folders are workspaces. */
function isMark(path: string, rootDir: string): boolean {
  const root = realOf(rootDir);
  if (path === join(root, "instance.yaml")) return true;
  return basename(path) === MARK_FILE && (workspaceFolders(rootDir).some(({ dir }) => realOf(join(dir, MARK_FILE)) === path) || holdsMark(path));
}

/** Whether a run changes the files it is given where they are. */
const writesInPlace = (run: ProgramRun): boolean =>
  (["sed", "yq", "awk", "gawk"].includes(run.program) && !onlyReads(run)) ||
  (["perl", "ruby"].includes(run.program) && run.arguments.some((argument) => /^-[A-Za-z0-9]*i/.test(argument))) ||
  ["tee", "truncate", "sponge", "ed", "ex"].includes(run.program);

/** The files a copy or a move would write. */
function written(run: ProgramRun, place: Place): string[] {
  const words = operands(run);
  if (words.length < 2) return [];
  const sources = words.slice(0, -1);
  return pathsOf(words[words.length - 1], run.folder, place).flatMap((target) =>
    sources.flatMap((source) => {
      const asContents = /\/\.?$/.test(source);
      return pathsOf(source, run.folder, place).flatMap((from) => {
        const into = isDirectory(target) && !asContents ? join(target, basename(from)) : target;
        return asContents || isDirectory(from) ? [join(into, MARK_FILE)] : [isDirectory(target) ? join(target, basename(from)) : target];
      });
    }),
  );
}

const SUBSTITUTION = /__duncan_substitution_\d+__/;

/** Whether a run is handed what another command printed: by xargs, by a substitution, or as the word of a loop over one. */
function isFed(run: ProgramRun, reading: CommandReading): boolean {
  const read = new Set(reading.runs.filter((each) => ["read", "mapfile", "readarray"].includes(each.program)).flatMap((each) => each.arguments));
  const isPrinted = (name: string): boolean => read.has(name) || (reading.values[name] ?? []).some((value) => SUBSTITUTION.test(value));
  return run.through.includes("xargs") || run.arguments.some((argument) => SUBSTITUTION.test(argument) || [...argument.matchAll(/\$\{?([A-Za-z_]\w*)/g)].some(([, name]) => isPrinted(name)));
}

/** Whether a line speaks of a mark: by its file, by what the mark says, or by the folder of a mounted workspace. */
function speaksOfAMark(line: string, place: Place, rootDir: string): boolean {
  if (/workspace\.yaml|boundary|never-leaves|may-sync/.test(line)) return true;
  const folders = new Set(workspaceFolders(rootDir).map(({ dir }) => realOf(dir)));
  return place.reading.runs.some((run) => operands(run).some((word) => pathsOf(word, run.folder, place).some((path) => folders.has(path))));
}

/** What of an act would change a mark; a read of one changes nothing. */
export function changedMark(act: Act, input: Record<string, unknown>, rootDir: string, home: string = homedir(), platform?: NodeJS.Platform): string | undefined {
  if (act.kind === "write") {
    const path = realOf(resolve(act.cwd, act.path));
    const writesOne = basename(path) === MARK_FILE && hasMarkForm(Object.values(input).filter((value) => typeof value === "string").join("\n"));
    return isMark(path, rootDir) || writesOne ? `${act.tool} ${path}` : undefined;
  }
  if (act.kind !== "command") return undefined;
  if (opensTooWide(act.command)) return tooWide(act.command);
  const place = readingOf(act, home, platform);
  for (const redirection of place.reading.redirections) {
    if (!WRITING_REDIRECTIONS.has(redirection.operator)) continue;
    const writesOne = hasMarkForm(redirection.inputs.join("\n"));
    const path = pathsOf(redirection.target, redirection.run?.folder, place).find((each) => isMark(each, rootDir) || (writesOne && basename(each) === MARK_FILE));
    if (path !== undefined) return `${redirection.operator} ${redirection.target}`;
  }
  for (const run of place.reading.runs) {
    if (onlyReads(run) || run.program === "git") continue;
    // What is handed on is not on the line, so a line that speaks of a mark has it written.
    if (writesInPlace(run) && isFed(run, place.reading) && speaksOfAMark(act.command, place, rootDir)) return `${run.program} on what another command printed`;
    const paths = ["cp", "mv", "rsync", "ln", "install"].includes(run.program)
      ? [...written(run, place), ...(run.program === "mv" ? operands(run).slice(0, -1).flatMap((word) => pathsOf(word, run.folder, place)) : [])]
      : writtenWords(run).flatMap((word) => pathsOf(word, run.folder, place));
    if (paths.some((path) => isMark(path, rootDir))) return `${run.program} ${run.arguments.join(" ")}`.slice(0, 300);
  }
  return undefined;
}
