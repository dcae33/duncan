/**
 * In-task code-quality gate (FR-004). Greps a task's files for the anti-pattern
 * tokens a project declares in its project.md Conventions section. Scoped to the
 * task's files only — never a global project scan — and advisory: it reports
 * matches with file:line for human review before a task is marked done.
 *
 * `scanFiles` is pure (takes file contents, does no IO) so it's testable and the
 * caller controls which files are read. The CLI `quality-gate` command reads the
 * task's files and passes their content here.
 */

import type { AntiPattern, LearnedConvention } from "./stack-rules.js";

export interface QualityFinding {
  file: string;
  line: number;
  token: string;
  description: string;
  excerpt: string;
}

export interface FileContent {
  path: string;
  content: string;
}

/** Build a matcher for a token: word-boundary for bare words, literal otherwise. */
function matcherFor(token: string): (line: string) => boolean {
  if (/^\w+$/.test(token)) {
    const wordRegex = new RegExp(`\\b${token}\\b`);
    return (line) => wordRegex.test(line);
  }
  return (line) => line.includes(token);
}

/**
 * Scan the given files for the declared anti-pattern tokens. Returns one finding
 * per matching line/token. Only the files passed in are inspected.
 */
export function scanFiles(files: FileContent[], antiPatterns: AntiPattern[]): QualityFinding[] {
  const findings: QualityFinding[] = [];

  const matchers = antiPatterns.flatMap((antiPattern) =>
    antiPattern.tokens.map((token) => ({ token, description: antiPattern.description, match: matcherFor(token) })),
  );
  if (matchers.length === 0) return findings;

  for (const file of files) {
    const lines = file.content.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      for (const matcher of matchers) {
        if (matcher.match(line)) {
          findings.push({
            file: file.path,
            line: index + 1,
            token: matcher.token,
            description: matcher.description,
            excerpt: line.trim().slice(0, 100),
          });
        }
      }
    }
  }
  return findings;
}

export interface ConventionGateResult {
  /** file:line findings from the token-bearing learned conventions (FR-002). */
  findings: QualityFinding[];
  /** Advisory review-reminders — every learned convention, never blocking (FR-003). */
  reviewReminders: string[];
}

/**
 * Apply the learned conventions to a task's files. Two complementary layers:
 *  - token-bearing conventions are mapped onto the anti-pattern shape and run
 *    through the same `scanFiles` matcher (reused, not forked) into file:line
 *    findings — a concrete instance of a rule's token proxy;
 *  - every convention, prose-only and token-bearing alike, is returned as an
 *    advisory review-reminder — the full prose rule for the agent/operator to
 *    judge the files against. A token-bearing convention intentionally appears
 *    in both channels. No cap or relevance filter; pure, no IO.
 */
export function scanConventions(
  files: FileContent[],
  conventions: LearnedConvention[],
): ConventionGateResult {
  const scannable: AntiPattern[] = conventions
    .filter((convention) => convention.tokenBearing)
    .map((convention) => ({ description: convention.description, tokens: convention.tokens }));
  return {
    findings: scanFiles(files, scannable),
    reviewReminders: conventions.map((convention) => convention.description),
  };
}
