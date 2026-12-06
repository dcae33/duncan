import { z } from "zod";
import { parse as parseYaml } from "yaml";
import { PROPOSAL_TYPES, type ProposalType } from "./proposal.js";

/**
 * Per-type autonomy configuration.
 *
 * Maps each proposal type to how much autonomy the loop has over it:
 *   - "always-ask": every proposal of this type is surfaced for operator approval.
 *   - "auto-apply-if-high-confidence": eligible to apply without asking *only* when
 *     the proposal also clears evidence gating (see gating.ts).
 *
 * Anything unknown or unconfigured defaults to "always-ask" — the safe default.
 * This config is operator-owned and constitution-protected (see constitution.ts):
 * the loop can never propose changes to it.
 *
 * Decision (baked-in): the config lives in a dedicated operator-owned file,
 * `assistant/self-improving/autonomy.yaml` (global, personal), NOT in any
 * per-project project.md. Rationale: autonomy policy is a single global stance,
 * not a per-project setting, and keeping it in one constitution-protected file
 * makes the immutability guarantee enforceable.
 */

export const AUTONOMY_LEVELS = ["always-ask", "auto-apply-if-high-confidence"] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const DEFAULT_AUTONOMY: AutonomyLevel = "always-ask";

/** Canonical location of the operator-owned autonomy config (relative to repo root). */
export const AUTONOMY_CONFIG_PATH = "assistant/self-improving/autonomy.yaml";

const autonomyConfigSchema = z.object({
  /** Per-type overrides. Any type omitted falls back to DEFAULT_AUTONOMY. */
  levels: z.partialRecord(z.enum(PROPOSAL_TYPES), z.enum(AUTONOMY_LEVELS)).default({}),
});

export type AutonomyConfig = z.infer<typeof autonomyConfigSchema>;

export interface ParsedAutonomy {
  config: AutonomyConfig;
  errors: string[];
}

/** Parse YAML autonomy config text into a validated config (or errors). */
export function parseAutonomyConfig(yamlText: string): ParsedAutonomy {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (error) {
    return { config: { levels: {} }, errors: [`YAML parse error: ${(error as Error).message}`] };
  }
  const result = autonomyConfigSchema.safeParse(raw ?? {});
  if (!result.success) {
    return {
      config: { levels: {} },
      errors: result.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `${path}${issue.message}`;
      }),
    };
  }
  return { config: result.data, errors: [] };
}

/**
 * Resolve the autonomy level for a proposal type, applying the safe default for
 * any unconfigured type.
 */
export function autonomyFor(config: AutonomyConfig, type: ProposalType): AutonomyLevel {
  return config.levels[type] ?? DEFAULT_AUTONOMY;
}
