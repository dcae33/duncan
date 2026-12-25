import { access, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROPERTY_KINDS, type PropertyKind } from "./rows.js";
import { COST_BASIS, type Cost, type RunRecord } from "./run.js";
import type { MilestoneOutcome } from "../utils/history.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Baselines, and the delta a candidate makes against one.
 *
 * A baseline is a measurement, so it is immutable: the recorder refuses to overwrite one, and the
 * only writes that ever touch a recorded baseline again are the lifecycle annotation that says a
 * later one replaced it. Editing a baseline in place would make the regression history a record of
 * what someone last believed rather than of what was measured.
 *
 * The lifecycle vocabulary is the ledger's, deliberately: `outcome: "superseded"` with a reason
 * demanded at the moment it is recorded, annotated onto the entry rather than deleting it — the same
 * three moves `complete` and `revert-milestone` already make on a milestone. A parallel vocabulary
 * would mean two ways to say the same thing and a reader having to learn which surface they were
 * looking at.
 *
 * The delta reports per evaluator before it reports any aggregate. That ordering is the point: the
 * field lesson this milestone was built on is a healthy average hiding a twenty-point drop in one
 * cohort, so the aggregate is the last thing in the report and the regressions are the first.
 */

/** Where baselines live, relative to the repo root. Committed: this repo's own regression history. */
export const BASELINES_HOME = "assistant/evals/baselines";

/** Absolute baselines home under a given repo root. */
export function baselinesHome(rootDir: string): string {
  return join(rootDir, BASELINES_HOME);
}

/**
 * How a baseline closed. Literally the ledger's `MilestoneOutcome` — `completed` is a baseline that
 * still stands, `superseded` one a later baseline replaced. Imported as a type so the vocabulary is
 * shared rather than copied, and so nothing here depends on the ledger's IO.
 */
export type BaselineOutcome = MilestoneOutcome;

export interface BaselineRecord {
  /** Stable id, and the filename. Defaults to the run's date; a second baseline that day names itself. */
  readonly id: string;
  readonly date: string;
  /** That the baseline is recorded. How it closed is `outcome`. */
  readonly status: "recorded";
  /** Absent means it still stands — the same reading the ledger gives an absent outcome. */
  readonly outcome?: BaselineOutcome;
  /** The baseline that replaced it. Present exactly when superseded. */
  readonly supersededBy?: string;
  readonly supersededOn?: string;
  /** Why it was replaced. A bare supersession says nothing, so it is demanded when recorded. */
  readonly supersededReason?: string;
  /** The measurement itself, never rewritten. */
  readonly run: RunRecord;
}

/** A baseline still standing — the one a candidate is differenced against. */
export function isLive(record: BaselineRecord): boolean {
  return record.outcome !== "superseded";
}

function baselinePath(dir: string, id: string): string {
  return join(dir, `${id}.json`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Persist a baseline. Refuses an id already on disk — that refusal is the immutability, and making it
 * a write-time rule rather than a convention means no caller can quietly re-record a run under a
 * baseline that other reports already cite.
 */
export async function writeBaseline(dir: string, record: BaselineRecord): Promise<string> {
  const path = baselinePath(dir, record.id);
  if (await exists(path)) {
    throw new Error(`baseline "${record.id}" already exists and is never overwritten (${path})`);
  }
  await mkdir(dir, { recursive: true });
  writePlain(path, `${JSON.stringify(record, null, 2)}\n`);
  return path;
}

/** Read one baseline by id. */
export async function readBaseline(dir: string, id: string): Promise<BaselineRecord> {
  return JSON.parse(await readFile(baselinePath(dir, id), "utf-8")) as BaselineRecord;
}

/** Every baseline, oldest id first. An absent home is an empty history, not an error. */
export async function listBaselines(dir: string): Promise<BaselineRecord[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const records: BaselineRecord[] = [];
  for (const name of names) {
    records.push(JSON.parse(await readFile(join(dir, name), "utf-8")) as BaselineRecord);
  }
  return records;
}

/** The baselines that still stand. More than one is a state the recorder refuses to create. */
export async function liveBaselines(dir: string): Promise<BaselineRecord[]> {
  return (await listBaselines(dir)).filter(isLive);
}

export interface SupersedeOptions {
  /** The baseline id that replaces this one. */
  readonly by: string;
  readonly date: string;
  /** Why. Demanded at the moment the outcome is recorded, as the ledger demands it. */
  readonly reason: string;
}

/**
 * The superseded annotation, as a new record. The run is carried through by reference and never
 * touched, so what was measured survives verbatim while the lifecycle around it moves.
 */
export function supersede(record: BaselineRecord, options: SupersedeOptions): BaselineRecord {
  if (options.reason.trim() === "") {
    throw new Error(`superseding "${record.id}" needs a reason: a bare supersession says nothing`);
  }
  if (record.outcome === "superseded") {
    throw new Error(`baseline "${record.id}" is already superseded by "${record.supersededBy}"`);
  }
  return {
    ...record,
    outcome: "superseded",
    supersededBy: options.by,
    supersededOn: options.date,
    supersededReason: options.reason.trim(),
  };
}

export interface RecordOptions {
  /** Defaults to the run's date. */
  readonly id?: string;
  /** The live baseline this one replaces, and why. Required when one is standing. */
  readonly supersedes?: string;
  readonly reason?: string;
}

export interface RecordResult {
  readonly baseline: BaselineRecord;
  readonly path: string;
  /** The baseline this one replaced, as annotated. Absent when this is the first. */
  readonly superseded?: BaselineRecord;
}

/**
 * Record a run as the baseline.
 *
 * With a baseline already standing, this refuses unless the caller names it and says why it is being
 * replaced. Replacing a baseline is how a measured regression stops being visible, so it is the one
 * move in this module that requires the operator to state their reasoning.
 */
export async function recordBaseline(
  dir: string,
  run: RunRecord,
  options: RecordOptions = {},
): Promise<RecordResult> {
  const id = options.id ?? run.date;
  const live = await liveBaselines(dir);

  if (live.length > 0) {
    const standing = live.map((record) => record.id).join(", ");
    if (!options.supersedes) {
      throw new Error(
        `baseline "${standing}" still stands; record this one with supersedes and a reason, ` +
          `or leave the standing baseline as the comparison`,
      );
    }
    if (!live.some((record) => record.id === options.supersedes)) {
      throw new Error(`"${options.supersedes}" is not a standing baseline (standing: ${standing})`);
    }
    if (!options.reason || options.reason.trim() === "") {
      throw new Error(`superseding "${options.supersedes}" needs a reason`);
    }
  }

  const baseline: BaselineRecord = { id, date: run.date, status: "recorded", run };
  const path = await writeBaseline(dir, baseline);

  if (options.supersedes) {
    const previous = supersede(await readBaseline(dir, options.supersedes), {
      by: id,
      date: run.date,
      reason: options.reason ?? "",
    });
    // Rewritten in place, which is what the ledger's revert does: the annotation joins the record,
    // and the run it carries is the same object that was read back, so nothing measured can move.
    writePlain(baselinePath(dir, previous.id), `${JSON.stringify(previous, null, 2)}\n`);
    return { baseline, path, superseded: previous };
  }

  return { baseline, path };
}

export type Verdict = "pass" | "fail";

export interface EvaluatorDelta {
  readonly rowId: string;
  /** The property's stable id — what makes one evaluator's move traceable across runs. */
  readonly evaluator: string;
  readonly kind: PropertyKind;
  readonly was: Verdict;
  readonly now: Verdict;
  /** The candidate's own words for the failure, so a regression is readable without a second run. */
  readonly detail?: string;
}

export interface EvaluatorCohort {
  readonly kind: PropertyKind;
  readonly baseline: { readonly passed: number; readonly total: number };
  readonly candidate: { readonly passed: number; readonly total: number };
  /** Candidate pass rate minus baseline pass rate, in points. Negative is a cohort going backwards. */
  readonly delta: number;
}

export interface EvaluatorRef {
  readonly rowId: string;
  readonly evaluator: string;
}

export interface DeltaReport {
  readonly baselineId: string;
  readonly baselineDate: string;
  readonly candidateDate: string;
  /** First, always: what went backwards. */
  readonly regressions: readonly EvaluatorDelta[];
  readonly improvements: readonly EvaluatorDelta[];
  readonly unchanged: number;
  /** Evaluators the candidate has and the baseline did not — a new row, or a row that gained one. */
  readonly added: readonly EvaluatorRef[];
  /** Evaluators the baseline had and the candidate does not. A property that stopped being measured. */
  readonly removed: readonly EvaluatorRef[];
  /** Per evaluator kind, before any aggregate. */
  readonly byEvaluator: readonly EvaluatorCohort[];
  /** Last, deliberately. */
  readonly aggregate: {
    readonly baselinePassRate: number;
    readonly candidatePassRate: number;
    readonly delta: number;
  };
  readonly cost: { readonly baseline: Cost; readonly candidate: Cost; readonly basis: string };
}

interface Measured {
  readonly rowId: string;
  readonly evaluator: string;
  readonly kind: PropertyKind;
  readonly passed: boolean;
  readonly detail?: string;
}

/** Every verdict in a run, flattened and keyed by row and evaluator. */
function measurements(run: RunRecord): Map<string, Measured> {
  const flat = new Map<string, Measured>();
  for (const result of run.rows) {
    for (const verdict of result.verdicts) {
      flat.set(`${result.rowId} ${verdict.id}`, {
        rowId: result.rowId,
        evaluator: verdict.id,
        kind: verdict.kind,
        passed: verdict.passed,
        ...(verdict.detail ? { detail: verdict.detail } : {}),
      });
    }
  }
  return flat;
}

/** Pass rate in points, rounded to one decimal so a report differences byte-for-byte across runs. */
function rate(passed: number, total: number): number {
  return total === 0 ? 0 : Math.round((passed / total) * 1000) / 10;
}

function byRowThenEvaluator(left: EvaluatorRef, right: EvaluatorRef): number {
  if (left.rowId !== right.rowId) return left.rowId < right.rowId ? -1 : 1;
  return left.evaluator < right.evaluator ? -1 : left.evaluator > right.evaluator ? 1 : 0;
}

/**
 * Candidate against baseline, evaluator by evaluator.
 *
 * Pure over the two records, so the same pair always produces the same report — which is what lets a
 * delta be re-run and compared rather than taken on trust. Evaluators present in only one run are
 * reported as added or removed rather than folded into the rates: a property that stopped being
 * measured looks exactly like a property that stopped failing, and the two must never read alike.
 */
export function diffRuns(baseline: BaselineRecord, candidate: RunRecord): DeltaReport {
  const before = measurements(baseline.run);
  const after = measurements(candidate);

  const regressions: EvaluatorDelta[] = [];
  const improvements: EvaluatorDelta[] = [];
  const added: EvaluatorRef[] = [];
  const removed: EvaluatorRef[] = [];
  let unchanged = 0;

  for (const [key, now] of after) {
    const was = before.get(key);
    if (!was) {
      added.push({ rowId: now.rowId, evaluator: now.evaluator });
      continue;
    }
    if (was.passed === now.passed) {
      unchanged++;
      continue;
    }
    const move: EvaluatorDelta = {
      rowId: now.rowId,
      evaluator: now.evaluator,
      kind: now.kind,
      was: was.passed ? "pass" : "fail",
      now: now.passed ? "pass" : "fail",
      ...(now.detail ? { detail: now.detail } : {}),
    };
    (now.passed ? improvements : regressions).push(move);
  }

  for (const [key, was] of before) {
    if (!after.has(key)) removed.push({ rowId: was.rowId, evaluator: was.evaluator });
  }

  const cohorts: EvaluatorCohort[] = [];
  for (const kind of PROPERTY_KINDS) {
    const baselineOfKind = [...before.values()].filter((measured) => measured.kind === kind);
    const candidateOfKind = [...after.values()].filter((measured) => measured.kind === kind);
    if (baselineOfKind.length === 0 && candidateOfKind.length === 0) continue;
    const baselinePassed = baselineOfKind.filter((measured) => measured.passed).length;
    const candidatePassed = candidateOfKind.filter((measured) => measured.passed).length;
    cohorts.push({
      kind,
      baseline: { passed: baselinePassed, total: baselineOfKind.length },
      candidate: { passed: candidatePassed, total: candidateOfKind.length },
      delta:
        Math.round(
          (rate(candidatePassed, candidateOfKind.length) - rate(baselinePassed, baselineOfKind.length)) * 10,
        ) / 10,
    });
  }

  const baselinePassRate = rate(baseline.run.totals.passed, baseline.run.totals.properties);
  const candidatePassRate = rate(candidate.totals.passed, candidate.totals.properties);

  return {
    baselineId: baseline.id,
    baselineDate: baseline.date,
    candidateDate: candidate.date,
    regressions: regressions.sort(byRowThenEvaluator),
    improvements: improvements.sort(byRowThenEvaluator),
    unchanged,
    added: added.sort(byRowThenEvaluator),
    removed: removed.sort(byRowThenEvaluator),
    byEvaluator: cohorts,
    aggregate: {
      baselinePassRate,
      candidatePassRate,
      delta: Math.round((candidatePassRate - baselinePassRate) * 10) / 10,
    },
    cost: {
      baseline: { inputBytes: baseline.run.cost.inputBytes, outputBytes: baseline.run.cost.outputBytes },
      candidate: { inputBytes: candidate.cost.inputBytes, outputBytes: candidate.cost.outputBytes },
      basis: COST_BASIS,
    },
  };
}
