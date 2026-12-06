/**
 * Design-token adherence: literal values in an implementation that a token already holds.
 *
 * Value comparison, nothing more. No browser, no rendering, no model — a hardcoded `#B8014C` either
 * matches a token's resolved value or it does not, and that question is answerable by reading text.
 * Keeping the common case free is the whole point: a check that costs model tokens to run would
 * recreate the problem it exists to solve.
 *
 * Reuses `QualityFinding` so adherence results travel the same file:line path as anti-pattern and
 * convention findings, and appear in the same report rather than in a second one the reader has to
 * remember to look at.
 *
 * What is deliberately not reported: a literal with no corresponding token. Introducing a token is a
 * design decision, and a check that flagged every unmatched colour would produce a list nobody reads,
 * which costs more than the misses. The inverse — a token no implementation uses — is a design-system
 * hygiene signal rather than an implementation defect, and belongs to the design system, not here.
 */

import type { QualityFinding, FileContent } from "../validation/quality-gate.js";
import { ROOT_SCOPE, indexByResolvedValue, normalizeTokenValue } from "./tokens.js";
import type { TokenRecord, TokenScope } from "./tokens.js";

/** Distinct telemetry source, so design adherence stays separable from convention findings. */
export const ADHERENCE_SOURCE = "design-adherence";

/**
 * Value shapes worth comparing. Colours and dimensions are where a design system's tokens actually
 * live and where hardcoding is both common and consequential.
 *
 * Bare integers and unitless numbers are excluded on purpose: `z-index: 10` or `flex: 1` would match
 * a spacing token by coincidence, and coincidental matches are how a checker loses its reader.
 */
const VALUE_PATTERNS: readonly RegExp[] = [
  /#[0-9a-fA-F]{3,8}\b/g,
  /\brgba?\([^)]*\)/g,
  /\bhsla?\([^)]*\)/g,
  /\b\d*\.?\d+(?:px|rem|em)\b/g,
];

/**
 * Which CSS properties each dimension token family legitimately applies to.
 *
 * Matching on value alone is not enough. A font-size token and a height both hold `1.5rem`, so a
 * value-only match suggests `var(--text-headline-sm)` for `min-height` — arithmetically true and
 * semantically nonsense. Against a real frontend, 61% of value-only suggestions were of that kind.
 *
 * The constraint is keyed by **family**, not by property, and that direction matters. Families are a
 * small closed set this design system defines; CSS properties are open-ended. Keying by property
 * means every property nobody thought to list falls through unconstrained, which measured barely
 * better than no constraint at all — the worst offenders were `min-height`, `height` and `width`,
 * none of which any sensible allowlist would have thought to include.
 *
 * Colours and every unlisted family stay unconstrained: a colour token is interchangeable across
 * `color`, `background` and `border-color`, so restricting it would lose real findings for no gain.
 */
const PROPERTIES_BY_FAMILY: Readonly<Record<string, readonly string[]>> = {
  text: ["font-size", "line-height", "font"],
  radius: [
    "border-radius",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-left-radius",
    "border-bottom-right-radius",
  ],
  // `spacing` is deliberately absent. It is a general rem ramp in this design system, and using a
  // spacing step for an icon's width or a small translate is correct practice rather than a
  // mismatch. Constraining it to padding and margin would reject real findings.
};

/**
 * The family segment of a token name: `--text-body-lg` is `text`.
 *
 * Exported because a design system's fundamental families are declared in these terms. One definition
 * of what a family is, or the declaration and the check drift into disagreeing about it.
 */
export function familyOf(tokenName: string): string {
  return tokenName.replace(/^--/, "").split("-")[0] ?? "";
}

/** Every family the given tokens populate, so a declaration can be checked against what exists. */
export function familiesInTokens(tokens: readonly TokenRecord[]): string[] {
  return [...new Set(tokens.map((token) => familyOf(token.name)))].sort();
}

/** The CSS property a literal sits on, read from its own line. */
function propertyOn(line: string): string | null {
  const match = line.match(/(?:^|[;{])\s*([a-z-]+)\s*:/);
  return match?.[1] ?? null;
}

/**
 * Whether a token may be suggested for the property the literal appears on.
 *
 * A constrained family with an unreadable property is rejected rather than allowed. Inline styles in
 * template strings defeat the property read, and on the measured corpus those cases were wrong far
 * more often than right — a missed finding costs less than a suggestion that discredits the report.
 */
function isCompatible(token: TokenRecord, property: string | null, isDimension: boolean): boolean {
  if (!isDimension) return true;
  const allowed = PROPERTIES_BY_FAMILY[familyOf(token.name)];
  if (!allowed) return true;
  if (!property) return false;
  return allowed.includes(property);
}

/** Lines that cannot contain an implementation literal worth reporting. */
function isSkippable(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return true;
  // A custom property declaration is the design system defining a value, not an implementation
  // hardcoding one. Scanning those would report every token as a violation of itself.
  if (trimmed.startsWith("--")) return true;
  return false;
}

export interface AdherenceOptions {
  /** Theme scope whose values are compared. Defaults to the design system's default scope. */
  readonly scope?: TokenScope;
  /**
   * Token names never suggested, even on an exact value match. Aliases resolve to the same value as
   * the token they point at, so an unfiltered report suggests several names for one literal.
   */
  readonly preferShortestName?: boolean;
  /**
   * Restrict the comparison to these token families. Absent means every family, which is the default
   * and today's behaviour.
   *
   * Used by exploratory UI work, which is held to the design system's fundamentals while the project's
   * own conventions are deliberately set aside. The restriction applies before the value index is
   * built rather than to the findings afterwards: an excluded family should cost nothing to skip, and
   * a later reader who found findings being discarded would reasonably try to surface them again.
   */
  readonly families?: readonly string[];
}

/**
 * Compare literal values in the given files against a design system's tokens.
 *
 * Pure: reads nothing beyond the file contents handed to it, exactly as `scanFiles` does.
 */
export function scanTokenAdherence(
  files: readonly FileContent[],
  tokens: readonly TokenRecord[],
  options: AdherenceOptions = {},
): QualityFinding[] {
  const scope = options.scope ?? ROOT_SCOPE;
  const considered = options.families
    ? tokens.filter((token) => options.families!.includes(familyOf(token.name)))
    : tokens;
  const index = indexByResolvedValue(considered, scope);
  if (index.size === 0) return [];

  const findings: QualityFinding[] = [];

  for (const file of files) {
    const lines = file.content.split("\n");

    for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
      const line = lines[lineNumber]!;
      if (isSkippable(line)) continue;

      const seenOnLine = new Set<string>();

      for (const pattern of VALUE_PATTERNS) {
        pattern.lastIndex = 0;
        for (const match of line.matchAll(pattern)) {
          const literal = match[0];
          const key = normalizeTokenValue(literal);
          if (seenOnLine.has(key)) continue;

          const holders = index.get(key);
          if (!holders || holders.length === 0) continue;

          const isDimension = /(?:px|rem|em)$/.test(literal);
          const compatible = holders.filter((token) =>
            isCompatible(token, propertyOn(line), isDimension),
          );
          if (compatible.length === 0) continue;

          seenOnLine.add(key);
          const suggestion = chooseToken(compatible, options);
          findings.push({
            file: file.path,
            line: lineNumber + 1,
            token: literal,
            description:
              `Hardcoded ${literal} — the design system holds this value as ` +
              `var(${suggestion.name})` +
              (suggestion.comment ? ` (${suggestion.comment})` : ""),
            excerpt: line.trim(),
          });
        }
      }
    }
  }

  return findings;
}

/**
 * Pick which token to name when several hold the same value.
 *
 * Prefers a semantic alias over the ramp step it points at: `--cta` says why a value is being used
 * where `--primary-50` only says which step it is, and a suggestion that explains intent is the one
 * worth acting on. Falls back to declaration order, which puts the ramp definition first.
 */
function chooseToken(holders: readonly TokenRecord[], options: AdherenceOptions): TokenRecord {
  if (options.preferShortestName) {
    return [...holders].sort((left, right) => left.name.length - right.name.length)[0]!;
  }
  const alias = holders.find((token) => token.raw.includes("var("));
  return alias ?? holders[0]!;
}
