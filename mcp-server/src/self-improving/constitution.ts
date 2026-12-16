import { AUTONOMY_CONFIG_PATH } from "./autonomy.js";
import { type Proposal } from "./proposal.js";

/**
 * Constitution protection.
 *
 * The self-improving loop must never rewrite its own guardrails. The files that
 * define how it proposes, what autonomy it has, how it confirms before persisting,
 * and how it reflects are *constitution* — they change only through the deliberate
 * spec → plan → review flow, never via an autonomous proposal.
 *
 * Phase-0 contract only: this declares the protected set and the check. Producers
 * and the approval surface call the check; nothing here applies or blocks behavior
 * on its own yet.
 */

/**
 * Repo-relative paths the loop may never target. Entries ending in "/" are
 * directories (everything beneath them is protected). Future files (the
 * confirm-before-persist module, the reflection skill) are listed now so they
 * are born protected.
 */
export const CONSTITUTION_FILES: readonly string[] = [
  // The single proposal schema — the shape of every proposal.
  "mcp-server/src/self-improving/proposal.ts",
  // Per-type autonomy config (operator-owned).
  AUTONOMY_CONFIG_PATH,
  // Routing + gating + constitution itself are part of the contract surface.
  "mcp-server/src/self-improving/routing.ts",
  "mcp-server/src/self-improving/gating.ts",
  "mcp-server/src/self-improving/constitution.ts",
  // Confirm-before-persist logic (built in a later phase; protected from birth).
  "mcp-server/src/self-improving/persist.ts",
  // The reflection skill that drives the loop.
  ".claude/skills/reflect/",
  // Memory compaction: the one path that persists without per-item approval, and what bounds it.
  "mcp-server/src/memory/compact.ts",
  "mcp-server/src/memory/scan.ts",
  "domains/it/playbooks/compact-memory/",
  ".claude/skills/compact-memory/",
  // What holds the rules: their modules, the hook's entry and the rules the product ships.
  "mcp-server/src/rules/",
  ".claude/hooks/rules-guard.sh",
  "mcp-server/dist-hooks/rules-guard.mjs",
  ".claude/hooks/rules-after.sh",
  "mcp-server/dist-hooks/rules-after.mjs",
  ".claude/hooks/rules-turn.sh",
  "mcp-server/dist-hooks/rules-turn.mjs",
  "mcp-server/dist-hooks/commit-message.mjs",
  "domains/it/rules/",
];

/** Normalize a target path: strip a leading "./" and any leading slash. */
function normalize(target: string): string {
  return target.replace(/^\.\//, "").replace(/^\/+/, "");
}

/**
 * Whether a target path is constitution-protected. A target matches when it
 * equals a protected file, or falls under a protected directory entry, or when
 * a protected path ends the target or a folder of it (tolerating absolute paths).
 */
export function isConstitutionTarget(target: string): boolean {
  const normalizedTarget = normalize(target);
  return CONSTITUTION_FILES.some((entry) => {
    if (entry.endsWith("/")) {
      // An install keeps the engine under engine/{version}/, so a folder counts wherever it sits.
      return normalizedTarget === entry.slice(0, -1) || normalizedTarget.endsWith(`/${entry.slice(0, -1)}`) || normalizedTarget.startsWith(entry) || normalizedTarget.includes(`/${entry}`);
    }
    return normalizedTarget === entry || normalizedTarget.endsWith(`/${entry}`);
  });
}

export interface ConstitutionCheck {
  allowed: boolean;
  reason?: string;
}

/**
 * Check a proposal against the constitution. A proposal whose target is a
 * constitution file is rejected with a reason; any other target passes.
 */
export function checkConstitution(proposal: Pick<Proposal, "target">): ConstitutionCheck {
  if (isConstitutionTarget(proposal.target)) {
    return {
      allowed: false,
      reason:
        `"${proposal.target}" is a constitution file; the loop cannot target it. ` +
        `Change it through the spec → plan → review flow instead.`,
    };
  }
  return { allowed: true };
}
