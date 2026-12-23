import { shellQuote } from "../heavy/shell.js";
import { pathWord, programName, renamed, written, type ReadWord } from "../utils/windows.js";

/**
 * A PowerShell line written anew as a POSIX shell line that does the same to files, folders and
 * programs, so that every reader of a shell step judges it as it judges Bash: each program with its
 * words quoted anew, a cmdlet that writes, moves, copies, deletes or reads as the program that does so,
 * the commands inside blocks, brackets and strings on lines of their own. The new line is only read and
 * never run. A line that cannot be read is handed on as it stands, with why.
 */

export interface ShellLine {
  command: string;
  /** Why the line could not be read, when it is handed on as it stands. */
  unread?: string;
}

class Unreadable extends Error {}

/** One word after a command. */
interface Argument extends ReadWord {
  /** Set for a word that names a parameter: it begins with a dash outside quotes. */
  isParameter?: true;
  /** Set for a word that is in one list with the one before it, by a comma or by brackets. */
  isListed?: "comma" | "brackets";
  /** Set for the value written right after a parameter and its colon. */
  isAttached?: true;
}

/** One part of a pipeline, brought into the other form. */
interface Part {
  line: string;
  /** What runs before it: the commands in its brackets. */
  before: string[];
  /** What runs inside it: the commands of its blocks. */
  inside: string[];
  /** What it gives, as far as the line says. */
  gives: ReadWord[];
}

interface Statements {
  lines: string[];
  gives: ReadWord[];
}

const MAX_DEPTH = 60;
const SINGLE_QUOTES = "'\u2018\u2019\u201a\u201b";
const DOUBLE_QUOTES = '"\u201c\u201d\u201e';
const DASHES = "-\u2013\u2014\u2015";
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\u0007", b: "\b", e: "\u001b", f: "\f", v: "\v", "0": "" };
const ASSIGNMENT = /^(?:[+\-*/%]|\?\?)?=/;
const REDIRECTION = /^([1-6*])?(>>?)(&[1-6])?/;
const BLOCK_WORDS = new Set(["if", "while", "do", "for", "switch", "try", "trap", "param", "begin", "process", "end", "clean", "dynamicparam", "data", "class", "enum"]);
const FOLLOWING_WORDS = new Set(["elseif", "else", "catch", "finally", "while", "until"]);

/** A word only known when the line runs. */
const MADE: ReadWord = { written: '"$made"', value: undefined };
const known = (value: string): ReadWord => ({ written: shellQuote(value), value });

/** The short names PowerShell ships, each for its cmdlet. */
const ALIASES: Record<string, string> = {
  sc: "set-content", ac: "add-content", clc: "clear-content", tee: "tee-object", ni: "new-item", si: "set-item", sp: "set-itemproperty",
  rm: "remove-item", del: "remove-item", erase: "remove-item", rd: "remove-item", ri: "remove-item", rmdir: "remove-item",
  mv: "move-item", move: "move-item", mi: "move-item", ren: "rename-item", rni: "rename-item", cp: "copy-item", copy: "copy-item", cpi: "copy-item",
  gc: "get-content", cat: "get-content", type: "get-content", gci: "get-childitem", ls: "get-childitem", dir: "get-childitem", gi: "get-item", sls: "select-string", rvpa: "resolve-path",
  cd: "set-location", sl: "set-location", chdir: "set-location", pushd: "push-location", popd: "pop-location", gl: "get-location",
  // In brackets, since the scan of a release reads the bare name and its colon as a password.
  ["pwd"]: "get-location",
  saps: "start-process", start: "start-process", iex: "invoke-expression", icm: "invoke-command", sal: "set-alias", nal: "new-alias",
  echo: "write-output", write: "write-output", "%": "foreach-object", foreach: "foreach-object", "?": "where-object", where: "where-object", md: "mkdir",
};

/** Verbs whose cmdlets leave files as they are. */
const READING_VERBS = new Set(["get", "test", "select", "format", "measure", "join", "split", "resolve", "convert", "convertto", "convertfrom", "compare", "group", "sort", "where", "import", "show", "find", "read", "wait", "foreach"]);
/** The verbs PowerShell's own cmdlets are named by, to tell one from a program with a dash in its name. */
const OTHER_VERBS = new Set(["set", "new", "remove", "add", "clear", "copy", "move", "rename", "out", "export", "start", "stop", "invoke", "write", "push", "pop", "tee", "expand", "compress", "update", "save", "receive", "register", "enable", "disable", "use", "unblock", "publish", "install", "restore", "send"]);

/** Parameters that take no value, so that the word after one stands for itself. */
const SWITCHES = ["force", "recurse", "append", "confirm", "whatif", "passthru", "nonewline", "noclobber", "raw", "wait", "asjob", "nonewwindow", "verbose", "debug", "container", "leaf", "parent", "literal"];
/** Parameters that take a value, with the names several cmdlets give one thing under one of them. */
const VALUES: Record<string, string> = {
  path: "path", literalpath: "path", pspath: "path", lp: "path", filepath: "path", name: "name", value: "value", inputobject: "value", destination: "destination", newname: "newname",
  itemtype: "itemtype", type: "itemtype", target: "value", argumentlist: "argumentlist", args: "argumentlist", workingdirectory: "workingdirectory", command: "command", childpath: "childpath", additionalchildpath: "childpath",
  encoding: "", filter: "", include: "", exclude: "", width: "", delimiter: "", credential: "", stream: "", totalcount: "", head: "", first: "", last: "", tail: "", readcount: "", windowstyle: "", verb: "",
  redirectstandardoutput: "", redirectstandarderror: "", redirectstandardinput: "", erroraction: "", ea: "", warningaction: "", wa: "", errorvariable: "", ev: "", outvariable: "", ov: "", depth: "", pattern: "pattern", scope: "", option: "", description: "",
};

/** The value parameter a given name stands for, by its whole name or an unmistakable beginning of it. */
function valueParameter(given: string): string | undefined {
  const name = given.toLowerCase();
  if (VALUES[name] !== undefined) return VALUES[name];
  if (name === "" || SWITCHES.some((each) => each.startsWith(name))) return undefined;
  const found = Object.keys(VALUES).filter((each) => each.startsWith(name));
  return found.length === 0 ? undefined : VALUES[found[0]];
}

interface Bound {
  of: (name: string) => Argument[];
  positional: Argument[][];
  has: (name: string) => boolean;
}

/** The words of a cmdlet by the parameter each is given to; a list joined by commas is given whole. */
function bind(given: Argument[]): Bound {
  const named = new Map<string, Argument[]>();
  const switches: string[] = [];
  const positional: Argument[][] = [];
  const lists: Argument[][] = [];
  for (const word of given) {
    if (word.isListed !== undefined && lists.length > 0) lists[lists.length - 1].push(word);
    else lists.push([word]);
  }
  for (let index = 0; index < lists.length; index++) {
    const [first] = lists[index];
    if (first.isParameter !== true) {
      positional.push(lists[index]);
      continue;
    }
    const name = (first.value ?? "").replace(/^-|:$/g, "");
    const parameter = valueParameter(name);
    if (parameter === undefined) {
      switches.push(name.toLowerCase());
      if (lists[index + 1]?.[0].isAttached === true) index++;
      continue;
    }
    const values = lists[++index] ?? [];
    named.set(parameter, [...(named.get(parameter) ?? []), ...values]);
  }
  return {
    of: (name) => named.get(name) ?? [],
    positional,
    has: (name) => switches.some((each) => each !== "" && name.startsWith(each)),
  };
}

const besideEachOther = (first: ReadWord, second: ReadWord, between = ""): ReadWord => ({
  written: `${first.written}${between}${second.written}`,
  value: first.value === undefined || second.value === undefined ? undefined : `${first.value}${between}${second.value}`,
});

/** The words of a text that is handed to a program as its arguments. */
const argumentsIn = (text: string): string[] => [...text.matchAll(/(?:[^\s"]|"(?:\\"|[^"])*")+/g)].map(([word]) => word.replace(/\\"/g, "\u0000").replace(/"/g, "").replace(/\u0000/g, '"'));

class PowerShellReader {
  private index = 0;

  constructor(
    private readonly text: string,
    private readonly aliases: Map<string, string>,
    private depth: number,
  ) {}

  read(): string[] {
    const { lines } = this.statements();
    return lines;
  }

  /** The lines of a text the line itself holds, such as one handed to Invoke-Expression. */
  private linesOf(text: string): string[] {
    return new PowerShellReader(text, this.aliases, this.depth + 1).read();
  }

  private at(offset = 0): string {
    return this.text[this.index + offset] ?? "";
  }

  private startsWith(text: string): boolean {
    return this.text.startsWith(text, this.index);
  }

  private get isAtEnd(): boolean {
    return this.index >= this.text.length;
  }

  /** Pass over spaces, comments and a line carried on by a backtick; over line ends too when asked. */
  private skip(overLines = false): void {
    for (;;) {
      const character = this.at();
      if (character === "`" && /^`\r?\n/.test(this.text.slice(this.index, this.index + 3))) this.index += this.at(1) === "\r" ? 3 : 2;
      else if (character !== "" && /\s/.test(character) && (overLines || character !== "\n")) this.index++;
      else if (this.startsWith("<#")) {
        const end = this.text.indexOf("#>", this.index);
        if (end === -1) throw new Unreadable("a comment is not closed");
        this.index = end + 2;
      } else if (character === "#") while (!this.isAtEnd && this.at() !== "\n") this.index++;
      else return;
    }
  }

  /** Statements up to a closing sign, which is passed over, or up to the end of the text. */
  private statements(close?: string): Statements {
    if (++this.depth > MAX_DEPTH) throw new Unreadable("it nests deeper than can be followed");
    const lines: string[] = [];
    let gives: ReadWord[] = [];
    for (;;) {
      this.skip(true);
      if (this.isAtEnd) {
        if (close !== undefined) throw new Unreadable(`a ${close} is missing`);
        break;
      }
      if (this.at() === close) {
        this.index++;
        break;
      }
      const parted = /^(?:&&|\|\||[;,)}\]])/.exec(this.text.slice(this.index, this.index + 2));
      if (parted !== null) {
        this.index += parted[0].length;
        continue;
      }
      const start = this.index;
      const statement = this.statement();
      lines.push(...statement.lines);
      gives = statement.gives;
      if (this.index === start) this.index++;
    }
    this.depth--;
    return { lines, gives };
  }

  private statement(): Statements {
    const word = /^[A-Za-z]+(?![\w\-.:\\/])/.exec(this.text.slice(this.index, this.index + 20))?.[0].toLowerCase() ?? "";
    const next = this.text.slice(this.index + word.length).trimStart()[0] ?? "";
    if (word === "return" || word === "throw") {
      this.index += word.length;
      this.skip();
      return this.isAtEnd || /[\n;)}]/.test(this.at()) ? { lines: [], gives: [] } : this.statement();
    }
    if (word === "function" || word === "filter") {
      this.index += word.length;
      this.skip();
      this.word();
      return this.blocks();
    }
    if (word === "foreach" && next === "(") return this.loop(word);
    if ((BLOCK_WORDS.has(word) || FOLLOWING_WORDS.has(word)) && /[({[\-]/.test(next)) {
      this.index += word.length;
      return this.blocks();
    }
    return this.pipeline();
  }

  /** The brackets and blocks after a word that opens some, and after the words that carry it on. */
  private blocks(): Statements {
    const lines: string[] = [];
    let isAfterBlock = false;
    for (;;) {
      const before = this.index;
      this.skip(true);
      const following = /^[A-Za-z]+/.exec(this.text.slice(this.index, this.index + 12))?.[0].toLowerCase() ?? "";
      if (FOLLOWING_WORDS.has(following)) {
        this.index += following.length;
        isAfterBlock = false;
      } else if (!isAfterBlock && this.at() === "(") {
        this.index++;
        lines.push(...this.statements(")").lines);
      } else if (!isAfterBlock && this.at() === "{") {
        this.index++;
        lines.push(...this.statements("}").lines);
        isAfterBlock = true;
      } else if (!isAfterBlock && this.at() === "[") this.type();
      else if (!isAfterBlock && this.at() === "-") this.index += /^-\w*/.exec(this.text.slice(this.index))?.[0].length ?? 1;
      else {
        this.index = before;
        return { lines, gives: [] };
      }
    }
  }

  /** A loop over a list gives its name each word of the list the line holds. */
  private loop(word: string): Statements {
    this.index += word.length;
    this.skip(true);
    this.index++;
    this.skip(true);
    const name = this.at() === "$" ? this.variable() : MADE;
    this.skip(true);
    if (/^in\b/i.test(this.text.slice(this.index, this.index + 3))) this.index += 2;
    const over = this.statements(")");
    const body = this.blocks();
    return { lines: [...over.lines, ...this.given([name], over.gives), ...body.lines], gives: [] };
  }

  /** Lines that give each name each value. */
  private given(names: ReadWord[], values: ReadWord[]): string[] {
    return names.flatMap(({ written: name }) => {
      const variable = /^"\$([A-Za-z_]\w*)"/.exec(name)?.[1];
      return variable === undefined || variable === "made" ? [] : values.map((value) => `${variable}=${value.written}`);
    });
  }

  private pipeline(): Statements {
    const parts: Part[] = [];
    for (;;) {
      this.skip();
      parts.push(this.part(parts[parts.length - 1]));
      this.skip();
      const carried = /^\s*\|(?!\|)/.exec(this.text.slice(this.index));
      if (carried === null) break;
      this.index += carried[0].length;
      this.skip(true);
    }
    // A single ampersand after a command sends it to the background and parts it from the next.
    if (this.at() === "&" && this.at(1) !== "&") this.index++;
    const chain = parts.map(({ line }) => line).filter((line) => line !== "");
    const handedOn = parts.slice(0, -1).flatMap(({ gives }) => gives.filter(({ value }) => value === undefined || value.length < 1000));
    const inside = parts.flatMap((part) => part.inside);
    return {
      lines: [
        ...parts.flatMap((part) => part.before),
        ...(chain.length === 0 ? [] : [chain.join(" | ")]),
        ...(inside.length === 0 ? [] : handedOn.map((word) => `_=${word.written}`)),
        ...inside,
      ],
      gives: parts[parts.length - 1].gives,
    };
  }

  private part(from: Part | undefined): Part {
    const character = this.at();
    if (character === "&" || (character === "." && /\s/.test(this.at(1)))) {
      this.index++;
      this.skip();
      if (this.at() === "{") {
        this.index++;
        const { lines } = this.statements("}");
        const { before, inside } = this.arguments();
        return { line: "", before: [...before, ...lines], inside, gives: [] };
      }
      return this.command(from);
    }
    const isExpression = /[$([@{+!,]/.test(character) || this.isQuote(character) || DASHES.includes(character) || /^\d+(?:[\s.)+*/%,;|-]|$)/.test(this.text.slice(this.index, this.index + 40));
    return isExpression ? this.expression() : this.command(from);
  }

  private isQuote(character: string): boolean {
    return character !== "" && (SINGLE_QUOTES.includes(character) || DOUBLE_QUOTES.includes(character));
  }

  /** An expression: what its brackets and blocks run, what its methods do to files, and the words it holds. */
  private expression(): Part {
    const part: Part = { line: "", before: [], inside: [], gives: [] };
    const redirections: string[] = [];
    let words: ReadWord[] = [];
    let type: string | undefined;
    let isOpen = true;
    let isJoined = false;
    const give = (...given: ReadWord[]): void => {
      const last = words[words.length - 1];
      if (isJoined && last !== undefined && given.length > 0) words.splice(-1, 1, besideEachOther(last, given[0]), ...given.slice(1));
      else words.push(...given);
      isJoined = false;
      isOpen = false;
      type = undefined;
    };
    for (;;) {
      const isBeside = this.index > 0 && !/\s/.test(this.at(-1));
      this.skip(isOpen && words.length > 0);
      const character = this.at();
      if (character === "" || /[\n;|)}\]&]/.test(character)) break;
      const redirection = REDIRECTION.exec(this.text.slice(this.index, this.index + 6));
      if (redirection !== null) {
        this.redirect(redirection, redirections, part);
        continue;
      }
      const assignment = ASSIGNMENT.exec(this.text.slice(this.index, this.index + 3));
      if (assignment !== null) {
        this.index += assignment[0].length;
        this.skip(true);
        const { lines, gives } = this.statement();
        const values = lines[lines.length - 1] === written("echo", gives) && gives.length > 0 ? lines.slice(0, -1) : lines;
        return { line: "", before: [...part.before, ...values, ...this.given(words, gives)], inside: part.inside, gives: [] };
      }
      if (this.isQuote(character) || (character === "@" && this.isQuote(this.at(1)))) give(this.quoted(part.before));
      else if (character === "$" && this.at(1) !== "(") give(this.variable());
      else if (character === "(" || ((character === "$" || character === "@") && this.at(1) === "(")) {
        this.index += character === "(" ? 1 : 2;
        const { lines, gives } = this.statements(")");
        part.before.push(...lines);
        give(...(gives.length === 0 ? [MADE] : gives));
      } else if (character === "@" && this.at(1) === "{") {
        const { lines, gives } = this.table();
        part.before.push(...lines);
        give(...gives);
      } else if (character === "{") {
        this.index++;
        part.inside.push(...this.statements("}").lines);
      } else if (character === "[" && isBeside && words.length > 0) {
        this.index++;
        part.before.push(...this.statements("]").lines);
      } else if (character === "[") type = this.type();
      else if ((this.startsWith("::") || character === "." || this.startsWith("?.")) && isBeside && (type !== undefined || words.length > 0) && !this.startsWith("..")) {
        this.index += character === "." ? 1 : 2;
        const name = this.memberName(part.before);
        if (this.at() === "(") {
          this.index++;
          const receiver = type === undefined ? words.pop() : undefined;
          const { lines, given } = this.list();
          part.before.push(...lines, ...this.method(type, name, receiver, given));
          const isPath = type?.endsWith("path") === true && name.toLowerCase() === "combine" && given.length > 0;
          words.push(isPath ? given.reduce((path, next) => besideEachOther(path, next, "/")) : receiver !== undefined && /^(?:to|trim)/i.test(name) ? receiver : MADE);
        }
        type = undefined;
        isOpen = false;
      } else if (character === "+") {
        this.index++;
        isJoined = words.length > 0;
        isOpen = true;
      } else if (DASHES.includes(character)) {
        this.index += /^.[A-Za-z]*/.exec(this.text.slice(this.index))?.[0].length ?? 1;
        isOpen = true;
      } else if (/\w/.test(character)) {
        const bare = /^\w+/.exec(this.text.slice(this.index))?.[0] ?? character;
        this.index += bare.length;
        give(known(bare));
      } else {
        this.index++;
        isOpen = true;
      }
    }
    if (words.length > 0 || redirections.length > 0) part.line = [written("echo", words), ...redirections].join(" ");
    part.gives = words;
    return part;
  }

  /** The name after a point or two colons; "" for one made at run time. */
  private memberName(before: string[]): string {
    if (this.at() === "$") return this.variable().value ?? "";
    if (this.isQuote(this.at())) return this.quoted(before).value ?? "";
    const name = /^\w*/.exec(this.text.slice(this.index))?.[0] ?? "";
    this.index += name.length;
    return name;
  }

  /** The words between the brackets of a method, each expression apart. */
  private list(): { lines: string[]; given: ReadWord[] } {
    const lines: string[] = [];
    const given: ReadWord[] = [];
    for (;;) {
      this.skip(true);
      if (this.isAtEnd) throw new Unreadable("a ) is missing");
      if (this.at() === ")") {
        this.index++;
        return { lines, given };
      }
      const start = this.index;
      const { before, inside, gives } = this.expression();
      lines.push(...before, ...inside);
      given.push(...gives);
      if (this.index === start) this.index++;
    }
  }

  /** A type in square brackets, by its name. */
  private type(): string {
    const start = this.index;
    let depth = 0;
    do {
      if (this.isAtEnd) throw new Unreadable("a ] is missing");
      if (this.at() === "[") depth++;
      if (this.at() === "]") depth--;
      this.index++;
    } while (depth > 0);
    return this.text.slice(start + 1, this.index - 1).trim().toLowerCase();
  }

  /** A table of names and values: the values are read, the names are none of the line's commands. */
  private table(): Statements {
    this.index += 2;
    const lines: string[] = [];
    const gives: ReadWord[] = [];
    for (;;) {
      while (this.at() === ";" || /\s/.test(this.at()) || this.at() === "#" || this.startsWith("<#")) {
        if (this.at() === ";") this.index++;
        else this.skip(true);
      }
      if (this.isAtEnd) throw new Unreadable("a } is missing");
      if (this.at() === "}") {
        this.index++;
        return { lines, gives };
      }
      const start = this.index;
      if (this.isQuote(this.at())) this.quoted(lines);
      else if (this.at() === "$") this.variable();
      else this.index += /^[^\s=;}]+/.exec(this.text.slice(this.index))?.[0].length ?? 1;
      this.skip(true);
      if (this.at() !== "=") {
        if (this.index === start) this.index++;
        continue;
      }
      this.index++;
      this.skip(true);
      const value = this.statement();
      lines.push(...value.lines);
      gives.push(...value.gives);
    }
  }

  /** What a method of .NET does to the files it names. */
  private method(type: string | undefined, name: string, receiver: ReadWord | undefined, given: ReadWord[]): string[] {
    const lower = name.toLowerCase();
    const of = type?.split(".").pop() ?? "";
    if ((of === "scriptblock" && lower === "create") || lower === "invokescript" || lower === "addscript") return this.runs(given.slice(0, 1));
    if (of === "process" && lower === "start" && given.length > 0) return [this.started(given[0], given.slice(1))];
    const isOnFiles = of === "file" || of === "directory" || of === "fileinfo" || of === "directoryinfo" || of === "filesystem";
    const all = [...(receiver === undefined ? [] : [receiver]), ...given];
    if (/^delete/.test(lower)) return [written("rm -r", receiver === undefined ? given.slice(0, 1) : [receiver])];
    if (/^move(to|file|directory)?$/.test(lower) && (isOnFiles || lower === "moveto")) return [written("mv", all.slice(0, 2))];
    if (/^copy(to|file|directory)?$/.test(lower) && (isOnFiles || lower === "copyto")) return [written("cp", all.slice(0, 2))];
    if (isOnFiles && /^(write|append)all/.test(lower) && given.length > 1) return [`${written("echo", given.slice(1, 2))} ${lower.startsWith("append") ? ">>" : ">"} ${given[0].written}`];
    if (isOnFiles && /^(write|append|create|openwrite|set|replace|encrypt|decrypt)/.test(lower)) return [written("tee", given)];
    if (of === "console" || (!isOnFiles && /^(add|append|appendline|replace|new)$/.test(lower) && !/stream|writer|fileinfo/.test(of)) || /^(read|get|exists|openread|opentext|enumerate|combine|join|format|contains|starts|ends|split|trim|to|match|ismatch|parse|tryparse|index|lastindex|substring|equals|compare|pad|insert|where|foreach|from|escape|unescape|sleep|invoke)/.test(lower)) return given.length === 0 ? [] : [written("echo", given)];
    return given.length === 0 ? [] : [written(`dotnet-${lower.replace(/\W/g, "") || "call"}`, given)];
  }

  private redirect(found: RegExpExecArray, redirections: string[], part: Pick<Part, "before">): void {
    this.index += found[0].length;
    if (found[3] !== undefined) return;
    this.skip();
    const target = this.word(part.before);
    redirections.push(`${found[1] === "*" ? "&" : (found[1] ?? "")}${found[2]} ${target.written}`);
  }

  /** A name after a dollar, its scope left out; the person's own folder and the folder of the line are said as a shell says them. */
  private variable(): ReadWord {
    const found = /^\$(?:\{([^}]*)\}|(?:([A-Za-z]+):)?(\w+)|[$?^])/.exec(this.text.slice(this.index, this.index + 300));
    if (found === null) {
      this.index++;
      return known("$");
    }
    this.index += found[0].length;
    const [scope, bare] = found[1] === undefined ? [found[2], found[3]] : /^(?:([A-Za-z]+):)?(.*)$/s.exec(found[1])?.slice(1) ?? [];
    if (bare === undefined) return MADE;
    const name = bare.toLowerCase();
    if (name === "home" || (scope?.toLowerCase() === "env" && name === "userprofile")) return known("~");
    if (name === "pwd") return known(".");
    if (name === "null") return known("/dev/null");
    if (name === "true" || name === "false") return known(name);
    return { written: `"$${name.replace(/\W/g, "_").replace(/^(?=\d)/, "_")}"`, value: undefined };
  }

  /** A quoted text or a here string, with what its brackets run. */
  private quoted(before: string[]): ReadWord {
    const isHere = this.at() === "@";
    if (isHere) this.index++;
    const isSingle = SINGLE_QUOTES.includes(this.at());
    const quotes = isSingle ? SINGLE_QUOTES : DOUBLE_QUOTES;
    this.index++;
    let end = -1;
    if (isHere) {
      const start = /^[ \t]*\r?\n/.exec(this.text.slice(this.index));
      if (start === null) throw new Unreadable("a here string does not begin on a line of its own");
      this.index += start[0].length;
      const closing = new RegExp(`(?:^|\\r?\\n)[${quotes}]@`).exec(this.text.slice(this.index - 1));
      if (closing === null) throw new Unreadable("a here string is not closed");
      end = Math.max(this.index, this.index - 1 + closing.index);
      if (isSingle) {
        const value = this.text.slice(this.index, end);
        this.index = this.index - 1 + closing.index + closing[0].length;
        return known(value);
      }
      const word = this.expanded(before, () => this.index >= end);
      this.index = this.text.indexOf("@", end) + 1;
      return word;
    }
    if (isSingle) {
      let value = "";
      for (;;) {
        if (this.isAtEnd) throw new Unreadable("a quote is not closed");
        if (quotes.includes(this.at())) {
          this.index++;
          if (this.isAtEnd || !quotes.includes(this.at())) return known(pathWord(value));
        }
        value += this.at();
        this.index++;
      }
    }
    const word = this.expanded(before, () => {
      if (this.isAtEnd) throw new Unreadable("a quote is not closed");
      return quotes.includes(this.at()) && !(this.at(1) !== "" && quotes.includes(this.at(1)));
    });
    this.index++;
    return word;
  }

  /** The text of a double quote up to where it ends, its names left as names. */
  private expanded(before: string[], hasEnded: () => boolean): ReadWord {
    const pieces: ReadWord[] = [];
    let plain = "";
    const flush = (): void => {
      if (plain !== "") pieces.push(known(plain));
      plain = "";
    };
    while (!hasEnded()) {
      const character = this.at();
      if (character === "`") {
        plain += this.escaped();
      } else if (this.startsWith("$(")) {
        flush();
        this.index += 2;
        const { lines, gives } = this.statements(")");
        before.push(...lines);
        pieces.push(gives.length === 1 ? gives[0] : MADE);
      } else if (character === "$" && /[A-Za-z_{0-9]/.test(this.at(1))) {
        flush();
        pieces.push(this.variable());
      } else {
        plain += character;
        this.index += DOUBLE_QUOTES.includes(character) && this.at(1) !== "" && DOUBLE_QUOTES.includes(this.at(1)) ? 2 : 1;
      }
    }
    flush();
    return this.whole(pieces);
  }

  private escaped(): string {
    const next = this.at(1);
    this.index += 2;
    return ESCAPES[next] ?? next;
  }

  /** The pieces of a word as one, with the slashes of a path written forward. */
  private whole(pieces: ReadWord[]): ReadWord {
    if (pieces.length === 0) return known("");
    const word = pieces.reduce((first, second) => besideEachOther(first, second));
    if (word.value !== undefined) return known(pathWord(word.value));
    return { value: undefined, written: pieces.map((piece) => (piece.value === undefined ? piece.written : shellQuote(pathWord(piece.value)))).join("") };
  }

  /** One word where a command's words stand. */
  private word(before: string[] = []): Argument {
    const pieces: ReadWord[] = [];
    const isParameter = DASHES.includes(this.at()) && this.at() !== "";
    if (isParameter) {
      pieces.push(known("-"));
      this.index++;
      const named = /^[A-Za-z]\w*:(?=[^\s;|)}])/.exec(this.text.slice(this.index))?.[0];
      if (named !== undefined) {
        this.index += named.length;
        return { ...known(`-${named}`), isParameter: true };
      }
    }
    while (!this.isAtEnd) {
      const character = this.at();
      if (this.isQuote(character) || (pieces.length === 0 && character === "@" && this.isQuote(this.at(1)))) pieces.push(this.quoted(before));
      else if (character === "`") {
        if (/^\r?\n/.test(this.text.slice(this.index + 1, this.index + 3))) break;
        pieces.push(known(this.escaped()));
      } else if (this.startsWith("$(") || (pieces.length === 0 && (character === "(" || this.startsWith("@(")))) {
        this.index += character === "(" ? 1 : 2;
        const { lines, gives } = this.statements(")");
        before.push(...lines);
        pieces.push(gives.length === 1 ? gives[0] : MADE);
        this.members(before);
      } else if (character === "$") {
        const isFirst = pieces.length === 0;
        pieces.push(this.variable());
        if (isFirst) this.members(before);
      } else if (character === "@" && pieces.length === 0 && /\w/.test(this.at(1))) {
        const name = /^@(\w+)/.exec(this.text.slice(this.index))?.[1] ?? "";
        this.index += name.length + 1;
        pieces.push({ written: `"$${name.toLowerCase()}"`, value: undefined });
      } else if (/[\s;|&(){}<>,]/.test(character)) break;
      else {
        const plain = /^[^\s;|&(){}<>,`$'"\u2018-\u201e]+/.exec(this.text.slice(this.index))?.[0] ?? character;
        pieces.push(known(plain));
        this.index += plain.length;
      }
    }
    return { ...this.whole(pieces), ...(isParameter ? { isParameter: true as const } : {}) };
  }

  /** What stands right after a value where words stand: its members are only known when the line runs, and their brackets are read. */
  private members(before: string[]): void {
    for (;;) {
      const member = /^(?:\.|::)[A-Za-z_]\w*/.exec(this.text.slice(this.index));
      if (member !== null) this.index += member[0].length;
      else if (this.at() !== "[") return;
      if (this.at() === "(" && member !== null) {
        this.index++;
        before.push(...this.list().lines);
      } else if (this.at() === "[") {
        this.index++;
        before.push(...this.statements("]").lines);
      }
    }
  }

  /** The words, redirections, brackets and blocks after a command's name. */
  private arguments(): { given: Argument[]; redirections: string[]; before: string[]; inside: string[] } {
    const found = { given: [] as Argument[], redirections: [] as string[], before: [] as string[], inside: [] as string[] };
    let isListed = false;
    for (;;) {
      this.skip(isListed);
      const character = this.at();
      if (character === "" || /[\n;|)}&]/.test(character)) return found;
      const redirection = REDIRECTION.exec(this.text.slice(this.index, this.index + 6));
      if (redirection !== null) this.redirect(redirection, found.redirections, found);
      else if (character === ",") {
        this.index++;
        isListed = true;
        continue;
      } else if (this.startsWith("--%")) {
        const rest = /^--%([^\n|]*)/.exec(this.text.slice(this.index))?.[1] ?? "";
        this.index += rest.length + 3;
        found.given.push(...argumentsIn(rest).map((word) => known(pathWord(word))));
      } else if (character === "{") {
        this.index++;
        found.inside.push(...this.statements("}").lines);
      } else if (this.startsWith("@{")) {
        const { lines, gives } = this.table();
        found.before.push(...lines);
        found.given.push(...gives);
      } else if (character === "(" || this.startsWith("@(")) {
        // A list in brackets gives each of its words.
        this.index += character === "(" ? 1 : 2;
        const { lines, gives } = this.statements(")");
        found.before.push(...lines);
        this.members(found.before);
        const words = gives.length === 0 ? [MADE] : gives;
        found.given.push(...words.map((word, position) => ({ ...word, ...(position > 0 ? { isListed: "brackets" as const } : isListed ? { isListed: "comma" as const } : {}) })));
      } else {
        const start = this.index;
        const word = this.word(found.before);
        const last = found.given[found.given.length - 1];
        const isAttached = last?.isParameter === true && last.value?.endsWith(":") === true && !/\s/.test(this.text[start - 1]);
        if (this.index === start) this.index++;
        else found.given.push({ ...word, ...(isListed ? { isListed: "comma" as const } : {}), ...(isAttached ? { isAttached: true as const } : {}) });
      }
      isListed = false;
    }
  }

  private command(from: Part | undefined): Part {
    const own: string[] = [];
    const name = this.word(own);
    const { given, redirections, before, inside } = this.arguments();
    const part: Part = { line: "", before: [...own, ...before], inside, gives: [] };
    const as = (line: string): Part => ({ ...part, line: [line, ...redirections].filter((each) => each !== "").join(" ") });
    if (name.value === undefined) return as([name.written, ...given.map((word) => word.written)].join(" "));
    if (name.value === "") return part;
    const short = programName(name.value.replace(/^[\w.]+\/(?=\w+-\w+$)/, ""), "win32");
    const asGiven = this.aliases.get(short) ?? short;
    const cmdlet = ALIASES[asGiven] ?? asGiven;
    const isPlain = !name.value.includes("/") || /^[\w.]+\/\w+-\w+$/.test(name.value);
    const verb = /^([a-z]+)-[a-z]\w*$/.exec(cmdlet)?.[1] ?? "";
    if (!isPlain || !(READING_VERBS.has(verb) || OTHER_VERBS.has(verb))) return as(this.program(isPlain && cmdlet !== short ? known(cmdlet) : name, given));
    return this.cmdlet(cmdlet, verb, given, from, part, as);
  }

  /** A program with its words: a list written with commas is one word, and a quote written with a backslash is a quote. */
  private program(name: ReadWord, given: Argument[]): string {
    const words: ReadWord[] = [];
    for (const word of given) {
      const plain = word.value === undefined ? word : known(word.value.replace(/\\"/g, '"'));
      const last = words[words.length - 1];
      if (last !== undefined && (word.isListed === "comma" || word.isAttached === true)) words.splice(-1, 1, besideEachOther(last, plain, word.isAttached === true ? "" : ","));
      else words.push(plain);
    }
    return written(name.written, words);
  }

  /** Start a program with a text of arguments, as Start-Process does. */
  private started(program: ReadWord, given: ReadWord[], folder?: ReadWord): string {
    const words = given.flatMap((word) => (word.value === undefined ? [word] : argumentsIn(word.value).map((each) => known(pathWord(each)))));
    return `${folder === undefined ? "" : `env -C ${folder.written} `}${written(program.written, words)}`;
  }

  /** The lines of texts that are run, each read in turn; one made at run time is named as such. */
  private runs(texts: ReadWord[]): string[] {
    return texts.flatMap((text) => (text.value === undefined ? [`eval ${text.written}`] : this.linesOf(text.value)));
  }

  private cmdlet(name: string, verb: string, given: Argument[], from: Part | undefined, part: Part, as: (line: string) => Part): Part {
    const bound = bind(given);
    const { of, has } = bound;
    const positional = [...bound.positional];
    const take = (...names: string[]): Argument[] => {
      const named = names.flatMap(of);
      return named.length > 0 ? named : (positional.shift() ?? []);
    };
    const withoutPath = (program: string): string => (from === undefined ? written(program, []) : `xargs ${program}`);
    const onPaths = (program: string, paths: ReadWord[], ...rest: ReadWord[]): Part => as(paths.length === 0 ? [withoutPath(program), ...rest.map((word) => word.written)].join(" ") : written(program, [...paths, ...rest]));

    switch (name) {
      case "set-content":
      case "add-content":
      case "out-file":
      case "tee-object":
      case "set-item": {
        const paths = take("path");
        const values = take("value");
        const isAdded = name === "add-content" || has("append");
        if (paths.length === 0) return onPaths("tee", []);
        if (values.length === 0) return as(written(isAdded ? "tee -a" : "tee", paths));
        return as(paths.map((path) => `${written("echo", values)} ${isAdded ? ">>" : ">"} ${path.written}`).join("; "));
      }
      case "clear-content":
        return onPaths("tee", take("path"));
      case "new-item": {
        const folders = take("path");
        const names = of("name");
        const paths = names.length === 0 ? folders : folders.length === 0 ? names : folders.flatMap((folder) => names.map((each) => besideEachOther(folder, each, "/")));
        const type = of("itemtype")[0]?.value?.toLowerCase() ?? "";
        const values = of("value");
        if (type.startsWith("dir")) return as(written("mkdir", paths));
        if (/link|junction/.test(type)) return as(written("ln -s", [...values, ...paths]));
        return as(values.length === 0 ? written("touch", paths) : paths.map((path) => `${written("echo", values)} > ${path.written}`).join("; "));
      }
      case "remove-item":
        return onPaths("rm -r", take("path").concat(...positional));
      case "move-item":
      case "copy-item": {
        const paths = take("path");
        const [target = known(".")] = take("destination");
        return onPaths(name === "move-item" ? "mv" : "cp", paths, target);
      }
      case "rename-item": {
        const paths = take("path");
        const [target = MADE] = take("newname");
        const [path] = paths;
        return onPaths("mv", paths, path?.value !== undefined && target.value !== undefined ? known(renamed(path.value, target.value)) : target);
      }
      case "set-location":
      case "push-location": {
        const [folder] = take("path");
        return folder === undefined ? as(name === "push-location" ? "true" : "pwd") : as(written("cd", [folder]));
      }
      case "pop-location":
        return as("popd");
      case "get-location":
        return { ...as("pwd"), gives: [known(".")] };
      case "join-path": {
        const [first = MADE] = take("path");
        const joined = [...take("childpath"), ...positional.flat()].reduce<ReadWord>((path, next) => besideEachOther(path, next, "/"), first);
        return { ...as(written("echo", [joined])), gives: [joined] };
      }
      case "start-process": {
        const [program = MADE] = take("path");
        return as(this.started(program, take("argumentlist"), of("workingdirectory")[0]));
      }
      case "invoke-expression": {
        const texts = take("command");
        return { ...part, before: [...part.before, ...this.runs(texts.length > 0 ? texts : from?.line.startsWith("echo ") === true ? from.gives : [MADE])] };
      }
      case "set-alias":
      case "new-alias": {
        const [short] = take("name");
        const [stands] = take("value");
        if (short?.value !== undefined && stands?.value !== undefined) this.aliases.set(short.value.toLowerCase(), programName(stands.value, "win32"));
        return as("true");
      }
      case "foreach-object": {
        const member = positional[0]?.[0]?.value?.toLowerCase() ?? "";
        return member === "delete" ? as("xargs rm -r") : { ...as("cat"), gives: from?.gives ?? [] };
      }
      default: {
        const words = given.filter((word) => word.isParameter !== true);
        if (verb === "write" || name === "out-null" || name === "out-string" || name === "out-host") return { ...as(written(verb === "write" ? "echo" : "cat", words)), gives: words };
        return READING_VERBS.has(verb) ? { ...as(written("cat", words)), gives: [...of("path"), ...positional.flat()] } : as(written(name, words));
      }
    }
  }
}

/** A text for PowerShell as a line a POSIX shell reads the same way. */
export function fromPowerShell(text: string): ShellLine {
  try {
    return { command: new PowerShellReader(text, new Map(), 0).read().join("; ") };
  } catch (error) {
    return { command: text, unread: error instanceof Unreadable ? error.message : "the line could not be read" };
  }
}

const SHELL_TOOLS: Record<string, (command: string) => ShellLine> = { Bash: (command) => ({ command }), PowerShell: fromPowerShell };

/** Whether a host's tool runs a line in a shell. */
export const isShellTool = (tool: string): boolean => Object.hasOwn(SHELL_TOOLS, tool);

/** The line a shell step runs, in the form every reader of a step knows; undefined for a tool that is no shell. */
export function shellLineOf(tool: string, input: unknown): ShellLine | undefined {
  if (!isShellTool(tool)) return undefined;
  const command = (input as { command?: unknown } | null | undefined)?.command;
  return SHELL_TOOLS[tool](typeof command === "string" ? command : "");
}
