/** How a text of the records is taken apart into words, and which forms count as the same word. It loads nothing, since a hook reads it on every message. */

export const STOP_WORDS: ReadonlySet<string> = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "has", "have", "had", "was",
  "were", "does", "did", "what", "which", "who", "whom", "how", "why", "when", "where", "this",
  "that", "these", "those", "with", "from", "into", "about", "there", "their", "them", "they",
  "its", "our", "your", "than", "then", "also", "just", "only", "more", "much", "many", "some",
  "should", "would", "could", "will", "shall", "may", "might", "must", "being", "been", "here",
  "mean", "means", "still", "yet", "very", "one", "per", "out", "use", "used",
]);

/** Fold case and accents, then split into alphanumeric tokens. */
export function tokens(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== "");
}

const SPELLINGS: readonly (readonly [RegExp, string])[] = [
  [/isation$/, "ization"],
  [/is(e|ing|ed|es)$/, "iz$1"],
  [/(?<=...)our$/, "or"],
  [/licence/, "license"],
];

/** The form a word shares with its plural, its -ing and its -ed, and with its other English spelling. */
export function stem(token: string): string {
  let word = SPELLINGS.reduce((spelled, [ending, other]) => (spelled.length > 5 ? spelled.replace(ending, other) : spelled), token);
  if (word.length < 4 || /^\d/.test(word)) return word;
  word = word.length > 4 ? word.replace(/ies$/, "y") : word;
  if (/[^sui]s$/.test(word)) word = word.slice(0, -1);
  const bare = word.replace(/(?:ing|(?<!e)ed)$/, "");
  if (bare !== word && bare.length >= 3 && /[aeiouy]/.test(bare)) word = bare.replace(/([bdfgmnprt])\1$/, "$1");
  return word.length > 3 ? word.replace(/e$/, "").replace(/(?<=[^aeiou])y$/, "i") : word;
}
