import { toKebabCase } from "../utils/naming.js";
import { parseDoneWhen, renderDoneWhenChecklist, type DoneWhenEntry } from "../templates/plan.js";
import type { PlanTask } from "../tools/get-next-tasks.js";
import type { CloseChecks, PlanProofs } from "../tasks/close-checks.js";
import { NO_RECORD, notCompared, type Built, type LooksInput, type ReaderComparison, type ReaderComparisonOptions, type PlanReview, type ReviewAnswerInput } from "../tasks/waiting.js";
import { partNotUsed } from "../layers.js";
import { writePlain } from "../utils/plain-write.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Callable command core — the write-command logic (claim-task, update-status,
 * complete) as plain async functions that take validated input and either return
 * a result object or throw a CommandError. Both the CLI wrappers and the web
 * companion's HTTP endpoints call this one core, so there is a single write path
 * with no second raw-file-write path to drift. Nothing
 * here calls process.exit — that stays in the CLI wrapper.
 */

/** complete lists the plan's Done When as a claim made by this completion; deciding each is met stays with the operator. */
export const DONE_WHEN_REMINDER =
  "This completion claims the plan's Done When outcomes, recorded in the ledger entry. Each is judged by the operator, not the tool.";

/** A recoverable command failure: the CLI turns it into a fail() exit, the web layer into an error response. */
export class CommandError extends Error {
  details?: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.name = "CommandError";
    this.details = details;
  }
}

/** Descriptive milestone phrases normalize to a kebab-case slug. */
export function resolveMilestoneName(input: string): string {
  return toKebabCase(input);
}

export async function upsertMeta(
  project: string,
  milestone: string,
  utils: {
    projectPath: (...s: string[]) => string;
    fileExists: (p: string) => Promise<boolean>;
    readYaml: <T>(p: string) => Promise<T>;
    writeYaml: (p: string, d: unknown) => Promise<void>;
  },
): Promise<void> {
  const metaPath = utils.projectPath(project, "state", "meta.yaml");
  const { withFileLock } = await import("../utils/files.js");
  await withFileLock(metaPath, async () => {
    let meta: any;
    if (await utils.fileExists(metaPath)) {
      meta = await utils.readYaml(metaPath);
    } else {
      meta = { version: 2, lastUpdated: "", activeMilestones: [] };
    }
    if (!meta.activeMilestones) meta.activeMilestones = [];
    if (!meta.activeMilestones.includes(milestone)) {
      meta.activeMilestones.push(milestone);
    }
    meta.lastUpdated = new Date().toISOString();
    await utils.writeYaml(metaPath, meta);
  });
}

/** Best-effort activity emission; a broken store never breaks a command. */
export async function emitActivity(
  kind: string,
  anchors: { project: string; milestone?: string; task?: string; meta?: Record<string, unknown> },
): Promise<void> {
  try {
    const { config } = await import("../config.js");
    const { emitStateEvent } = await import("../activity/emit.js");
    await emitStateEvent(config.rootDir, kind, anchors);
  } catch {
    // best-effort: swallow emitter errors
  }
}

/**
 * Run the drift detector for a project, returning a compact summary (null on
 * failure). Uses the same partitioned entry point as the validate command, so
 * the count appended after a state change agrees with what `/validate` reports.
 * A finding must not be actionable on one surface and withheld on another.
 */
export async function detectSummary(
  project: string,
): Promise<{ count: number; violations: unknown[]; exempted: number } | null> {
  try {
    const { runDetect } = await import("../validation/invariants.js");
    const result = await runDetect(project);
    return {
      count: result.violations.length,
      violations: result.violations,
      exempted: result.exemptedCount,
    };
  } catch {
    return null;
  }
}

/**
 * Answer a decision card through the card command path (load → mutate → save),
 * never a raw web write. Sets the card answered with its answer and answeredBy,
 * and returns the derived match flags + class so the caller can emit card-answered
 * with the v2 meta conventions. Throws CommandError if the inbox or card is absent.
 */
export async function answerCardCore(data: any): Promise<any> {
  const { project, cardId, answer } = data;
  if (!project || !data.milestone || !cardId || typeof answer !== "string" || answer === "") {
    throw new CommandError("Missing required: project, milestone, cardId, answer");
  }
  const milestone = resolveMilestoneName(data.milestone);
  const answeredBy = typeof data.answeredBy === "string" && data.answeredBy !== "" ? data.answeredBy : "web:companion";

  const { config } = await import("../config.js");
  const { loadCards, answerInFile, cardFilePath } = await import("../posture/cards.js");
  const { projectsDirFor, fileExists, withFileLock } = await import("../utils/files.js");
  const cardPath = cardFilePath(projectsDirFor(project), project, milestone);
  const notFound = () => new CommandError(`Card "${cardId}" not found in ${project}/${milestone}`);
  // Without an inbox there may be no folder to lock in.
  if (!(await fileExists(cardPath))) throw notFound();
  const card = await withFileLock(cardPath, async () => {
    const { cards, invalid } = await loadCards(cardPath);
    const found = cards.find((entry) => entry.id === cardId);
    if (!found) {
      const unread = invalid.find((entry) => entry.id === cardId);
      throw unread ? new CommandError(`Card "${cardId}" in ${project}/${milestone} cannot be read: ${unread.reason}`) : notFound();
    }
    await answerInFile(cardPath, cardId, answer, answeredBy);
    return found;
  });

  return {
    project,
    milestone,
    cardId,
    answer,
    answeredBy,
    class: card.class,
    matchedRecommendation: answer === card.recommendation.option,
    matchedDefault: answer === card.default,
  };
}

/**
 * The plan file a milestone's state points at: its `plan` ref as written or with `.md`, else any
 * plan whose filename contains the milestone name. A full path, or null when none resolves.
 */
export async function resolvePlanFile(project: string, milestone: string, planRef?: string): Promise<string | null> {
  const { projectPath, fileExists } = await import("../utils/files.js");
  const { readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");

  if (planRef) {
    for (const candidate of [planRef, `${planRef}.md`]) {
      const path = projectPath(project, "plans", candidate);
      if (await fileExists(path)) return path;
    }
  }
  const plansDir = projectPath(project, "plans");
  try {
    const entries = await readdir(plansDir);
    const match = entries.find((e: string) => e.endsWith(".md") && e.includes(milestone));
    if (match) return join(plansDir, match);
  } catch { /* no plans dir */ }
  return null;
}

/**
 * Create a project: its folder skeleton and starting files, in the default workspace or the one
 * named by `workspace`. Project names are unique across mounted workspaces, so a name any workspace
 * already holds is refused. Returns the result or throws CommandError. Every path is built from the
 * chosen projects folder rather than looked up by name, because the folder does not exist yet.
 */
export async function initCore(data: any): Promise<any> {
  const { name, vision, stack, conventions, workspace } = data;
  if (!name || !vision || !stack) throw new CommandError("Missing required: name, vision, stack");

  const { fileExists, ensureDir, writeYaml, writeMarkdown, newProjectTarget, projectWorkspace, isWorkspaceMode } = await import("../utils/files.js");
  const { renderProjectMd, getProjectStructure } = await import("../templates/project.js");
  const { UnknownWorkspaceError, ProjectConflictError } = await import("../workspaces/resolve.js");
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");

  const { isKebabCase } = await import("../utils/naming.js");
  if (!isKebabCase(name)) throw new CommandError("Name must be kebab-case");
  if (workspace !== undefined && (typeof workspace !== "string" || workspace === "")) {
    throw new CommandError("Invalid workspace: expected the name of a mounted workspace");
  }

  let target: { workspace: string; projectsDir: string };
  let holder: { workspace: string } | null = null;
  try {
    target = newProjectTarget(workspace);
    holder = isWorkspaceMode() ? projectWorkspace(name) : null;
  } catch (error) {
    if (error instanceof UnknownWorkspaceError || error instanceof ProjectConflictError) throw new CommandError(error.message);
    throw error;
  }
  if (holder) throw new CommandError(`Project "${name}" already exists (workspace "${holder.workspace}")`);

  const projectRoot = join(target.projectsDir, name);
  if (await fileExists(join(projectRoot, "project.md"))) throw new CommandError(`Project "${name}" already exists`);

  const structure = getProjectStructure(name);

  // Create directories
  await ensureDir(join(projectRoot, "state", "milestones"));
  for (const entry of structure) {
    if (entry.endsWith("/")) await ensureDir(join(projectRoot, entry));
  }

  // Write files
  await writeMarkdown(join(projectRoot, "project.md"), renderProjectMd({ name, vision, stack, conventions }));
  await writeMarkdown(join(projectRoot, `load-${name}.md`), `# Load ${name}\n\n1. \`project.md\`\n2. \`state/meta.yaml\`\n`);
  await writeYaml(join(projectRoot, "state", "meta.yaml"), { version: 2, lastUpdated: new Date().toISOString().split("T")[0], activeMilestones: [] });
  writePlain(join(projectRoot, "state", "milestones", ".gitkeep"), "");
  await writeMarkdown(join(projectRoot, "roadmap.md"), `# ${name} Roadmap\n\n`);
  await writeMarkdown(join(projectRoot, "summary.md"), `# ${name} Summary\n\n`);
  await writeMarkdown(join(projectRoot, "todos.md"), `# ${name} Todos\n\n`);

  return { project: name, path: projectRoot, ...(isWorkspaceMode() ? { workspace: target.workspace } : {}) };
}

/** A milestone's state as it is on disk, or a new one. */
async function readMilestoneState(msPath: string, milestone: string): Promise<any> {
  const { fileExists, readYaml } = await import("../utils/files.js");
  const msState: any = (await fileExists(msPath)) ? await readYaml(msPath) : { milestone, tasks: {} };
  if (!msState.tasks) msState.tasks = {};
  return msState;
}

/**
 * Read a milestone's state, change it and write it under its lock, so that a command closing at the
 * same moment loses nothing: the change is made to the state as it is then, not as it was read before
 * the checks. A change that throws writes nothing.
 */
async function changeMilestoneState<T>(msPath: string, milestone: string, change: (msState: any) => T | Promise<T>): Promise<T> {
  const { withFileLock, writeYaml } = await import("../utils/files.js");
  return withFileLock(msPath, async () => {
    const msState = await readMilestoneState(msPath, milestone);
    const result = await change(msState);
    await writeYaml(msPath, msState);
    return result;
  });
}

/** Why a task cannot be claimed in the state given: done, superseded, blocked, or waiting on a task of the plan. */
function refuseClaim(msState: any, taskId: string, task: PlanTask | undefined): void {
  const existing = msState.tasks[taskId];
  if (existing?.status === "done") throw new CommandError(`Task "${taskId}" is already done`);
  // Superseded is terminal in the same way done is: the task was closed because the
  // question it answered changed, so claiming it would reopen work nobody decided to redo.
  if (existing?.status === "superseded") {
    throw new CommandError(
      `Task "${taskId}" was superseded: ${existing.reason ?? "no reason recorded"}. ` +
        `Set it back to pending with update-status if the question is live again.`,
    );
  }
  if (existing?.status === "blocked") throw new CommandError(`Task "${taskId}" is blocked: ${existing.blocker ?? "no reason given"}`);
  const blocking = (task?.blockedBy ?? []).filter((dep) => msState.tasks[dep]?.status !== "done");
  if (blocking.length > 0) throw new CommandError(`Task "${taskId}" blocked by: ${blocking.join(", ")}`);
}

/** Claim an unblocked task (→ in_progress). Returns the result or throws CommandError. */
export async function claimTaskCore(data: any, deps: CoreDeps = {}): Promise<any> {
  const { project, taskId } = data;
  if (!project || !data.milestone || !taskId) {
    throw new CommandError("Missing required: project, milestone, taskId");
  }
  const milestone = resolveMilestoneName(data.milestone);

  const { projectPath, fileExists, readYaml, writeYaml, readMarkdown, ensureDir, resolvePlanRef } = await import("../utils/files.js");
  const { parsePlanTasks, parsePlanInvariants, resolveTaskPosture, INVARIANTS_REMINDER } = await import("../tools/get-next-tasks.js");
  const { join } = await import("node:path");

  const msDir = projectPath(project, "state", "milestones");
  const msPath = join(msDir, `${milestone}.yaml`);
  await ensureDir(msDir);

  const read = await readMilestoneState(msPath, milestone);
  const planRef = read.plan ?? (await resolvePlanRef(project, milestone, data.plan));
  if (!planRef) {
    throw new CommandError(
      `Could not resolve a plan for milestone "${milestone}". Create the plan first (named to match the milestone) or pass "plan".`,
    );
  }

  const planFile = await resolvePlanFile(project, milestone, planRef);

  let planInvariants: string[] = [];
  let doneWhen: DoneWhenEntry[] = [];
  let uiWork: string | null = null;
  let isTextWork = false;
  let designSystemOverride: string | null = null;
  let task: PlanTask | undefined;
  let planContent = "";
  if (planFile) {
    planContent = await readMarkdown(planFile);
    planInvariants = parsePlanInvariants(planContent);
    doneWhen = parseDoneWhen(planContent);
    const { resolveUiWork, resolveTextWork, resolveDesignSystemOverride } = await import("../tasks/plan-fields.js");
    uiWork = resolveUiWork(planContent, taskId);
    isTextWork = resolveTextWork(planContent, taskId) === "text";
    designSystemOverride = resolveDesignSystemOverride(planContent, taskId);
    const planTasks = parsePlanTasks(planContent);
    task = planTasks.find((t) => t.task === taskId);
    // A plan in a form whose tasks cannot be read, and a task the state holds already, are claimed as before.
    if (task === undefined && planTasks.length > 0 && read.tasks[taskId] === undefined) {
      throw new CommandError(`Task "${taskId}" is not in the plan ${planRef}. Its tasks: ${planTasks.map((t) => t.task).join(", ")}`);
    }
  }
  refuseClaim(read, taskId, task);
  const posture = resolveTaskPosture(planContent, taskId, await readMarkdown(projectPath(project, "project.md")).catch(() => ""));

  // A task claimed again keeps the state of its first claim, which its close compares against.
  const { keepClaimedState, triedOnceOnly } = await import("../tasks/claimed-state.js");
  const kept = read.tasks[taskId]?.claimed ?? (await keptAtClaim(project, task, planContent, keepClaimedState));
  const { takeBackBuild } = await import("../tasks/waiting.js");
  const { stampStartDate, todayDate } = await import("../utils/history.js");
  const claimed = await changeMilestoneState(msPath, milestone, (msState) => {
    refuseClaim(msState, taskId, task);
    msState.plan ??= planRef;
    const first = msState.tasks[taskId]?.claimed ?? kept;
    msState.tasks[taskId] = { status: "in_progress", claimed: first };
    if ("repositories" in first) keepFirst(msState, first.repositories);
    takeBackBuild(msState);
    stampStartDate(msState, todayDate());
    return first;
  });

  await upsertMeta(project, milestone, { projectPath, fileExists, readYaml, writeYaml });
  await emitActivity("task-claimed", { project, milestone, task: taskId });

  const result: any = { project, milestone, taskId, status: "in_progress" };
  const once = triedOnceOnly(claimed);
  if (once !== null) result.proof = once;
  if (planInvariants.length > 0) result.invariants = { commands: planInvariants, reminder: INVARIANTS_REMINDER };
  // The outcome the work serves travels with every claim, so an executor in a fresh context sees it too.
  if (doneWhen.length > 0) result.doneWhen = doneWhen;

  // A milestone that has been checkpointed resumes from its notes: the claim points at them.
  const notesFile = projectPath(project, "state", "notes", `${milestone}.md`);
  if (await fileExists(notesFile)) {
    const { config } = await import("../config.js");
    const { relative } = await import("node:path");
    result.notesPath = relative(config.rootDir, notesFile);
  }

  // A task that resolves to UI work gets the project's design system, so the implementing agent
  // starts from real tokens rather than inventing them. Follows how invariants are surfaced here:
  // the payload carries what the agent needs and the CLI never acts on it.
  // `explore` is included: exploratory work needs the tokens loaded precisely so the agent can see
  // what it is departing from, and it is still held to the fundamentals. Withholding them there would
  // make the level indistinguishable from `none` at the moment it matters most.
  if (uiWork === "ui" || uiWork === "mixed" || uiWork === "explore") {
    const designSystem = deps.designSystemForClaim === undefined ? DESIGN_NOT_LOOKED_AT : await deps.designSystemForClaim(project, designSystemOverride);
    if (designSystem) result.designSystem = designSystem;
  }
  const bearsOn = task === undefined ? undefined : await bearsOnTask(project, task, planContent);
  if (bearsOn !== undefined) result.bearsOn = bearsOn;
  if (posture && posture.level !== "standard") result.postureGuide = { ...posture, ...(await guideForClaim(POSTURE_GUIDE, "The guide on posture")) };
  if (isTextWork) result.writingGuide = await guideForClaim(WRITING_GUIDE, "The guide on writing");
  return result;
}

/** The facts and skills that bear on a task, or undefined; a records problem never stops a claim. */
async function bearsOnTask(project: string, task: PlanTask, planContent: string): Promise<unknown | undefined> {
  try {
    const { config } = await import("../config.js");
    const { projectPath, readMarkdown } = await import("../utils/files.js");
    const { rootRelative } = await import("../workspaces/personal.js");
    const { engineDirForReading } = await import("../workspaces/layers.js");
    const { bearingForClaim } = await import("../brief/brief.js");
    const specName = /\bspecs\/[\w.-]+\.md/.exec(planContent)?.[0];
    const specPath = specName === undefined ? undefined : projectPath(project, specName);
    const spec = specPath === undefined ? undefined : await readMarkdown(specPath).catch(() => undefined);
    return await bearingForClaim(task, project, { rootDir: config.rootDir, projectsDir: config.projectsDir, engineDir: engineDirForReading(config), instance: config.instance }, { ...(spec === undefined ? {} : { spec }), known: specPath === undefined ? [] : [rootRelative(config.instance, specPath)] });
  } catch {
    return undefined;
  }
}

/** Said to the claim of a UI task, in the form of a design system that was not found, since nothing would read as a project that declares none. */
const DESIGN_NOT_LOOKED_AT = { status: "not-looked-at", message: `The design system of this task was not looked at: ${partNotUsed("design")}.` };

/** The product's guides that come with a claim, from the engine's folder. */
const WRITING_GUIDE = "domains/it/writing.md";
const POSTURE_GUIDE = "domains/it/control-posture.md";

/** A guide whole, so the agent that claims the task need not be told to open it; one that cannot be read is said and stops no claim. */
async function guideForClaim(guide: string, name: string): Promise<{ path: string; text: string } | { path: string; fault: string }> {
  const { config } = await import("../config.js");
  const { join, relative } = await import("node:path");
  const { readFile } = await import("node:fs/promises");
  const file = join(config.engineDir, guide);
  const path = relative(config.rootDir, file);
  try {
    return { path, text: await readFile(file, "utf8") };
  } catch (error) {
    return { path, fault: `${name} could not be read (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}), so this task was claimed without it. Tell the person.` };
  }
}

/**
 * What the commands pass to a core: the checks of a close, which a call without them skips, and what
 * only a higher layer can answer. An answer that is absent means that the engine lacks its part.
 */
export interface CoreDeps {
  checks?: CloseChecks;
  /** The root of the host's records, which a close given a reader compares it against; without it there is no record. */
  transcriptRoot?: string;
  /** The design system a UI task works to, of the project or the one the task names; null when none is declared. */
  designSystemForClaim?: (project: string, override: string | null) => Promise<any | null>;
  /** Compares the session that names a plan's reader with those that built the plan. */
  compareReader?: (request: ReaderComparisonOptions) => Promise<ReaderComparison>;
  /** Takes the figures a completed plan is a moment for. */
  snapshotMetrics?: () => Promise<unknown>;
  /** How a plan stands whose work was reviewed with marks; null for one that was not. */
  reviewOfPlan?: (rootDir: string, project: string, milestone: string, plan: string | null) => Promise<PlanReview | null>;
  /** Keeps the person's answer to a review's page, on their yes to it. */
  keepReviewAnswer?: (input: ReviewAnswerInput, rootDir: string) => Promise<unknown>;
}

/** The day of the person's approval that the close of a reviewed plan rests on, undefined for a plan never reviewed with marks; a plan that lacks it is refused. */
async function approvalOf(deps: CoreDeps, project: string, milestone: string, planRef: string | undefined): Promise<string | undefined> {
  if (deps.reviewOfPlan === undefined) return undefined;
  const planFile = await resolvePlanFile(project, milestone, planRef);
  const { config } = await import("../config.js");
  // Asked also without a plan's file: a plan moved away was reviewed all the same.
  const review = await deps.reviewOfPlan(config.rootDir, project, milestone, planFile);
  if (!review) return undefined;
  if ("missing" in review) throw new CommandError(`Cannot complete: ${review.missing}`);
  return review.approvedOn;
}

/** The tasks of a milestone's plan, or none when it has no plan file. */
async function planTasksOf(project: string, milestone: string, planRef: string | undefined): Promise<PlanTask[]> {
  const planFile = await resolvePlanFile(project, milestone, planRef);
  if (!planFile) return [];
  const { readMarkdown } = await import("../utils/files.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  return parsePlanTasks(await readMarkdown(planFile));
}

/** Whether the project's test map runs a whole suite at night and at a release; a map that cannot be read does not. */
async function wholeSuiteElsewhere(project: string): Promise<boolean> {
  const { projectPath } = await import("../utils/files.js");
  const { readTestMap } = await import("../tests-for/map.js");
  return (await readTestMap(projectPath(project)).catch(() => null))?.repositories.some((entry) => entry.wholeSuite !== undefined) ?? false;
}

/** Keeps beside the tasks the state of each folder at the plan's first claim of it, which lasts until the plan closes. */
function keepFirst(msState: any, repositories: import("../tasks/claimed-state.js").KeptRepository[]): void {
  const since: typeof repositories = msState.since ?? [];
  const added = repositories.filter((kept) => !since.some((earlier) => earlier.path === kept.path && earlier.copy === kept.copy));
  if (added.length > 0) msState.since = [...since, ...added];
}

/** What of a task asks for a second run of its proof: a posture above standard, and the files at a risky boundary the plan names. */
async function riskOf(project: string, milestone: string, planRef: string | undefined, task: PlanTask | undefined, taskId: string): Promise<{ posture?: "review" | "driver"; files?: string[] }> {
  const { projectPath, readMarkdown } = await import("../utils/files.js");
  const { resolveTaskPosture } = await import("../tools/get-next-tasks.js");
  const content = (await planContentOf(project, milestone, planRef)) ?? "";
  const level = resolveTaskPosture(content, taskId, await readMarkdown(projectPath(project, "project.md")).catch(() => ""))?.level;
  const { signOfPath } = await import("../validation/risk-signs.js");
  const files = (task?.files ?? []).filter((file) => signOfPath(file) !== null);
  return { ...(level === "review" || level === "driver" ? { posture: level } : {}), ...(files.length === 0 ? {} : { files }) };
}

/** The working copies the plan's tasks name, for one task or for the whole plan; absent when codebases is read. */
async function copiesNamed(project: string, tasks: PlanTask[], task?: PlanTask): Promise<{ copies?: import("../tests-for/copies.js").Copies[] }> {
  const { config } = await import("../config.js");
  const { projectPath } = await import("../utils/files.js");
  const { placesOfTask } = await import("../tests-for/copies.js");
  const all = tasks.flatMap((entry) => entry.files ?? []);
  const context = { rootDir: config.rootDir, codebasesDir: config.codebasesDir, projectDir: () => projectPath(project) };
  const sets = await placesOfTask(project, task === undefined ? [] : (task.files ?? []), all, context);
  return sets.some((copies) => copies.size > 0) ? { copies: sets } : {};
}

/** The state a claim keeps, read in the working copy the plan's tasks name, else in codebases. */
async function keptAtClaim(project: string, task: PlanTask | undefined, planContent: string, keep: typeof import("../tasks/claimed-state.js").keepClaimedState): Promise<import("../tasks/claimed-state.js").ClaimedState> {
  const { config } = await import("../config.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  const { copies } = await copiesNamed(project, parsePlanTasks(planContent), task);
  return keep(config.codebasesDir, project, new Date(), copies?.[0]);
}

/** The tasks still open for a plan: those of the state that are not finished, then those of the plan never claimed. */
export async function openTasksOf(tasks: Record<string, { status: string }>, unclaimed: readonly string[], superseding: ReadonlySet<string> = new Set()): Promise<string[]> {
  const { TERMINAL_TASK_STATUSES } = await import("../utils/history.js");
  return [...Object.entries(tasks).filter(([id, ts]) => !superseding.has(id) && !TERMINAL_TASK_STATUSES.has(ts.status)).map(([id]) => id), ...unclaimed.filter((id) => !superseding.has(id))];
}

/** What the checks of a plan's end run: the tests of its change, the commands of its Done When and its invariants, in the copies its tasks name. */
export async function closeRequestOf(project: string, milestone: string, msState: { plan?: string; since?: unknown }, planned: string | null): Promise<import("../tasks/close-checks.js").MilestoneChecksRequest> {
  const { projectPath } = await import("../utils/files.js");
  const doneWhen = planned === null ? [] : parseDoneWhen(planned);
  const saysHowSeen = doneWhen.some((entry) => entry.command !== undefined || entry.look !== undefined);
  const prefix = `codebases/${project}/`;
  const tasksOfPlan = await planTasksOf(project, milestone, msState.plan);
  const files = tasksOfPlan.flatMap((task) => task.files ?? []).filter((file) => file.startsWith(prefix));
  const { parsePlanInvariants: invariantsOf } = await import("../tools/get-next-tasks.js");
  const commands =
    !saysHowSeen || planned === null
      ? []
      : [
          ...doneWhen.flatMap((entry) => (entry.command === undefined ? [] : [{ check: "done-when" as const, command: entry.command }])),
          ...invariantsOf(planned).map((command) => ({ check: "invariant" as const, command })),
        ];
  return { project, milestone, files: files.map((file) => file.slice(prefix.length)), ...(await copiesNamed(project, tasksOfPlan)), ...((await wholeSuiteElsewhere(project)) ? { projectDir: projectPath(project), since: (msState as any).since ?? [] } : {}), ...(commands.length === 0 ? {} : { commands }) };
}

/** The tasks of the plan that the state does not hold: never claimed, so never built nor proven. */
async function unclaimedTasks(project: string, milestone: string, planRef: string | undefined, tasks: Record<string, unknown>): Promise<string[]> {
  return (await planTasksOf(project, milestone, planRef)).map((task) => task.task).filter((id) => tasks[id] === undefined);
}

const neverClaimed = (ids: readonly string[]): string => (ids.length === 0 ? "" : `; the plan holds ${ids.join(", ")}, never claimed: claim and close it, or close the plan as superseded with a reason`);

/** The text of a milestone's plan, or null when it has none. */
async function planContentOf(project: string, milestone: string, planRef: string | undefined): Promise<string | null> {
  const planFile = await resolvePlanFile(project, milestone, planRef);
  return planFile ? (await import("../utils/files.js")).readMarkdown(planFile) : null;
}

/** What the task does to behaviour: the plan's word, or the builder's at the close with a reason where the plan said nothing. */
async function behaviourAtClose(project: string, milestone: string, planRef: string | undefined, taskId: string, data: any): Promise<{ behaviour: import("../tasks/plan-fields.js").TaskBehaviour; saidAtClose?: string }> {
  const planFile = await resolvePlanFile(project, milestone, planRef);
  const { resolveBehaviour } = await import("../tasks/plan-fields.js");
  const { BEHAVIOUR_KINDS, SECOND_READER } = await import("../validation/schemas.js");
  const planned = planFile ? resolveBehaviour(await (await import("../utils/files.js")).readMarkdown(planFile), taskId) : { kind: "new" as const, declared: false };
  if (data.kind === undefined) return { behaviour: planned };
  if (!BEHAVIOUR_KINDS.includes(data.kind)) throw new CommandError(`Invalid kind: "${data.kind}". Must be one of: ${BEHAVIOUR_KINDS.join(", ")}.`);
  if (planned.declared) throw new CommandError(`Task "${taskId}" says its kind in the plan (${planned.kind}); a kind is said at the close only where the plan says none.`);
  if (typeof data.kindReason !== "string" || data.kindReason.trim() === "") {
    throw new CommandError(`Missing required: kindReason. A kind said at the close stands in the list the second reader and the person read at the end of the plan, with its reason.`);
  }
  const given = (field: "aim" | "aimSeen"): boolean => typeof data[field] === "string" && data[field].trim() !== "";
  // Held as a plan saying the kind is held: work that keeps behaviour names its aim and how it is seen.
  const missing = data.kind === "new" || data.kind === "fix" ? [] : (["aim", "aimSeen"] as const).filter((field) => !given(field));
  if (missing.length > 0) {
    throw new CommandError(`Missing required: ${missing.join(", ")}. A task said at the close to keep behaviour names its aim and how it is seen (aimSeen: a command that tells old from new, or "${SECOND_READER}").`);
  }
  if (given("aimSeen") && data.aimSeen.trim() !== SECOND_READER) {
    const { assessProof } = await import("../validation/verify-quality.js");
    const proof = assessProof(data.aimSeen);
    if (!proof.runnable) throw new CommandError(`Task "${taskId}" aimSeen is refused: ${proof.reason}`);
  }
  const aim = given("aim") ? { aim: data.aim } : {};
  const aimSeen = given("aimSeen") ? { aimSeen: data.aimSeen.trim() === SECOND_READER ? SECOND_READER : data.aimSeen } : {};
  return { behaviour: { kind: data.kind, declared: true, ...aim, ...aimSeen }, saidAtClose: data.kindReason.trim() };
}

/** Update a task's status. A task is set to done only when its checks pass. Returns the result or throws CommandError. */
export async function updateStatusCore(data: any, deps: CoreDeps = {}): Promise<any> {
  const { project, taskId, status, blocker, reason } = data;
  if (!project || !data.milestone || !taskId || !status) {
    throw new CommandError("Missing required: project, milestone, taskId, status");
  }
  const milestone = resolveMilestoneName(data.milestone);

  const validStatuses = ["pending", "in_progress", "blocked", "done", "superseded"];
  if (!validStatuses.includes(status)) {
    throw new CommandError(`Invalid status: "${status}". Must be one of: ${validStatuses.join(", ")}.`);
  }

  // The reason is demanded at the moment the status is set, not later. `superseded`
  // exists to say a task was deliberately closed without being run because the
  // question it answered changed; accepting it bare would record an abandoned task
  // and a superseded one identically, which is the ambiguity this status removes.
  if (status === "superseded" && (typeof reason !== "string" || reason.trim() === "")) {
    throw new CommandError(
      `Missing required: reason. "superseded" records that task "${taskId}" was deliberately closed ` +
        `without being run, and without a reason it is indistinguishable from an abandoned one. ` +
        `Pass "reason" saying what changed (a decision record, a spec that moved on).`,
    );
  }

  const { projectPath, fileExists, readYaml, writeYaml, ensureDir, resolvePlanRef } = await import("../utils/files.js");
  const { join } = await import("node:path");

  const msDir = projectPath(project, "state", "milestones");
  const msPath = join(msDir, `${milestone}.yaml`);
  await ensureDir(msDir);

  const read = await readMilestoneState(msPath, milestone);
  const planRef = read.plan ?? (await resolvePlanRef(project, milestone, data.plan));
  if (!planRef) {
    throw new CommandError(
      `Could not resolve a plan for milestone "${milestone}". Create the plan first (named to match the milestone) or pass "plan".`,
    );
  }

  // A second close would drop the proof the first one recorded and make a finished milestone active again.
  if (status === "done" && read.tasks[taskId]?.status === "done") {
    return { project, milestone, taskId, status, message: `Task ${taskId} was done already, so nothing was changed.`, detect: await detectSummary(project) };
  }

  const { isTerminalTaskStatus, stampStartDate, todayDate } = await import("../utils/history.js");

  // The checks run on no lock: the state is read again under it when the result is written.
  let checks: Record<string, unknown> | undefined;
  let proof: unknown;
  let weakened: unknown;
  if (status === "done" && deps.checks !== undefined) {
    const behaviour = await behaviourAtClose(project, milestone, planRef, taskId, data);
    const tasksOfPlan = await planTasksOf(project, milestone, planRef);
    const closing = tasksOfPlan.find((task) => task.task === taskId);
    const checked = await deps.checks.task({
      project,
      milestone,
      taskId,
      verify: closing?.verify ?? "",
      ...(await copiesNamed(project, tasksOfPlan, closing)),
      ...(await riskOf(project, milestone, planRef, closing, taskId)),
      claimed: read.tasks[taskId]?.claimed,
      projectDir: projectPath(project),
      ...behaviour,
    });
    if (!checked.closes) throw new CommandError(checked.message, { checks: checked.checks });
    checks = { ...checked.checks, message: checked.message };
    proof = checked.proof;
    weakened = checked.weakened;
  }

  const { takeBackBuild } = await import("../tasks/waiting.js");
  const { wasOpen, msState } = await changeMilestoneState(msPath, milestone, (msState) => {
    msState.plan ??= planRef;
    const before = msState.tasks[taskId];
    const taskEntry: any = { status };
    if (proof !== undefined) taskEntry.proof = proof;
    if (weakened !== undefined) taskEntry.weakened = weakened;
    if (status === "blocked" && blocker) taskEntry.blocker = blocker;
    if (status === "superseded") taskEntry.reason = reason;
    // The state kept at the claim lasts until the task closes, which no longer needs it.
    if (!isTerminalTaskStatus(status) && before?.claimed !== undefined) taskEntry.claimed = before.claimed;
    msState.tasks[taskId] = taskEntry;
    takeBackBuild(msState);
    stampStartDate(msState, todayDate());
    return { wasOpen: !isTerminalTaskStatus(before?.status), msState };
  });

  await upsertMeta(project, milestone, { projectPath, fileExists, readYaml, writeYaml });
  await emitActivity("task-status", { project, milestone, task: taskId, meta: { status } });

  const detect = await detectSummary(project);
  const result: any = { project, milestone, taskId, status, ...(status === "superseded" ? { reason } : {}), ...(checks === undefined ? {} : { checks }), detect };
  if (wasOpen && isTerminalTaskStatus(status)) {
    const closed = await closedPhase(project, milestone, msState, taskId);
    if (closed?.hasLaterPhase) result.handoff = phaseHandoff(project, milestone, closed.phase);
    if (closed) {
      const knowledge = await knowledgeLineFor(project, closed.tasks.flatMap((task) => task.files));
      if (knowledge) result.knowledge = knowledge;
    }
  }
  return result;
}

interface ClosedPhase {
  phase: number;
  tasks: PlanTask[];
  hasLaterPhase: boolean;
}

/** The plan phase this status closed — its last open task just became terminal — or null when none did. */
async function closedPhase(project: string, milestone: string, msState: any, taskId: string): Promise<ClosedPhase | null> {
  const phaseOf = (id: string): number => Number(/^P(\d+)\./.exec(id)?.[1] ?? NaN);
  const phase = phaseOf(taskId);
  const planFile = Number.isNaN(phase) ? null : await resolvePlanFile(project, milestone, msState.plan);
  if (!planFile) return null;

  const { readMarkdown } = await import("../utils/files.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  const { isTerminalTaskStatus } = await import("../utils/history.js");
  const tasks = parsePlanTasks(await readMarkdown(planFile));
  const inPhase = tasks.filter((task) => phaseOf(task.task) === phase);
  if (!inPhase.some((task) => task.task === taskId)) return null;
  if (inPhase.some((task) => !isTerminalTaskStatus(msState.tasks[task.task]?.status))) return null;
  return { phase, tasks: inPhase, hasLaterPhase: tasks.some((task) => phaseOf(task.task) > phase) };
}

/**
 * The handoff line for a status that closed the last open task of a plan phase with a later phase
 * still to come: the neutral trigger to save notes, riding the CLI output so it works on every host.
 */
function phaseHandoff(project: string, milestone: string, phase: number): string {
  const args = JSON.stringify({ project, milestone });
  return (
    `Phase ${phase} is closed: save your notes with \`node mcp-server/dist/cli.js checkpoint '${args}'\` ` +
    `and carry on with the next phase. Reset only at the soft cap or when told to.`
  );
}

/**
 * The knowledge line for the task files of shipped work (knowledge/intersect.ts), or null; a plan that closes also hears what the knowledge base lacks. Advisory
 * and best-effort: a knowledge read problem never changes the command's outcome or other output.
 */
async function knowledgeLineFor(project: string, taskFiles: string[], closing?: { plan?: string; since?: string }): Promise<unknown | null> {
  try {
    const { config } = await import("../config.js");
    const { projectsDirFor } = await import("../utils/files.js");
    const roots = { rootDir: config.rootDir, projectsDir: projectsDirFor(project), codebasesDir: config.codebasesDir };
    if (closing !== undefined) return await (await import("../knowledge/topics.js")).knowledgeAtClose(roots, project, { ...closing, files: taskFiles });
    return await (await import("../knowledge/intersect.js")).knowledgeLine(roots, project, taskFiles);
  } catch (error) {
    // A line for shared pages at fault is said: without the pages' names the work would pass for one that touched none.
    const { PlaceFault } = await import("../knowledge/place.js");
    return error instanceof PlaceFault ? { pages: [], reminder: error.message } : null;
  }
}

/** Who read the proofs of a plan against what done means and did not build it, with what the reading found. */
export interface ProofReader {
  by: string;
  found: string;
}

/** What the close of a plan says of its second reader: who read the proofs and what they found, or that nobody but the builder did. */
export type ReaderAnswer = ProofReader | { nobody: string };

export const NOBODY_READ = "nobody else has read the proofs: the session that built the plan closes it";

/** The reader given to complete, refused when it does not say both who read and what was found. */
function readerOf(value: unknown): ProofReader | undefined {
  if (value === undefined) return undefined;
  const { by, found } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof by !== "string" || by.trim() === "" || typeof found !== "string" || found.trim() === "") {
    throw new CommandError(
      'Invalid reader: give "by", who read the proofs against what done means and did not build the plan, ' +
        'and "found", what the reading found ("nothing" when it found nothing). Leave reader out when nobody else read them.',
    );
  }
  return { by: by.trim(), found: found.trim() };
}

/** The line of the summary that names the second reader, with what the comparison with the builders found. */
function readerSummaryLine(reader: ProofReader | undefined, comparison: ReaderComparison | undefined): string {
  if (reader === undefined) return "**Proofs read by**: nobody but the session that built the plan";
  const line = `**Proofs read by**: ${reader.by}. Found: ${reader.found}`;
  return comparison === undefined ? line : `${line}${/[.!?]$/.test(line) ? "" : "."} ${comparison.sentence}`;
}

/**
 * Complete a milestone (every task terminal — done or superseded). Returns the
 * result or throws CommandError.
 *
 * `outcome: "superseded"` with a reason is the one-move close: a spike overtaken by
 * events supersedes its remaining open tasks with that reason and then closes, so the
 * honest ending costs one command rather than a per-task ritual — the friction that
 * left the real stuck records open.
 */
export async function completeCore(data: any, deps: CoreDeps = {}): Promise<any> {
  const { project, summaryNotes, reason } = data;
  if (!project || !data.milestone) throw new CommandError("Missing required: project, milestone");
  const milestone = resolveMilestoneName(data.milestone);

  const outcome: string | undefined = data.outcome;
  if (outcome !== undefined && outcome !== "completed" && outcome !== "superseded") {
    throw new CommandError(`Invalid outcome: "${outcome}". Must be one of: completed, superseded.`);
  }
  // Same rule as the task status: the reason is demanded at the moment the outcome is
  // set, because a milestone closed as superseded without one is indistinguishable
  // from one abandoned.
  if (outcome === "superseded" && (typeof reason !== "string" || reason.trim() === "")) {
    throw new CommandError(
      `Missing required: reason. Closing "${milestone}" as superseded supersedes its open tasks, ` +
        `and without a reason the record cannot say why the work stopped. ` +
        `Pass "reason" saying what changed.`,
    );
  }

  const given = readerOf(data.reader);
  const { projectPath, fileExists, readYaml, writeYaml, readMarkdown, writeMarkdown, withFileLock } = await import("../utils/files.js");
  const { join } = await import("node:path");

  const msPath = join(projectPath(project, "state", "milestones"), `${milestone}.yaml`);
  if (!(await fileExists(msPath))) {
    throw new CommandError(`Milestone "${milestone}" not found`);
  }

  const msState = await readYaml<{
    milestone: string;
    plan?: string;
    started?: string;
    tasks: Record<string, { status: string; reason?: string }>;
    built?: Built;
  }>(msPath);

  const { TERMINAL_TASK_STATUSES, OPEN_TASK_STATUSES } = await import("../utils/history.js");
  msState.tasks ??= {};
  const tasks = msState.tasks;
  // A task of the plan enters the state only when claimed, so one never claimed is open work all the same.
  const unclaimed = await unclaimedTasks(project, milestone, msState.plan, tasks);

  // What the one-move close would rewrite: whatever is still open. Only open work
  // qualifies — a task recording anything else keeps what it says, whether that is a
  // finished task, an already-recorded supersession, or the legacy `completed`.
  const superseding = new Set(
    outcome === "superseded"
      ? [...Object.entries(tasks).filter(([, ts]) => OPEN_TASK_STATUSES.has(ts.status)).map(([id]) => id), ...unclaimed]
      : [],
  );

  // The gate decides on the statuses the close would produce, before anything is
  // written. A task left non-terminal is one this command was never going to close, so
  // the refusal is certain from here — and refusing after rewriting its neighbours
  // would leave the state file changed by a command that failed.
  const remaining = await openTasksOf(tasks, unclaimed, superseding);
  if (remaining.length > 0) {
    throw new CommandError(`Cannot complete: ${remaining.length} task(s) not done${neverClaimed(unclaimed.filter((id) => !superseding.has(id)))}`, remaining);
  }

  const approvedOn = outcome === "superseded" ? undefined : await approvalOf(deps, project, milestone, msState.plan);

  // A plan that changed code in the project's codebase closes on the whole suite, run once, here after every task is done.
  // A plan whose Done When says how each part is seen also runs those commands and its invariants once, after the suite.
  let checks: Record<string, unknown> | undefined;
  const planned = await planContentOf(project, milestone, msState.plan);
  const doneWhenAtClose = planned === null ? [] : parseDoneWhen(planned);
  const saysHowSeen = doneWhenAtClose.some((entry) => entry.command !== undefined || entry.look !== undefined);
  const { looksOf } = await import("../tasks/waiting.js");
  const looks = outcome === "superseded" ? [] : looksOf(doneWhenAtClose);
  // The approval of the review is the yes to the looks; the checks still run before it settles them.
  const settledOn = approvedOn ?? msState.built?.settledOn;
  // A reader given now, or kept with the build the person's yes closes.
  const reader = given ?? msState.built?.reader;
  // A plan that says how its done is seen, or whose tasks kept a proof, names its reader or says there was none.
  const namesReader = reader !== undefined || saysHowSeen || Object.values(tasks).some((entry: any) => entry.proof !== undefined);
  const readerAnswer: ReaderAnswer = reader ?? { nobody: NOBODY_READ };
  // A reader is compared when given; the close the person's yes makes repeats what was found then.
  let readerComparison: ReaderComparison | undefined = given === undefined ? msState.built?.readerComparison : undefined;
  const compareGiven = async (): Promise<void> => {
    if (given === undefined) return;
    const { transcriptRoot } = deps;
    readerComparison =
      deps.compareReader === undefined
        ? notCompared(transcriptRoot === undefined ? NO_RECORD : partNotUsed("metrics"))
        : await deps.compareReader({ transcriptRoot, project, milestone, tasks: Object.keys(tasks).length, ...(msState.started === undefined ? {} : { started: msState.started }) });
  };
  const proofsOf = async (): Promise<PlanProofs | undefined> => {
    if (!saysHowSeen && !Object.values(tasks).some((entry: any) => entry.proof !== undefined || entry.weakened !== undefined)) return undefined;
    const { planProofs } = await import("../tasks/close-checks.js");
    const { resolveBehaviour } = await import("../tasks/plan-fields.js");
    const aims = Object.fromEntries(Object.keys(tasks).map((id) => [id, planned === null ? undefined : resolveBehaviour(planned, id).aim]));
    return planProofs(doneWhenAtClose, tasks as Record<string, any>, aims, settledOn);
  };
  // Built and unchanged since: the looks are shown again as they were, and nothing runs again.
  if (looks.length > 0 && msState.built !== undefined && settledOn === undefined) {
    // A reader who read the proofs after the build is kept with it, for the close the yes makes; nothing runs again.
    let shown: Built = msState.built;
    if (given !== undefined) {
      await compareGiven();
      shown = await changeMilestoneState(msPath, milestone, (fresh) => {
        if (fresh.built !== undefined) Object.assign(fresh.built, { reader: given, readerComparison });
        return fresh.built ?? shown;
      });
    }
    return builtAnswer(project, milestone, shown, await proofsOf(), undefined, readerAnswer, readerComparison);
  }
  if (outcome !== "superseded" && deps.checks !== undefined && (settledOn === undefined || approvedOn !== undefined)) {
    const checked = await deps.checks.milestone(await closeRequestOf(project, milestone, msState, planned));
    if (!checked.closes) throw new CommandError(checked.message, { checks: checked.checks });
    checks = { ...checked.checks, message: checked.message };
  }
  await compareGiven();

  // Written to the state as it is now: a task opened again while the checks ran stops the close.
  const writeClosing = (apply: (fresh: any) => void): Promise<void> =>
    changeMilestoneState(msPath, milestone, async (fresh) => {
      const added = (await unclaimedTasks(project, milestone, fresh.plan ?? msState.plan, fresh.tasks ?? {})).filter((id) => !superseding.has(id));
      const reopened = [
        ...Object.entries((fresh.tasks ?? {}) as Record<string, { status: string }>)
          .filter(([id, ts]) => !superseding.has(id) && !TERMINAL_TASK_STATUSES.has(ts.status))
          .map(([id]) => id),
        ...added,
      ];
      if (reopened.length > 0) throw new CommandError(`Cannot complete: ${reopened.length} task(s) changed while the checks ran and are not done${neverClaimed(added)}`, reopened);
      apply(fresh);
    });

  if (looks.length > 0 && settledOn === undefined) {
    const built: Built = {
      at: new Date().toISOString(),
      looks,
      ...(summaryNotes ? { summaryNotes } : {}),
      ...(given === undefined ? {} : { reader: given }),
      ...(readerComparison === undefined ? {} : { readerComparison }),
    };
    await writeClosing((fresh) => {
      fresh.built = built;
    });
    return builtAnswer(project, milestone, built, await proofsOf(), checks, readerAnswer, readerComparison);
  }

  if (approvedOn !== undefined && msState.built !== undefined && msState.built.settledOn === undefined) {
    await writeClosing((fresh) => {
      if (fresh.built !== undefined) fresh.built.settledOn = approvedOn;
    });
  }

  // Past the gate the close is happening, so the supersessions are recorded: the reason
  // survives on each task rather than only in the milestone's ledger entry.
  if (superseding.size > 0) {
    for (const id of superseding) tasks[id] = { status: "superseded", reason };
    await writeClosing((fresh) => {
      for (const id of superseding) fresh.tasks[id] = tasks[id];
    });
  }

  const metaPath = projectPath(project, "state", "meta.yaml");
  if (await fileExists(metaPath)) {
    await withFileLock(metaPath, async () => {
      const meta = await readYaml<{ version: number; lastUpdated: string; activeMilestones: string[] }>(metaPath);
      meta.activeMilestones = (meta.activeMilestones ?? []).filter((m) => m !== milestone);
      meta.lastUpdated = new Date().toISOString();
      await writeYaml(metaPath, meta);
    });
  }

  const summaryPath = projectPath(project, "summary.md");
  const projectDir = projectPath(project);
  const hasPage = await fileExists(projectPath(project, "now.md"));

  const endDate = new Date().toISOString().split("T")[0];
  // A superseded task is named as such in the narrative too. Listing it plainly under
  // "Tasks Completed" would put the exact claim this milestone exists to stop — that
  // unrun work was finished — into the human-facing record.
  const taskLines = Object.entries(tasks).map(([id, ts]) =>
    ts.status === "superseded" ? `- ${id} (superseded: ${ts.reason ?? "no reason recorded"})` : `- ${id}`,
  );
  const block = [
    "", "---", "",
    `### ${milestone}`, "",
    `**Completed**: ${endDate}`,
    `**Plan**: ${msState.plan || "unknown"}`, "",
    "**Tasks Completed**:", ...taskLines, "",
    ...(settledOn === undefined ? [] : [`**Looks**: seen by the person on ${settledOn}`, ""]),
    ...(namesReader ? [readerSummaryLine(reader, readerComparison), ""] : []),
    `**Notes**: ${summaryNotes || "No additional notes."}`, "",
  ].join("\n");

  // A plan ended again with nothing new to say keeps the entry it has, whatever day it is.
  const withoutDay = (text: string): string => text.replace(/^\*\*Completed\*\*: .*$/gm, "");
  const writeEntry = async (): Promise<void> => {
    const existing = (await fileExists(summaryPath)) ? await readMarkdown(summaryPath) : "";
    if (withoutDay(existing).includes(withoutDay(block).trim())) return;
    if (hasPage && withoutDay(await historyText(projectDir)).includes(withoutDay(block.slice(block.indexOf("###"))).trim())) return;
    await writeMarkdown(summaryPath, existing + block);
  };
  // With a page the summary is changed under the lock of its history, which every move holds. Where no history can be made the close still ends.
  if (hasPage && (await canMakeHistory(projectDir))) {
    const { withHistoryLock } = await import("../room/history.js");
    await withHistoryLock(projectDir, writeEntry);
  } else await withFileLock(summaryPath, writeEntry);

  const { recordMilestone } = await import("../utils/history.js");
  const { parsePlanTasks, parsePlanInvariants, INVARIANTS_REMINDER } = await import("../tools/get-next-tasks.js");
  let planTasks: any[] = [];
  let planInvariants: string[] = [];
  let doneWhen: DoneWhenEntry[] = [];
  if (msState.plan) {
    const planPath = msState.plan.endsWith(".md")
      ? projectPath(project, "plans", msState.plan)
      : projectPath(project, "plans", `${msState.plan}.md`);
    if (await fileExists(planPath)) {
      const planContent = await readMarkdown(planPath);
      planTasks = parsePlanTasks(planContent);
      planInvariants = parsePlanInvariants(planContent);
      doneWhen = parseDoneWhen(planContent);
    }
  }
  const ledger = await recordMilestone(project, msState, planTasks, endDate, {
    outcome: outcome === "superseded" ? "superseded" : undefined,
    doneWhen,
  });

  // Summary decay needs the current version (retention = current + prior minor).
  // The caller injects it (read from package.json in the CLI/server entry, which
  // can use import.meta); core stays import.meta-free so it unit-tests cleanly.
  // Absent version → skip the trim (best-effort, never blocks completion).
  let summaryDecay: { moved: number; skipped?: string; left?: string[]; finished?: string } = { moved: 0 };
  let over: string[] = [];
  if (hasPage) {
    const { config } = await import("../config.js");
    try {
      const { moveOverflow } = await import("../room/history.js");
      summaryDecay = await moveOverflow(config.rootDir, projectDir, project, milestone, endDate);
    } catch (error) {
      summaryDecay = { moved: 0, skipped: (error as Error).message };
    }
    const { overIn } = await import("../room/limits.js");
    over = overIn(config.rootDir, projectDir);
  } else if (typeof data.currentVersion === "string" && data.currentVersion !== "") {
    try {
      const { decaySummaryFile } = await import("../utils/summary-decay.js");
      summaryDecay = await decaySummaryFile(project, endDate, data.currentVersion);
    } catch {
      // never block completion on a trim problem
    }
  }

  await emitActivity("milestone-completed", { project, milestone });

  // The approved metrics cadence: a completion is a capture moment. Same never-block posture as
  // the emit above and the summary trim — a metrics problem is not allowed to matter here.
  try {
    await deps.snapshotMetrics?.();
  } catch {
    // never block completion on a metrics problem
  }

  const detect = await detectSummary(project);

  const result: any = {
    project,
    milestone,
    outcome: ledger.outcome,
    tasksCompleted: Object.keys(tasks).length,
    ledger,
    summaryDecay,
    ...(over.length === 0 ? {} : { over }),
    ...(checks === undefined ? {} : { checks }),
    detect,
  };
  if (planInvariants.length > 0) result.invariants = { commands: planInvariants, reminder: INVARIANTS_REMINDER };
  const proofs = await proofsOf();
  if (proofs !== undefined) result.proofs = proofs;
  if (settledOn !== undefined) result.looks = { settledOn };
  if (namesReader) result.reader = readerAnswer;
  if (readerComparison !== undefined) result.readerComparison = readerComparison;
  if (doneWhen.length > 0) {
    result.doneWhen = { checklist: renderDoneWhenChecklist(doneWhen), reminder: DONE_WHEN_REMINDER };
  }
  // A plan closed as overtaken built nothing the knowledge base could lack.
  const closing = outcome === "superseded" ? undefined : { ...(planned === null ? {} : { plan: planned }), ...(msState.started === undefined ? {} : { since: msState.started }) };
  const knowledge = await knowledgeLineFor(project, planTasks.flatMap((task) => task.files ?? []), closing);
  if (knowledge) result.knowledge = knowledge;
  return result;
}

async function canMakeHistory(projectDir: string): Promise<boolean> {
  const { mkdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return mkdir(join(projectDir, "history"), { recursive: true }).then(() => true, () => false);
}

/** Every month of a project's history as one text. */
async function historyText(projectDir: string): Promise<string> {
  const { readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const folder = join(projectDir, "history");
  const names = await readdir(folder).catch(() => [] as string[]);
  return names.filter((name) => name.endsWith(".md")).map((name) => readInstallText(join(folder, name))).join("\n");
}

/** The answer of a plan that is built: its proofs, and the looks with the text the person is shown and the keep that their yes runs. */
async function builtAnswer(
  project: string,
  milestone: string,
  built: Built,
  proofs: PlanProofs | undefined,
  checks: Record<string, unknown> | undefined,
  reader: ReaderAnswer,
  readerComparison: ReaderComparison | undefined,
): Promise<any> {
  const { config } = await import("../config.js");
  const { savedAnswer } = await import("../rules/keep.js");
  const { text, keep } = savedAnswer({ kind: "plan-looks", input: { project, milestone, builtAt: built.at, looks: built.looks } }, config);
  return {
    project,
    milestone,
    outcome: "built",
    message:
      `The plan is built: every proof passed, and ${built.looks.length} look(s) wait for the person. Show the person the text whole and run keep after their yes; ` +
      "it makes the plan done today. A wish is a task added to this plan; once it closes on its proof, complete shows the looks again. Work that builds on this plan goes on meanwhile.",
    ...(checks === undefined ? {} : { checks }),
    ...(proofs === undefined ? {} : { proofs }),
    reader,
    ...(readerComparison === undefined ? {} : { readerComparison }),
    looks: { text, keep },
  };
}

/** The person's yes to the looks of a plan as it was built, kept by keep: the plan is done that day. Refused when the plan changed since it was shown. */
export async function settleLooksCore(input: LooksInput, deps: CoreDeps = {}): Promise<any> {
  const { projectPath, fileExists } = await import("../utils/files.js");
  const { isSameBuild } = await import("../tasks/waiting.js");
  const { todayDate } = await import("../utils/history.js");
  const msPath = projectPath(input.project, "state", "milestones", `${input.milestone}.yaml`);
  if (!(await fileExists(msPath))) throw new CommandError(`Milestone "${input.milestone}" not found`);
  const { readYaml } = await import("../utils/files.js");
  // A reviewed plan's looks are settled by the answer to its review, never alone.
  if ((await approvalOf(deps, input.project, input.milestone, (await readYaml<{ plan?: string }>(msPath)).plan)) !== undefined) {
    throw new CommandError(`The plan ${input.milestone} was reviewed with marks and your approval settles its looks: run complete, which closes it.`);
  }
  const built = await changeMilestoneState(msPath, input.milestone, async (msState: { plan?: string; tasks?: Record<string, unknown>; built?: Built }) => {
    if (!isSameBuild(msState.built, input)) {
      throw new CommandError(`The plan ${input.milestone} is no longer as it was built at ${input.builtAt}: run complete to show the person its looks as they are now.`);
    }
    const unclaimed = await unclaimedTasks(input.project, input.milestone, msState.plan, msState.tasks ?? {});
    if (unclaimed.length > 0) {
      throw new CommandError(
        `The plan ${input.milestone} holds ${unclaimed.join(", ")}, added since it was built at ${input.builtAt} and never claimed: build it and close it on its proof, then run complete to show the person the looks again.`,
        unclaimed,
      );
    }
    msState.built.settledOn = todayDate();
    return msState.built;
  });
  return completeCore({ project: input.project, milestone: input.milestone, summaryNotes: built.summaryNotes }, deps);
}
