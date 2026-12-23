import type { ChangeLine } from "../utils/repository-change.js";

export type PieceKind = "comment" | "string" | "keyword" | "number" | "plain";

export interface Piece {
  kind: PieceKind;
  text: string;
}

interface StringForm {
  open: string;
  close: string;
  escapes: boolean;
  multiline: boolean;
}

interface Language {
  lineComments: string[];
  blockComments: Array<[open: string, close: string]>;
  strings: StringForm[];
  keywords: Set<string>;
  /** A line comment marker counts only at the start of a line or after a space, as in shell and YAML. */
  commentAfterSpace?: boolean;
  /** A quote mark opens text only at the start of a line or after a space or an opening mark, as in YAML, where words hold apostrophes. */
  quoteAfterSpace?: boolean;
  /** Template text with expressions inside it, and patterns between slashes. */
  script?: boolean;
  atRules?: boolean;
  markup?: boolean;
  markdown?: boolean;
}

type State =
  | null
  | { kind: "comment"; close: string }
  | { kind: "string"; form: StringForm }
  | { kind: "fence" }
  | { kind: "tag" };

const words = (list: string): Set<string> => new Set(list.split(" "));
const quote = (mark: string, multiline = false): StringForm => ({ open: mark, close: mark, escapes: true, multiline });

const SCRIPT_KEYWORDS = words(
  "const let var function async await return if else for while do of in new import export from default type interface extends implements class static public private protected readonly enum namespace declare abstract as typeof instanceof void delete throw try catch finally switch case break continue yield super this true false null undefined",
);
const PYTHON_KEYWORDS = words(
  "def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield global nonlocal async await None True False assert del",
);
const SHELL_KEYWORDS = words("if then else elif fi for while until do done case esac in function select return exit local export readonly set unset source true false");

const SCRIPT: Language = {
  lineComments: ["//"],
  blockComments: [["/*", "*/"]],
  strings: [quote('"'), quote("'")],
  keywords: SCRIPT_KEYWORDS,
  script: true,
};

const LANGUAGES: Record<string, Language> = {
  script: SCRIPT,
  json: { lineComments: [], blockComments: [], strings: [quote('"')], keywords: words("true false null") },
  html: { lineComments: [], blockComments: [["<!--", "-->"]], strings: [quote('"'), quote("'")], keywords: new Set(), markup: true },
  css: { lineComments: [], blockComments: [["/*", "*/"]], strings: [quote('"'), quote("'")], keywords: words("important"), atRules: true },
  scss: { lineComments: ["//"], blockComments: [["/*", "*/"]], strings: [quote('"'), quote("'")], keywords: words("important"), atRules: true },
  python: {
    lineComments: ["#"],
    blockComments: [],
    strings: [quote('"""', true), quote("'''", true), quote('"'), quote("'")],
    keywords: PYTHON_KEYWORDS,
  },
  shell: { lineComments: ["#"], blockComments: [], strings: [quote('"'), quote("'")], keywords: SHELL_KEYWORDS, commentAfterSpace: true },
  yaml: { lineComments: ["#"], blockComments: [], strings: [quote('"'), quote("'")], keywords: words("true false null yes no"), commentAfterSpace: true, quoteAfterSpace: true },
  markdown: { lineComments: [], blockComments: [], strings: [], keywords: new Set(), markdown: true },
};

const BY_EXTENSION: Record<string, string> = {
  ts: "script", tsx: "script", mts: "script", cts: "script", js: "script", jsx: "script", mjs: "script", cjs: "script",
  json: "json", html: "html", htm: "html", css: "css", scss: "scss", py: "python",
  sh: "shell", bash: "shell", zsh: "shell", yml: "yaml", yaml: "yaml", md: "markdown", markdown: "markdown",
};

export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? null : (BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null);
}

const isWordStart = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
const isDigit = (code: number): boolean => code >= 48 && code <= 57;
const isWordPart = (code: number): boolean => isWordStart(code) || isDigit(code);
const isSpace = (code: number): boolean => code === 32 || code === 9;

// Backslash skips the next character, so an escaped closer does not end the text; each character is visited once.
function findClose(text: string, from: number, form: StringForm): number {
  for (let at = from; at < text.length; at++) {
    if (form.escapes && text.charCodeAt(at) === 92) at++;
    else if (text.startsWith(form.close, at)) return at + form.close.length;
  }
  return -1;
}

const LONGEST_PATTERN = 500;
const WORDS_BEFORE_PATTERN = words("return typeof case in of delete void throw new do else yield await instanceof");
const MARKS_BEFORE_DIVISION = new Set([...")]}\"'`./<"]);
const MARKS_BEFORE_QUOTE = new Set([..." \t[{(,"]);

// A slash divides after a value and opens a pattern anywhere else; what stands before it on the line tells which.
function opensPattern(text: string, slash: number): boolean {
  let before = slash - 1;
  while (before >= 0 && isSpace(text.charCodeAt(before))) before--;
  if (before < 0) return true;
  if (!isWordPart(text.charCodeAt(before))) return !MARKS_BEFORE_DIVISION.has(text[before]);
  let from = before;
  while (from > 0 && isWordPart(text.charCodeAt(from - 1))) from--;
  return WORDS_BEFORE_PATTERN.has(text.slice(from, before + 1));
}

function patternEnd(text: string, slash: number): number {
  const limit = Math.min(text.length, slash + LONGEST_PATTERN);
  let inClass = false;
  for (let at = slash + 1; at < limit; at++) {
    const code = text.charCodeAt(at);
    if (code === 92) at++;
    else if (code === 91) inClass = true;
    else if (code === 93) inClass = false;
    else if (code === 47 && !inClass) {
      let end = at + 1;
      while (isWordStart(text.charCodeAt(end))) end++;
      return end;
    }
  }
  return -1;
}

type Emit = (kind: PieceKind, from: number, to: number) => void;

class Scanner {
  private state: State = null;
  private inTemplate = false;
  /** One count of open braces for each expression open inside template text, the innermost last. */
  private readonly expressions: number[] = [];
  constructor(private readonly language: Language) {}

  /** Template text from its opening mark, or from where a line goes on, to its end or the next expression. */
  private scanTemplate(text: string, from: number, inside: number, emit: Emit): number {
    for (let at = inside; at < text.length; at++) {
      const code = text.charCodeAt(at);
      if (code === 92) at++;
      else if (code === 96) {
        this.inTemplate = false;
        emit("string", from, at + 1);
        return at + 1;
      } else if (code === 36 && text.charCodeAt(at + 1) === 123) {
        this.inTemplate = false;
        this.expressions.push(0);
        emit("string", from, at + 2);
        return at + 2;
      }
    }
    this.inTemplate = true;
    emit("string", from, text.length);
    return text.length;
  }

  /** Where scanning goes on after a mark only scripts have, or null when there is none here. */
  private scanScript(text: string, at: number, emit: Emit): number | null {
    const code = text.charCodeAt(at);
    const innermost = this.expressions.length - 1;
    if (code === 96) return this.scanTemplate(text, at, at + 1, emit);
    if (code === 123 && innermost >= 0) {
      this.expressions[innermost]++;
      return at + 1;
    }
    if (code === 125 && innermost >= 0) {
      if (this.expressions[innermost] === 0) {
        this.expressions.pop();
        return this.scanTemplate(text, at, at + 1, emit);
      }
      this.expressions[innermost]--;
      return at + 1;
    }
    if (code === 47 && opensPattern(text, at)) {
      const end = patternEnd(text, at);
      if (end > 0) {
        emit("string", at, end);
        return end;
      }
    }
    return null;
  }

  scan(text: string): Piece[] {
    const pieces: Piece[] = [];
    let plainFrom = 0;
    const emit: Emit = (kind, from, to) => {
      if (from > plainFrom) pieces.push({ kind: "plain", text: text.slice(plainFrom, from) });
      pieces.push({ kind, text: text.slice(from, to) });
      plainFrom = to;
    };
    const finish = (): Piece[] => {
      if (plainFrom < text.length) pieces.push({ kind: "plain", text: text.slice(plainFrom) });
      return pieces;
    };
    let at = 0;
    if (this.language.markdown) return this.scanMarkdown(text, emit, finish);
    if (this.state?.kind === "comment" || this.state?.kind === "string") {
      const form = this.state.kind === "string" ? this.state.form : { open: "", close: this.state.close, escapes: false, multiline: true };
      const end = findClose(text, 0, form);
      if (end < 0) {
        emit(this.state.kind, 0, text.length);
        return finish();
      }
      emit(this.state.kind, 0, end);
      this.state = null;
      at = end;
    }
    const { language } = this;
    while (at < text.length) {
      if (this.inTemplate) {
        at = this.scanTemplate(text, at, at, emit);
        continue;
      }
      const code = text.charCodeAt(at);
      if (this.state?.kind === "tag") {
        const form = language.strings.find((candidate) => text.startsWith(candidate.open, at));
        if (form !== undefined) {
          const end = findClose(text, at + form.open.length, form);
          emit("string", at, end < 0 ? text.length : end);
          at = end < 0 ? text.length : end;
        } else if (code === 62) {
          this.state = null;
          at++;
        } else at++;
        continue;
      }
      const comment = language.lineComments.find((marker) => text.startsWith(marker, at));
      if (comment !== undefined && (!language.commentAfterSpace || at === 0 || isSpace(text.charCodeAt(at - 1)))) {
        emit("comment", at, text.length);
        at = text.length;
        continue;
      }
      const block = language.blockComments.find(([open]) => text.startsWith(open, at));
      if (block !== undefined) {
        const closeAt = text.indexOf(block[1], at + block[0].length);
        if (closeAt < 0) {
          emit("comment", at, text.length);
          this.state = { kind: "comment", close: block[1] };
          at = text.length;
        } else {
          emit("comment", at, closeAt + block[1].length);
          at = closeAt + block[1].length;
        }
        continue;
      }
      if (language.markup && code === 60) {
        const next = text.charCodeAt(at + 1);
        const nameFrom = next === 47 ? at + 2 : at + 1;
        if (isWordStart(text.charCodeAt(nameFrom))) {
          let nameTo = nameFrom;
          while (isWordPart(text.charCodeAt(nameTo)) || text.charCodeAt(nameTo) === 45) nameTo++;
          emit("keyword", nameFrom, nameTo);
          this.state = { kind: "tag" };
          at = nameTo;
          continue;
        }
        at++;
        continue;
      }
      if (language.script) {
        const next = this.scanScript(text, at, emit);
        if (next !== null) {
          at = next;
          continue;
        }
      }
      if (!language.markup && (!language.quoteAfterSpace || at === 0 || MARKS_BEFORE_QUOTE.has(text[at - 1]))) {
        const form = language.strings.find((candidate) => text.startsWith(candidate.open, at));
        if (form !== undefined) {
          const end = findClose(text, at + form.open.length, form);
          if (end < 0) {
            emit("string", at, text.length);
            if (form.multiline) this.state = { kind: "string", form };
            at = text.length;
          } else {
            emit("string", at, end);
            at = end;
          }
          continue;
        }
      }
      if (language.atRules && code === 64 && isWordStart(text.charCodeAt(at + 1))) {
        let end = at + 1;
        while (isWordPart(text.charCodeAt(end)) || text.charCodeAt(end) === 45) end++;
        emit("keyword", at, end);
        at = end;
      } else if (isWordStart(code)) {
        let end = at + 1;
        while (isWordPart(text.charCodeAt(end))) end++;
        if (language.keywords.has(text.slice(at, end))) emit("keyword", at, end);
        at = end;
      } else if (isDigit(code)) {
        let end = at + 1;
        while (isWordPart(text.charCodeAt(end)) || text.charCodeAt(end) === 46) end++;
        emit("number", at, end);
        at = end;
      } else at++;
    }
    return finish();
  }

  private scanMarkdown(text: string, emit: Emit, finish: () => Piece[]): Piece[] {
    const fence = text.trimStart().startsWith("```");
    if (fence || this.state?.kind === "fence") {
      if (text !== "") emit("string", 0, text.length);
      if (fence) this.state = this.state?.kind === "fence" ? null : { kind: "fence" };
      return finish();
    }
    if (/^#{1,6}\s/.test(text)) {
      emit("keyword", 0, text.length);
      return finish();
    }
    for (let at = text.indexOf("`"); at >= 0; ) {
      const end = text.indexOf("`", at + 1);
      if (end < 0) break;
      emit("string", at, end + 1);
      at = text.indexOf("`", end + 1);
    }
    return finish();
  }
}

const plainLine = (text: string): Piece[] => (text === "" ? [] : [{ kind: "plain", text }]);

/**
 * The pieces of each line with their kind, chosen by the file's name. Text before and after the change
 * is followed apart, so a comment that ends in a removed line does not colour the added lines.
 * The pieces of a line joined give the line, and each line is read once from start to end.
 */
export function colourLines(path: string, lines: Array<Pick<ChangeLine, "kind" | "text">>): Piece[][] {
  const name = languageOf(path);
  if (name === null) return lines.map((line) => plainLine(line.text));
  const language = LANGUAGES[name];
  const earlier = new Scanner(language);
  const later = new Scanner(language);
  return lines.map((line) => {
    if (line.kind === "removed") return earlier.scan(line.text);
    if (line.kind === "added") return later.scan(line.text);
    earlier.scan(line.text);
    return later.scan(line.text);
  });
}
