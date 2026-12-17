/**
 * Plan-review checks — the deterministic, draft-quality checks `/plan-review`
 * runs over a single draft plan before it's finalized. Read-only.
 *
 * Scope is the draft plan itself: verify quality, oversized-task decomposition
 * signals, and the describe-not-prescribe rule (no code in a task `action`).
 * Cross-artifact *integrity* (does each `implements` resolve, milestone
 * consistency) is the `validate` engine's job and is deliberately not duplicated
 * here — the skill delegates that to `validate`.
 *
 * Note: forward FR-coverage ("every spec FR is implemented") is intentionally NOT
 * a per-plan check — a spec is routinely covered by several plans, so requiring
 * one plan to cover all of its spec's FRs produces false positives. Coverage
 * across all of a spec's plans is a project-level concern, not a draft review.
 */

import { projectPath, readMarkdown, fileExists } from "../utils/files.js";
import {
  parsePlanTasks,
  parsePlanPosture,
  planDeclaresContracts,
  type PlanTask,
} from "../tools/get-next-tasks.js";
import { assessVerify } from "./verify-quality.js";
import { assessTaskSize, suggestSubtasks } from "./decomposition.js";
import { parseStackRules, suggestVerify } from "./stack-rules.js";
import { resolveTextWork } from "../design/resolve.js";
import { parseDoneWhen } from "../templates/plan.js";

export interface ReviewFinding {
  rule: string;
  taskId?: string;
  message: string;
}

export interface ReviewResult {
  plan: string;
  findings: ReviewFinding[];
  /** Non-blocking notes — a separate channel (quality-gate reviewReminders
   * precedent) so an advisory can never flip `ready`. */
  advisories: ReviewFinding[];
  ready: boolean;
}


/** Files whose extension marks them as UI: stylesheets and component templates. */
const UI_EXTENSIONS = [".css", ".scss", ".sass", ".less", ".html", ".vue", ".svelte"];

/**
 * Whether a plan's task files look predominantly like UI work.
 *
 * Deliberately conservative. A rule that fires on any plan touching one stylesheet gets ignored the
 * way an over-firing rule always does, so this requires UI files to be the majority of what the plan
 * touches and requires more than one of them. The declaration exists to be forgotten — that is why
 * the advisory exists — but an advisory that cries wolf is worth less than none.
 */
export function looksLikeUiWork(tasks: readonly PlanTask[]): { looksUi: boolean; uiFiles: string[] } {
  const allFiles = tasks.flatMap((task) => task.files ?? []);
  const uiFiles = allFiles.filter((file) =>
    UI_EXTENSIONS.some((extension) => file.toLowerCase().endsWith(extension)),
  );
  if (allFiles.length === 0) return { looksUi: false, uiFiles };
  const majority = uiFiles.length * 2 > allFiles.length;
  return { looksUi: majority && uiFiles.length > 1, uiFiles };
}

/** Files that can hold a text for people. */
const TEXT_FILE = /\.(mdx?|rst|adoc|txt|html?|docx|odt|pptx|pdf)$/i;
/** Where such a text stands: a folder of documents, or a file a project gives its readers by name. */
const PEOPLES_FOLDER = /(^|\/)(docs?|guides?|reports?|site|website|blog|mails?|emails?|newsletters?|slides|presentations?)\//i;
const PEOPLES_FILE = /(^|\/)(readme|upgrade|upgrading|security|contributing|faq)\.[^/]*$/i;
/** Plans, notes, records, memory, code and what is written for agents, also where such a folder lies among documents. */
const NOT_PEOPLES_FOLDER = /(^|\/)(plans|specs|notes|state|decisions|adr|research|memory|knowledge|archive|src|tests?|__tests__|fixtures|prompts|playbooks|skills|\.[^/]+)\//i;

/**
 * The files of a task that hold text for people. A reference that follows its code, a changelog and the
 * instructions of agents are not among them, so that the remark made of this stays worth reading.
 */
export function textFilesForPeople(files: readonly string[]): string[] {
  return files.filter((file) => TEXT_FILE.test(file) && !NOT_PEOPLES_FOLDER.test(file) && (PEOPLES_FOLDER.test(file) || PEOPLES_FILE.test(file)));
}

/** The plan's UI-work declaration, if it has one. */
export function parsePlanUiWork(planContent: string): string | null {
  return planContent.match(/^\*\*UI work\*\*:\s*(\w+)/m)?.[1] ?? null;
}

/**
 * Outcome words that say the work is good without saying how anyone would see it. A fixed list, not a
 * model: the advisory fires only when one of these appears and nothing observable is named beside it,
 * so an entry that is merely terse but points at something concrete stays quiet.
 */
const VAGUE_OUTCOME = /\b(works?|working|done|complete[ds]?|finished|good|better|improved|correct(ly)?|properly|as expected|fine|ready|robust|clean|polished|handled|supported|smooth(ly)?)\b/i;

/** What makes an outcome observable: a command, a route, a figure, a file, or a named artifact. */
const OBSERVABLE = [
  /`[^`]+`/,
  /(^|\s)\/[\w-]/,
  /\d/,
  /\b[\w-]+\.(md|ts|tsx|js|json|ya?ml|css|scss|html|png|svg|pdf|csv|txt|log)\b/i,
  /\b(report|screenshot|capture[sd]?|render(ed|s)?|dashboard|page|screen|chart|table|diff|log|ledger|output)\b/i,
];

/** What makes an outcome a rendered observation: something seen on screen, or a route to open. */
const RENDERED = [
  /(^|\s)\/[\w-]/,
  /\b(render(ed|s|ing)?|screenshots?|captur(e[sd]?|ing)|visual(ly)?|viewport|browser|screens?|pages?)\b/i,
];

/** A Done When outcome that leans on a vague word and names nothing to run, open or read. */
export function isVagueDoneWhen(outcome: string): boolean {
  return VAGUE_OUTCOME.test(outcome) && !OBSERVABLE.some((pattern) => pattern.test(outcome));
}

/** A Done When outcome that names something seen rendered. */
export function namesRenderedObservation(outcome: string): boolean {
  return RENDERED.some((pattern) => pattern.test(outcome));
}

/** Detect code in a task action (describe-not-prescribe). */
export function detectCodeInAction(action: string): { hasCode: boolean; reason: string } {
  if (/```/.test(action)) {
    return { hasCode: true, reason: "contains a fenced code block" };
  }
  // Language-specific syntax that prose almost never contains.
  const codeSignals = [
    /\([^)]*\)\s*=>/, // arrow function
    /\bfunction\s*\w*\s*\(/,
    /\b(const|let|var)\s+\w+\s*=/,
    /\b(import|require)\s*\(/,
    /^\s*import\s+.+\s+from\s+/m,
    /<\/?[a-zA-Z][\w-]*>/, // html/jsx tags
  ];
  for (const signal of codeSignals) {
    if (signal.test(action)) {
      return { hasCode: true, reason: "contains language-specific syntax" };
    }
  }
  return { hasCode: false, reason: "" };
}

/** What review-plan answers for a plan file that does not exist. */
export function planNotFound(planFileName: string): ReviewResult {
  return {
    plan: planFileName,
    findings: [{ rule: "plan-not-found", message: `Plan "${planFileName}" not found.` }],
    advisories: [],
    ready: false,
  };
}

/** Run all draft-quality checks over a plan file. */
export async function reviewPlan(project: string, planFileName: string): Promise<ReviewResult> {
  const planPath = projectPath(project, "plans", planFileName);
  if (!(await fileExists(planPath))) return planNotFound(planFileName);

  const content = await readMarkdown(planPath);
  const projectMdPath = projectPath(project, "project.md");
  const projectMd = (await fileExists(projectMdPath)) ? await readMarkdown(projectMdPath) : null;
  return reviewPlanContent(planFileName, content, projectMd);
}

/**
 * The draft-quality checks over a plan's text, with no file access: the half the read-only eval
 * core shares with the CLI, so an eval row measures the command's own checks rather than a copy.
 * `projectMd` feeds the stack-appropriate verify suggestion; null when there is none.
 */
export function reviewPlanContent(planFileName: string, content: string, projectMd: string | null): ReviewResult {
  const findings: ReviewFinding[] = [];
  const tasks: PlanTask[] = parsePlanTasks(content);

  // Stack-appropriate verify suggestion, derived from the project's project.md.
  const suggestedVerify: string | null = projectMd ? suggestVerify(parseStackRules(projectMd)) : null;

  // Per-task checks.
  for (const task of tasks) {
    const verifyAssessment = assessVerify(task.verify);
    if (!verifyAssessment.runnable) {
      const suggestion = suggestedVerify ? ` Suggested (from project.md): \`${suggestedVerify}\`.` : "";
      findings.push({
        rule: "verify-runnable",
        taskId: task.task,
        message: `verify is not runnable: ${verifyAssessment.reason}.${suggestion}`,
      });
    }

    const code = detectCodeInAction(task.action);
    if (code.hasCode) {
      findings.push({
        rule: "describe-not-prescribe",
        taskId: task.task,
        message: `action ${code.reason} — plans describe intent in prose; the implementing agent chooses the code.`,
      });
    }

    const size = assessTaskSize(task);
    if (size.oversized) {
      const subtasks = suggestSubtasks(task);
      findings.push({
        rule: "oversized-task",
        taskId: task.task,
        message: `oversized (${size.signals.join("; ")}) — consider splitting into ${subtasks.length} subtasks.`,
      });
    }
  }

  // Contracts-first advisory (driver posture only in v2): cards are filed
  // against declared contracts, so a driver plan without them is flagged —
  // never blocked — before implementation starts.
  const advisories: ReviewFinding[] = [];
  if (parsePlanPosture(content) === "driver" && !planDeclaresContracts(content)) {
    advisories.push({
      rule: "contracts-first",
      message:
        "driver-posture plan declares no contracts — data-shape and pattern cards are filed against declared structures and interfaces; without them, decision points are carded against shapes the plan never named.",
    });
  }

  // UI work that is never declared means the design system is never loaded and the adherence check
  // never runs, silently. Advisory in the manner of oversized-task: it informs, it never blocks.
  if (!parsePlanUiWork(content)) {
    const { looksUi, uiFiles } = looksLikeUiWork(tasks);
    if (looksUi) {
      advisories.push({
        rule: "ui-work-undeclared",
        message:
          `plan touches mostly UI files (${uiFiles.length} of ${tasks.flatMap((task) => task.files ?? []).length}) ` +
          `but declares no UI work — without the declaration the project's design system is never loaded ` +
          `and token adherence is never checked. Add "uiWork: ui", or "mixed" for a plan only partly ` +
          `UI, or "explore" for work that deliberately departs from the project's conventions and is ` +
          `held to the design system's fundamentals alone.`,
      });
    }
  }

  // A task that writes text and does not say so is claimed without the guide on writing.
  const undeclaredText = tasks.flatMap((task) => {
    const [first] = resolveTextWork(content, task.task) === null ? textFilesForPeople(task.files ?? []) : [];
    return first === undefined ? [] : [`${task.task} ${task.name} (${first})`];
  });
  if (undeclaredText.length > 0) {
    advisories.push({
      rule: "text-work-undeclared",
      message:
        `files of text for people are changed and no text work is declared, so whoever claims the task is not given ` +
        `the guide on writing: ${undeclaredText.join("; ")}. Add "textWork: text" to a task that writes such text, or ` +
        `"textWork: none" to one that does not.`,
    });
  }

  // Done When advisories. A plan without the section predates it and draws neither.
  const doneWhen = parseDoneWhen(content);
  for (const entry of doneWhen) {
    if (isVagueDoneWhen(entry.outcome)) {
      advisories.push({
        rule: "done-when-vague",
        message:
          `Done When entry "${entry.outcome}" names no observable — say what the operator will run, open ` +
          `or read to see it: a command, a route, a figure, a file or an artifact.`,
      });
    }
  }
  const uiWork = parsePlanUiWork(content);
  if (doneWhen.length > 0 && (uiWork === "ui" || uiWork === "explore")) {
    if (!doneWhen.some((entry) => namesRenderedObservation(entry.outcome))) {
      advisories.push({
        rule: "ui-done-unrendered",
        message:
          `plan declares "uiWork: ${uiWork}" but no Done When entry names a rendered observation — UI work ` +
          `is judged by looking at it. Name what the operator will see rendered: the route to open, the ` +
          `screen or state, and the widths. Once the render loop ships, name its capture.`,
      });
    }
  }

  return { plan: planFileName, findings, advisories, ready: findings.length === 0 };
}
