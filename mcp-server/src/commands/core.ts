import { toKebabCase } from "../utils/naming.js";
import { parseDoneWhen, renderDoneWhenChecklist, type DoneWhenEntry } from "../templates/plan.js";
import type { PlanTask } from "../tools/get-next-tasks.js";
import type { CloseChecks } from "../tasks/close-checks.js";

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
  const { loadCards, saveCards, cardFilePath } = await import("../posture/cards.js");
  const { projectsDirFor } = await import("../utils/files.js");
  const cardPath = cardFilePath(projectsDirFor(project), project, milestone);
  const { cards } = await loadCards(cardPath);
  const card = cards.find((entry) => entry.id === cardId);
  if (!card) throw new CommandError(`Card "${cardId}" not found in ${project}/${milestone}`);

  card.status = "answered";
  card.answer = answer;
  card.answeredBy = answeredBy;
  await saveCards(cardPath, cards);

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
  await writeFile(join(projectRoot, "state", "milestones", ".gitkeep"), "", "utf-8");
  await writeMarkdown(join(projectRoot, "roadmap.md"), `# ${name} Roadmap\n\n`);
  await writeMarkdown(join(projectRoot, "summary.md"), `# ${name} Summary\n\n`);
  await writeMarkdown(join(projectRoot, "todos.md"), `# ${name} Todos\n\n`);

  return { project: name, path: projectRoot, ...(isWorkspaceMode() ? { workspace: target.workspace } : {}) };
}

/** Claim an unblocked task (→ in_progress). Returns the result or throws CommandError. */
export async function claimTaskCore(data: any): Promise<any> {
  const { project, taskId } = data;
  if (!project || !data.milestone || !taskId) {
    throw new CommandError("Missing required: project, milestone, taskId");
  }
  const milestone = resolveMilestoneName(data.milestone);

  const { projectPath, fileExists, readYaml, writeYaml, readMarkdown, ensureDir, resolvePlanRef } = await import("../utils/files.js");
  const { parsePlanTasks, parsePlanInvariants, INVARIANTS_REMINDER } = await import("../tools/get-next-tasks.js");
  const { join } = await import("node:path");

  const msDir = projectPath(project, "state", "milestones");
  const msPath = join(msDir, `${milestone}.yaml`);
  await ensureDir(msDir);

  let msState: any;
  if (await fileExists(msPath)) {
    msState = await readYaml(msPath);
  } else {
    msState = { milestone, tasks: {} };
  }
  if (!msState.tasks) msState.tasks = {};

  if (!msState.plan) {
    const planRef = await resolvePlanRef(project, milestone, data.plan);
    if (!planRef) {
      throw new CommandError(
        `Could not resolve a plan for milestone "${milestone}". Create the plan first (named to match the milestone) or pass "plan".`,
      );
    }
    msState.plan = planRef;
  }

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

  const doneTasks = new Set<string>(
    Object.entries(msState.tasks as Record<string, any>)
      .filter(([, ts]) => (ts as any).status === "done")
      .map(([id]) => id),
  );

  const planFile = await resolvePlanFile(project, milestone, msState.plan);

  let planInvariants: string[] = [];
  let doneWhen: DoneWhenEntry[] = [];
  let uiWork: string | null = null;
  let isTextWork = false;
  let designSystemOverride: string | null = null;
  if (planFile) {
    const planContent = await readMarkdown(planFile);
    const allTasks = parsePlanTasks(planContent);
    planInvariants = parsePlanInvariants(planContent);
    doneWhen = parseDoneWhen(planContent);
    const { resolveUiWork, resolveTextWork, resolveDesignSystemOverride } = await import("../design/resolve.js");
    uiWork = resolveUiWork(planContent, taskId);
    isTextWork = resolveTextWork(planContent, taskId) === "text";
    designSystemOverride = resolveDesignSystemOverride(planContent, taskId);
    const task = allTasks.find((t) => t.task === taskId);
    if (task) {
      const blocking = task.blockedBy.filter((dep) => !doneTasks.has(dep));
      if (blocking.length > 0) throw new CommandError(`Task "${taskId}" blocked by: ${blocking.join(", ")}`);
    }
  }

  msState.tasks[taskId] = { status: "in_progress" };
  const { stampStartDate, todayDate } = await import("../utils/history.js");
  stampStartDate(msState, todayDate());
  await writeYaml(msPath, msState);

  await upsertMeta(project, milestone, { projectPath, fileExists, readYaml, writeYaml });
  await emitActivity("task-claimed", { project, milestone, task: taskId });

  const result: any = { project, milestone, taskId, status: "in_progress" };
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
    const designSystem = await loadDesignSystemForClaim(project, designSystemOverride);
    if (designSystem) result.designSystem = designSystem;
  }
  if (isTextWork) result.writingGuide = await writingGuideForClaim();
  return result;
}

/** The product's guide on writing, from the engine's folder. */
const WRITING_GUIDE = "domains/it/writing.md";

/** The guide whole, so the agent that claims a task with text to write need not be told to open it; one that cannot be read is said and stops no claim. */
async function writingGuideForClaim(): Promise<{ path: string; text: string } | { path: string; fault: string }> {
  const { config } = await import("../config.js");
  const { join, relative } = await import("node:path");
  const { readFile } = await import("node:fs/promises");
  const file = join(config.engineDir, WRITING_GUIDE);
  const path = relative(config.rootDir, file);
  try {
    return { path, text: await readFile(file, "utf8") };
  } catch (error) {
    return { path, fault: `The guide on writing could not be read (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}), so this task was claimed without it. Tell the person.` };
  }
}

/**
 * Binding rules and a token index for the design system a task is working to.
 *
 * Deliberately not the whole design system: this payload is paid on every claim of a UI task and
 * grows as the design system matures. Binding rules are the part an agent must not violate, and a
 * token index is enough to reach for the right name — the full values are one file read away.
 *
 * Failure modes split on whether anyone asked for a specific system. A project that declares none, or
 * whose design system has no snapshot, stays quiet: a project without UI must never be made to care,
 * and an incomplete design system is the contract check's business. An `override` that resolves to
 * nothing is the opposite case — someone named a system and it was not found, so falling back to the
 * project's own would check the work against the wrong thing while appearing to succeed.
 */
async function loadDesignSystemForClaim(
  project: string,
  override?: string | null,
): Promise<any | null> {
  const { config } = await import("../config.js");
  const { join } = await import("node:path");
  const { readFile } = await import("node:fs/promises");
  const { projectPath, fileExists, readMarkdown } = await import("../utils/files.js");
  const { parseDesignSystemDeclaration, checkPin } = await import("../design/resolve.js");
  const { locateDesignSystem } = await import("../design/locate.js");

  const declaration = parseDesignSystemDeclaration(
    await readMarkdown(projectPath(project, "project.md")).catch(() => ""),
  );
  const name = override ?? declaration?.designSystem;
  if (!name) return null;

  const { dir: systemDir, searched } = locateDesignSystem(config, name);
  if (!systemDir || !(await fileExists(join(systemDir, "tokens.json")))) {
    // Reported in the pin report's shape rather than a new one, so a reader meets one failure form.
    if (override) {
      return {
        name: override,
        status: "unresolved",
        message:
          `This task names design system "${override}", which has no tokens.json under ` +
          `${searched.map((folder) => `${folder}/`).join(", ")}. Nothing was checked against it. Fix the name, or ` +
          `remove the override to fall back to the project's own design system.`,
      };
    }
    return null;
  }

  try {
    const snapshot = JSON.parse(await readFile(join(systemDir, "tokens.json"), "utf8"));
    const rulesPath = join(systemDir, "rules.md");
    const bindingRules = (await fileExists(rulesPath)) ? await readMarkdown(rulesPath) : undefined;

    return {
      name,
      version: snapshot.designSystem?.version,
      // A pin belongs to the project's declaration, so it is only meaningful for the project's own
      // system. An overridden one is not the thing the project pinned.
      ...(override && override !== declaration?.designSystem
        ? { overridesProject: declaration?.designSystem ?? null }
        : { pin: declaration ? checkPin(declaration, snapshot) : undefined }),
      tokenIndex: buildTokenIndex(snapshot.tokens ?? []),
      ...(bindingRules ? { bindingRules } : {}),
    };
  } catch {
    return null;
  }
}

/** Token names grouped by family, so the payload names what exists without carrying every value. */
function buildTokenIndex(tokens: { name: string; scope: string }[]): Record<string, string[]> {
  const index: Record<string, string[]> = {};
  for (const token of tokens) {
    if (token.scope !== "root") continue;
    const family = token.name.replace(/^--/, "").split("-")[0] ?? "other";
    (index[family] ??= []).push(token.name);
  }
  return index;
}

/** What the commands pass to a core: the checks of a close, which a call without them skips. */
export interface CoreDeps {
  checks?: CloseChecks;
}

/** The tasks of a milestone's plan, or none when it has no plan file. */
async function planTasksOf(project: string, milestone: string, planRef: string | undefined): Promise<PlanTask[]> {
  const planFile = await resolvePlanFile(project, milestone, planRef);
  if (!planFile) return [];
  const { readMarkdown } = await import("../utils/files.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  return parsePlanTasks(await readMarkdown(planFile));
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

  let msState: any;
  if (await fileExists(msPath)) {
    msState = await readYaml(msPath);
  } else {
    msState = { milestone, tasks: {} };
  }
  if (!msState.tasks) msState.tasks = {};

  if (!msState.plan) {
    const planRef = await resolvePlanRef(project, milestone, data.plan);
    if (!planRef) {
      throw new CommandError(
        `Could not resolve a plan for milestone "${milestone}". Create the plan first (named to match the milestone) or pass "plan".`,
      );
    }
    msState.plan = planRef;
  }

  const { isTerminalTaskStatus, stampStartDate, todayDate } = await import("../utils/history.js");
  const wasOpen = !isTerminalTaskStatus(msState.tasks[taskId]?.status);

  let checks: Record<string, unknown> | undefined;
  if (status === "done" && msState.tasks[taskId]?.status !== "done" && deps.checks !== undefined) {
    const checked = await deps.checks.task({ project, milestone, taskId, verify: (await planTasksOf(project, milestone, msState.plan)).find((task) => task.task === taskId)?.verify ?? "" });
    if (!checked.closes) throw new CommandError(checked.message, { checks: checked.checks });
    checks = { ...checked.checks, message: checked.message };
  }

  const taskEntry: any = { status };
  if (status === "blocked" && blocker) taskEntry.blocker = blocker;
  if (status === "superseded") taskEntry.reason = reason;
  msState.tasks[taskId] = taskEntry;

  stampStartDate(msState, todayDate());
  await writeYaml(msPath, msState);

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
 * The knowledge line for the task files of shipped work (knowledge/intersect.ts), or null. Advisory
 * and best-effort: a knowledge read problem never changes the command's outcome or other output.
 */
async function knowledgeLineFor(project: string, taskFiles: string[]): Promise<unknown | null> {
  try {
    const { config } = await import("../config.js");
    const { projectsDirFor } = await import("../utils/files.js");
    const { knowledgeLine } = await import("../knowledge/intersect.js");
    return await knowledgeLine(
      { rootDir: config.rootDir, projectsDir: projectsDirFor(project), codebasesDir: config.codebasesDir },
      project,
      taskFiles,
    );
  } catch {
    return null;
  }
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

  const { projectPath, fileExists, readYaml, writeYaml, readMarkdown, writeMarkdown } = await import("../utils/files.js");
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
  }>(msPath);

  const { TERMINAL_TASK_STATUSES, OPEN_TASK_STATUSES } = await import("../utils/history.js");
  const tasks = msState.tasks ?? {};

  // What the one-move close would rewrite: whatever is still open. Only open work
  // qualifies — a task recording anything else keeps what it says, whether that is a
  // finished task, an already-recorded supersession, or the legacy `completed`.
  const superseding = new Set(
    outcome === "superseded"
      ? Object.entries(tasks).filter(([, ts]) => OPEN_TASK_STATUSES.has(ts.status)).map(([id]) => id)
      : [],
  );

  // The gate decides on the statuses the close would produce, before anything is
  // written. A task left non-terminal is one this command was never going to close, so
  // the refusal is certain from here — and refusing after rewriting its neighbours
  // would leave the state file changed by a command that failed.
  const remaining = Object.entries(tasks)
    .filter(([id, ts]) => !superseding.has(id) && !TERMINAL_TASK_STATUSES.has(ts.status))
    .map(([id]) => id);
  if (remaining.length > 0) {
    throw new CommandError(`Cannot complete: ${remaining.length} task(s) not done`, remaining);
  }

  // A plan that changed code in the project's codebase closes on the whole suite, run once, here after every task is done.
  let checks: Record<string, unknown> | undefined;
  if (outcome !== "superseded" && deps.checks !== undefined) {
    const prefix = `codebases/${project}/`;
    const files = (await planTasksOf(project, milestone, msState.plan)).flatMap((task) => task.files ?? []).filter((file) => file.startsWith(prefix));
    const checked = await deps.checks.milestone({ project, milestone, files: files.map((file) => file.slice(prefix.length)) });
    if (!checked.closes) throw new CommandError(checked.message, { checks: checked.checks });
    checks = { ...checked.checks, message: checked.message };
  }

  // Past the gate the close is happening, so the supersessions are recorded: the reason
  // survives on each task rather than only in the milestone's ledger entry.
  if (superseding.size > 0) {
    for (const id of superseding) tasks[id] = { status: "superseded", reason };
    await writeYaml(msPath, msState);
  }

  const metaPath = projectPath(project, "state", "meta.yaml");
  if (await fileExists(metaPath)) {
    const meta = await readYaml<{ version: number; lastUpdated: string; activeMilestones: string[] }>(metaPath);
    meta.activeMilestones = (meta.activeMilestones ?? []).filter((m) => m !== milestone);
    meta.lastUpdated = new Date().toISOString();
    await writeYaml(metaPath, meta);
  }

  const summaryPath = projectPath(project, "summary.md");
  let existing = "";
  if (await fileExists(summaryPath)) existing = await readMarkdown(summaryPath);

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
    `**Notes**: ${summaryNotes || "No additional notes."}`, "",
  ].join("\n");

  await writeMarkdown(summaryPath, existing + block);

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
  let summaryDecay: { moved: number; skipped?: string } = { moved: 0 };
  if (typeof data.currentVersion === "string" && data.currentVersion !== "") {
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
    const { snapshotOnComplete } = await import("../metrics/capture.js");
    await snapshotOnComplete();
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
    ...(checks === undefined ? {} : { checks }),
    detect,
  };
  if (planInvariants.length > 0) result.invariants = { commands: planInvariants, reminder: INVARIANTS_REMINDER };
  if (doneWhen.length > 0) {
    result.doneWhen = { checklist: renderDoneWhenChecklist(doneWhen), reminder: DONE_WHEN_REMINDER };
  }
  const knowledge = await knowledgeLineFor(project, planTasks.flatMap((task) => task.files ?? []));
  if (knowledge) result.knowledge = knowledge;
  return result;
}
