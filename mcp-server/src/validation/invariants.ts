/**
 * Cross-artifact integrity invariants for the validate detect engine.
 *
 * These are the checks Zod cannot perform at single-artifact creation time:
 * they span specs, plans, and state files within a project. Within-plan checks
 * (duplicate IDs in one plan, blockedBy resolution, parallel-file safety) are
 * already enforced by validation/schemas.ts at create time and are NOT
 * re-implemented here.
 *
 * Everything in this module is read-only: it loads artifacts and returns a list
 * of violations. It performs no writes.
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectPath, projectsDirFor, readMarkdown, readYaml, fileExists } from "../utils/files.js";
import { parsePlanTasks, type PlanTask } from "../tools/get-next-tasks.js";
import { assessVerify } from "./verify-quality.js";
import { contentHash } from "../utils/hash.js";
import { extractScIds } from "../templates/spec.js";
import { parseDoneWhen, type DoneWhenEntry } from "../templates/plan.js";
import { readOrInitLedger, isTerminalTaskStatus } from "../utils/history.js";
import { classifyPlanArchival } from "./archived-plans.js";
import { config } from "../config.js";
import { checkKnowledge } from "../knowledge/checks.js";
import { rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout.js";

export interface Violation {
  /** Stable rule identifier, e.g. "implements-fr-resolves". */
  rule: string;
  /** Relative artifact path the violation was found in. */
  artifact: string;
  /** The offending identifier (task id, FR id, milestone name). */
  identifier: string;
  /** Human-readable explanation. */
  message: string;
}

interface SpecModel {
  /** Spec filename including .md (e.g. "project-integrity.md"). */
  file: string;
  /** FR ids declared in the spec. */
  frIds: Set<string>;
  /** Raw spec markdown, used to recompute the drift fingerprint. */
  content: string;
  /** SC ids the spec declares. Absent or empty on specs written before success criteria. */
  scIds?: string[];
}

/** Snapshot of a spec recorded in a plan at creation time, for drift detection. */
export interface SpecSnapshot {
  /** Content fingerprint of the spec when the plan was authored. */
  hash: string;
  /** FR ids present in the spec when the plan was authored. */
  frIds: string[];
}

interface PlanModel {
  /** Plan filename including .md. */
  file: string;
  /** Referenced spec filename (no "specs/" prefix), or null if unparseable. */
  specRef: string | null;
  tasks: PlanTask[];
  /** Spec snapshot stamped at creation, or null for plans authored before this existed. */
  specSnapshot: SpecSnapshot | null;
  /** Done When entries. Absent or empty on plans written before the section. */
  doneWhen?: DoneWhenEntry[];
}

interface MilestoneModel {
  /** Milestone YAML filename. */
  file: string;
  /** Milestone name from the YAML body. */
  name: string;
  /** Referenced plan (as written in the milestone YAML), or null. */
  plan: string | null;
  /** Task ids tracked in the milestone. */
  taskIds: string[];
  /** Task ids the milestone records as superseded — closed deliberately without being run. */
  supersededTaskIds: string[];
  /** True when the milestone has tasks and all of them are done (or legacy completed). */
  allTasksDone: boolean;
  /**
   * True when the milestone has tasks and none is still open — done, legacy completed,
   * or superseded. Wider than `allTasksDone`, and kept apart from it because ledger
   * completeness asks whether a milestone closed while milestone classification asks
   * whether its work was finished, and a milestone closed early answers those
   * differently.
   */
  allTasksTerminal: boolean;
}

/**
 * A history-ledger entry reduced to what closure classification needs. The
 * ledger is the system of record for completed work: milestone state files only
 * exist for milestones run through the current workflow, while the ledger also
 * covers everything backfilled from before it.
 */
export interface LedgerRef {
  /** Milestone name as recorded in the ledger. */
  name: string;
  /** Recorded status. Only "done" is closure — an entry can be present yet unstarted. */
  status: string;
  /** Plan filename, any leading "plans/" stripped, or null for entries predating the field. */
  plan: string | null;
}

export interface ProjectModel {
  project: string;
  specs: SpecModel[];
  plans: PlanModel[];
  /** activeMilestones entries from state/meta.yaml. */
  activeMilestones: string[];
  milestones: MilestoneModel[];
  /** Milestone names already recorded in state/history.yaml. */
  ledgeredMilestones: Set<string>;
  /** Ledger entries with the status and plan pointer that name alone discards. */
  ledgerEntries: LedgerRef[];
  /** Problems encountered while loading (surfaced as violations, never thrown). */
  loadErrors: Violation[];
}

const FR_DECLARATION = /^###\s+(FR-\d{3}):/gm;

/** Extract the FR ids declared in a spec's markdown (e.g. `### FR-001: Name`). */
export function extractFrIds(specContent: string): string[] {
  const ids: string[] = [];
  for (const match of specContent.matchAll(FR_DECLARATION)) {
    ids.push(match[1]);
  }
  return ids;
}

async function listMarkdown(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((entry) => entry.endsWith(".md"));
  } catch {
    return [];
  }
}

async function listYaml(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter(
      (entry) => (entry.endsWith(".yaml") || entry.endsWith(".yml")) && entry !== ".gitkeep",
    );
  } catch {
    return [];
  }
}

/**
 * Parse the spec snapshot a plan stamped at creation, e.g.:
 *   Spec snapshot: hash=ab12cd34ef56 FRs=[FR-001, FR-002]
 * Returns null when absent (plans authored before snapshots existed).
 */
function parseSpecSnapshot(planContent: string): SpecSnapshot | null {
  const match = planContent.match(/^Spec snapshot:\s*hash=([0-9a-f]+)\s+FRs=\[([^\]]*)\]/m);
  if (!match) return null;
  const frIds = match[2]
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return { hash: match[1], frIds };
}

/**
 * Extract the spec a plan references from its "## Spec" section.
 *
 * Exported because the graph deriver reads the same pointer for the same purpose — resolving a
 * plan's `implements:` ids against the spec that defines them — and a second parser for one line of
 * syntax is how the two would come to disagree about which plans have a spec at all.
 */
export function parseSpecRef(planContent: string): string | null {
  const lines = planContent.split("\n");
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].trim() === "## Spec") {
      // The reference is the next non-empty line, e.g. "specs/project-integrity.md".
      for (let next = index + 1; next < lines.length; next++) {
        const candidate = lines[next].trim();
        if (candidate === "") continue;
        return candidate.replace(/^specs\//, "");
      }
    }
  }
  return null;
}

/**
 * Where a detect run reads a project's artifacts from.
 *
 * Every existing caller detects the repo root from the config and passes nothing, which is what
 * `projectsDir` being optional means. The caller that supplies one is the read-only core the eval
 * surface runs: it is handed a root and has to answer from that root rather than from wherever the
 * process happens to be, and a detect engine that consulted the ambient config would quietly report
 * on a different project than the one it was asked about.
 */
export interface DetectOptions {
  /** The domain's projects directory. Omitted, the repo config's is used. */
  readonly projectsDir?: string;
  /**
   * The repository root, for a supplied projects directory that is not at the legacy depth
   * (a workspace's). Omitted, the root is derived from the legacy layout.
   */
  readonly rootDir?: string;
  /** The mounted workspaces with their boundaries, in workspace mode. Omitted, the repo config's. */
  readonly workspaces?: KnowledgeRoots["workspaces"];
  /** A working copy of the repository of a project's shared pages, checked in place of the clone. */
  readonly copy?: unknown;
}

/**
 * Load a project's specs, plans, and state into an in-memory model.
 * Unreadable or malformed artifacts are recorded as loadErrors rather than
 * throwing, so a single bad file never aborts the whole scan.
 */
export async function loadProjectModel(
  project: string,
  options: DetectOptions = {},
): Promise<ProjectModel> {
  const loadErrors: Violation[] = [];

  // One resolver rather than `projectPath` at seven call sites: a supplied root that half the reads
  // honoured would build a model out of two projects.
  const at = (...segments: string[]): string =>
    options.projectsDir === undefined
      ? projectPath(project, ...segments)
      : join(options.projectsDir, project, ...segments);

  // Specs
  const specs: SpecModel[] = [];
  const specFiles = await listMarkdown(at("specs"));
  for (const file of specFiles) {
    try {
      const content = await readMarkdown(at("specs", file));
      specs.push({ file, frIds: new Set(extractFrIds(content)), content, scIds: extractScIds(content) });
    } catch {
      loadErrors.push({
        rule: "load-error",
        artifact: `specs/${file}`,
        identifier: file,
        message: `Could not read spec file "${file}".`,
      });
    }
  }

  // Plans
  const plans: PlanModel[] = [];
  const planFiles = await listMarkdown(at("plans"));
  for (const file of planFiles) {
    try {
      const content = await readMarkdown(at("plans", file));
      plans.push({
        file,
        specRef: parseSpecRef(content),
        tasks: parsePlanTasks(content),
        specSnapshot: parseSpecSnapshot(content),
        doneWhen: parseDoneWhen(content),
      });
    } catch {
      loadErrors.push({
        rule: "load-error",
        artifact: `plans/${file}`,
        identifier: file,
        message: `Could not read plan file "${file}".`,
      });
    }
  }

  // meta.yaml
  let activeMilestones: string[] = [];
  const metaPath = at("state", "meta.yaml");
  if (await fileExists(metaPath)) {
    try {
      const meta = await readYaml<{ activeMilestones?: string[] }>(metaPath);
      activeMilestones = Array.isArray(meta?.activeMilestones) ? meta.activeMilestones : [];
    } catch {
      loadErrors.push({
        rule: "load-error",
        artifact: "state/meta.yaml",
        identifier: "meta.yaml",
        message: "Could not parse state/meta.yaml.",
      });
    }
  }

  // Milestone YAMLs
  const milestones: MilestoneModel[] = [];
  const milestoneFiles = await listYaml(at("state", "milestones"));
  for (const file of milestoneFiles) {
    try {
      const milestone = await readYaml<{
        milestone?: string;
        plan?: string;
        tasks?: Record<string, { status?: string }>;
      }>(at("state", "milestones", file));
      const taskEntries = Object.values(milestone?.tasks ?? {});
      milestones.push({
        file,
        name: milestone?.milestone ?? file.replace(/\.(yaml|yml)$/, ""),
        plan: milestone?.plan ?? null,
        taskIds: milestone?.tasks ? Object.keys(milestone.tasks) : [],
        supersededTaskIds: Object.entries(milestone?.tasks ?? {})
          .filter(([, task]) => task.status === "superseded")
          .map(([taskId]) => taskId),
        allTasksDone:
          taskEntries.length > 0 &&
          taskEntries.every((task) => task.status === "done" || task.status === "completed"),
        allTasksTerminal:
          taskEntries.length > 0 && taskEntries.every((task) => isTerminalTaskStatus(task.status)),
      });
    } catch {
      loadErrors.push({
        rule: "load-error",
        artifact: `state/milestones/${file}`,
        identifier: file,
        message: `Could not parse milestone file "${file}".`,
      });
    }
  }

  // History ledger (state/history.yaml) — milestone names, plus the status and
  // plan pointer that closure classification needs. Live ledgers carry the plan
  // in both bare and "plans/"-prefixed form, so it is normalised on the way in.
  let ledgeredMilestones = new Set<string>();
  let ledgerEntries: LedgerRef[] = [];
  try {
    const ledger = await readOrInitLedger(project, options.projectsDir);
    ledgeredMilestones = new Set(ledger.milestones.map((milestone) => milestone.name));
    ledgerEntries = ledger.milestones.map((milestone) => ({
      name: milestone.name,
      status: milestone.status ?? "",
      plan: milestone.plan ? milestone.plan.replace(/^plans\//, "") : null,
    }));
  } catch {
    loadErrors.push({
      rule: "load-error",
      artifact: "state/history.yaml",
      identifier: "history.yaml",
      message: "Could not parse state/history.yaml.",
    });
  }

  return {
    project,
    specs,
    plans,
    activeMilestones,
    milestones,
    ledgeredMilestones,
    ledgerEntries,
    loadErrors,
  };
}

/** FR-001: every task `implements` FR must exist in the plan's referenced spec. */
export function checkImplementsResolves(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  const specsByFile = new Map(model.specs.map((spec) => [spec.file, spec]));

  for (const plan of model.plans) {
    if (plan.specRef === null) {
      violations.push({
        rule: "plan-spec-ref-missing",
        artifact: `plans/${plan.file}`,
        identifier: plan.file,
        message: `Plan "${plan.file}" has no parseable Spec reference.`,
      });
      continue;
    }
    const spec = specsByFile.get(plan.specRef);
    if (!spec) {
      violations.push({
        rule: "plan-spec-ref-missing",
        artifact: `plans/${plan.file}`,
        identifier: plan.specRef,
        message: `Plan "${plan.file}" references spec "${plan.specRef}", which does not exist.`,
      });
      continue;
    }
    for (const task of plan.tasks) {
      for (const frId of task.implements) {
        if (!spec.frIds.has(frId)) {
          violations.push({
            rule: "implements-fr-resolves",
            artifact: `plans/${plan.file}`,
            identifier: task.task,
            message: `Task "${task.task}" implements "${frId}", which is not defined in spec "${plan.specRef}".`,
          });
        }
      }
    }
  }
  return violations;
}

/** FR-001: every active milestone in meta.yaml must have a milestone YAML file. */
export function checkActiveMilestoneHasFile(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  const milestoneNames = new Set(model.milestones.map((milestone) => milestone.name));
  const milestoneFileStems = new Set(
    model.milestones.map((milestone) => milestone.file.replace(/\.(yaml|yml)$/, "")),
  );

  for (const active of model.activeMilestones) {
    if (!milestoneNames.has(active) && !milestoneFileStems.has(active)) {
      violations.push({
        rule: "active-milestone-has-file",
        artifact: "state/meta.yaml",
        identifier: active,
        message: `Active milestone "${active}" has no state/milestones/${active}.yaml file.`,
      });
    }
  }
  return violations;
}

/** FR-001: every task id in a milestone YAML must exist in the milestone's plan. */
export function checkMilestoneTaskExistsInPlan(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];

  for (const milestone of model.milestones) {
    if (milestone.taskIds.length === 0) continue;
    if (milestone.plan === null) {
      violations.push({
        rule: "milestone-plan-ref-missing",
        artifact: `state/milestones/${milestone.file}`,
        identifier: milestone.name,
        message: `Milestone "${milestone.name}" tracks tasks but references no plan.`,
      });
      continue;
    }
    // The milestone's plan ref may be a filename or a "plans/..." path.
    const planRef = milestone.plan.replace(/^plans\//, "");
    const plan = model.plans.find((candidate) => candidate.file === planRef);
    if (!plan) {
      violations.push({
        rule: "milestone-plan-ref-missing",
        artifact: `state/milestones/${milestone.file}`,
        identifier: milestone.plan,
        message: `Milestone "${milestone.name}" references plan "${milestone.plan}", which does not exist.`,
      });
      continue;
    }
    const planTaskIds = new Set(plan.tasks.map((task) => task.task));
    // A superseded task is the one kind the plan may legitimately no longer carry:
    // superseding a task and rewriting the plan around whatever changed are the same
    // event, so flagging it would ask the operator to repair a record that is already
    // right. Every other status still has to resolve against the plan.
    const superseded = new Set(milestone.supersededTaskIds);
    for (const taskId of milestone.taskIds) {
      if (!planTaskIds.has(taskId) && !superseded.has(taskId)) {
        violations.push({
          rule: "milestone-task-in-plan",
          artifact: `state/milestones/${milestone.file}`,
          identifier: taskId,
          message: `Milestone "${milestone.name}" tracks task "${taskId}", absent from plan "${planRef}".`,
        });
      }
    }
  }
  return violations;
}

/**
 * Note on task-id uniqueness: task IDs (P{phase}.{task}) are plan-scoped by
 * design — phase numbering restarts per plan, and a milestone references exactly
 * one plan, so the same ID in two plans is unambiguous. Within-plan uniqueness is
 * already enforced by validation/schemas.ts at create time. A cross-plan
 * "duplicate" check would therefore flag every healthy multi-plan project; it is
 * intentionally not implemented here.
 */

/** FR-003: every task `verify` must be a runnable command, not prose. */
export function checkVerifyQuality(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  for (const plan of model.plans) {
    for (const task of plan.tasks) {
      const assessment = assessVerify(task.verify);
      if (!assessment.runnable) {
        violations.push({
          rule: "verify-runnable",
          artifact: `plans/${plan.file}`,
          identifier: task.task,
          message: `Task "${task.task}" verify is not runnable: ${assessment.reason}.`,
        });
      }
    }
  }
  return violations;
}

/**
 * FR-007: flag specs that evolved after a plan was authored. Compares the spec's
 * snapshot (stamped in the plan at creation) against the spec's current state:
 * FRs added/removed, and a content-changed advisory when wording/acceptance shifted
 * without changing the FR set. Plans with no snapshot (authored before this existed)
 * have no baseline and are skipped — never an error.
 */
export function checkSpecDrift(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  const specsByFile = new Map(model.specs.map((spec) => [spec.file, spec]));

  for (const plan of model.plans) {
    if (plan.specSnapshot === null || plan.specRef === null) continue;
    const spec = specsByFile.get(plan.specRef);
    if (!spec) continue; // missing-spec is reported by checkImplementsResolves

    if (contentHash(spec.content) === plan.specSnapshot.hash) continue; // unchanged

    const snapshotFrs = new Set(plan.specSnapshot.frIds);
    const currentFrs = spec.frIds;
    const added = [...currentFrs].filter((id) => !snapshotFrs.has(id));
    const removed = [...snapshotFrs].filter((id) => !currentFrs.has(id));

    for (const id of added) {
      violations.push({
        rule: "spec-drift-fr-added",
        artifact: `plans/${plan.file}`,
        identifier: id,
        message: `Spec "${plan.specRef}" gained ${id} since this plan was authored — review whether the plan should cover it.`,
      });
    }
    for (const id of removed) {
      violations.push({
        rule: "spec-drift-fr-removed",
        artifact: `plans/${plan.file}`,
        identifier: id,
        message: `Spec "${plan.specRef}" no longer defines ${id}, which this plan was authored against.`,
      });
    }
    if (added.length === 0 && removed.length === 0) {
      violations.push({
        rule: "spec-drift-content",
        artifact: `plans/${plan.file}`,
        identifier: plan.specRef,
        message: `Spec "${plan.specRef}" changed (wording/acceptance) since this plan was authored, though its FR set is unchanged.`,
      });
    }
  }
  return violations;
}

/**
 * FR-006: a milestone completed from execution state (has a milestone YAML, all
 * tasks done, not currently active) must have an entry in state/history.yaml.
 * Plan-only milestones with no execution YAML are NOT flagged here — those are
 * surfaced as confirmation candidates by `sync-history`, not as validate errors.
 */
export function checkLedgerCompleteness(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  for (const milestone of model.milestones) {
    // The same set `complete` closes on: a milestone with a superseded task closed, and
    // an unrecorded closure is the gap this rule exists to name.
    if (!milestone.allTasksTerminal) continue;
    if (model.activeMilestones.includes(milestone.name)) continue;
    if (model.ledgeredMilestones.has(milestone.name)) continue;
    violations.push({
      rule: "ledger-completeness",
      artifact: `state/milestones/${milestone.file}`,
      identifier: milestone.name,
      message: `Milestone "${milestone.name}" is complete but absent from state/history.yaml — run sync-history.`,
    });
  }
  return violations;
}

const SUCCESS_CRITERION_UNMET = "success-criterion-unmet";

/**
 * A spec success criterion no plan's Done When meets, once every plan of that spec is closed.
 * While any plan is still live the criterion may yet be met, so nothing is reported. "Closed" is
 * the archived-plan classification, the same judgement the exemption uses. Specs declaring no
 * criteria impose nothing.
 */
export function checkSuccessCriteriaMet(model: ProjectModel): Violation[] {
  const violations: Violation[] = [];
  const archivedPlans = classifyPlanArchival(model);
  for (const spec of model.specs) {
    const scIds = spec.scIds ?? [];
    if (scIds.length === 0) continue;
    const plans = model.plans.filter((plan) => plan.specRef === spec.file);
    if (plans.length === 0 || !plans.every((plan) => archivedPlans.get(plan.file) === true)) continue;
    const met = new Set(plans.flatMap((plan) => (plan.doneWhen ?? []).flatMap((entry) => entry.meets ?? [])));
    for (const scId of scIds) {
      if (met.has(scId)) continue;
      violations.push({
        rule: SUCCESS_CRITERION_UNMET,
        artifact: `specs/${spec.file}`,
        identifier: scId,
        message:
          `Success criterion "${scId}" of spec "${spec.file}" is met by no plan's Done When, and all ` +
          `${plans.length} of its plan(s) are closed — plan the work that meets it, or revise the spec.`,
      });
    }
  }
  return violations;
}

/**
 * The knowledge base's structural and source checks (knowledge/checks.ts). They read the project's
 * knowledge/ directory and the codebases beside the projects tree rather than the artifact model.
 */
async function knowledgeViolations(project: string, options: DetectOptions): Promise<Violation[]> {
  if (typeof (options.projectsDir ?? config.projectsDir) !== "string") return [];
  // A project's knowledge base sits in its own workspace; the root is passed explicitly in workspace
  // mode, where the projects folder is not three levels below it. Legacy mode derives it as before.
  const projectsDir = options.projectsDir ?? projectsDirFor(project);
  const rootDir = options.rootDir ?? (options.projectsDir === undefined && config.instance?.mode === "instance" ? config.rootDir : undefined);
  // Left out, every name on a page would pass as one that may be told.
  const workspaces = options.workspaces ?? (config.instance?.mode === "instance" ? config.instance.workspaces : undefined);
  return checkKnowledge({ ...rootsFromProjectsDir(projectsDir, rootDir), ...(workspaces === undefined ? {} : { workspaces }) }, project, options.copy);
}

/** Run all cross-artifact invariants for a project and aggregate violations. */
export async function runInvariants(project: string): Promise<Violation[]> {
  const model = await loadProjectModel(project);
  return [
    ...model.loadErrors,
    ...checkImplementsResolves(model),
    ...checkActiveMilestoneHasFile(model),
    ...checkMilestoneTaskExistsInPlan(model),
    ...checkVerifyQuality(model),
    ...checkSpecDrift(model),
    ...checkLedgerCompleteness(model),
    ...checkSuccessCriteriaMet(model),
    ...(await knowledgeViolations(project, {})),
  ];
}

/**
 * Rules withheld on archived plans. Each describes the plan's own prose — a
 * verify that reads as prose, a spec that moved on, a spec reference written
 * before the spec-first flow existed. Once the work is done and ledgered, none
 * can be resolved without rewriting the plan and falsifying the record.
 *
 * Deliberately absent: `implements-fr-resolves` (a task pointing at an FR that
 * does not exist is a broken graph link, and every measured instance sits on an
 * active milestone), `milestone-task-in-plan` and `ledger-completeness` (state
 * inconsistencies that stay real and fixable after a milestone closes).
 * `success-criterion-unmet` sits on a spec and fires only once its plans are
 * archived, so it is exempted by its own test in `runDetect` instead. The
 * knowledge rules are absent too: none sits on a plan, and a knowledge base
 * describes the present, so nothing about it becomes history.
 */
export const ARCHIVED_PLAN_EXEMPT_RULES: ReadonlySet<string> = new Set([
  "verify-runnable",
  "spec-drift-content",
  "spec-drift-fr-added",
  "spec-drift-fr-removed",
  "plan-spec-ref-missing",
]);

/** Detect output split into what is actionable and what was withheld as history. */
export interface DetectResult {
  /** Violations the operator can act on. */
  violations: Violation[];
  /** Violations withheld because they sit on archived plans. Never dropped silently. */
  exempted: Violation[];
  /** Count of `exempted`, so a report can name it without re-deriving. */
  exemptedCount: number;
}

/**
 * Run the detect engine and partition its findings by the archived-plan rule.
 *
 * This is a new entry point rather than a change to `runInvariants`, whose
 * array return three callers already depend on. The checks themselves are
 * untouched: exemption is applied to the aggregate, so a rule outside the
 * exempt set keeps firing on archived plans exactly as before.
 *
 * The partition is always computed. Showing the withheld findings is a
 * presentation choice for the caller — deliberately not an option here, so no
 * caller can accidentally treat withheld history as actionable (which is how
 * violation telemetry would end up re-recording it on every inspection).
 *
 * Reading is all it does. The telemetry write that follows a CLI validate is the command's, not
 * this function's, which is what lets the eval allowlist carry validate: a corpus sweep calls
 * detection and writes nothing at all.
 */
export async function runDetect(project: string, options: DetectOptions = {}): Promise<DetectResult> {
  const model = await loadProjectModel(project, options);
  const all = [
    ...model.loadErrors,
    ...checkImplementsResolves(model),
    ...checkActiveMilestoneHasFile(model),
    ...checkMilestoneTaskExistsInPlan(model),
    ...checkVerifyQuality(model),
    ...checkSpecDrift(model),
    ...checkLedgerCompleteness(model),
    ...checkSuccessCriteriaMet(model),
    ...(await knowledgeViolations(project, options)),
  ];

  const archivedPlans = classifyPlanArchival(model);
  // The archived-plan exemption as it applies to an unmet criterion: when none of the spec's closed
  // plans has a Done When section, the criteria were added after the work was archived, and only
  // rewriting those plans could meet them.
  const criteriaPostdatePlans = new Set(
    model.specs
      .filter((spec) =>
        model.plans
          .filter((plan) => plan.specRef === spec.file)
          .every((plan) => (plan.doneWhen ?? []).length === 0),
      )
      .map((spec) => `specs/${spec.file}`),
  );
  const violations: Violation[] = [];
  const exempted: Violation[] = [];
  for (const violation of all) {
    const planFile = violation.artifact.startsWith("plans/")
      ? violation.artifact.slice("plans/".length)
      : null;
    const isExempt =
      (planFile !== null &&
        ARCHIVED_PLAN_EXEMPT_RULES.has(violation.rule) &&
        archivedPlans.get(planFile) === true) ||
      (violation.rule === SUCCESS_CRITERION_UNMET && criteriaPostdatePlans.has(violation.artifact));
    (isExempt ? exempted : violations).push(violation);
  }
  return { violations, exempted, exemptedCount: exempted.length };
}
