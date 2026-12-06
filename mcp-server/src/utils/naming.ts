/**
 * Naming helpers shared across the workflow tools.
 *
 * Kebab-case is the canonical slug form for project names, spec/plan filenames
 * and milestone names. `KEBAB_CASE` is the single source of truth for the
 * pattern (previously duplicated in create-spec/create-plan), and
 * `toKebabCase` normalizes a free-form descriptive phrase into a valid slug so
 * an operator can name a milestone from a description like "Automate the
 * history ledger" → "automate-the-history-ledger".
 */

/** Canonical kebab-case slug pattern: lowercase alphanumerics joined by single hyphens. */
export const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** True when the value is already a valid kebab-case slug. */
export function isKebabCase(value: string): boolean {
  return KEBAB_CASE.test(value);
}

/**
 * Normalize a descriptive phrase into a valid kebab-case slug:
 * lowercase, non-alphanumerics collapsed to single hyphens, leading/trailing
 * hyphens trimmed. An already-valid slug is returned unchanged. Returns an
 * empty string when nothing usable remains (caller decides how to handle that).
 */
export function toKebabCase(phrase: string): string {
  return phrase
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
