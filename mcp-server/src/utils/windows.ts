import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { shellQuote } from "../heavy/shell.js";

/**
 * What a command line of Windows says, for the readers that know a POSIX shell: the name of a program
 * without its Windows ending, a path in any form Windows takes, and the text a line hands to cmd,
 * PowerShell or wsl. Nothing here runs anything, and the system is an argument, so a test on one
 * system covers the other.
 */

const PROGRAM_ENDING = /^(.+)\.(?:exe|cmd|bat|com)$/i;

/** A program's name: the last part of its path by either slash, without a Windows ending and then in small letters; on Windows, where the case of a name counts for nothing, always in small letters. */
export function programName(path: string, platform: NodeJS.Platform = process.platform): string {
  const last = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const bare = PROGRAM_ENDING.exec(last)?.[1];
  if (bare !== undefined) return bare.toLowerCase();
  return platform === "win32" ? last.toLowerCase() : last;
}

/** How a system reads a path. */
export interface SystemPaths {
  isWindows: boolean;
  isAbsolute(path: string): boolean;
  /** A word as the path it names from a folder. */
  resolve(folder: string, word: string): string;
  join(...parts: string[]): string;
  /** A path with forward slashes, which on Windows part it as well as the others. */
  slashed(path: string): string;
  /** A path in the one form two spellings of it share. */
  comparable(path: string): string;
}

/** A drive as Git Bash writes it, or as WSL and Cygwin mount it. */
const DRIVE_FOLDER = /^(?:[\\/](?:mnt|cygdrive))?[\\/]([A-Za-z])(?=[\\/]|$)/;
const onDrive = (path: string): string => path.replace(DRIVE_FOLDER, (_found, drive: string) => `${drive.toUpperCase()}:/`).replace(/^([A-Z]:)\/[\\/]/, "$1/");

const WINDOWS_PATHS: SystemPaths = {
  isWindows: true,
  isAbsolute: (path) => win32.isAbsolute(onDrive(path)),
  resolve: (folder, word) => win32.resolve(onDrive(folder), onDrive(word)),
  join: (...parts) => win32.join(...parts),
  slashed: (path) => path.replace(/\\/g, "/"),
  comparable: (path) => win32.normalize(onDrive(path)).replace(/\\/g, "/").toLowerCase(),
};

const POSIX_PATHS: SystemPaths = {
  isWindows: false,
  isAbsolute: (path) => posix.isAbsolute(path),
  resolve: (folder, word) => posix.resolve(folder, word),
  join: (...parts) => posix.join(...parts),
  slashed: (path) => path,
  comparable: (path) => posix.normalize(path),
};

export const systemPaths = (platform: NodeJS.Platform = process.platform): SystemPaths => (platform === "win32" ? WINDOWS_PATHS : POSIX_PATHS);

/** What a line hands to another shell: its text and the language it is in, or why that is not on the line. */
export type Handed = { language: "cmd" | "powershell" | "sh"; text: string; folder?: string } | { unreadable: string };

/** The words after an option as the one text the shell is given; one word is that text already. */
const joined = (words: string[]): string => (words.length === 1 ? words[0] : words.map((word) => (word === "" || /\s/.test(word) ? `"${word}"` : word)).join(" "));

const CMD_RUN = /^(?:\/{1,2}[a-z](?::[a-z0-9]+)?)*?\/{1,2}[ck](.*)$/is;

function handedToCmd(args: string[], inputs: string[]): Handed | undefined {
  const at = args.findIndex((argument) => CMD_RUN.test(argument));
  if (at === -1) return inputs.length > 0 && args.every((argument) => argument.startsWith("/")) ? { language: "cmd", text: inputs.join("\n") } : undefined;
  const beside = CMD_RUN.exec(args[at])?.[1] ?? "";
  const words = [...(beside === "" ? [] : [beside]), ...args.slice(at + 1)];
  return words.length === 0 ? undefined : { language: "cmd", text: joined(words) };
}

/** PowerShell's own options that take a value, each with the shortest form it is known by. */
const POWERSHELL_VALUE_OPTIONS: [name: string, shortest: string][] = [
  ["executionpolicy", "ex"], ["inputformat", "inp"], ["outputformat", "o"], ["windowstyle", "w"], ["version", "v"], ["psconsolefile", "ps"],
  ["configurationname", "config"], ["configurationfile", "configurationf"], ["custompipename", "cus"], ["settingsfile", "settings"], ["workingdirectory", "wo"],
];
const POWERSHELL_VALUE_ALIASES = new Set(["ep", "if", "of", "wd"]);
const isShortFor = (given: string, name: string, shortest: string): boolean => given.length >= shortest.length && name.startsWith(given);

function decoded(text: string): string | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined;
  const plain = Buffer.from(text, "base64").toString("utf16le");
  return /[\u0000\ufffd]/.test(plain) || !/[\t\n\r -~]/.test(plain) ? undefined : plain;
}

/** A text that is a variable of the line itself holds nothing to read. */
const isOneVariable = (text: string): boolean => /^\s*\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\s*$/.test(text);

function handedToPowerShell(name: string, args: string[], inputs: string[]): Handed | undefined {
  const fromInput = (): Handed | undefined => (inputs.length > 0 ? { language: "powershell", text: inputs.join("\n") } : undefined);
  const asText = (words: string[]): Handed | undefined => {
    if (words.length === 0 || (words.length === 1 && words[0] === "-")) return fromInput();
    const text = joined(words);
    return isOneVariable(text) ? { unreadable: "the text handed to PowerShell is only known when the line runs" } : { language: "powershell", text };
  };
  let folder: string | undefined;
  const inFolder = (handed: Handed | undefined): Handed | undefined => (handed === undefined || "unreadable" in handed || folder === undefined ? handed : { ...handed, folder });
  for (let index = 0; index < args.length; index++) {
    const option = /^(?:--?|[/\u2013\u2014])([A-Za-z]+)$/.exec(args[index])?.[1].toLowerCase();
    if (option === undefined) return inFolder(name === "powershell" || args[index] === "-" ? asText(args.slice(index)) : undefined);
    if (option === "commandwithargs" || option === "cwa") return inFolder(asText(args.slice(index + 1, index + 2)));
    if (isShortFor(option, "command", "c")) return inFolder(asText(args.slice(index + 1)));
    if (option === "ec" || isShortFor(option, "encodedcommand", "e")) {
      const text = decoded(args[index + 1] ?? "");
      return text === undefined ? { unreadable: "the encoded text handed to PowerShell could not be read" } : inFolder({ language: "powershell", text });
    }
    if (isShortFor(option, "file", "f")) return undefined;
    if (option === "wd" || isShortFor(option, "workingdirectory", "wo")) folder = args[index + 1];
    if (POWERSHELL_VALUE_ALIASES.has(option) || POWERSHELL_VALUE_OPTIONS.some(([long, shortest]) => isShortFor(option, long, shortest))) index++;
  }
  return inFolder(fromInput());
}

const WSL_VALUE_OPTIONS = new Set(["-d", "--distribution", "--distribution-id", "-u", "--user", "--shell-type"]);

function handedToWsl(args: string[], inputs: string[]): Handed | undefined {
  let index = 0;
  let folder: string | undefined;
  for (; index < args.length && args[index].startsWith("-"); index++) {
    const option = args[index];
    if (option === "--" || option === "-e" || option === "--exec") {
      index++;
      break;
    }
    if (option === "--cd") folder = args[++index];
    else if (WSL_VALUE_OPTIONS.has(option)) index++;
    else if (option !== "--system") return undefined;
  }
  const words = args.slice(index);
  const text = words.length === 0 ? inputs.join("\n") : words.length === 1 ? words[0] : words.map((word) => (/^(?:&&?|\|\|?|;|>>?|<)$/.test(word) ? word : shellQuote(word))).join(" ");
  return text === "" ? undefined : { language: "sh", text, ...(folder === undefined ? {} : { folder }) };
}

/** What a program that is another shell of Windows is handed, or undefined when it is none or is handed no text. */
export function handedOver(program: string, args: string[], inputs: string[] = []): Handed | undefined {
  if (program === "cmd") return handedToCmd(args, inputs);
  if (program === "powershell" || program === "pwsh") return handedToPowerShell(program, args, inputs);
  if (program === "wsl") return handedToWsl(args, inputs);
  return undefined;
}

/** A word with the slashes of a path written forward; a text with quotes or braces is no path and stays. */
export const pathWord = (word: string): string => (/["'{}\n]/.test(word) ? word : word.replace(/\\/g, "/"));

/** One word of another shell's line. */
export interface ReadWord {
  /** As a POSIX shell would be given it. */
  written: string;
  /** Its value, when no part of it is only known when the line runs. */
  value: string | undefined;
}

/** A program with its words, as a POSIX shell would be given them. */
export const written = (program: string, words: (string | ReadWord)[]): string => [program, ...words.map((word) => (typeof word === "string" ? shellQuote(word) : word.written))].join(" ");

/** The path a thing has once it is given a new name in its folder. */
export function renamed(path: string, name: string): string {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  return name.includes("/") ? name : `${folder}${name}`;
}

interface CmdCommand {
  words: ReadWord[];
  redirections: string[];
}

/** cmd's own names for the folder of the person and the folder it stands in. */
const CMD_FOLDERS: Record<string, string> = { USERPROFILE: "~", HOME: "~", CD: "." };
/** The commands of cmd a sign may follow without a space. */
const CMD_BESIDE = /^(del|erase|rd|rmdir|copy|move|ren|rename|type|cd|chdir|md|mkdir|echo|start|call|dir|pushd)([/\\.].*)$/i;
const CMD_READS: Record<string, string> = { type: "cat", dir: "ls", findstr: "grep", find: "grep", more: "cat", where: "ls", fc: "diff", vol: "true", ver: "true", cls: "true", title: "true" };

/** One command of cmd as a POSIX shell would write it; "" when it runs nothing. */
function cmdCommand({ words: given, redirections }: CmdCommand): string {
  let words = given;
  const nameOf = (): string => (words[0]?.value ?? "").toLowerCase();
  if (nameOf().startsWith("@") && words[0].value !== undefined) words = [{ written: shellQuote(words[0].value.slice(1)), value: words[0].value.slice(1) }, ...words.slice(1)];
  const beside = CMD_BESIDE.exec(words[0]?.value ?? "");
  if (beside !== null && !/^[/\\.][^/\\.]*[/\\.]/.test(beside[2])) words = [{ written: beside[1], value: beside[1] }, { written: shellQuote(beside[2]), value: beside[2] }, ...words.slice(1)];

  const name = nameOf();
  if (name === "") return words.length === 0 && redirections.length === 0 ? "" : [...words.map((word) => word.written), ...redirections].join(" ");
  const after = (count: number): string => cmdCommand({ words: words.slice(count), redirections });
  if (name === "call") return after(1);
  if (name === "rem" || name.startsWith("::")) return "";
  if (name === "else" || name === "do") return after(1);
  if (name === "if") {
    let index = 1;
    while (["/i", "not"].includes((words[index]?.value ?? "").toLowerCase())) index++;
    const test = (words[index]?.value ?? "").toLowerCase();
    if (["exist", "defined", "errorlevel", "cmdextversion"].includes(test)) return after(index + 2);
    if ((words[index]?.value ?? "==").includes("==")) return after(index + 1);
    return after(index + 3);
  }
  if (name === "for") {
    const doAt = words.findIndex((word) => word.value?.toLowerCase() === "do");
    return doAt === -1 ? "" : after(doAt + 1);
  }
  if (name === "start") {
    let index = 1;
    let folder: ReadWord | undefined;
    if (words[index]?.value === "") index++;
    while (/^\/[a-z]/i.test(words[index]?.value ?? "")) {
      if (/^\/d$/i.test(words[index].value ?? "")) folder = words[++index];
      index++;
    }
    const inner = after(index);
    return folder === undefined || inner === "" ? inner : `env -C ${folder.written} ${inner}`;
  }

  const rest = words.slice(1);
  const plain = rest.filter((word) => !/^\/[a-z?-][^/\\]*$/i.test(word.value ?? ""));
  const isGiven = (option: string): boolean => rest.some((word) => word.value?.toLowerCase() === option);
  const line = (program: string, taken: ReadWord[]): string => [written(program, taken), ...redirections].join(" ");
  switch (name) {
    case "set": {
      const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(plain.map((word) => word.value ?? "$").join(" "));
      return assignment === null ? line("true", []) : `${assignment[1]}=${shellQuote(pathWord(assignment[2]))}`;
    }
    case "del":
    case "erase":
      return line("rm", plain);
    case "rd":
    case "rmdir":
      return line(isGiven("/s") ? "rm -r" : "rmdir", plain);
    case "copy":
    case "xcopy":
      return line("cp", plain.length === 1 ? [...plain, { written: ".", value: "." }] : plain);
    case "robocopy":
      return line(rest.some((word) => /^\/(?:mov|move|mir|purge)$/i.test(word.value ?? "")) ? "mv" : "cp", plain.slice(0, 2));
    case "move":
      return line("mv", plain);
    case "ren":
    case "rename": {
      const [path, newName] = plain;
      const target = path?.value === undefined || newName?.value === undefined ? newName : { written: shellQuote(renamed(path.value, newName.value)), value: renamed(path.value, newName.value) };
      return line("mv", [path, target].filter((word): word is ReadWord => word !== undefined));
    }
    case "mklink":
      return line("ln -s", [...plain].reverse());
    case "cd":
    case "chdir":
      return plain.length === 0 ? line("pwd", []) : line("cd", plain);
    case "md":
      return line("mkdir", plain);
    case "echo":
      return line("echo", rest);
    default:
      return CMD_READS[name] === undefined ? [...words.map((word) => word.written), ...redirections].join(" ") : line(CMD_READS[name], plain);
  }
}

/** A text for cmd as a line a POSIX shell reads the same way: a backslash parts a path, a caret takes the sense from a sign, and one ampersand parts two commands. */
export function fromCmd(given: string): string {
  const text = given.startsWith('""') && given.endsWith('"') ? given.slice(1, -1) : given;
  const lines: string[] = [];
  let command: CmdCommand = { words: [], redirections: [] };
  let word: { parts: { text: string; isName: boolean }[] } | undefined;
  let redirection: string | undefined;
  let isInQuotes = false;
  let isInArgument = false;

  const add = (part: string, isName = false): void => {
    word ??= { parts: [] };
    const last = word.parts[word.parts.length - 1];
    if (last !== undefined && !isName && !last.isName) last.text += part;
    else word.parts.push({ text: part, isName });
  };
  const endWord = (): void => {
    if (word === undefined) return;
    const { parts } = word;
    word = undefined;
    const isKnown = parts.every((part) => !part.isName);
    const value = isKnown ? pathWord(parts.map((part) => part.text).join("")) : undefined;
    const read: ReadWord = { value, written: value !== undefined ? shellQuote(value) : parts.map((part) => (part.isName ? `"$${part.text}"` : shellQuote(pathWord(part.text)))).join("") };
    if (redirection === undefined) command.words.push(read);
    else command.redirections.push(`${redirection} ${/^nul:?$/i.test(value ?? "") ? "/dev/null" : read.written}`);
    redirection = undefined;
  };
  const endCommand = (operator: string): void => {
    endWord();
    isInArgument = false;
    const line = cmdCommand(command);
    if (line !== "") lines.push(line, operator);
    command = { words: [], redirections: [] };
  };

  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      isInQuotes = !isInQuotes;
      if (text[index - 1] === "\\" && word !== undefined && word.parts[word.parts.length - 1]?.text.endsWith("\\")) {
        const last = word.parts[word.parts.length - 1];
        last.text = `${last.text.slice(0, -1)}"`;
      } else {
        isInArgument = !isInArgument;
        add("");
      }
      continue;
    }
    const variable = /^%([A-Za-z_][A-Za-z0-9_]*)%/.exec(text.slice(index, index + 260));
    if (variable !== null) {
      const folder = CMD_FOLDERS[variable[1].toUpperCase()];
      add(folder ?? variable[1], folder === undefined);
      index += variable[0].length - 1;
      continue;
    }
    if (isInQuotes) {
      if (character === "\n") endCommand(";");
      else add(character);
      continue;
    }
    if (character === "^") {
      index++;
      if (text[index] !== "\n" && text[index] !== undefined) add(text[index]);
      continue;
    }
    if (/\s/.test(character) && character !== "\n") {
      if (isInArgument) add(character);
      else endWord();
      continue;
    }
    const sent = /^(?:(\d)?(>>|>|<)(&\d)?)/.exec(text.slice(index, index + 5));
    if (sent !== null && (sent[1] === undefined || word === undefined)) {
      endWord();
      index += sent[0].length - 1;
      if (sent[3] === undefined) redirection = `${sent[1] ?? ""}${sent[2]}`;
      continue;
    }
    if (character === "\n" || character === "&" || character === "|" || character === "(" || character === ")") {
      if (character === "(" && word !== undefined) {
        add(character);
        continue;
      }
      // The set of a for stands in brackets before its do, and is no command.
      if (character === "(" && command.words[0]?.value?.toLowerCase() === "for" && !command.words.some((each) => each.value?.toLowerCase() === "do")) {
        const close = text.indexOf(")", index);
        index = close === -1 ? text.length : close;
        continue;
      }
      if (text[index + 1] === character && (character === "&" || character === "|")) {
        endCommand(character.repeat(2));
        index++;
      } else endCommand(character === "|" ? "|" : ";");
      continue;
    }
    add(character);
  }
  endCommand(";");
  return lines.slice(0, -1).join(" ");
}

/** The system a program is started on: this one, with its environment and files, when not given. */
export interface StartingSystem {
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

/** The value of a variable, whose name Windows reads in any case. */
const variableOf = (environment: NodeJS.ProcessEnv, name: string): string | undefined => {
  const found = Object.keys(environment).find((key) => key.toLowerCase() === name.toLowerCase());
  return found === undefined || environment[found] === "" ? undefined : environment[found];
};

/** The bash to start: on Windows the one of Git, since the bash on its PATH may be the one of WSL, which knows neither the files nor the programs by the same names. */
export function bashProgram({ platform = process.platform, environment = process.env, exists = existsSync }: StartingSystem = {}): string {
  if (platform !== "win32") return "bash";
  const given = variableOf(environment, "CLAUDE_CODE_GIT_BASH_PATH");
  const besideGit = (variableOf(environment, "PATH") ?? "")
    .split(";")
    .map((folder) => folder.replace(/"/g, ""))
    .filter((folder) => folder !== "" && exists(win32.join(folder, "git.exe")))
    .flatMap((folder) => [win32.join(folder, "..", "bin", "bash.exe"), win32.join(folder, "..", "..", "bin", "bash.exe")]);
  const programs = [variableOf(environment, "ProgramFiles"), variableOf(environment, "ProgramW6432"), variableOf(environment, "ProgramFiles(x86)"), "C:\\Program Files"];
  const local = variableOf(environment, "LOCALAPPDATA");
  const usual = [...programs, ...(local === undefined ? [] : [win32.join(local, "Programs")])].flatMap((folder) => (folder === undefined ? [] : [win32.join(folder, "Git", "bin", "bash.exe")]));
  return [...(given === undefined ? [] : [given]), ...besideGit, ...usual].find((path) => exists(path)) ?? "bash";
}

export interface ProgramStart {
  program: string;
  args: string[];
  environment: NodeJS.ProcessEnv;
}

/** Carries a text to Git Bash, which writes out the stars of the arguments a program of Windows hands it. */
const TEXT_VARIABLE = "DUNCAN_BASH_TEXT";
const RUN_THE_TEXT = `eval "unset ${TEXT_VARIABLE}; $${TEXT_VARIABLE}"`;

/** How bash is started with a text to run. */
export function bashStart(text: string, system: StartingSystem = {}): ProgramStart {
  const environment = system.environment ?? process.env;
  const program = bashProgram(system);
  if ((system.platform ?? process.platform) !== "win32") return { program, args: ["-c", text], environment };
  return { program, args: ["-c", RUN_THE_TEXT], environment: { ...environment, [TEXT_VARIABLE]: text } };
}

/** How a command is started: as it is, or on Windows through Git Bash, which finds npm and its like where Node alone does not. */
export function programStart(command: string[], system: StartingSystem = {}): ProgramStart {
  if ((system.platform ?? process.platform) === "win32") return bashStart(`exec ${command.map(shellQuote).join(" ")}`, system);
  const [program, ...args] = command;
  return { program, args, environment: system.environment ?? process.env };
}

/** Whether a line a program wrote is an absolute path, of either system. */
export const isAbsoluteLine = (line: string): boolean => /^(?:\/|[A-Za-z]:[\\/])/.test(line);
