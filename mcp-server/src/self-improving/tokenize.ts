const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "are", "was",
  "use", "used", "using", "when", "what", "which", "your", "you", "skill",
]);

/** Tokenize text into lowercase keywords (length > 2, no stopwords), deduped. */
export function tokenize(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token));
  return [...new Set(tokens)];
}
