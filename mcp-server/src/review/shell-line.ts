/**
 * A shell line read as its commands, as far as evidence needs: what joins them, what each redirects to
 * and the text of its here-documents. The guard's reader gives up on those, so it is not used here.
 */

export type Joint = "" | "&&" | "||" | "|" | ";" | "&" | "\n";

export interface LineCommand {
  words: string[];
  /** The files its redirections write. */
  redirected: string[];
  /** A redirection gives it something to read in place of what comes down a pipe. */
  isFed: boolean;
  /** The text of its here-documents. */
  documents: string[];
  /** What joins it to the command before, and where that stands in the line. */
  joint: Joint;
  at: number;
}

export interface Line {
  commands: LineCommand[];
  /** The line ends by putting itself in the background. */
  background: boolean;
}

const JOINTS: readonly [string, Joint][] = [["&&", "&&"], ["||", "||"], ["|&", "|"], [";;", ";"], ["|", "|"], [";", ";"], ["&", "&"], ["\n", "\n"]];

/** Where the text closing what opens at the position ends, or the end of the line. */
function endOf(line: string, from: number, closing: string): number {
  const found = line.indexOf(closing, from);
  return found < 0 ? line.length : found;
}

export function readLine(line: string): Line {
  const commands: LineCommand[] = [];
  const fresh = (joint: Joint, at: number): LineCommand => ({ words: [], redirected: [], isFed: false, documents: [], joint, at });
  let command = fresh("", 0);
  let word: string | null = null;
  let target: "written" | "read" | "end" | null = null;
  const ends: { end: string; of: LineCommand }[] = [];
  const add = (text: string): void => void (word = (word ?? "") + text);
  const finishWord = (): void => {
    if (word === null) return;
    if (target === "written") command.redirected.push(word);
    else if (target === "end") ends.push({ end: word, of: command });
    else if (target === null) command.words.push(word);
    word = null;
    target = null;
  };
  const isEmpty = (): boolean => command.words.length + command.redirected.length + command.documents.length === 0 && ends.every((entry) => entry.of !== command);

  let at = 0;
  /** The bodies of the here-documents begun on the line that ends here. */
  const readDocuments = (): void => {
    for (const { end, of } of ends.splice(0)) {
      const body: string[] = [];
      while (at < line.length) {
        const stop = endOf(line, at, "\n");
        const row = line.slice(at, stop);
        at = stop + 1;
        if (row.trim() === end) break;
        body.push(row);
      }
      of.documents.push(body.join("\n"));
    }
  };

  while (at < line.length) {
    const character = line[at];
    if (character === "\\") {
      if (line[at + 1] !== "\n") add(line[at + 1] ?? "");
      at += 2;
    } else if (character === "'") {
      const stop = endOf(line, at + 1, "'");
      add(line.slice(at + 1, stop));
      at = stop + 1;
    } else if (character === '"') {
      add("");
      for (at += 1; at < line.length && line[at] !== '"'; at += 1) {
        if (line[at] === "\\" && '"\\$`\n'.includes(line[at + 1] ?? " ")) at += 1;
        add(line[at]);
      }
      at += 1;
    } else if (character === "`" || line.startsWith("$(", at)) {
      let stop = at + 2;
      if (character === "`") stop = endOf(line, at + 1, "`") + 1;
      else for (let depth = 1; stop < line.length && depth > 0; stop += 1) depth += line[stop] === "(" ? 1 : line[stop] === ")" ? -1 : 0;
      add(line.slice(at, stop));
      at = stop;
    } else if (character === "#" && word === null) {
      at = endOf(line, at, "\n");
    } else if (" \t\r()".includes(character)) {
      finishWord();
      at += 1;
    } else {
      const redirection = /^(&>>?|>>|>\||>&|>|<<<|<<-?|<)/.exec(line.slice(at))?.[0];
      const joint = redirection === undefined ? JOINTS.find(([text]) => line.startsWith(text, at)) : undefined;
      if (redirection !== undefined) {
        // A number written against the sign names the stream and is no word of the command.
        if (word !== null && /^\d+$/.test(word)) word = null;
        finishWord();
        if (redirection.startsWith("<")) command.isFed = true;
        at += redirection.length;
        const stream = redirection === ">&" ? /^\s*(\d+|-)/.exec(line.slice(at))?.[0] : undefined;
        if (stream !== undefined) at += stream.length;
        else target = redirection.includes(">") ? "written" : redirection.startsWith("<<") && redirection !== "<<<" ? "end" : "read";
      } else if (joint !== undefined) {
        finishWord();
        const [text, name] = joint;
        const from = at;
        at += text.length;
        if (!isEmpty()) {
          commands.push(command);
          command = fresh(name, from);
        }
        if (name === "\n") readDocuments();
      } else {
        add(character);
        at += 1;
      }
    }
  }
  finishWord();
  const trailing = isEmpty();
  if (!trailing) commands.push(command);
  return { commands, background: trailing && command.joint === "&" };
}
