import { readingsOf } from "./names.js";

const MARKER = /^\s*(?:[-*+>]|#+|\d+[.)])\s+/;

/** The capitalised words that do not begin a sentence, which is where a name nobody listed can be seen. */
export function capitalisedInside(texts: readonly string[], listed: readonly string[]): string[] {
  // Also as escapes are meant, so that a name written behind a written line end is seen.
  texts = texts.map((text) => readingsOf(text).at(-1)?.text ?? text);
  const known = new Set(listed.flatMap((entry) => entry.toLowerCase().split(/\s+/)));
  const found = new Set<string>();
  for (const text of texts) {
    let ended = true;
    for (const line of text.replace(/(?:PERSON|EMAIL|PHONE|ACCOUNT|LINK)_\d+/g, " ").split("\n")) {
      const marker = MARKER.exec(line)?.[0] ?? "";
      const rest = line.slice(marker.length);
      for (const match of rest.matchAll(/(?<![\p{L}\p{M}\p{N}_])\p{Lu}[\p{L}\p{M}'’-]+(?![\p{N}_])/gu)) {
        const before = rest.slice(0, match.index).replace(/[\s"'“”‘’«»([{*_`~]+$/u, "");
        const begins = before === "" ? marker !== "" || ended : /[.!?…|]$/.test(before);
        if (!begins && !known.has(match[0].toLowerCase())) found.add(match[0]);
      }
      // A line that only wraps a sentence begins none.
      ended = line.trim() === "" || /[.!?…:|]\s*$/.test(line);
    }
  }
  return [...found];
}
