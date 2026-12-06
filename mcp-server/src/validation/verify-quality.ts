/**
 * Verify-quality predicate.
 *
 * A task's `verify` field is meant to be a runnable command, not prose. Zod only
 * checks it is non-empty; this distinguishes an executable command ("npm test --
 * foo") from a natural-language instruction ("make sure it works"). Used by both
 * the validate detect engine and the create-plan gate.
 *
 * The heuristic is deliberately structural rather than exhaustive: a command
 * either leads with a known runner/binary, uses shell operators, invokes a path
 * (./x, dir/bin), or reads like an imperative command line; prose leads with a
 * natural-language phrase or reads as a sentence.
 */

export interface VerifyQualityResult {
  runnable: boolean;
  reason: string;
}

/** Common command leads seen in this repo's plans and typical stacks. */
const KNOWN_COMMANDS = new Set([
  "npm", "npx", "pnpm", "yarn", "node", "deno", "bun",
  "python", "python3", "pytest", "pip", "ruff", "mypy",
  "cargo", "rustc", "go", "java", "mvn", "gradle",
  "ng", "vite", "jest", "vitest", "tsc", "eslint", "prettier",
  "make", "bash", "sh", "zsh", "cd", "ls", "cat", "grep", "rg",
  "find", "test", "curl", "wget", "git", "docker", "kubectl",
  "echo", "diff", "sed", "awk", "sort", "head", "tail", "wc",
]);

/** Phrases that mark natural-language prose rather than a command. */
const PROSE_LEADS = /^(make sure|ensure|verify that|verifies that|check that|confirm that|confirm |it should|the |all |each |this |should |that |when )/i;

/** Shell operators / redirections that imply an actual command line. */
const SHELL_OPERATORS = /(\s&&\s|\s\|\|\s|\s\|\s|;\s|\s>\s|\s>>\s|\$\()/;

export function assessVerify(verify: string): VerifyQualityResult {
  // Strip a leading shell negation ("! grep ...") before inspecting the lead.
  const trimmed = verify.trim().replace(/^!\s*/, "");

  if (trimmed === "") {
    return { runnable: false, reason: "verify is empty" };
  }

  if (SHELL_OPERATORS.test(trimmed)) {
    return { runnable: true, reason: "contains shell operators (command pipeline)" };
  }

  if (PROSE_LEADS.test(trimmed)) {
    return { runnable: false, reason: "reads as prose (natural-language lead)" };
  }

  const firstToken = trimmed.split(/\s+/)[0];

  if (firstToken.startsWith("./") || firstToken.startsWith("/") || firstToken.includes("/")) {
    return { runnable: true, reason: "invokes an executable path" };
  }

  if (KNOWN_COMMANDS.has(firstToken)) {
    return { runnable: true, reason: `leads with a known command (${firstToken})` };
  }

  // A single bare token that looks like a binary name (no spaces, no sentence
  // punctuation) is treated as runnable; anything with sentence-like prose is not.
  const looksLikeSentence = /\s/.test(trimmed) && /[.!?]$/.test(trimmed);
  if (!/\s/.test(trimmed) && /^[a-z][\w-]*$/.test(firstToken)) {
    return { runnable: true, reason: "bare command token" };
  }
  if (looksLikeSentence) {
    return { runnable: false, reason: "reads as a sentence (prose)" };
  }

  return {
    runnable: false,
    reason: `unrecognized lead "${firstToken}" — not a known command or path`,
  };
}

/**
 * Apply the runnable-command predicate to a plan's invariants list, returning
 * one entry-named failure per prose invariant (empty when all are runnable).
 * Same gate as task verifies — an invariant that can't run can't hold a line.
 */
export function assessInvariants(invariants: string[]): string[] {
  const failures: string[] = [];
  for (const [index, invariant] of invariants.entries()) {
    const assessment = assessVerify(invariant);
    if (!assessment.runnable) {
      failures.push(`invariants[${index}] "${invariant}": ${assessment.reason}`);
    }
  }
  return failures;
}
