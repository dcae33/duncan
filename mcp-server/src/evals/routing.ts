import { join } from "node:path";
import { ACTIVITY_KINDS, type ActivityEvent } from "../activity/store.js";
import { MODEL_TIERS, type ModelTier } from "../self-improving/skills-map.js";
import { PLAYBOOKS_HOME } from "../self-improving/paths.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { resolveNamedItems } from "../workspaces/layers.js";

/**
 * Model routing's record and the reading of it: what a routed run and an escalation look like in the
 * activity log, and what can honestly be derived from a log full of them.
 *
 * The repo does not route anything. It cannot: a session picks the model, and this repo is a
 * swappable loader with no hand on that lever. What it can do is give the session a shape to record
 * what it chose and what that cost, and refuse to turn a malformed record into a number. So every
 * function here reads; nothing here runs a model, and nothing here decides which model runs.
 *
 * The validation lives beside the report rather than at the emitter for a reason the effort work
 * already learned: the log is append-only and tolerant, so a malformed line written last month is
 * still there this month. If only the emitter validated, the report would have to guess at old
 * records — and a guessed cost is worse than a missing one, because it shows up in a total. Here a
 * record that does not validate is counted as unknown, with the rule it broke named, and contributes
 * to no figure at all.
 */

export const ROUTED_RUN_KIND = ACTIVITY_KINDS.routedRun;
export const ESCALATION_KIND = ACTIVITY_KINDS.escalation;
export const TIER_CHANGE_KIND = ACTIVITY_KINDS.tierChange;

/**
 * Tiers in capability order, cheapest first. The order is what makes "one step up" a definite thing
 * rather than a matter of opinion, and what lets the validator refuse an escalation that skips a rung
 * or runs backwards.
 */
const TIER_ORDER: readonly ModelTier[] = ["light", "standard", "frontier"];

/** The tier one step above, or null at the top — where an escalation has nowhere left to go. */
export function tierAbove(tier: ModelTier): ModelTier | null {
  const index = TIER_ORDER.indexOf(tier);
  return index < 0 || index === TIER_ORDER.length - 1 ? null : TIER_ORDER[index + 1];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function meta(event: ActivityEvent): Record<string, unknown> {
  return (event.meta ?? {}) as Record<string, unknown>;
}

function requireSkill(fields: Record<string, unknown>, errors: string[]): void {
  if (typeof fields.skill !== "string" || fields.skill.trim() === "") {
    errors.push("meta.skill: a routing event that does not name its skill cannot be attributed to one");
  }
}

function requireTier(value: unknown, field: string, errors: string[]): void {
  if (typeof value !== "string" || !(MODEL_TIERS as readonly string[]).includes(value)) {
    errors.push(`meta.${field}: not one of ${MODEL_TIERS.join(", ")}`);
  }
}

function requireCount(value: unknown, field: string, errors: string[]): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    errors.push(`meta.${field}: a token count is a finite number of at least zero`);
  }
}

/**
 * A routed run: this skill ran at this tier, it cost this much, and frontier would have cost that.
 *
 * `basis` is required and is the whole reason this validates at all. The counterfactual figure is an
 * estimate by construction — nothing ran the frontier model to compare against — so a record that
 * states the number without stating how it was arrived at is an unfalsifiable savings claim, and the
 * repo's effort work is a long argument against exactly those. No basis, no figure.
 */
export function validateRoutedRun(event: ActivityEvent): ValidationResult {
  const errors: string[] = [];
  if (event.kind !== ROUTED_RUN_KIND) {
    errors.push(`kind: expected "${ROUTED_RUN_KIND}", got "${event.kind}"`);
  }
  const fields = meta(event);
  requireSkill(fields, errors);
  requireTier(fields.tier, "tier", errors);
  requireCount(fields.tokens, "tokens", errors);
  requireCount(fields.frontierTokens, "frontierTokens", errors);
  if (typeof fields.basis !== "string" || fields.basis.trim() === "") {
    errors.push(
      "meta.basis: a cost figure without its basis is a claim, not a measurement — say how the " +
        "counterfactual was arrived at",
    );
  }
  return { valid: errors.length === 0, errors };
}

/**
 * An escalation: the cheap tier failed a named check, so the same work went to the tier above. Once.
 *
 * One step is the protocol, so the validator enforces one step: a jump from light to frontier hides
 * whether standard would have done, and an escalation from frontier is a loop with extra words. The
 * failing check is required because escalation frequency without causes is a number nobody can act on
 * — the hotspot report exists to answer "which check keeps failing", and it cannot from a blank.
 */
export function validateEscalation(event: ActivityEvent): ValidationResult {
  const errors: string[] = [];
  if (event.kind !== ESCALATION_KIND) {
    errors.push(`kind: expected "${ESCALATION_KIND}", got "${event.kind}"`);
  }
  const fields = meta(event);
  requireSkill(fields, errors);
  requireTier(fields.from, "from", errors);
  requireTier(fields.to, "to", errors);

  if (typeof fields.check !== "string" || fields.check.trim() === "") {
    errors.push("meta.check: an escalation that does not name the failed check reports a count and no cause");
  }

  const from = fields.from as ModelTier;
  const to = fields.to as ModelTier;
  if ((MODEL_TIERS as readonly string[]).includes(from) && (MODEL_TIERS as readonly string[]).includes(to)) {
    const next = tierAbove(from);
    if (next === null) {
      errors.push(`meta.from: "${from}" is the top tier — a run that fails there fails honestly, it does not escalate`);
    } else if (to !== next) {
      errors.push(`meta.to: escalation is one step — from "${from}" that is "${next}", not "${to}"`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export interface SkillRouting {
  readonly skill: string;
  /** Runs recorded at each tier, so a skill declared light but run at frontier is visible. */
  readonly runsByTier: Record<string, number>;
  readonly runs: number;
  readonly tokens: number;
  readonly frontierTokens: number;
  /** Frontier estimate minus what was spent. Negative when routing cost more than it saved. */
  readonly saved: number;
  /** Saved as a share of the counterfactual, one decimal. Null when the counterfactual is zero. */
  readonly savedPercent: number | null;
  readonly escalations: number;
  /** Escalations per routed run, one decimal. Null when nothing was routed. */
  readonly escalationRate: number | null;
}

export interface Hotspot {
  readonly skill: string;
  readonly check: string;
  readonly escalations: number;
}

export interface UnknownRecord {
  readonly kind: string;
  readonly ts: string;
  readonly reasons: readonly string[];
}

export interface RoutingReport {
  /** What the figures were derived from, always — including when the answer is nothing. */
  readonly basis: {
    readonly events: number;
    readonly routedRuns: number;
    readonly escalations: number;
    readonly malformedSkipped: number;
    readonly since: string | null;
    readonly until: string | null;
    readonly costBasis: string;
  };
  /** Per skill, before any total. A healthy total hiding one skill going backwards is the failure mode. */
  readonly bySkill: readonly SkillRouting[];
  /** Where escalations concentrate: skill and failed check, most frequent first. */
  readonly hotspots: readonly Hotspot[];
  readonly totals: {
    readonly runs: number;
    readonly tokens: number;
    readonly frontierTokens: number;
    readonly saved: number;
    readonly savedPercent: number | null;
    readonly escalations: number;
  };
  /** Records that named a routing kind and did not validate. Counted, never guessed at. */
  readonly unknown: readonly UnknownRecord[];
  /** What these figures do not measure. Stated every time, not only when they look bad. */
  readonly limits: readonly string[];
}

export interface RoutingReportOptions {
  /** Inclusive ISO bounds on the event timestamp. */
  readonly since?: string;
  readonly until?: string;
  /** Count of log lines that were not parseable events at all, carried through from the reader. */
  readonly malformedSkipped?: number;
}

const COST_BASIS =
  "tokens as the session reported them, against a frontier counterfactual the session estimated — " +
  "nothing ran frontier to compare, so the saving is an estimate with a stated method, never a measurement";

/** One decimal, so two runs of the same log difference byte-for-byte. */
function oneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Most frequent first, then skill then check — a total order, so the report is stable across runs. */
function byFrequency(left: Hotspot, right: Hotspot): number {
  if (left.escalations !== right.escalations) return right.escalations - left.escalations;
  if (left.skill !== right.skill) return left.skill < right.skill ? -1 : 1;
  return left.check < right.check ? -1 : left.check > right.check ? 1 : 0;
}

/**
 * Derive the routing report from the log, at read time.
 *
 * Pure over the events it is handed, so the same log always produces the same report and a figure can
 * be checked by re-deriving it. An empty log produces an empty report rather than an absent one: the
 * honest answer to "what did routing save" before any session has logged a run is zero runs measured,
 * and that is a different statement from a percentage borrowed from someone else's paper.
 */
export function routingReport(
  events: readonly ActivityEvent[],
  options: RoutingReportOptions = {},
): RoutingReport {
  const since = options.since ?? null;
  const until = options.until ?? null;
  const inRange = (ts: string): boolean =>
    (since === null || ts >= since) && (until === null || ts <= until);

  const scoped = events.filter((event) => inRange(event.ts));
  const unknown: UnknownRecord[] = [];

  interface Accumulated {
    runsByTier: Record<string, number>;
    runs: number;
    tokens: number;
    frontierTokens: number;
    escalations: number;
  }
  const bySkill = new Map<string, Accumulated>();
  const accumulate = (skill: string): Accumulated => {
    const existing = bySkill.get(skill);
    if (existing) return existing;
    const fresh: Accumulated = { runsByTier: {}, runs: 0, tokens: 0, frontierTokens: 0, escalations: 0 };
    bySkill.set(skill, fresh);
    return fresh;
  };

  // Keyed on the pair rather than a joined string: a failed check reads like "contains: 974 tests",
  // and a separator that can appear inside the value merges two hotspots into one wrong number.
  const checks = new Map<string, Hotspot>();
  let routedRuns = 0;
  let escalations = 0;

  for (const event of scoped) {
    if (event.kind === ROUTED_RUN_KIND) {
      const verdict = validateRoutedRun(event);
      if (!verdict.valid) {
        unknown.push({ kind: event.kind, ts: event.ts, reasons: verdict.errors });
        continue;
      }
      const fields = meta(event);
      const entry = accumulate(String(fields.skill));
      const tier = String(fields.tier);
      entry.runsByTier[tier] = (entry.runsByTier[tier] ?? 0) + 1;
      entry.runs++;
      entry.tokens += Number(fields.tokens);
      entry.frontierTokens += Number(fields.frontierTokens);
      routedRuns++;
      continue;
    }

    if (event.kind === ESCALATION_KIND) {
      const verdict = validateEscalation(event);
      if (!verdict.valid) {
        unknown.push({ kind: event.kind, ts: event.ts, reasons: verdict.errors });
        continue;
      }
      const fields = meta(event);
      const skill = String(fields.skill);
      accumulate(skill).escalations++;
      const check = String(fields.check);
      const key = JSON.stringify([skill, check]);
      const seen = checks.get(key);
      checks.set(key, { skill, check, escalations: (seen?.escalations ?? 0) + 1 });
      escalations++;
    }
  }

  const skills: SkillRouting[] = [...bySkill.entries()]
    .map(([skill, entry]) => ({
      skill,
      runsByTier: entry.runsByTier,
      runs: entry.runs,
      tokens: entry.tokens,
      frontierTokens: entry.frontierTokens,
      saved: entry.frontierTokens - entry.tokens,
      savedPercent:
        entry.frontierTokens === 0
          ? null
          : oneDecimal(((entry.frontierTokens - entry.tokens) / entry.frontierTokens) * 100),
      escalations: entry.escalations,
      escalationRate: entry.runs === 0 ? null : oneDecimal(entry.escalations / entry.runs),
    }))
    .sort((left, right) => (left.skill < right.skill ? -1 : left.skill > right.skill ? 1 : 0));

  const hotspots: Hotspot[] = [...checks.values()].sort(byFrequency);

  const tokens = skills.reduce((total, entry) => total + entry.tokens, 0);
  const frontierTokens = skills.reduce((total, entry) => total + entry.frontierTokens, 0);

  return {
    basis: {
      events: scoped.length,
      routedRuns,
      escalations,
      malformedSkipped: options.malformedSkipped ?? 0,
      since,
      until,
      costBasis: COST_BASIS,
    },
    bySkill: skills,
    hotspots,
    totals: {
      runs: routedRuns,
      tokens,
      frontierTokens,
      saved: frontierTokens - tokens,
      savedPercent:
        frontierTokens === 0 ? null : oneDecimal(((frontierTokens - tokens) / frontierTokens) * 100),
      escalations,
    },
    unknown,
    limits: [
      "Only runs a session logged are here; a routed run nobody logged is invisible, not free.",
      "The frontier counterfactual is the session's estimate — no frontier run was made to compare against.",
      "Tokens say nothing about whether the answer was right; that is the eval corpus's question, not this report's.",
      routedRuns === 0
        ? "No routed runs recorded, so nothing is measured yet — this report stays empty until sessions log runs."
        : "Escalation is counted as a data point, not a failure; a skill that escalates often is a routing choice to revisit.",
    ],
  };
}

// ---------------------------------------------------------------------------
// The gate: no tier change without a green delta covering the skill's rows
// ---------------------------------------------------------------------------

/**
 * What the gate reads out of a cited delta.
 *
 * Structural rather than a full re-parse of the delta schema: the gate asks two questions — did
 * anything go backwards, and did this run actually cover the skill whose tier is moving — and a
 * validator that demanded every field of a report format would refuse a delta from a slightly older
 * build for reasons that have nothing to do with either question.
 */
export interface CitedDelta {
  readonly regressions?: readonly { readonly rowId?: string; readonly evaluator?: string }[];
  /** Every row the candidate ran, present since the delta learned to say what it covered. */
  readonly rowsRun?: readonly string[];
  readonly baselineId?: string;
  readonly candidateDate?: string;
}

export interface TierChangeRequest {
  /** The skill whose tier is moving, named as its playbook directory is. */
  readonly skill: string;
  readonly to: ModelTier;
  /** Where the cited delta was read from — carried into the refusals and the logged citation. */
  readonly citation: string;
  /** The delta itself, as the eval-delta command wrote it. */
  readonly delta: CitedDelta | null;
  /** The row ids tagged to this skill in the corpus. Empty means no rows, which means no routing. */
  readonly taggedRows: readonly string[];
  /** The skill's classification, so a judgement skill cannot be routed off frontier this milestone. */
  readonly classification: string;
}

export interface GateVerdict {
  readonly allowed: boolean;
  /** What is missing, each naming the gap rather than saying the change was refused. */
  readonly refusals: readonly string[];
  /** The rows the delta covered of those tagged to the skill — the evidence, when it is allowed. */
  readonly covered: readonly string[];
}

/**
 * Decide whether a cited delta licenses a tier change.
 *
 * Four ways to fail, and each refusal names its own gap rather than a generic no: no citation at all,
 * a regression in the cited run, rows tagged to the skill that the run did not cover, and a judgement
 * skill being moved off frontier. The fourth is this milestone's line, held here rather than in the
 * command so that no second caller can route a judgement skill by not asking.
 *
 * "No rows, no routing" falls out of the coverage check rather than being a separate rule: a skill
 * with nothing tagged to it has nothing for a delta to cover, so the gate refuses and says so.
 */
export function gateTierChange(request: TierChangeRequest): GateVerdict {
  const refusals: string[] = [];

  if (request.delta === null) {
    refusals.push(
      `no eval delta at "${request.citation}" — a tier change cites the run that licensed it, ` +
        "because a without-losing-quality claim nobody can check is not a claim",
    );
    return { allowed: false, refusals, covered: [] };
  }

  const regressions = request.delta.regressions ?? [];
  if (regressions.length > 0) {
    const named = regressions
      .map((regression) => `${regression.rowId ?? "?"} ${regression.evaluator ?? "?"}`)
      .join(", ");
    refusals.push(`the cited delta has ${regressions.length} regression(s): ${named}`);
  }

  if (request.taggedRows.length === 0) {
    refusals.push(
      `no eval rows are tagged to "${request.skill}" — no rows, no routing; ` +
        "tag rows over the substrate the skill reads and re-run the delta",
    );
  }

  const covered: string[] = [];
  if (request.delta.rowsRun === undefined) {
    if (request.taggedRows.length > 0) {
      refusals.push(
        `the cited delta does not record which rows it ran, so its coverage of "${request.skill}" ` +
          "cannot be checked — re-run eval-delta with a build that records rowsRun",
      );
    }
  } else {
    const ran = new Set(request.delta.rowsRun);
    const missing = request.taggedRows.filter((row) => !ran.has(row));
    covered.push(...request.taggedRows.filter((row) => ran.has(row)));
    if (missing.length > 0) {
      refusals.push(
        `the cited delta did not cover ${missing.length} row(s) tagged to "${request.skill}": ${missing.join(", ")}`,
      );
    }
  }

  if (request.classification === "judgement" && request.to !== "frontier") {
    refusals.push(
      `"${request.skill}" is classified judgement, and judgement skills stay on frontier in this ` +
        "milestone regardless of the delta — the taxonomy widens on eval evidence, not on optimism",
    );
  }

  return { allowed: refusals.length === 0, refusals, covered };
}

/** Where a skill's playbook lives, relative to the engine folder. */
export function playbookPath(skill: string): string {
  return `${PLAYBOOKS_HOME}/${skill}/SKILL.md`;
}

export interface TierChangeTarget {
  /** The SKILL.md whose declaration the gate reads. */
  file: string;
  /** The workspace holding it; absent for the engine's playbook, which an instance changes through a workspace copy. */
  workspace?: string;
}

/**
 * The skill a tier change reads: in an instance with workspaces the one that wins across the layers,
 * in legacy mode the engine's playbook, which legacy mode edits in place.
 */
export function tierChangeTarget(instance: LoadedInstance, engineDir: string, skill: string): TierChangeTarget {
  const fallback = { file: join(engineDir, playbookPath(skill)) };
  if (instance.mode === "legacy") return fallback;
  const held = resolveNamedItems(instance, engineDir, "skills").items.find((item) => item.name === skill);
  return held === undefined ? fallback : { file: held.file, ...(held.workspace === undefined ? {} : { workspace: held.workspace }) };
}

export interface FrontmatterEdit {
  readonly text: string;
  /** What the field was before — absent when the skill had not declared one. */
  readonly previous: string | null;
}

/**
 * Set one frontmatter field, touching nothing else.
 *
 * A line edit rather than parse-and-reserialise, because reserialising rewrites quoting, key order and
 * block style across the whole block — and a tier change that reflows an unrelated `argument-hint` has
 * made the diff unreadable and the review worthless. Every other byte of the file, frontmatter and
 * body alike, comes through unchanged.
 */
export function setFrontmatterField(text: string, key: string, value: string): FrontmatterEdit {
  if (!text.startsWith("---\n")) {
    throw new Error("no frontmatter fence — a skill without frontmatter declares nothing to change");
  }
  const close = text.indexOf("\n---", 3);
  if (close < 0) {
    throw new Error("frontmatter is never closed — refusing to guess where it ends");
  }

  const head = text.slice(4, close + 1);
  const rest = text.slice(close + 1);
  const lines = head.split("\n");
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));

  if (at < 0) {
    // Appended last so an existing block's ordering is preserved exactly as it was written.
    return { text: `---\n${head}${key}: ${value}\n${rest}`, previous: null };
  }

  const previous = lines[at].slice(key.length + 1).trim();
  lines[at] = `${key}: ${value}`;
  return { text: `---\n${lines.join("\n")}${rest}`, previous: previous === "" ? null : previous };
}
