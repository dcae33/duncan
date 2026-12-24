/**
 * Plan-review checks — the deterministic, draft-quality checks `/plan-review`
 * runs over a single draft plan before it's finalized. Read-only.
 *
 * Scope is the draft plan itself: verify quality, the describe-not-prescribe rule
 * (no code in a task `action`), and remarks that hold nothing back.
 * Cross-artifact *integrity* (does each `implements` resolve, milestone
 * consistency) is the `validate` engine's job and is deliberately not duplicated
 * here — the skill delegates that to `validate`.
 *
 * Note: forward FR-coverage ("every spec FR is implemented") is intentionally NOT
 * a per-plan check — a spec is routinely covered by several plans, so requiring
 * one plan to cover all of its spec's FRs produces false positives. Coverage
 * across all of a spec's plans is a project-level concern, not a draft review.
 */

import { signOfPath } from "./risk-signs.js";
import { readCommand } from "../rules/command.js";
import { readTestMap } from "../tests-for/map.js";
import { resolveTextWork } from "../tasks/plan-fields.js";
import { projectPath, readMarkdown, fileExists } from "../utils/files.js";
import {
  parsePlanTasks,
  parsePlanPosture,
  parsePlanPostureReason,
  resolvePlanPosture,
  planDeclaresContracts,
  parsePlanInvariants,
  type PlanPosture,
  type PlanTask,
} from "../tools/get-next-tasks.js";
import { assessProof, assessInvariants, heavyRunOf } from "./verify-quality.js";
import { tasksSharingOneProof } from "./decomposition.js";
import { parseStackRules, suggestVerify } from "./stack-rules.js";
import { parseDoneWhen, type DoneWhenEntry } from "../templates/plan.js";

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
  /** For the question to the operator; present only when the plan has a reason, shows a sign or stands above or below standard. */
  posture?: PostureEntry;
}

export interface PostureEntry {
  level: PlanPosture["level"];
  from: PlanPosture["from"];
  reason?: string;
  signs: PostureSign[];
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

/** What a plan touches that its posture should answer for: its declared contracts, a data shape, a risky boundary. */
export type PostureSignKind = "contracts" | "data-shape" | "boundary";

export interface PostureSign {
  kind: PostureSignKind;
  /** The task and the file, for a sign read from a path. */
  task?: string;
  file?: string;
}

/** What a plan touches, read from its Contracts section and its tasks' paths, never its words; a task at review or driver gives none. */
export function postureSigns(content: string): PostureSign[] {
  const signs: PostureSign[] = planDeclaresContracts(content) ? [{ kind: "contracts" }] : [];
  for (const task of parsePlanTasks(content)) {
    if (task.posture === "review" || task.posture === "driver") continue;
    for (const file of task.files ?? []) {
      const kind = signOfPath(file);
      if (kind !== null) signs.push({ kind, task: task.task, file });
    }
  }
  return signs;
}

const POSTURE_FROM: Record<PlanPosture["from"], string> = {
  plan: "declared by the plan",
  project: "declared by the project in project.md",
  default: "the default, as neither the plan nor the project declares one",
};

/** The posture entry of the review's answer, or null when the plan has no reason, no sign and stands at standard. */
function postureEntry(content: string, projectMd: string | null): PostureEntry | null {
  const { level, from } = resolvePlanPosture(content, projectMd);
  const reason = parsePlanPostureReason(content);
  const signs = postureSigns(content);
  if (reason === null && signs.length === 0 && level === "standard") return null;
  return { level, from, ...(reason === null ? {} : { reason }), signs };
}

/** The remark on a plan that shows a sign and stands at standard or autopilot with no reason, or null. */
function postureUnreasoned(entry: PostureEntry | null): string | null {
  if (entry === null || entry.signs.length === 0 || (entry.level !== "standard" && entry.level !== "autopilot") || entry.reason !== undefined) return null;
  const { level, from, signs } = entry;
  const named = signs.slice(0, 3).map((sign) => (sign.kind === "contracts" ? "its Contracts section" : `${sign.task} ${sign.file}`));
  const rest = signs.length > 3 ? ` and ${signs.length - 3} more` : "";
  return (
    `posture ${level} (${POSTURE_FROM[from]}) is given no reason, and the plan touches a data shape, a contract or a risky boundary: ${named.join(", ")}${rest}. ` +
    `To answer it, add the reason on a Posture reason line, or choose review or driver. A remark; it holds nothing back.`
  );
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

/** Why a Done When entry of a new plan does not say how it is seen, or null when it does. */
export function doneWhenUnseen(entry: DoneWhenEntry): string | null {
  if (entry.command === undefined && entry.look === undefined) return "names neither a command nor a look by the person";
  if (entry.command !== undefined) {
    const proof = assessProof(entry.command);
    if (!proof.runnable) return `its command is refused: ${proof.reason}`;
  }
  if (entry.look !== undefined) {
    if (entry.look.open.trim() === "") return "its look names nothing to open";
    if (entry.look.see.trim() === "" || isVagueDoneWhen(entry.look.see)) return `its look says nothing that can be seen ("${entry.look.see}"): name what is there when it is right`;
  }
  return null;
}

/** A Done When outcome that names something seen rendered. */
export function namesRenderedObservation(outcome: string): boolean {
  return RENDERED.some((pattern) => pattern.test(outcome));
}

/** Files of program code, as against documents, settings and data. */
const CODE_FILE = /\.([cm]?[jt]sx?|sh|bash|zsh|ps1|py|rb|go|rs|java|kt|cs|php|swift|c|cc|cpp|h|vue|svelte|css|scss|sass|less)$/i;

/** Whether a task changes code: one of its files is program code. */
export function changesCode(task: PlanTask): boolean {
  return task.files.some((file) => CODE_FILE.test(file));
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
  const testMap = await readTestMap(projectPath(project)).catch(() => null);
  return reviewPlanContent(planFileName, content, projectMd, { wholeSuiteElsewhere: testMap?.repositories.some((entry) => entry.wholeSuite !== undefined) ?? false });
}

/** Whether a command line runs a whole suite: `npm test`, or jest with no test named. */
export function runsWholeSuite(command: string): boolean {
  return readCommand(command.trim(), "/").list.some((part) => {
    if (part.run === undefined) return false;
    const heavy = heavyRunOf(part.run);
    const [program, ...words] = heavy === null ? [part.run.program, ...part.run.arguments] : heavy.command;
    if (program === "npm") return words.filter((word) => word !== "--prefix").slice(-1)[0] === "test";
    if (program !== "npx" || words[0] !== "jest") return false;
    return words.slice(1).every((word, at, all) => word.startsWith("-") || all[at - 1] === "--config" || all[at - 1] === "-c");
  });
}

/**
 * The draft-quality checks over a plan's text, with no file access: the half the read-only eval
 * core shares with the CLI, so an eval row measures the command's own checks rather than a copy.
 * `projectMd` feeds the stack-appropriate verify suggestion; null when there is none.
 */
export function reviewPlanContent(planFileName: string, content: string, projectMd: string | null, map: { wholeSuiteElsewhere?: boolean } = {}): ReviewResult {
  const findings: ReviewFinding[] = [];
  const tasks: PlanTask[] = parsePlanTasks(content);

  // Stack-appropriate verify suggestion, derived from the project's project.md.
  const suggestedVerify: string | null = projectMd ? suggestVerify(parseStackRules(projectMd)) : null;

  const advisories: ReviewFinding[] = [];

  // Per-task checks.
  for (const task of tasks) {
    const proof = assessProof(task.verify);
    if (!proof.runnable) {
      const suggestion = suggestedVerify ? ` Suggested (from project.md): \`${suggestedVerify}\`.` : "";
      findings.push({
        rule: "verify-runnable",
        taskId: task.task,
        message: `verify is refused: ${proof.reason}.${suggestion}`,
      });
    } else if (proof.unread !== undefined) {
      advisories.push({ rule: "verify-unread", taskId: task.task, message: `verify was let through without being read whole: ${proof.unread}.` });
    } else if (proof.looksOnly && changesCode(task)) {
      advisories.push({
        rule: "verify-looks-only",
        taskId: task.task,
        message: "verify only looks for a word or a file, on a task that changes code: a test or a run of the code would show the work does what it is for.",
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
  }

  for (const failure of assessInvariants(parsePlanInvariants(content))) {
    findings.push({ rule: "verify-runnable", message: `invariant is refused: ${failure}.` });
  }

  for (const { first, second } of tasksSharingOneProof(tasks)) {
    advisories.push({
      rule: "one-proof-two-tasks",
      taskId: second,
      message: `${first} and ${second} follow each other with the same verify and no other task waits for ${first}, so they may be one task. A remark; it holds nothing back.`,
    });
  }

  // Contracts-first advisory (driver posture only in v2): cards are filed
  // against declared contracts, so a driver plan without them is flagged —
  // never blocked — before implementation starts.
  if (parsePlanPosture(content) === "driver" && !planDeclaresContracts(content)) {
    advisories.push({
      rule: "contracts-first",
      message:
        "driver-posture plan declares no contracts — data-shape and pattern cards are filed against declared structures and interfaces; without them, decision points are carded against shapes the plan never named.",
    });
  }

  const posture = postureEntry(content, projectMd);
  const unreasoned = postureUnreasoned(posture);
  if (unreasoned !== null) advisories.push({ rule: "posture-unreasoned", message: unreasoned });

  // UI work that is never declared means the design system is never loaded and the adherence check
  // never runs, silently. An advisory: it informs, it never blocks.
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

  // A plan whose entries say how each is seen is held to it; one from before, with outcomes alone, draws remarks only.
  const doneWhen = parseDoneWhen(content);
  const saysHowSeen = doneWhen.some((entry) => entry.command !== undefined || entry.look !== undefined);
  for (const entry of doneWhen) {
    const unseen = saysHowSeen ? doneWhenUnseen(entry) : null;
    if (unseen !== null) {
      findings.push({ rule: "done-when-unseen", message: `Done When entry "${entry.outcome}" ${unseen}.` });
    } else if (!saysHowSeen && isVagueDoneWhen(entry.outcome)) {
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
    if (!doneWhen.some((entry) => namesRenderedObservation([entry.outcome, entry.look?.open ?? "", entry.look?.see ?? ""].join(" ")))) {
      advisories.push({
        rule: "ui-done-unrendered",
        message:
          `plan declares "uiWork: ${uiWork}" but no Done When entry names a rendered observation — UI work ` +
          `is judged by looking at it. Name what the operator will see rendered: the route to open, the ` +
          `screen or state, and the widths. Once the render loop ships, name its capture.`,
      });
    }
  }

  if (map.wholeSuiteElsewhere === true) {
    const commands = [...tasks.map((task) => ({ taskId: task.task, command: task.verify })), ...doneWhen.map((entry) => ({ taskId: undefined, command: entry.command ?? "" })), ...parsePlanInvariants(content).map((command) => ({ taskId: undefined, command }))];
    for (const { taskId, command } of commands.filter((entry) => runsWholeSuite(entry.command))) {
      advisories.push({
        rule: "whole-suite-run",
        ...(taskId === undefined ? {} : { taskId }),
        message: `"${command}" runs the whole suite, which this project's test map runs at night and at a release: name the tests of the plan's change in its place. A remark; it holds nothing back.`,
      });
    }
  }

  return { plan: planFileName, findings, advisories, ready: findings.length === 0, ...(posture === null ? {} : { posture }) };
}
