import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectPath, readMarkdown, readYaml, fileExists } from "../utils/files.js";
import { ToolError, ErrorCode, formatToolError, formatToolSuccess } from "../utils/errors.js";
import { checkForLegacyPlans } from "../validation/legacy-gate.js";
import { computeHints } from "../utils/task-hints.js";
import { extractContextHints, matchContextHints } from "../utils/context-hints.js";
import { POSTURE_LEVELS } from "../validation/schemas.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * The task statuses a milestone YAML records. `superseded` is terminal for the same
 * reason `done` is — the work has ended — and the two differ only in whether it was
 * run, which availability does not care about.
 */
const KNOWN_TASK_STATUSES = ["pending", "in_progress", "blocked", "done", "superseded"] as const;

export interface TaskState {
  /**
   * The status as read from disk, narrowed. Milestone YAMLs are hand-editable and
   * predate parts of this vocabulary, so `unknown` is a real answer rather than a
   * defect — and naming it is what keeps the compiler policing the next status this
   * file has to learn.
   */
  status: (typeof KNOWN_TASK_STATUSES)[number] | "unknown";
}

/** Narrow a raw status off a milestone YAML. Nothing is asserted: unrecognised stays unrecognised. */
export function readTaskStatus(raw: string): TaskState["status"] {
  return KNOWN_TASK_STATUSES.find((status) => status === raw) ?? "unknown";
}

/**
 * The tasks of a plan that can still be worked on, in plan order.
 *
 * Terminal work is skipped however it ended: a superseded task was deliberately closed
 * without being run, and offering it again asks for work claiming already refuses — an
 * offer no one can accept. A task blocked explicitly, or waiting on a dependency that
 * is not done, is not available either.
 */
export function selectAvailableTasks(
  allTasks: PlanTask[],
  taskStates: Record<string, TaskState>,
  doneTasks: ReadonlySet<string>,
): PlanTask[] {
  return allTasks.filter((task) => {
    const state = taskStates[task.task];

    // Skip terminal tasks (finished, or closed without being run)
    if (state?.status === "done" || state?.status === "superseded") return false;

    // Skip explicitly blocked tasks
    if (state?.status === "blocked") return false;

    // Skip blocked tasks (any blockedBy task not done)
    const isBlocked = task.blockedBy.some((dep) => !doneTasks.has(dep));
    if (isBlocked) return false;

    return true;
  });
}

export interface PlanTask {
  task: string;
  name: string;
  files: string[];
  owner: string;
  parallel: boolean;
  blockedBy: string[];
  implements: string[];
  action: string;
  verify: string;
  done: string;
  /** The task's own posture, when its block declares one. */
  posture?: string;
}

// ---------------------------------------------------------------------------
// Plan parser
// ---------------------------------------------------------------------------

/**
 * Parses YAML-ish task blocks from plan markdown.
 * Each task block starts with `- task:` and contains indented fields.
 */
export function parsePlanTasks(content: string): PlanTask[] {
  const tasks: PlanTask[] = [];
  const lines = content.split("\n");

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const taskMatch = line.match(/^- task:\s*(.+)$/);
    if (!taskMatch) {
      i++;
      continue;
    }

    const taskId = taskMatch[1].trim();
    const fields: Record<string, string> = { task: taskId };
    i++;

    // Collect indented fields until we hit a non-indented line or another task
    while (i < lines.length) {
      const fieldLine = lines[i];

      // End of task block: blank line followed by non-indented content, or another task
      if (fieldLine.match(/^- task:/)) break;
      if (fieldLine.match(/^---/)) break;
      if (fieldLine.match(/^## /)) break;

      // Field line: "  key: value" or "  key: |" (multiline)
      const fieldMatch = fieldLine.match(/^\s{2}(\w[\w]*?):\s*(.*)$/);
      if (fieldMatch) {
        const key = fieldMatch[1];
        let value = fieldMatch[2].trim();

        // Handle YAML multiline (| or >)
        if (value === "|" || value === ">") {
          const multiLines: string[] = [];
          i++;
          while (i < lines.length) {
            const ml = lines[i];
            // Multiline content is indented by 4+ spaces
            if (ml.match(/^\s{4}/) || ml.trim() === "") {
              multiLines.push(ml.replace(/^\s{4}/, ""));
              i++;
            } else {
              break;
            }
          }
          value = multiLines.join("\n").trim();
        } else if (value.startsWith("[") && value.endsWith("]")) {
          // Inline array — store raw for later parsing
          fields[key] = value;
          i++;
          continue;
        } else {
          i++;
        }

        fields[key] = value;
      } else {
        i++;
      }
    }

    // Parse the collected fields into a PlanTask
    tasks.push({
      task: fields.task ?? taskId,
      name: fields.name ?? "",
      files: parseInlineArray(fields.files ?? "[]"),
      owner: fields.owner ?? "",
      parallel: fields.parallel === "true",
      blockedBy: parseInlineArray(fields.blockedBy ?? "[]"),
      implements: parseInlineArray(fields.implements ?? "[]"),
      action: fields.action ?? "",
      verify: fields.verify ?? "",
      done: fields.done ?? "",
      ...(fields.posture ? { posture: fields.posture } : {}),
    });
  }

  return tasks;
}

/**
 * Parse a YAML inline array like "[P1.1, P1.2]" or "[FR-001, FR-002]"
 */
function parseInlineArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === "[]" || trimmed === "") return [];
  // Remove brackets and split on commas
  const inner = trimmed.replace(/^\[/, "").replace(/\]$/, "");
  return inner
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ---------------------------------------------------------------------------
// Plan-level sections (contracts, invariants, posture)
// ---------------------------------------------------------------------------

/** The two-point invariant contract, restated wherever the checklist surfaces. */
export const INVARIANTS_REMINDER =
  "Two-point invariant contract: run the commands now — green at claim proves the check; green at complete proves preservation.";

/**
 * Parses the plan-level `## Invariants` section: one runnable command per
 * `- ` line, up to the next heading or separator. No section = no invariants.
 */
export function parsePlanInvariants(content: string): string[] {
  const invariants: string[] = [];
  let inSection = false;
  for (const line of content.split("\n")) {
    if (/^## Invariants\s*$/.test(line)) {
      inSection = true;
      continue;
    }
    if (!inSection) continue;
    if (/^(## |---)/.test(line)) break;
    const item = line.match(/^- (.+)$/);
    if (item) invariants.push(item[1].trim());
  }
  return invariants;
}

/** Parses the plan-level `**Posture**:` line (null when none declared). */
export function parsePlanPosture(content: string): string | null {
  const match = content.match(/^\*\*Posture\*\*:\s*(\S+)\s*$/m);
  return match ? match[1] : null;
}

/** Parses the plan-level `**Posture reason**:` line, the reason given with the posture (null when none). */
export function parsePlanPostureReason(content: string): string | null {
  return content.match(/^\*\*Posture reason\*\*:[ \t]*(.*?)[ \t]*$/m)?.[1] || null;
}

/** Where the posture live for a task was declared. */
export type PostureSource = "task" | "plan" | "project";

export interface DeclaredPosture {
  level: (typeof POSTURE_LEVELS)[number];
  from: PostureSource;
}

/** Parses the labelled `Posture:` line of a project's `project.md` (null when none declared). */
export function parseProjectPosture(projectContent: string): string | null {
  return projectContent.match(/^\s*(?:\*\*)?Posture(?:\*\*)?:\s*`?([A-Za-z]+)/m)?.[1].toLowerCase() ?? null;
}

/** The first level declared, in the order given; a word that is no level is passed over, so it refuses nothing. */
function firstDeclaredPosture<Source extends string>(declared: [Source, string | null | undefined][]): { level: (typeof POSTURE_LEVELS)[number]; from: Source } | null {
  for (const [from, word] of declared) {
    const level = POSTURE_LEVELS.find((candidate) => candidate === word);
    if (level) return { level, from };
  }
  return null;
}

const planThenProject = (planContent: string, projectContent: string): ["plan" | "project", string | null][] => [
  ["plan", parsePlanPosture(planContent)],
  ["project", parseProjectPosture(projectContent)],
];

/**
 * The posture live for a task, in the order the guide on posture gives: the task's own field, else
 * the plan's line, else the project's. A word that is no level is passed over, so it refuses nothing.
 */
export function resolveTaskPosture(planContent: string, taskId: string, projectContent: string): DeclaredPosture | null {
  return firstDeclaredPosture<PostureSource>([
    ["task", parsePlanTasks(planContent).find((planTask) => planTask.task === taskId)?.posture],
    ...planThenProject(planContent, projectContent),
  ]);
}

/** The posture in effect for a whole plan and where it comes from. */
export interface PlanPosture {
  level: (typeof POSTURE_LEVELS)[number];
  from: "plan" | "project" | "default";
}

/** The posture in effect for a plan: the claim's order without the task, and standard when nothing declares one. */
export function resolvePlanPosture(planContent: string, projectContent: string | null): PlanPosture {
  return firstDeclaredPosture(planThenProject(planContent, projectContent ?? "")) ?? { level: "standard", from: "default" };
}

/** Whether the plan declares a `## Contracts` section (empty ones never render). */
export function planDeclaresContracts(content: string): boolean {
  return /^## Contracts\s*$/m.test(content);
}

// ---------------------------------------------------------------------------
// Find plan file for a milestone
// ---------------------------------------------------------------------------

async function findPlanFile(project: string, milestone: string): Promise<string | null> {
  // First try: milestone YAML has a plan reference
  const msPath = join(projectPath(project, "state", "milestones"), `${milestone}.yaml`);
  if (await fileExists(msPath)) {
    const msState = await readYaml<{ plan?: string }>(msPath);
    if (msState.plan) {
      const planPath = projectPath(project, "plans", msState.plan);
      if (await fileExists(planPath)) return planPath;
      const planPath2 = projectPath(project, "plans", `${msState.plan}.md`);
      if (await fileExists(planPath2)) return planPath2;
    }
  }

  // Fallback: scan plans/ directory for a file matching the milestone name
  const plansDir = projectPath(project, "plans");
  try {
    const entries = await readdir(plansDir);
    const exact = entries.find((e) => e === `${milestone}.md`);
    if (exact) return join(plansDir, exact);

    const partial = entries.find(
      (e) => e.endsWith(".md") && e.includes(milestone)
    );
    if (partial) return join(plansDir, partial);
  } catch {
    // plans directory doesn't exist
  }

  return null;
}

// ---------------------------------------------------------------------------
// The answer, shared by the tool and the next-tasks command
// ---------------------------------------------------------------------------

/** The available tasks of a milestone, or a ToolError for a plan the workflow cannot read. */
export async function getNextTasks(project: string, milestone: string) {
  // Check for legacy plans first
  const plansDir = projectPath(project, "plans");
  const legacyCheck = await checkForLegacyPlans(plansDir);
  if (legacyCheck.hasLegacy) {
    throw new ToolError({
      code: ErrorCode.LEGACY_FORMAT,
      message: "Legacy XML plan files detected. Cannot proceed until migration is complete.",
      suggestion:
        "Convert the following plan files from XML to YAML task format before using workflow tools: " +
        legacyCheck.legacyFiles.join(", "),
      context: { legacyFiles: legacyCheck.legacyFiles },
    });
  }

  const planFile = await findPlanFile(project, milestone);
  if (!planFile) {
    throw new ToolError({
      code: ErrorCode.NOT_FOUND,
      message: `Could not find plan file for milestone "${milestone}"`,
      suggestion:
        "Ensure a plan file exists in plans/ and the milestone state references it, " +
        "or that the plan filename contains the milestone name.",
    });
  }

  const planContent = await readMarkdown(planFile);
  const allTasks = parsePlanTasks(planContent);

  if (allTasks.length === 0) {
    throw new ToolError({
      code: ErrorCode.NOT_FOUND,
      message: "No tasks found in plan file",
      suggestion: "Ensure the plan file contains YAML task blocks starting with '- task:'.",
    });
  }

  const projectMd = await readMarkdown(projectPath(project, "project.md"));
  const hintRules = extractContextHints(projectMd);

  const taskStates: Record<string, TaskState> = {};

  const msPath = join(projectPath(project, "state", "milestones"), `${milestone}.yaml`);
  if (await fileExists(msPath)) {
    // Old milestone YAMLs may still carry a per-task `assignee`; it is read
    // tolerantly and ignored (single-user workflow no longer uses it).
    const msState = await readYaml<{
      tasks?: Record<string, { status: string }>;
    }>(msPath);

    for (const [taskId, taskState] of Object.entries(msState.tasks ?? {})) {
      taskStates[taskId] = {
        status: readTaskStatus(taskState.status),
      };
    }
  }

  const doneTasks = new Set<string>();
  for (const [id, ts] of Object.entries(taskStates)) {
    if (ts.status === "done") {
      doneTasks.add(id);
    }
  }

  const availableTasks = selectAvailableTasks(allTasks, taskStates, doneTasks);

  const result = availableTasks.map((task) => ({
    taskId: task.task,
    name: task.name,
    files: task.files,
    action: task.action,
    verify: task.verify,
    blockedBy: task.blockedBy,
    status: taskStates[task.task]?.status ?? "pending",
    contextHints: matchContextHints(task.files, hintRules),
  }));

  const hints = computeHints(
    availableTasks.map((t) => ({
      taskId: t.task,
      name: t.name,
      files: t.files,
      parallel: t.parallel,
      blockedBy: t.blockedBy,
    })),
    allTasks
  );

  return formatToolSuccess({
    project,
    milestone,
    totalTasks: allTasks.length,
    doneTasks: doneTasks.size,
    availableTasks: result,
    hints,
    allComplete: doneTasks.size === allTasks.length,
  });
}

/** A failure of the answer as the error every surface reports: the plan's own refusals stay, anything else reads as not found. */
export function asNextTasksError(err: unknown): ToolError {
  return err instanceof ToolError
    ? err
    : new ToolError({
        code: ErrorCode.NOT_FOUND,
        message: err instanceof Error ? err.message : String(err),
        suggestion: "Check that the project and milestone exist.",
      });
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerGetNextTasksTool(server: McpServer): void {
  server.tool(
    "get_next_tasks",
    "Get the next available tasks for a milestone: not done, not blocked, unclaimed or claimed by current user",
    {
      project: z.string().describe("Project name (kebab-case directory name under projects/, e.g. 'my-app', 'api-service')"),
      milestone: z.string().describe("Milestone name matching the YAML filename in state/milestones/ without .yaml extension, or a plan name that can be found in plans/ (e.g. 'mcp-workflow-engine', '20260402-auth-setup')"),
    },
    async (args) => {
      try {
        const answer = await getNextTasks(args.project, args.milestone);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(answer, null, 2) }],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(formatToolError(asNextTasksError(err)), null, 2),
            },
          ],
        };
      }
    }
  );
}
