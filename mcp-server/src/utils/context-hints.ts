// ---------------------------------------------------------------------------
// Context Hints — pattern-based resource matching from project.md hints
// ---------------------------------------------------------------------------

export interface ContextHintRule {
  pattern: string;
  resource: string | null;
  confidence: "certain" | "likely" | "skip";
  reason: string;
}

export interface ContextHint {
  resource: string;
  confidence: "certain" | "likely";
  reason: string;
  matchedPattern: string;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const RULE_RE =
  /^-\s*`([^`]+)`\s*(?:→|->)\s*(.+?)\s*\|\s*confidence:\s*(\w+)\s*\|\s*reason:\s*(.+)$/;

/**
 * Extract context hint rules from a markdown string.
 * Looks for a `## Context Hints` section and parses bullet lines.
 */
export function extractContextHints(markdown: string): ContextHintRule[] {
  const sections = markdown.split(/^## /m);
  let body = "";
  for (const section of sections) {
    if (section.startsWith("Context Hints")) {
      body = section.replace(/^Context Hints\s*\n/, "").trim();
      break;
    }
  }
  if (!body) return [];

  const rules: ContextHintRule[] = [];
  for (const line of body.split("\n")) {
    const m = line.trim().match(RULE_RE);
    if (!m) continue;
    const [, pattern, rawResource, rawConfidence, reason] = m;
    const resource = rawResource.trim().startsWith("(") ? null : rawResource.trim();
    const confidence = rawConfidence.trim() as ContextHintRule["confidence"];
    rules.push({ pattern, resource, confidence, reason: reason.trim() });
  }
  return rules;
}

// ---------------------------------------------------------------------------
// Pattern matching
// ---------------------------------------------------------------------------

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Convert a glob-like pattern into a matcher function.
 *
 * - Trailing `/**` patterns use prefix match
 * - Interior `**` wildcards are converted to regex
 * - No wildcards means exact match
 */
export function patternToMatcher(pattern: string): (filePath: string) => boolean {
  // Interior wildcards take priority (e.g. `foo/**/bar/**`)
  const hasInterior = pattern.replace(/\/\*\*$/, "").includes("*");
  if (hasInterior) {
    // Split on `**/` and `**`, build regex parts
    let regexStr = "^";
    const parts = pattern.split(/(\*\*\/|\*\*|\*)/);
    for (const part of parts) {
      if (part === "**/") {
        regexStr += "(.*/)?";
      } else if (part === "**") {
        regexStr += ".*";
      } else if (part === "*") {
        regexStr += "[^/]*";
      } else {
        regexStr += escapeRegex(part);
      }
    }
    regexStr += "$";
    const re = new RegExp(regexStr);
    return (f) => re.test(f);
  }

  // Trailing /** only (no interior wildcards) — prefix match
  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -3);
    return (f) => f.startsWith(prefix + "/") || f === prefix;
  }

  // No wildcards — exact match
  return (f) => f === pattern;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const CONFIDENCE_RANK: Record<string, number> = {
  certain: 2,
  likely: 1,
  skip: 0,
};

/**
 * Match a list of file paths against context hint rules.
 * Returns deduplicated, sorted ContextHint results.
 */
export function matchContextHints(
  files: string[],
  rules: ContextHintRule[],
): ContextHint[] {
  const matchers = rules.map((r) => ({
    rule: r,
    match: patternToMatcher(r.pattern),
  }));

  // resource → best hint so far
  const best = new Map<string, ContextHint>();

  for (const file of files) {
    for (const { rule, match } of matchers) {
      if (rule.confidence === "skip" || rule.resource === null) continue;
      if (!match(file)) continue;

      const existing = best.get(rule.resource);
      if (!existing) {
        best.set(rule.resource, {
          resource: rule.resource,
          confidence: rule.confidence as "certain" | "likely",
          reason: rule.reason,
          matchedPattern: rule.pattern,
        });
        continue;
      }

      const newRank = CONFIDENCE_RANK[rule.confidence] ?? 0;
      const oldRank = CONFIDENCE_RANK[existing.confidence] ?? 0;
      if (
        newRank > oldRank ||
        (newRank === oldRank && rule.pattern.length > existing.matchedPattern.length)
      ) {
        best.set(rule.resource, {
          resource: rule.resource,
          confidence: rule.confidence as "certain" | "likely",
          reason: rule.reason,
          matchedPattern: rule.pattern,
        });
      }
    }
  }

  return Array.from(best.values()).sort((a, b) => {
    const ra = CONFIDENCE_RANK[a.confidence] ?? 0;
    const rb = CONFIDENCE_RANK[b.confidence] ?? 0;
    return rb - ra;
  });
}
