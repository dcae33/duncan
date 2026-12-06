import { type DatabaseSync } from "node:sqlite";
import { readMetadata, updateMetadata, type LifecycleMetadata } from "./metadata.js";
import { appendEvent } from "./telemetry.js";

/**
 * Usage recording and promotion — how a provisional item earns permanence.
 *
 * Recording a use bumps the item's use-count and last-used and logs a usage
 * event. Once use-count reaches the promotion threshold the item becomes a
 * promotion *candidate* (`promotable`) — but promotion is NOT automatic: the
 * operator confirms it, and `promote` clears the provisional flag. (Usage is
 * operator-grounded, but the operator asked to see promotions before they land;
 * flipping back to auto-promote is a one-line change in `recordUsage`.)
 *
 * Items that never reach the threshold stay provisional and are decay candidates
 * (Phase 3).
 */

/** Uses at/above which a provisional item becomes a promotion candidate (tunable). */
export const DEFAULT_PROMOTION_THRESHOLD = 3;

/** Telemetry event for a recorded use. */
export const USAGE_EVENT = "item-used";
/** Telemetry event for an operator-confirmed promotion. */
export const PROMOTE_EVENT = "item-promoted";

export interface RecordUsageOptions {
  /** ISO date of the use (passed in — no clock here, for determinism). */
  date: string;
  /** Uses needed to become promotable; defaults to DEFAULT_PROMOTION_THRESHOLD. */
  threshold?: number;
  /** Optional telemetry handle; when present, a usage event is logged. */
  db?: DatabaseSync;
  /** Optional project/domain scope for the usage event. */
  scope?: string | null;
}

export interface RecordUsageResult {
  /** The new use-count after this use. */
  useCount: number;
  /** Whether the item has crossed the threshold and awaits operator promotion. */
  promotable: boolean;
  /** Whether the item is still provisional (record-use never changes this). */
  provisional: boolean;
}

/**
 * Record one use of an accreted item: bump its counter, refresh last-used, log a
 * usage event, and report whether it is now a promotion candidate. Never changes
 * the provisional flag — promotion is a separate, operator-confirmed step.
 */
export async function recordUsage(
  filePath: string,
  options: RecordUsageOptions,
): Promise<RecordUsageResult> {
  const { frontmatter } = await readMetadata(filePath);
  const current = typeof frontmatter["use-count"] === "number" ? frontmatter["use-count"] : 0;
  const useCount = current + 1;
  const threshold = options.threshold ?? DEFAULT_PROMOTION_THRESHOLD;
  const isProvisional = frontmatter["provisional"] === true;

  const patch: Partial<LifecycleMetadata> = {
    "use-count": useCount,
    "last-used": options.date,
  };
  await updateMetadata(filePath, patch);

  if (options.db) {
    const targetId =
      typeof frontmatter["dedup-key"] === "string" ? frontmatter["dedup-key"] : filePath;
    appendEvent(options.db, {
      event: USAGE_EVENT,
      timestamp: `${options.date}T00:00:00Z`,
      targetId,
      scope: options.scope ?? null,
    });
  }

  return { useCount, promotable: isProvisional && useCount >= threshold, provisional: isProvisional };
}

export interface PromoteOptions {
  /** ISO date stamped as last-confirmed on promotion. */
  date: string;
  /** Optional telemetry handle; when present, a promotion event is logged. */
  db?: DatabaseSync;
  /** Optional project/domain scope for the promotion event. */
  scope?: string | null;
}

export interface PromoteResult {
  /** Whether this call promoted the item (false if it was already established). */
  promoted: boolean;
}

/**
 * Promote a provisional item to established — the operator-confirmed step that
 * clears the provisional flag. A no-op (promoted: false) if the item is already
 * established.
 */
export async function promote(filePath: string, options: PromoteOptions): Promise<PromoteResult> {
  const { frontmatter } = await readMetadata(filePath);
  if (frontmatter["provisional"] !== true) return { promoted: false };

  await updateMetadata(filePath, { provisional: false, "last-confirmed": options.date });

  if (options.db) {
    const targetId =
      typeof frontmatter["dedup-key"] === "string" ? frontmatter["dedup-key"] : filePath;
    appendEvent(options.db, {
      event: PROMOTE_EVENT,
      timestamp: `${options.date}T00:00:00Z`,
      targetId,
      scope: options.scope ?? null,
    });
  }
  return { promoted: true };
}
