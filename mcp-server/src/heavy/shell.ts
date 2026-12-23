/**
 * Just enough of shell syntax to find the simple commands in a command line: quoting, the list and
 * pipe operators, and redirections. Anything beyond that (command substitution, subshells, here
 * documents) makes the line unparseable, and callers treat an unparseable line as not theirs to
 * judge.
 */

export interface ShellWord {
  /** The word with its quoting removed. */
  text: string;
  /** Offsets of the word in the command line, quotes included. */
  start: number;
  end: number;
}

export interface ShellSegment {
  /** The command's words, redirections left out. */
  words: ShellWord[];
  /** The operator that ends this segment, or null for the last one. */
  operator: string | null;
}

const OPERATORS = ["&&", "||", "|&", ";;", "|", ";", "&", "\n"];

function isRedirection(text: string): boolean {
  return /^(\d*|&)(>>?|<)(&\d*-?)?/.test(text);
}

/** A redirection operator standing alone takes the next word as its target. */
function redirectionTakesTarget(text: string): boolean {
  return /^(\d*|&)(>>?|<)$/.test(text);
}

export function parseShell(command: string): ShellSegment[] | null {
  const segments: ShellSegment[] = [];
  let words: ShellWord[] = [];
  let skipTarget = false;
  let index = 0;

  const pushWord = (word: ShellWord, raw: string): void => {
    if (skipTarget) {
      skipTarget = false;
      return;
    }
    if (isRedirection(raw)) {
      skipTarget = redirectionTakesTarget(raw);
      return;
    }
    words.push(word);
  };

  while (index < command.length) {
    const character = command[index];
    if (character === " " || character === "\t" || (character === "\\" && command[index + 1] === "\n")) {
      index += character === "\\" ? 2 : 1;
      continue;
    }
    if (character === "#") {
      while (index < command.length && command[index] !== "\n") index++;
      continue;
    }
    const operator = OPERATORS.find((candidate) => command.startsWith(candidate, index));
    if (operator !== undefined && !(operator === "&" && command[index + 1] === ">")) {
      if (skipTarget) return null;
      if (words.length > 0) segments.push({ words, operator });
      words = [];
      index += operator.length;
      continue;
    }
    if (character === "(" || character === ")" || character === "`" || command.startsWith("<<", index)) return null;

    const start = index;
    let text = "";
    while (index < command.length) {
      const current = command[index];
      if (current === " " || current === "\t" || current === "\n") break;
      if (current === ";" || current === "|" || current === "(" || current === ")") break;
      if (current === "&" && !/[<>]$/.test(text) && !(text === "" && command[index + 1] === ">")) break;
      if (current === "`" || command.startsWith("$(", index) || command.startsWith("<<", index)) return null;
      if (current === "'") {
        const close = command.indexOf("'", index + 1);
        if (close === -1) return null;
        text += command.slice(index + 1, close);
        index = close + 1;
        continue;
      }
      if (current === '"') {
        index++;
        while (index < command.length && command[index] !== '"') {
          // In double quotes a backslash before any other character stays, as in a path of Windows.
          if (command[index] === "\\" && /[$`"\\\n]/.test(command[index + 1] ?? "")) {
            if (command[index + 1] !== "\n") text += command[index + 1];
            index += 2;
            continue;
          }
          if (command[index] === "`" || command.startsWith("$(", index)) return null;
          text += command[index];
          index++;
        }
        if (index >= command.length) return null;
        index++;
        continue;
      }
      if (current === "\\" && index + 1 < command.length) {
        text += command[index + 1];
        index += 2;
        continue;
      }
      text += current;
      index++;
    }
    const raw = command.slice(start, index);
    pushWord({ text, start, end: index }, raw);
  }
  if (skipTarget) return null;
  if (words.length > 0) segments.push({ words, operator: null });
  return segments;
}

/** Split a command line into argv lists, or null when it cannot be parsed. */
export function shellCommands(command: string): string[][] | null {
  const segments = parseShell(command);
  return segments === null ? null : segments.map((segment) => segment.words.map((word) => word.text));
}

/** Quote a word for a POSIX shell only when it needs it. */
export function shellQuote(word: string): string {
  if (word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}
