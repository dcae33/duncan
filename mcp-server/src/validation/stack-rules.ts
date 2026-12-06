/**
 * Stack rules parsed from a project's `project.md` — operator-owned, never
 * hardcoded per stack. Adding support for a new stack means editing project.md,
 * not this file.
 *
 * - **Commands** (from `## Commands`) drive stack-appropriate verify suggestions.
 * - **Anti-patterns** (from `## Conventions` lines mentioning "anti-pattern")
 *   drive the in-task quality gate; the greppable tokens are the backtick-quoted
 *   substrings on those lines.
 * - **Stack** text (from `## Stack`) is captured for context.
 */

export interface DeclaredCommand {
  label: string;
  command: string;
}

export interface AntiPattern {
  description: string;
  /** Greppable tokens (backtick-quoted, word-ish, length >= 3). */
  tokens: string[];
}

export interface StackRules {
  stackText: string;
  commands: DeclaredCommand[];
  antiPatterns: AntiPattern[];
}

/** Extract the body of a `## Heading` section up to the next `## ` heading. */
export function sectionBody(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return "";
  const body: string[] = [];
  for (let index = start + 1; index < lines.length; index++) {
    if (/^##\s/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body.join("\n").trim();
}

/** Backtick-quoted tokens on a line that are usable as grep targets. */
function greppableTokens(line: string): string[] {
  const tokens: string[] = [];
  for (const match of line.matchAll(/`([^`]+)`/g)) {
    const token = match[1].trim();
    // Skip pure punctuation / too-generic short tokens (e.g. `!`, `as`).
    if (token.length >= 3 && /\w/.test(token)) tokens.push(token);
  }
  return tokens;
}

export function parseStackRules(projectMd: string): StackRules {
  const stackText = sectionBody(projectMd, "Stack");

  const commands: DeclaredCommand[] = [];
  for (const rawLine of sectionBody(projectMd, "Commands").split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("-")) continue;
    const commandMatch = line.match(/`([^`]+)`/);
    if (!commandMatch) continue;
    const command = commandMatch[1].trim();
    // Label is the text before a colon, if any (e.g. "Tests: `npm test`").
    const labelMatch = line.replace(/^-\s*/, "").match(/^([^:`]+):/);
    commands.push({ label: labelMatch ? labelMatch[1].trim() : "", command });
  }

  const antiPatterns: AntiPattern[] = [];
  for (const rawLine of sectionBody(projectMd, "Conventions").split("\n")) {
    if (!/anti-pattern/i.test(rawLine)) continue;
    antiPatterns.push({ description: rawLine.trim(), tokens: greppableTokens(rawLine) });
  }

  return { stackText, commands, antiPatterns };
}

/**
 * Suggest a stack-appropriate verify command from the project's declared
 * Commands — preferring a test command, then build, then the first declared.
 * Returns null when no commands are declared. No stack name is hardcoded; the
 * suggestion is whatever the operator declared in project.md.
 */
export interface LearnedConvention {
  /** Bullet text with inline provenance comments stripped, for display/reminders. */
  description: string;
  /** Backtick-quoted greppable tokens the convention names (may be empty). */
  tokens: string[];
  /** True when the convention names at least one greppable token (scannable). */
  tokenBearing: boolean;
}

/** Strip inline HTML provenance comments (`<!-- source: …; dedup-key: … -->`). */
function stripProvenance(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").trim();
}

/**
 * Parse the `## Learned Conventions` section of the repo conventions file into
 * one entry per bullet — the self-improving loop's convention-rule producer
 * writes there, and this makes it a consumed input. Only that section is read;
 * the merged human IT-standards content above it is never inspected. Each entry
 * is classified token-bearing (names a backtick-quoted greppable token, reusing
 * the same length>=3 word-ish rule as project anti-patterns) or prose-only. A
 * missing file or missing section yields zero entries with no error.
 */
export function parseLearnedConventions(conventionsMd: string): LearnedConvention[] {
  const body = sectionBody(conventionsMd, "Learned Conventions");
  if (!body) return [];

  const conventions: LearnedConvention[] = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue; // bullets only; the section's intro prose is ignored
    const tokens = greppableTokens(line); // provenance carries no backticks, so it adds no tokens
    const description = stripProvenance(line.replace(/^-\s*/, ""));
    if (!description) continue;
    conventions.push({ description, tokens, tokenBearing: tokens.length > 0 });
  }
  return conventions;
}

export function suggestVerify(rules: StackRules): string | null {
  const byKeyword = (keyword: string) =>
    rules.commands.find(
      (entry) =>
        entry.label.toLowerCase().includes(keyword) || entry.command.toLowerCase().includes(keyword),
    );
  const test = byKeyword("test");
  if (test) return test.command;
  const build = byKeyword("build");
  if (build) return build.command;
  return rules.commands[0]?.command ?? null;
}
