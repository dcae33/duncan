import { homedir } from "node:os";
import { parseShell } from "../heavy/shell.js";
import { fromPowerShell } from "./powershell.js";
import { fromCmd, handedOver, programName, systemPaths, type Handed, type SystemPaths } from "../utils/windows.js";

/**
 * A shell command line read for what it would run: each program with its arguments and the folder it
 * would run in, wherever the line puts it. The structure the heavy guard's reader refuses (subshells,
 * groups, command substitution, here documents, a text handed to a shell) is cut out here and read in
 * turn, and the words of each simple command are read by that reader. Nothing is ever run: a part
 * whose program is only known when the line runs is named as unreadable and the rest is read.
 */

export interface GitReading {
  /** The subcommand as git would run it, an alias given on the line replaced by what it stands for. */
  subcommand: string | null;
  arguments: string[];
  /** The folder the options before the subcommand point at; undefined when the line makes it at run time. */
  folder: string | undefined;
  /** The options before the subcommand, as written. */
  options: string[];
  /** The values of each -c before the subcommand, as name=value. */
  config: string[];
  /** The name the line used when it was an alias. */
  alias?: string;
}

export interface ProgramRun {
  /** The program's name, without the folder it was named by or a Windows ending. */
  program: string;
  /** The program as written. */
  path: string;
  arguments: string[];
  /** The folder the program would run in; undefined when the line makes it at run time. */
  folder: string | undefined;
  /** What the run sits inside, outermost first: a wrapper, a shell given a text, a substitution. */
  through: string[];
  /** What it is given on standard input by a here document or a here string. */
  inputs?: string[];
  git?: GitReading;
}

export interface Redirection {
  operator: string;
  target: string;
  /** The target as a path, when the folder it is read from is known. */
  path: string | undefined;
  /** The program whose output goes there, when the command has one. */
  run?: ProgramRun;
  /** What the command is given on standard input by a here document or a here string. */
  inputs: string[];
}

export interface UnreadablePart {
  text: string;
  reason: string;
  /** Set when nothing of what it runs is on the line, so that it may be any act. */
  mayBeAnything?: true;
}

/** A command of the line itself, outside any subshell or substitution, with the operator that ends it. */
export interface ListedCommand {
  /** What it runs; none for a subshell or a part that names no program. */
  run?: ProgramRun;
  /** The operator after it, a line's end read as `;`; null for the last. */
  operator: string | null;
  /** Whether it is written after `!`, which turns its outcome round. */
  negated: boolean;
  /** The text inside the parentheses, when the part is a subshell. */
  subshell?: string;
  /** The reserved words it begins with, such as `{`, `if` or `done`, which group it with the parts around it. */
  keywords?: string[];
}

export interface CommandReading {
  runs: ProgramRun[];
  /** The line's own commands in order, as the shell joins them by pipes and lists. */
  list: ListedCommand[];
  redirections: Redirection[];
  unreadable: UnreadablePart[];
  /** What a substitution gives, by the word that stands for it, where the line itself holds it: a here document handed to cat. */
  outputs: Record<string, string>;
  /** What the line itself gives a name, by an assignment or the words of a loop. */
  values: Record<string, string[]>;
  /** How the system the line is for reads a path. */
  paths: SystemPaths;
}

interface Folder {
  path: string | undefined;
}

interface Segment {
  text: string;
  subshell?: string;
  redirections: { operator: string; target: string }[];
  /** Texts given on standard input by a here document or a here string. */
  inputs: string[];
  /** Commands substituted into the words, read when the segment's turn comes so that an earlier change of folder holds for them. */
  substitutions: { text: string; kind: string }[];
  /** The command whose output comes in by a pipe. */
  pipedFrom?: Segment;
  /** The operator that ends it. */
  endedBy?: string;
  /** What the segment ran, once read. */
  run?: ProgramRun;
}

const MAX_DEPTH = 8;
/** What stands in a word where the line substitutes a command. */
export const SUBSTITUTED = "__duncan_substitution_";
const PLACEHOLDER_PATTERN = /__duncan_substitution_[a-z0-9]+__/g;
/** `cat` given a here document: the one substitution whose output the line holds whole. */
const HERE_DOCUMENT_TO_CAT = /^\s*cat\s*<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[ \t]*\n([\s\S]*?)\n\t*\3\s*$/;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "mksh", "ash", "busybox"]);
const KEYWORDS = new Set(["!", "if", "then", "else", "elif", "while", "until", "do", "{", "}"]);
const SKIPPED_SEGMENTS = new Set(["for", "case", "select", "fi", "done", "esac", "in"]);
const RESERVED_WORDS = new Set([...KEYWORDS, ...SKIPPED_SEGMENTS].filter((word) => word !== "!" && word !== "in"));
/** Programs that give the names among their words a value. */
export const NAMING_PROGRAMS = new Set(["export", "declare", "typeset", "local", "readonly"]);
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source", "--list-cmds"]);
const REDIRECTION = /^(\d*|&)(>>|>\||>|<>|<)(&\d*-?|&-)?/;

const isAssignment = (word: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
/** Whether the words so far only open a block, so that what comes next stands where a command starts. */
const holdsNoProgram = (text: string): boolean => text.split(/\s+/).every((word) => word === "" || KEYWORDS.has(word));
const isMadeAtRunTime = (word: string): boolean => word.includes("$") || word.includes(SUBSTITUTED) || /[*?[]/.test(word);

const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\u0007", b: "\b", e: "\u001b", E: "\u001b", f: "\f", v: "\v" };

/** The text of a `$'...'` whose dollar stands at `start`, its escapes replaced, and where it ends; null when it is not closed. */
function ansiQuoted(text: string, start: number): { word: string; end: number } | null {
  let word = "";
  for (let index = start + 2; index < text.length; index++) {
    if (text[index] === "'") return { word, end: index + 1 };
    if (text[index] !== "\\") {
      word += text[index];
      continue;
    }
    index++;
    word += ANSI_ESCAPES[text[index]] ?? text[index] ?? "";
  }
  return null;
}

interface PendingDocument {
  delimiter: string;
  stripTabs: boolean;
}

/** The lines of a here document from `start`, and the index past its end; inside brackets the closing one may stand right after the delimiter. */
function hereDocumentAt(text: string, start: number, { delimiter, stripTabs }: PendingDocument, close?: string): { body: string; end: number } {
  const lines: string[] = [];
  let index = start;
  while (index < text.length) {
    const found = text.indexOf("\n", index);
    const lineEnd = found === -1 ? text.length : found;
    const line = text.slice(index, lineEnd);
    const bare = stripTabs ? line.replace(/^\t+/, "") : line;
    if (bare === delimiter) return { body: lines.join("\n"), end: lineEnd + 1 };
    if (close !== undefined && bare.startsWith(`${delimiter}${close}`)) return { body: lines.join("\n"), end: lineEnd - bare.length + delimiter.length };
    lines.push(line);
    index = lineEnd + 1;
  }
  return { body: lines.join("\n"), end: text.length };
}

/** The index just past the closing character that matches the opening one at `start`, quotes, here documents and nesting followed, or -1. */
function matchingClose(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let index = start;
  const documents: PendingDocument[] = [];
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "\n" && documents.length > 0) {
      index++;
      for (const document of documents.splice(0)) index = hereDocumentAt(text, index, document, close).end;
      continue;
    }
    if (character === "#" && /\s/.test(text[index - 1] ?? "")) {
      while (index < text.length && text[index] !== "\n") index++;
      continue;
    }
    if (text.startsWith("<<", index)) {
      if (text[index + 2] === "<") {
        index += 3;
        continue;
      }
      const stripTabs = text[index + 2] === "-";
      const { word, end } = wordAt(text, index + (stripTabs ? 3 : 2));
      documents.push({ delimiter: word, stripTabs });
      index = end;
      continue;
    }
    if (text.startsWith("$'", index)) {
      const quoted = ansiQuoted(text, index);
      if (quoted === null) return -1;
      index = quoted.end;
      continue;
    }
    if (character === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) return -1;
      index = end + 1;
      continue;
    }
    if (character === '"') {
      index = closingDoubleQuote(text, index);
      if (index === -1) return -1;
      continue;
    }
    if (character === "`") {
      const end = closingBacktick(text, index);
      if (end === -1) return -1;
      index = end;
      continue;
    }
    if (character === open) depth++;
    else if (character === close) {
      depth--;
      if (depth === 0) return index + 1;
    }
    index++;
  }
  return -1;
}

function closingBacktick(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === "\\") {
      index += 2;
      continue;
    }
    if (text[index] === "`") return index + 1;
    index++;
  }
  return -1;
}

function closingDoubleQuote(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === '"') return index + 1;
    if (character === "`") {
      const end = closingBacktick(text, index);
      if (end === -1) return -1;
      index = end;
      continue;
    }
    if (text.startsWith("$(", index)) {
      const end = matchingClose(text, index + 1, "(", ")");
      if (end === -1) return -1;
      index = end;
      continue;
    }
    index++;
  }
  return -1;
}

/** One word from `start`, its quoting removed, and where it ends. */
function wordAt(text: string, start: number): { word: string; end: number } {
  let index = start;
  while (text[index] === " " || text[index] === "\t") index++;
  let word = "";
  while (index < text.length && !/[\s;&|<>()]/.test(text[index])) {
    const character = text[index];
    const quoted = text.startsWith("$'", index) ? ansiQuoted(text, index) : null;
    if (quoted !== null) {
      word += quoted.word;
      index = quoted.end;
      continue;
    }
    if (character === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) return { word, end: text.length };
      word += text.slice(index + 1, end);
      index = end + 1;
      continue;
    }
    if (character === '"') {
      const end = closingDoubleQuote(text, index);
      if (end === -1) return { word, end: text.length };
      word += text.slice(index + 1, end - 1);
      index = end;
      continue;
    }
    if (character === "\\" && index + 1 < text.length) {
      word += text[index + 1];
      index += 2;
      continue;
    }
    word += character;
    index++;
  }
  return { word, end: index };
}

/** What a command puts into a pipe where the line itself holds it: cat with a here document, echo and printf. */
function pipedText(from: Segment | undefined): string[] {
  if (from?.run === undefined) return [];
  if (from.run.program === "cat") return from.inputs;
  if (from.run.program !== "echo" && from.run.program !== "printf") return [];
  return [from.run.arguments.filter((word) => !/^-[neE]+$/.test(word)).join(" ").replace(/\\n/g, "\n")];
}

/** The reserved words a part's text begins with, a leading `!` passed over. */
function leadingKeywords(text: string): string[] {
  const words = text.trim().split(/\s+/);
  const keywords: string[] = [];
  for (const word of words[0] === "!" ? words.slice(1) : words) {
    if (!RESERVED_WORDS.has(word)) break;
    keywords.push(word);
  }
  return keywords;
}

function listed(segment: Segment, run: ProgramRun | undefined): ListedCommand {
  const keywords = segment.subshell === undefined ? leadingKeywords(segment.text) : [];
  return {
    ...(run === undefined ? {} : { run }),
    operator: segment.endedBy ?? null,
    negated: /^\s*!\s/.test(segment.text),
    ...(segment.subshell === undefined ? {} : { subshell: segment.subshell }),
    ...(keywords.length === 0 ? {} : { keywords }),
  };
}

class Reader {
  readonly reading: CommandReading;
  private readonly paths: SystemPaths;
  private substitutions = 0;

  constructor(
    private readonly home: string,
    private readonly platform: NodeJS.Platform,
  ) {
    this.paths = systemPaths(platform);
    this.reading = { runs: [], list: [], redirections: [], unreadable: [], outputs: {}, values: {}, paths: this.paths };
  }

  /** Read a shell text: cut it into simple commands, then read each in order with the folder they share. */
  readText(text: string, folder: Folder, through: string[], depth: number): void {
    if (depth > MAX_DEPTH) {
      this.reading.unreadable.push({ text, reason: "it nests shells deeper than can be followed" });
      return;
    }
    const segments = this.cut(text, folder, through, depth);
    for (const segment of segments) {
      let run: ProgramRun | undefined;
      if (segment.subshell !== undefined) {
        this.readText(segment.subshell, { ...folder }, [...through, "( )"], depth + 1);
      } else {
        for (const substitution of segment.substitutions) this.readText(substitution.text, { ...folder }, [...through, substitution.kind], depth + 1);
        const before = this.reading.runs.length;
        this.readSegment(segment, folder, through, depth);
        run = this.reading.runs[before];
        segment.run = run;
      }
      if (depth === 0) this.reading.list.push(listed(segment, run));
      for (const redirection of segment.redirections) {
        const path = isMadeAtRunTime(redirection.target) || folder.path === undefined ? undefined : this.pathOf(folder.path, redirection.target);
        this.reading.redirections.push({ ...redirection, path, ...(run === undefined ? {} : { run }), inputs: segment.inputs });
      }
    }
  }

  private pathOf(folder: string, target: string): string {
    if (target === "~") return this.home;
    if (target.startsWith("~/")) return this.paths.resolve(this.home, target.slice(2));
    return this.paths.resolve(folder, target);
  }

  /** Split a text into its simple commands; substitutions are read where they stand and left as a placeholder word. */
  private cut(text: string, folder: Folder, through: string[], depth: number): Segment[] {
    const segments: Segment[] = [];
    const empty = (): Segment => ({ text: "", redirections: [], inputs: [], substitutions: [] });
    let current: Segment = empty();
    const pendingDocuments: (PendingDocument & { segment: Segment })[] = [];
    let index = 0;
    let atWordStart = true;
    let isInTest = false;

    const finish = (): void => {
      if (current.text.trim() !== "" || current.redirections.length > 0 || current.inputs.length > 0 || current.substitutions.length > 0) segments.push(current);
      current = empty();
      atWordStart = true;
    };
    const substitute = (inner: string, kind: string): void => {
      const placeholder = `${SUBSTITUTED}${this.substitutions++}__`;
      current.substitutions.push({ text: inner, kind });
      current.text += placeholder;
      const document = kind === "$( )" ? HERE_DOCUMENT_TO_CAT.exec(inner) : null;
      if (document !== null && (document[2] !== "" || !/[$`\\]/.test(document[4]))) {
        this.reading.outputs[placeholder] = (document[1] === "-" ? document[4].replace(/^\t+/gm, "") : document[4]).replace(/\n+$/, "");
      }
    };
    // An operator right after a subshell's parenthesis ends the subshell, not the empty part after it.
    const ended = (): Segment => {
      const last = segments[segments.length - 1];
      return current.text.trim() === "" && current.redirections.length === 0 && last?.subshell !== undefined && last.endedBy === undefined ? last : current;
    };
    const unreadableRest = (reason: string): void => {
      finish();
      this.reading.unreadable.push({ text: text.slice(index), reason });
      index = text.length;
    };

    while (index < text.length) {
      const character = text[index];

      if (character === "\n") {
        ended().endedBy = ";";
        finish();
        index++;
        for (const document of pendingDocuments.splice(0)) {
          const { body, end } = hereDocumentAt(text, index, document);
          document.segment.inputs.push(body);
          index = end;
        }
        continue;
      }
      if (character === " " || character === "\t") {
        current.text += character;
        index++;
        atWordStart = true;
        continue;
      }
      if (atWordStart && character === "#") {
        while (index < text.length && text[index] !== "\n") index++;
        continue;
      }
      if (character === "\\" && text[index + 1] === "\n") {
        index += 2;
        continue;
      }

      // Inside [[ ]] these are words of the test, and no operators.
      if (atWordStart && /^\[\[\s/.test(text.slice(index, index + 3)) && holdsNoProgram(current.text)) isInTest = true;
      else if (atWordStart && text.startsWith("]]", index)) isInTest = false;
      if (isInTest && /[&|<>()]/.test(character)) {
        current.text += `\\${character}`;
        index++;
        atWordStart = false;
        continue;
      }

      if (text.startsWith("<<<", index)) {
        const { word, end } = wordAt(text, index + 3);
        current.inputs.push(word);
        index = end;
        continue;
      }
      if (text.startsWith("<<", index)) {
        const stripTabs = text[index + 2] === "-";
        const { word, end } = wordAt(text, index + (stripTabs ? 3 : 2));
        pendingDocuments.push({ delimiter: word, stripTabs, segment: current });
        index = end;
        continue;
      }
      if ((character === "<" || character === ">") && text[index + 1] === "(") {
        const end = matchingClose(text, index + 1, "(", ")");
        if (end === -1) return unreadableRest("a process substitution is not closed"), segments;
        substitute(text.slice(index + 2, end - 1), `${character}( )`);
        index = end;
        atWordStart = false;
        continue;
      }
      const redirection = atWordStart || character === "<" || character === ">" || text.startsWith("&>", index) ? REDIRECTION.exec(text.slice(index, index + 8)) : null;
      if (redirection !== null) {
        const operator = redirection[0];
        index += operator.length;
        if (redirection[3] === undefined) {
          const { word, end } = wordAt(text, index);
          if (word !== "-") current.redirections.push({ operator: operator.replace(/^\d+/, ""), target: word });
          index = end;
        }
        current.text += " ";
        atWordStart = true;
        continue;
      }

      const operator = ["&&", "||", "|&", ";;", "|", ";", "&"].find((candidate) => text.startsWith(candidate, index));
      if (operator !== undefined) {
        const before = ended();
        before.endedBy = operator;
        finish();
        if (operator === "|" || operator === "|&") current.pipedFrom = before;
        index += operator.length;
        continue;
      }
      // Outside brackets this ends the pattern of a case.
      if (character === ")") {
        finish();
        index++;
        continue;
      }

      if (character === "(") {
        const end = matchingClose(text, index, "(", ")");
        if (end === -1) return unreadableRest("a parenthesis is not closed"), segments;
        if (holdsNoProgram(current.text)) {
          finish();
          segments.push({ ...empty(), subshell: text.slice(index + 1, end - 1) });
        } else if (text.slice(index + 1, end - 1).trim() === "") {
          // The name of a function, whose body is read as if it were called.
          current = empty();
        } else {
          this.reading.unreadable.push({ text: text.slice(index, end), reason: "a parenthesis stands where a word was expected" });
        }
        index = end;
        atWordStart = false;
        continue;
      }
      if (text.startsWith("$((", index)) {
        const end = matchingClose(text, index + 1, "(", ")");
        if (end === -1) return unreadableRest("an arithmetic expansion is not closed"), segments;
        current.text += `${SUBSTITUTED}x__`;
        index = end;
        atWordStart = false;
        continue;
      }
      if (text.startsWith("$(", index)) {
        const end = matchingClose(text, index + 1, "(", ")");
        if (end === -1) return unreadableRest("a command substitution is not closed"), segments;
        substitute(text.slice(index + 2, end - 1), "$( )");
        index = end;
        atWordStart = false;
        continue;
      }
      if (character === "`") {
        const end = closingBacktick(text, index);
        if (end === -1) return unreadableRest("a backquote is not closed"), segments;
        substitute(text.slice(index + 1, end - 1).replace(/\\([`$\\])/g, "$1"), "` `");
        index = end;
        atWordStart = false;
        continue;
      }
      if (text.startsWith("$'", index)) {
        const quoted = ansiQuoted(text, index);
        if (quoted === null) return unreadableRest("a quote is not closed"), segments;
        current.text += `'${quoted.word.replace(/'/g, "'\\''")}'`;
        index = quoted.end;
        atWordStart = false;
        continue;
      }
      if (character === "'") {
        const end = text.indexOf("'", index + 1);
        if (end === -1) return unreadableRest("a quote is not closed"), segments;
        current.text += text.slice(index, end + 1);
        index = end + 1;
        atWordStart = false;
        continue;
      }
      if (character === '"') {
        const end = closingDoubleQuote(text, index);
        if (end === -1) return unreadableRest("a quote is not closed"), segments;
        current.text += '"';
        let inner = index + 1;
        while (inner < end - 1) {
          if (text[inner] === "\\") {
            current.text += text.slice(inner, inner + 2);
            inner += 2;
          } else if (text.startsWith("$((", inner)) {
            const close = matchingClose(text, inner + 1, "(", ")");
            current.text += `${SUBSTITUTED}x__`;
            inner = close;
          } else if (text.startsWith("$(", inner)) {
            const close = matchingClose(text, inner + 1, "(", ")");
            substitute(text.slice(inner + 2, close - 1), "$( )");
            inner = close;
          } else if (text[inner] === "`") {
            const close = closingBacktick(text, inner);
            substitute(text.slice(inner + 1, close - 1).replace(/\\([`$\\])/g, "$1"), "` `");
            inner = close;
          } else {
            current.text += text[inner];
            inner++;
          }
        }
        current.text += '"';
        index = end;
        atWordStart = false;
        continue;
      }
      if (character === "\\") {
        current.text += text.slice(index, index + 2);
        index += 2;
        atWordStart = false;
        continue;
      }
      current.text += character;
      index++;
      atWordStart = false;
    }
    finish();
    return segments;
  }

  private readSegment(segment: Segment, folder: Folder, through: string[], depth: number): void {
    if (segment.text.trim() === "") return;
    const parsed = parseShell(segment.text);
    if (parsed === null) {
      this.reading.unreadable.push({ text: segment.text.trim(), reason: "its words could not be read" });
      return;
    }
    const words = parsed.flatMap((part) => part.words.map((word) => word.text));
    this.readWords(words, segment, folder, through, depth);
  }

  /** Read one simple command's words: the words that only set the scene first, then the program. */
  private readWords(given: string[], segment: Segment, folder: Folder, through: string[], depth: number): void {
    let words = given;
    while (words.length > 0 && KEYWORDS.has(words[0])) words = words.slice(1);
    if (words[0] === "function") words = words.slice(words[2] === "{" ? 3 : 2);
    if (words[0] === "for" && words[2] === "in") this.giveValue(words[1], words.slice(3));
    if (words.length === 0 || SKIPPED_SEGMENTS.has(words[0])) return;

    let runFolder: Folder = folder;
    const wrappers: string[] = [];
    for (;;) {
      for (; words.length > 0 && isAssignment(words[0]); words = words.slice(1)) this.readAssignment(words[0]);
      if (words.length === 0) return;
      const name = programName(words[0], this.platform);
      const unwrapped = this.unwrap(name, words.slice(1), runFolder, [...through, ...wrappers], segment, depth);
      if (unwrapped === undefined) break;
      if (unwrapped === null) return;
      wrappers.push(name);
      words = unwrapped.rest;
      runFolder = unwrapped.folder;
    }
    const context = [...through, ...wrappers];
    const [path, ...args] = words;
    if (isMadeAtRunTime(path) && path !== "[" && path !== "[[") {
      this.reading.unreadable.push({ text: segment.text.trim(), reason: "the program's name is only known when the line runs" });
      return;
    }
    const program = programName(path, this.platform);

    if (program === "cd" || program === "pushd") {
      folder.path = this.changedFolder(folder.path, args.find((arg) => !arg.startsWith("-") || arg === "-"));
    }
    if (NAMING_PROGRAMS.has(program)) for (const arg of args) if (isAssignment(arg)) this.readAssignment(arg);
    const run: ProgramRun = { program, path, arguments: args, folder: runFolder.path, through: context, ...(segment.inputs.length === 0 ? {} : { inputs: segment.inputs }) };
    if (program === "git") run.git = this.readGit(args, runFolder, context, depth);
    this.reading.runs.push(run);

    if (SHELLS.has(program)) this.readShellArguments(program, args, segment, runFolder, context, depth);
    else if (program === "eval") this.readText(args.join(" "), folder, [...context, "eval"], depth + 1);
    else if (program === "find") this.readFindActions(args, runFolder, context, segment, depth);
  }

  private giveValue(name: string, values: string[]): void {
    this.reading.values[name] = [...(this.reading.values[name] ?? []), ...values];
  }

  private readAssignment(word: string): void {
    this.giveValue(word.slice(0, word.indexOf("=")), [word.slice(word.indexOf("=") + 1)]);
  }

  /**
   * The words after a wrapper that only sets the scene, with the folder it gives; undefined when the
   * program is no such wrapper, null when it runs nothing.
   */
  private unwrap(name: string, args: string[], folder: Folder, through: string[], segment: Segment, depth: number): { rest: string[]; folder: Folder } | null | undefined {
    let index = 0;
    let runFolder = folder;
    const takeOptions = (withValue: Set<string>, onValue?: (option: string, value: string) => void): void => {
      while (index < args.length && args[index].startsWith("-") && args[index] !== "-") {
        const option = args[index];
        if (option === "--") {
          index++;
          return;
        }
        const [flag, inlineValue] = option.startsWith("--") && option.includes("=") ? [option.slice(0, option.indexOf("=")), option.slice(option.indexOf("=") + 1)] : [option, undefined];
        if (withValue.has(flag)) {
          const value = inlineValue ?? args[index + 1];
          onValue?.(flag, value ?? "");
          index += inlineValue === undefined ? 2 : 1;
        } else index++;
      }
    };
    const chdir = (value: string): void => {
      runFolder = { path: isMadeAtRunTime(value) || folder.path === undefined ? undefined : this.paths.resolve(folder.path, value) };
    };
    switch (name) {
      case "env": {
        let split: string | undefined;
        takeOptions(new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]), (option, value) => {
          if (option === "-C" || option === "--chdir") chdir(value);
          if (option === "-S" || option === "--split-string") split = value;
        });
        while (index < args.length && isAssignment(args[index])) index++;
        if (split !== undefined) {
          this.readText([split, ...args.slice(index)].join(" "), { ...runFolder }, [...through, "env -S"], depth + 1);
          return null;
        }
        return { rest: args.slice(index), folder: runFolder };
      }
      case "sudo":
      case "doas": {
        takeOptions(new Set(["-u", "-g", "-h", "-p", "-C", "-D", "--chdir", "-r", "-t", "-U", "-T", "--user", "--group", "--host", "--prompt", "--role", "--type", "--other-user", "--command-timeout"]), (option, value) => {
          if (option === "-D" || option === "--chdir") chdir(value);
        });
        return { rest: args.slice(index), folder: runFolder };
      }
      case "command":
        if (args.some((arg) => arg === "-v" || arg === "-V")) return null;
        takeOptions(new Set());
        return { rest: args.slice(index), folder: runFolder };
      case "exec":
        takeOptions(new Set(["-a"]));
        return { rest: args.slice(index), folder: runFolder };
      case "nohup":
      case "winpty":
      case "time":
      case "setsid":
        takeOptions(new Set());
        return { rest: args.slice(index), folder: runFolder };
      case "nice":
        takeOptions(new Set(["-n", "--adjustment"]));
        return { rest: args.slice(index), folder: runFolder };
      case "stdbuf":
        takeOptions(new Set(["-i", "-o", "-e", "--input", "--output", "--error"]));
        return { rest: args.slice(index), folder: runFolder };
      case "ionice":
        takeOptions(new Set(["-c", "-n", "-p", "--class", "--classdata"]));
        return { rest: args.slice(index), folder: runFolder };
      case "flock": {
        takeOptions(new Set(["-w", "--timeout", "-E", "--conflict-exit-code"]));
        const rest = args.slice(index + 1);
        return { rest: rest[0] === "-c" || rest[0] === "--command" ? ["sh", "-c", ...rest.slice(1)] : rest, folder: runFolder };
      }
      case "npx": {
        const at = args.findIndex((arg) => arg === "-c" || arg === "--call");
        return at === -1 ? undefined : { rest: ["sh", "-c", args[at + 1] ?? ""], folder: runFolder };
      }
      case "timeout":
        takeOptions(new Set(["-s", "--signal", "-k", "--kill-after"]));
        return { rest: args.slice(index + 1), folder: runFolder };
      case "xargs": {
        takeOptions(new Set(["-I", "-i", "-n", "-P", "-L", "-l", "-s", "-d", "-E", "-e", "-a", "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-lines", "--max-chars", "--replace", "--eof", "--process-slot-var"]));
        const rest = args.slice(index);
        return { rest: rest.length === 0 ? ["echo"] : rest, folder: runFolder };
      }
      default: {
        const handed = handedOver(name, args, [...segment.inputs, ...pipedText(segment.pipedFrom)]);
        if (handed === undefined) return undefined;
        if (!("unreadable" in handed) && handed.folder !== undefined) chdir(handed.folder);
        this.readHanded(name, args, handed, runFolder, through, depth);
        return null;
      }
    }
  }

  /** The text another shell is handed, read in its own language as if it stood on the line. */
  private readHanded(name: string, args: string[], handed: Handed, folder: Folder, through: string[], depth: number): void {
    if ("unreadable" in handed) {
      this.reading.unreadable.push({ text: [name, ...args].join(" "), reason: handed.unreadable, mayBeAnything: true });
      return;
    }
    const line = handed.language === "powershell" ? fromPowerShell(handed.text) : { command: handed.language === "cmd" ? fromCmd(handed.text) : handed.text };
    if (line.unread !== undefined) this.reading.unreadable.push({ text: handed.text, reason: line.unread, mayBeAnything: true });
    this.readText(line.command, { ...folder }, [...through, name], depth + 1);
  }

  private changedFolder(current: string | undefined, target: string | undefined): string | undefined {
    if (target === undefined || target === "~") return this.home;
    if (target === "-" || isMadeAtRunTime(target)) return undefined;
    if (target.startsWith("~/")) return this.paths.resolve(this.home, target.slice(2));
    return current === undefined ? (this.paths.isAbsolute(target) ? this.paths.resolve("/", target) : undefined) : this.paths.resolve(current, target);
  }

  /** A shell handed a text by its option for one, or on its standard input by a here document or a here string. */
  private readShellArguments(program: string, args: string[], segment: Segment, folder: Folder, through: string[], depth: number): void {
    let index = 0;
    let takesText = false;
    while (index < args.length && /^[-+]/.test(args[index]) && args[index] !== "--") {
      const option = args[index];
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(option)) takesText = true;
      index += /^[-+][A-Za-z]*[oO]$/.test(option) || option === "--rcfile" || option === "--init-file" ? 2 : 1;
    }
    if (args[index] === "--") index++;
    if (takesText) {
      if (index < args.length) this.readText(args[index], { ...folder }, [...through, `${program} -c`], depth + 1);
      return;
    }
    const readsInput = index >= args.length || args.slice(0, index).some((option) => /^-[A-Za-z]*s/.test(option));
    if (readsInput) for (const input of [...segment.inputs, ...pipedText(segment.pipedFrom)]) this.readText(input, { ...folder }, [...through, `${program} <<`], depth + 1);
  }

  /** The programs find runs for what it finds. */
  private readFindActions(args: string[], folder: Folder, through: string[], segment: Segment, depth: number): void {
    for (let index = 0; index < args.length; index++) {
      if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[index])) continue;
      const end = args.findIndex((arg, position) => position > index && (arg === ";" || arg === "+"));
      const action = args.slice(index + 1, end === -1 ? args.length : end);
      if (action.length > 0) this.readWords(action, { ...segment, inputs: [] }, { ...folder }, [...through, `find ${args[index]}`], depth + 1);
      index = end === -1 ? args.length : end;
    }
  }

  private readGit(args: string[], folder: Folder, through: string[], depth: number): GitReading {
    let gitFolder = folder.path;
    const options: string[] = [];
    const config: string[] = [];
    let index = 0;
    while (index < args.length && args[index].startsWith("-")) {
      const option = args[index];
      if (option === "--") {
        index++;
        break;
      }
      const [flag, inlineValue] = option.startsWith("--") && option.includes("=") ? [option.slice(0, option.indexOf("=")), option.slice(option.indexOf("=") + 1)] : [option, undefined];
      const takesValue = GIT_VALUE_OPTIONS.has(flag) && inlineValue === undefined;
      const value = inlineValue ?? (takesValue ? args[index + 1] : undefined);
      options.push(...(takesValue ? [option, value ?? ""] : [option]));
      if (flag === "-C" && value !== undefined) gitFolder = isMadeAtRunTime(value) || gitFolder === undefined ? undefined : this.paths.resolve(gitFolder, value);
      if (flag === "-c" && value !== undefined) config.push(value);
      index += takesValue ? 2 : 1;
    }
    const written = args[index];
    let subcommand: string | null = written ?? null;
    let rest = args.slice(index + 1);
    let alias: string | undefined;
    const aliasValue = written === undefined ? undefined : [...config].reverse().find((entry) => entry.toLowerCase().startsWith(`alias.${written.toLowerCase()}=`));
    if (aliasValue !== undefined && written !== undefined) {
      alias = written;
      const standsFor = aliasValue.slice(aliasValue.indexOf("=") + 1);
      if (standsFor.startsWith("!")) {
        this.readText(`${standsFor.slice(1)} ${rest.join(" ")}`, { path: gitFolder }, [...through, `git alias ${written}`], depth + 1);
        subcommand = null;
      } else {
        const aliasWords = parseShell(standsFor)?.flatMap((part) => part.words.map((word) => word.text)) ?? [];
        subcommand = aliasWords[0] ?? null;
        rest = [...aliasWords.slice(1), ...rest];
      }
    }
    return { subcommand, arguments: rest, folder: gitFolder, options, config, ...(alias === undefined ? {} : { alias }) };
  }
}

/** A word with each substitution the line holds whole put in place, or undefined when part of it is only made at run time. */
export function wordAsWritten(word: string, reading: CommandReading): string | undefined {
  if (/\$[A-Za-z_{(0-9@*#?!$-]/.test(word)) return undefined;
  const filled = word.replace(PLACEHOLDER_PATTERN, (placeholder) => reading.outputs[placeholder] ?? placeholder);
  return filled.includes(SUBSTITUTED) ? undefined : filled;
}

/** Read a command line for the programs it would run, from the folder it is run in. */
export function readCommand(line: string, cwd: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): CommandReading {
  const reader = new Reader(home, platform);
  reader.readText(line, { path: cwd }, [], 0);
  return reader.reading;
}
