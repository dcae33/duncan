import { homedir } from "node:os";
import { refusedSave } from "../room/limits.js";
import { runCheck, type Act, type CheckAnswer, type CheckContext } from "./checks.js";
import { readCommand } from "./command.js";
import { recordEvents, type RuleEvent, type RuleEventKind } from "./events.js";
import { loadRules, type LoadedRule, type RulesPlaces } from "./load.js";
import { noteBefore } from "./after.js";
import { HOOK_TEXT_LIMIT, forgetCalled, momentSaying } from "./moments.js";
import { isShellTool, shellLineOf } from "./powershell.js";
import { PROBE_FIELD } from "./probe.js";
import { secretFolderReached } from "../secrets/install-folders.js";
import { GIT_RULE, gitGuard } from "./git-guard.js";
import { changedMark, reachedTables } from "./hand-over-guard.js";
import { duncanRunsOf, keepAsked, keepQuestion, MEMORY_RULE, memoryGuard, askedNoteWritten, twoStepsFor, WITHOUT_HEAVY_RUN } from "./memory-guard.js";
import { isOfMemory, MARK_LENGTH, noteAsked, openMarks, proposalText } from "./proposals.js";
import { RepositoryRefusal } from "./repository.js";
import { RulesSetRefusal } from "./set.js";
import { readRulesSettings, RULES_SETTINGS_FILE, SETTINGS_REFUSAL, writesRulesSettings, writesWorkspaceMark, MARK_REFUSAL, type RulesSettings } from "./settings.js";
import { weakInAct, weakText, type WeakFile } from "./weak.js";

/**
 * From what a hook is given before a step, decide: let it through, refuse it with the way to do it
 * right, or ask the person. A refusal wins over a question, and every rule that spoke is named. A
 * question is for that one step: nothing is remembered, so a changed step is asked again. A check that
 * could not judge, and a fault in a check, let the step through and are recorded. Beside a step let
 * through, the weak signs its text puts together and the rules its moment calls are said, and before a
 * shell step that may run, the files it names are noted for the look after it.
 */

/** The longest question the host was seen to carry whole; a longer one is refused, since a person approves only what he sees. */
export const QUESTION_LIMIT = 100_000;

export interface StepInput {
  /** The host's tool: Bash, PowerShell, Write, Edit, MultiEdit, NotebookEdit, Agent, Task. */
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  session: string | null;
  /** Set when a subagent takes the step. */
  agent?: string;
  /** The host names the step, so the files its line names are looked at after it. */
  isLookedAtAfter?: boolean;
}

export type Decision = { decision: "allow" } | { decision: "deny"; reason: string; rules: string[] } | { decision: "ask"; question: string; reason: string; rules: string[] };

export interface DecideContext extends CheckContext {
  now?: () => Date;
  /** The owner's settings; read from the root when not given. */
  settings?: RulesSettings;
}

/** The name the refusal of a write to the owner's settings is recorded under; it is the code's own and no rule. */
export const SETTINGS_GUARD = "rules-settings";

/** The name a save over a size limit is recorded under; the code holds it, and no switch turns it off. */
export const ROOM_GUARD = "room-limit";

/** What a rule says of a step once its check has spoken. */
export interface RuleFinding {
  rule: LoadedRule;
  acts: "refuse" | "ask";
  on: string;
  /** What it broke on, as the check names it apart from the step's words. */
  named?: string;
  /** For a question, what exactly would be done and on what, the text to be kept in full. */
  question?: string;
  /** For a refusal, what to do in its place when it differs from the rule's own. */
  instead?: string;
}

/** Why a check could not judge a step, and whether the look after the step does. */
interface NotJudged {
  cannotJudge: string;
  lookedAtAfter?: true;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The act a step is, or null for a tool no rule reads. */
export function actOf(step: StepInput): Act | null {
  const input = step.input;
  const line = shellLineOf(step.tool, input);
  if (line !== undefined) return { kind: "command", cwd: step.cwd, ...line, ...(line.command === text(input.command) ? {} : { typed: text(input.command) }) };
  switch (step.tool) {
    case "Write":
      return { kind: "write", tool: step.tool, path: text(input.file_path), cwd: step.cwd, content: text(input.content) };
    case "Edit":
      return { kind: "write", tool: step.tool, path: text(input.file_path), cwd: step.cwd, oldText: text(input.old_string), newText: text(input.new_string) };
    case "MultiEdit": {
      const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
      return { kind: "write", tool: step.tool, path: text(input.file_path), cwd: step.cwd, oldText: edits.map((edit) => text(edit.old_string)).join("\n"), newText: edits.map((edit) => text(edit.new_string)).join("\n") };
    }
    case "NotebookEdit":
      return { kind: "write", tool: step.tool, path: text(input.notebook_path), cwd: step.cwd, newText: text(input.new_source) };
    case "Agent":
    case "Task":
      return { kind: "agent", prompt: text(input.prompt), ...(typeof input.model === "string" ? { model: input.model } : {}), ...(typeof input.subagent_type === "string" ? { agentType: input.subagent_type } : {}) };
    default:
      return null;
  }
}

/** The step as a person reads it in a question. */
export function stepShown(act: Act): string {
  if (act.kind === "command") return `Run in ${act.cwd}:\n${act.typed ?? act.command}`;
  if (act.kind === "write") return `${act.tool} ${act.path}`;
  return `Start an agent${act.model === undefined ? "" : ` on ${act.model}`} with the order:\n${act.prompt}`;
}

/**
 * A guard of the engine's own that speaks for a shipped rule in place of its generic check, for what a
 * check of plain values cannot say: which command keeps a text, and what exactly the person is asked.
 * Undefined hands the step to the rule's own check.
 */
export type RuleGuard = (rule: LoadedRule, act: Act, context: DecideContext) => RuleFinding | "clear" | NotJudged | undefined;

const guards = new Map<string, RuleGuard>([
  [MEMORY_RULE, memoryGuard],
  [GIT_RULE, gitGuard],
]);

/** Give a shipped rule its guard. */
export function registerGuard(ruleName: string, guard: RuleGuard): void {
  guards.set(ruleName, guard);
}

function findingOf(rule: LoadedRule, answer: CheckAnswer): RuleFinding | "clear" | NotJudged {
  if (answer.answer === "clear") return "clear";
  if (answer.answer === "cannot-judge") return { cannotJudge: answer.why, ...(answer.lookedAtAfter === undefined ? {} : { lookedAtAfter: answer.lookedAtAfter }) };
  return { rule, acts: rule.acts ?? "refuse", on: answer.on, ...(answer.named === undefined ? {} : { named: answer.named }) };
}

/** What one checked rule says of an act, by the engine's guard where it has one; a fault in a check is one that failed. */
export function spokenBy(rule: LoadedRule, act: Act, context: DecideContext): RuleFinding | "clear" | "failed" | NotJudged {
  if (rule.check === undefined) return "clear";
  try {
    const guard = rule.source.place === "engine" ? guards.get(rule.name) : undefined;
    const spoken = guard?.(rule, act, context) ?? findingOf(rule, runCheck(rule.check, act, context));
    const isUnread = spoken === "clear" && act.kind === "command" && act.unread !== undefined && rule.check.kind !== "agent-order";
    return isUnread ? { cannotJudge: `the line could not be read: ${act.unread}` } : spoken;
  } catch {
    return "failed";
  }
}

/** One refusal with its three parts: the rule, what broke it and what to do in its place. */
export function refusalLine(finding: RuleFinding): string {
  return `Refused by the rule "${finding.rule.name}": ${finding.rule.rule} (${finding.on}). Instead: ${finding.instead ?? finding.rule.instead ?? "leave this step to the person"}`;
}

function waitingReason(findings: RuleFinding[]): string {
  const names = findings.map((finding) => `"${finding.rule.name}"`).join(", ");
  return (
    `This step waits for the person's yes (the rule ${names}). The question is put to the person where the session has someone to answer it, ` +
    `in the terminal, the desktop app or the phone. Where nobody can be asked, it is refused: give the person the step and its reason, and go on with the rest.`
  );
}

/** The owner's word on the settings, held by the code as if it were a shipped rule that cannot be turned off. */
const SETTINGS_RULE: LoadedRule = {
  name: SETTINGS_GUARD,
  rule: `The owner's settings for rules (${RULES_SETTINGS_FILE}) change only on the owner's yes.`,
  level: "checked",
  acts: "ask",
  letsThrough: [],
  givenBy: "product",
  givenOn: "2026-12-16",
  reason: "",
  source: { place: "engine", file: RULES_SETTINGS_FILE },
};

/** The person's word on each repository, held the same way. */
const REPOSITORY_RULE: LoadedRule = { ...SETTINGS_RULE, name: "repository-hook", rule: "A hook goes into a repository, or out of it, only on the person's yes for that one." };

/** The person's own eye on what no command can judge, held the same way. */
const LOOKS_RULE: LoadedRule = { ...SETTINGS_RULE, name: "plan-looks", rule: "A plan whose looks wait for the person is done only on the person's yes to them." };

/** The person's answer to the page of a review, held the same way. */
const REVIEW_ANSWER_RULE: LoadedRule = { ...SETTINGS_RULE, name: "review-answer", rule: "An answer to a review is kept only on the person's yes to it." };

/** What a project's knowledge base says, held the same way. */
const KNOWLEDGE_RULE: LoadedRule = { ...SETTINGS_RULE, name: "knowledge-pages", rule: "Proposed pages go into a project's knowledge base only on the person's yes to them." };

/** The size of the page, the open items and the latest closings, held the same way. */
const ROOM_RULE: LoadedRule = { ...SETTINGS_RULE, name: ROOM_GUARD, rule: "In a project with now.md, that page, todos.md and summary.md each keep within a size.", acts: "refuse" };

/** The command that prints a result with its names, which is the person's alone. */
const OPEN_COMMAND = "hand-over-open";

/** A text that leaves the install, held the same way. */
const HAND_OVER_RULE: LoadedRule = { ...SETTINGS_RULE, name: "hand-over", rule: "A text leaves this install only on the person's yes to it, as it is shown." };

/** Who a workspace marked never-leaves may hand text to, held the same way. */
const ALLOWANCE_RULE: LoadedRule = { ...SETTINGS_RULE, name: "hand-over-allowance", rule: "Which receiver a workspace marked never-leaves may hand text to changes only on the person's yes." };

/** The mark of a workspace, which an agent that rewrote it could allow itself by. */
const MARK_RULE: LoadedRule = { ...SETTINGS_RULE, name: "workspace-mark", rule: "A workspace's workspace.yaml says how far its data may travel, and the person changes it.", acts: "refuse" };

/** The code that pairs a device with the host, which no agent may be shown. */
const DEVICES_RULE: LoadedRule = { ...SETTINGS_RULE, name: "devices-code", rule: "The code that pairs a device with the host is the person's alone.", acts: "refuse" };

/** The tables of a hand-over, held the same way. */
const TABLES_RULE: LoadedRule = { ...SETTINGS_RULE, name: "hand-over-tables", rule: "No session reads or writes the tables of a hand-over, which turn stand-ins back into names.", acts: "refuse" };

/** A file read, or a write by a file tool, that reaches a table. */
function tableRefusal(step: StepInput, context: Pick<DecideContext, "rootDir" | "home">): string | undefined {
  const path = text(step.tool === "NotebookEdit" ? step.input.notebook_path : step.input.file_path);
  if (!SAID_ONLY_TOOLS.has(step.tool) && !WRITE_TOOLS.has(step.tool)) return undefined;
  if (secretFolderReached(path, step.cwd, context.rootDir, context.home) === undefined) return undefined;
  return `Refused by the rule "${TABLES_RULE.name}": ${TABLES_RULE.rule} (${step.tool} of ${path}). Instead: leave the file; the person reads a result with its names at their own terminal.`;
}

/**
 * What is the owner's alone stops for the owner's yes in the code, so that no switch of a rule opens
 * it: a saved change of the settings or of a repository's hook, the looks of a plan, an answer to a review, proposed pages of knowledge, a hand-over, and, while the rule on the memory is off, a keep that cannot be
 * read for what it keeps.
 */
function settingsFinding(act: Act, rules: LoadedRule[], context: DecideContext, isMemoryRuleOff: boolean): RuleFinding | undefined {
  if (act.kind !== "command") return undefined;
  const home = context.home ?? homedir();
  const runs = duncanRunsOf(readCommand(act.command, act.cwd, home, context.platform), home, context.platform);
  const refuse = (on: string, instead: string): RuleFinding => ({ rule: { ...SETTINGS_RULE, acts: "refuse" }, acts: "refuse", on, instead });
  if (runs.some((run) => run.command === "devices-code")) {
    return { rule: DEVICES_RULE, acts: "refuse", on: "devices-code by an agent", instead: "A paired device shows a code on its page of devices; for the first one, ask the person to type devices-code in their own terminal." };
  }
  // By its name anywhere on the line, since a program that makes a terminal takes the command as a word of its own.
  if ([act.command, act.typed ?? ""].some((line) => line.includes(OPEN_COMMAND))) {
    return { rule: { ...HAND_OVER_RULE, acts: "refuse" }, acts: "refuse", on: `a line that names ${OPEN_COMMAND}`, instead: "The person runs it at their own terminal, where the names are theirs to read; hand-over-back lists the results for you, with the stand-ins." };
  }
  if (runs.some((run) => run.command === "rules-set")) return refuse("rules-set with its whole input on the line", twoStepsFor("rules-set"));
  const keeps = runs.filter((run) => run.command === "keep");
  if (keeps.length === 0) return undefined;
  if (keeps.length > 1) return refuse("keep more than once in one line", "Run each on its own, so the owner gives a yes to each.");
  const [keep] = keeps;
  const asked = keepAsked(keep, context.rootDir);
  if ("on" in asked) return isMemoryRuleOff ? refuse(asked.on, asked.instead) : undefined;
  const { content } = asked.saved;
  if (isOfMemory(content.kind)) return undefined;
  const rule = content.kind === "repository-hook" ? REPOSITORY_RULE : content.kind === "plan-looks" ? LOOKS_RULE : content.kind === "review-answer" ? REVIEW_ANSWER_RULE : content.kind === "knowledge" || content.kind === "knowledge-carry" ? KNOWLEDGE_RULE : content.kind === "hand-over" ? HAND_OVER_RULE : content.kind === "hand-over-allowance" ? ALLOWANCE_RULE : SETTINGS_RULE;
  if (keep.isWrapped) return refuse("keep through heavy-run", WITHOUT_HEAVY_RUN);
  try {
    const text = proposalText(content, { rootDir: context.rootDir, engineDir: context.rootDir }, rules.map((rule) => rule.name));
    return { rule, acts: "ask", on: "keep", question: keepQuestion(text, keep, act.cwd) };
  } catch (error) {
    // Caught further up, a fault would let the step through: a text never leaves unasked.
    if (content.kind === "hand-over" || content.kind === "hand-over-allowance") return { rule: { ...rule, acts: "refuse" }, acts: "refuse", on: "keep whose question cannot be made", instead: "Save it again." };
    if (error instanceof RulesSetRefusal || error instanceof RepositoryRefusal) return { rule: { ...rule, acts: "refuse" }, acts: "refuse", on: `keep: ${error.message}`, instead: "Tell the owner what you would change and why." };
    throw error;
  }
}

/** The one form of keep whose question the guard can put, held the same way. */
const PLAIN_KEEP_RULE: LoadedRule = { ...SETTINGS_RULE, name: "plain-keep", rule: "A saved proposal is kept only by a keep command the guard can read, so that the person is asked.", acts: "refuse" };

const HOLDS_A_MARK = new RegExp(`[0-9a-f]{${MARK_LENGTH}}`);

/**
 * A line that holds the mark of an open proposal and is no keep the guard has read: the program or the
 * command stands in a variable, or another program is given the line, so nobody would be asked. It is a
 * look at the text, which stops a mistake and a misled agent and not one that hides the mark as well.
 */
function hiddenKeepFinding(act: Act, context: DecideContext, isMemoryRuleOff: boolean): RuleFinding | undefined {
  if (act.kind !== "command") return undefined;
  const written = [act.command, act.typed ?? ""].map((line) => line.replace(/['"`\\]/g, "")).join("\n");
  if (!HOLDS_A_MARK.test(written)) return undefined;
  const held = openMarks(context.rootDir).filter(({ mark, kind }) => written.includes(mark) && !(isMemoryRuleOff && isOfMemory(kind)));
  if (held.length === 0) return undefined;
  const home = context.home ?? homedir();
  const keeps = duncanRunsOf(readCommand(act.command, act.cwd, home, context.platform), home, context.platform).filter((run) => run.command === "keep");
  // A keep whose input cannot be read is refused already, with what to do.
  if (keeps.some((keep) => keep.input === undefined)) return undefined;
  if (held.every(({ mark }) => keeps.some((keep) => keep.input?.includes(mark)))) return undefined;
  return { rule: PLAIN_KEEP_RULE, acts: "refuse", on: "the mark of a saved proposal in a line that is no plain keep", instead: "Run the keep command that the saving answered on its own and as it stands, ./duncan keep '<json>', so the person is asked." };
}

/** The refusal as the agent reads it: whole lines while they fit a hook's text, then the names of the rest. */
function refusalText(lines: string[], names: string[], asked: string): string {
  const whole = `${lines.join("\n")}${asked}`;
  if (whole.length <= HOOK_TEXT_LIMIT) return whole;
  const tailRoom = 600;
  const kept: string[] = [];
  for (const line of lines) {
    if ([...kept, line].join("\n").length + 1 + tailRoom > HOOK_TEXT_LIMIT) break;
    kept.push(line);
  }
  const rest = names.slice(kept.length);
  const shown: string[] = [];
  for (const name of rest) {
    if (`${rest.length} more rules refuse this step too: ${[...shown, name].join(", ")}, and ${rest.length} others.`.length > tailRoom) break;
    shown.push(name);
  }
  const others = rest.length - shown.length;
  return [...kept, `${rest.length} more rules refuse this step too: ${shown.join(", ")}${others > 0 ? `, and ${others} others` : ""}.`].join("\n");
}

export interface DecideResult {
  decision: Decision;
  events: RuleEvent[];
}

export function decide(step: StepInput, rules: LoadedRule[], context: DecideContext): DecideResult {
  const act = actOf(step);
  const at = (context.now ?? (() => new Date()))().toISOString();
  const refused = tableRefusal(step, context);
  if (refused !== undefined) {
    const events: RuleEvent[] = [{ at, kind: "refused", rule: TABLES_RULE.name, place: "engine", step: step.tool, session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }) }];
    return { decision: { decision: "deny", reason: refused, rules: [TABLES_RULE.name] }, events };
  }
  if (act === null) return { decision: { decision: "allow" }, events: [] };
  const events: RuleEvent[] = [];
  const event = (rule: LoadedRule, kind: RuleEventKind): void => {
    events.push({ at, kind, rule: rule.name, place: rule.source.place, step: step.tool, session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }) });
  };

  const settingsWrite = writesRulesSettings(act, context.rootDir, context.home, context.platform);
  if (settingsWrite.answer === "breaks") {
    events.push({ at, kind: "refused", rule: SETTINGS_GUARD, place: "engine", step: step.tool, session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }) });
    return { decision: { decision: "deny", reason: `Refused (${settingsWrite.on}): ${SETTINGS_REFUSAL}`, rules: [SETTINGS_GUARD] }, events };
  }

  const off = new Set((context.settings ?? readRulesSettings(context.rootDir)).off);
  const findings: RuleFinding[] = [];
  try {
    const hiddenKeep = hiddenKeepFinding(act, context, off.has(MEMORY_RULE));
    if (hiddenKeep !== undefined) findings.push(hiddenKeep);
    const written = off.has(MEMORY_RULE) ? askedNoteWritten(act, context) : undefined;
    if (written !== undefined) findings.push({ rule: PLAIN_KEEP_RULE, acts: "refuse", on: written, instead: "Run the plain keep command that the saving answered: the guard asks the person and leaves the note itself." });
  } catch {
    event(PLAIN_KEEP_RULE, "failed");
  }
  try {
    const settingsStep = settingsFinding(act, rules, context, off.has(MEMORY_RULE));
    if (settingsStep !== undefined) findings.push(settingsStep);
  } catch {
    event(SETTINGS_RULE, "failed");
  }
  try {
    const refused = act.kind === "write" ? refusedSave(step.tool, step.input, step.cwd, context.rootDir) : undefined;
    if (refused !== undefined) findings.push({ rule: ROOM_RULE, acts: "refuse", ...refused });
  } catch {
    event(ROOM_RULE, "failed");
  }
  for (const rule of rules) {
    if (rule.level !== "checked" || off.has(rule.name)) continue;
    const spoken = spokenBy(rule, act, context);
    if (spoken === "clear") continue;
    if (spoken === "failed") event(rule, "failed");
    else if ("cannotJudge" in spoken) {
      // What the look after the step judges is recorded there, once.
      if (!(step.isLookedAtAfter === true && spoken.lookedAtAfter === true)) event(rule, "cannot-judge");
    }
    else findings.push(spoken);
  }

  // Only where nothing else refused the step: a rule that did has said why, and the step goes nowhere either way.
  if (!findings.some((finding) => finding.acts === "refuse")) {
    const mark = writesWorkspaceMark(act, context.rootDir, context.home, context.platform);
    const changed = mark.answer === "breaks" ? mark.on : changedMark(act, step.input, context.rootDir, context.home, context.platform);
    if (changed !== undefined) findings.push({ rule: MARK_RULE, acts: "refuse", on: changed, instead: MARK_REFUSAL });
    const reached = reachedTables(act, context.rootDir, context.home, context.platform);
    if (reached !== undefined) findings.push({ rule: TABLES_RULE, acts: "refuse", on: `a line that reaches them by ${reached}`, instead: "Leave the folder of the tables out, by the program's own option where the line takes a folder above it: --exclude=hand-over for tar and rsync, -x '*hand-over*' for zip, -path '*/hand-over' -prune for find. cp, mv and scp have none, so use rsync. The person reads a result with its names at their own terminal." });
  }

  const refusals = findings.filter((finding) => finding.acts === "refuse");
  const questions = findings.filter((finding) => finding.acts === "ask");
  if (refusals.length > 0) {
    for (const finding of refusals) event(finding.rule, "refused");
    const asked = questions.length === 0 ? "" : `\nThe rule ${questions.map((finding) => `"${finding.rule.name}"`).join(", ")} would also ask the person's yes for this step.`;
    return { decision: { decision: "deny", reason: refusalText(refusals.map(refusalLine), refusals.map((finding) => finding.rule.name), asked), rules: findings.map((finding) => finding.rule.name) }, events };
  }
  if (questions.length === 0) return { decision: { decision: "allow" }, events };

  const question = questions.map((finding) => `The rule "${finding.rule.name}" asks for your yes: ${finding.rule.rule}\n${finding.question ?? stepShown(act)}`).join("\n\n");
  if (question.length > QUESTION_LIMIT) {
    for (const finding of questions) event(finding.rule, "refused");
    return {
      decision: {
        decision: "deny",
        reason: `The question for the rule ${questions.map((finding) => `"${finding.rule.name}"`).join(", ")} would be ${question.length} characters, more than the ${QUESTION_LIMIT} a question carries whole, and a person approves only what he sees. Split the step into smaller ones.`,
        rules: questions.map((finding) => finding.rule.name),
      },
      events,
    };
  }
  for (const finding of questions) event(finding.rule, "asked");
  return { decision: { decision: "ask", question, reason: waitingReason(questions), rules: questions.map((finding) => finding.rule.name) }, events };
}

/** Note the proposal a question was put for, which its keep looks for in an agent's session. */
function noteKeepAsked(act: Act, context: DecideContext): void {
  if (act.kind !== "command") return;
  const home = context.home ?? homedir();
  for (const run of duncanRunsOf(readCommand(act.command, act.cwd, home, context.platform), home, context.platform)) {
    const asked = run.command === "keep" ? keepAsked(run, context.rootDir) : undefined;
    if (asked !== undefined && "saved" in asked) noteAsked(context.rootDir, asked.saved);
  }
}

/** Decide and write the record; a record that cannot be written changes nothing. */
export function decideAndRecord(step: StepInput, rules: LoadedRule[], context: DecideContext): Decision {
  const { decision, events } = decide(step, rules, context);
  recordEvents(context.rootDir, events);
  return decision;
}

/** The weak signs a step let through puts together in a file, each a saying of its rule; a fault in one rule silences no other. */
function weakOf(act: Act, rules: LoadedRule[], off: string[], context: DecideContext): WeakFile[] {
  return rules.flatMap((rule) => {
    if (rule.level !== "checked" || rule.check?.kind !== "text" || off.includes(rule.name)) return [];
    try {
      return weakInAct(rule.check, act, context).map((found) => ({ ...found, line: rule.rule, rule: rule.name, place: rule.source.place }));
    } catch {
      return [];
    }
  });
}

/** Tools whose input has a description the permission host is shown, where a question's words reach the person. */
const DESCRIBED_TOOLS = new Set(["Bash", "PowerShell"]);

/** Tools whose step is only said to, never checked: a file read calls the rules on files. */
const SAID_ONLY_TOOLS = new Set(["Read"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** Whether any rule could be called by this tool's step; a read or a write needs a rule on files, and only a shell step can call a memory of today. */
function mayBeCalled(tool: string, rules: LoadedRule[], off: string[]): boolean {
  if (isShellTool(tool)) return true;
  const kind = tool === "Read" ? "reads" : WRITE_TOOLS.has(tool) ? "changes" : undefined;
  return kind !== undefined && rules.some((rule) => rule.level === "moment" && rule.when !== undefined && rule.when[kind].length > 0 && !off.includes(rule.name));
}

/** The hook's stdout for one PreToolUse input: a refusal, a question, the rules that apply beside a step let through, or nothing. */
export function runRulesGuard(input: string, places: RulesPlaces & { home?: string; now?: number; stateDir?: string }): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(input) as Record<string, unknown>;
  } catch {
    return "";
  }
  if (parsed === null || typeof parsed !== "object") return "";
  const tool = parsed.tool_name;
  const toolInput = parsed.tool_input;
  if (typeof tool !== "string" || toolInput === null || typeof toolInput !== "object" || Array.isArray(toolInput)) return "";
  const step: StepInput = {
    tool,
    input: toolInput as Record<string, unknown>,
    cwd: typeof parsed.cwd === "string" && parsed.cwd !== "" ? parsed.cwd : places.rootDir,
    session: typeof parsed.session_id === "string" ? parsed.session_id : null,
    ...(typeof parsed.agent_id === "string" ? { agent: parsed.agent_id } : {}),
    isLookedAtAfter: isShellTool(tool) && typeof parsed.tool_use_id === "string" && parsed.tool_use_id !== "",
  };
  // A probe of the status asks for the decision alone: nothing is recorded, noted or said.
  const probe = parsed[PROBE_FIELD] === true;
  const act = actOf(step);
  const checked = act !== null;
  if (!checked && !SAID_ONLY_TOOLS.has(tool)) return "";
  const refusedRead = checked ? undefined : tableRefusal(step, places);
  if (refusedRead !== undefined) {
    if (!probe) recordEvents(places.rootDir, decide(step, [], { rootDir: places.rootDir, ...(places.home === undefined ? {} : { home: places.home }) }).events);
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refusedRead } });
  }
  const { rules } = loadRules(places);
  const settings = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  let weak: WeakFile[] = [];
  if (checked) {
    const context = { rootDir: places.rootDir, settings, ...(places.home === undefined ? {} : { home: places.home }) };
    const decision = probe ? decide(step, rules, context).decision : decideAndRecord(step, rules, context);
    if (decision.decision === "deny" && !probe) {
      try {
        forgetCalled({ tool, input: step.input, cwd: step.cwd }, { ...places, now: places.now ?? Date.now(), session: step.session ?? "", ...(step.agent === undefined ? {} : { agent: step.agent }), loaded: rules, off: settings.off });
      } catch {
        // The refusal stands without it.
      }
    }
    if (decision.decision === "deny") return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } });
    if (decision.decision === "allow" && !probe) weak = weakOf(act, rules, settings.off, context);
    if (act.kind === "command" && !probe) {
      try {
        noteBefore(
          { tool, command: act.command, cwd: step.cwd, session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }), ...(typeof parsed.tool_use_id === "string" ? { toolUseId: parsed.tool_use_id } : {}) },
          rules,
          { rootDir: places.rootDir, now: places.now ?? Date.now(), off: settings.off, weakTold: weak, ...(places.home === undefined ? {} : { home: places.home }) },
        );
      } catch {
        // Without the note the step is not looked at after; it is not stopped.
      }
    }
    if (decision.decision === "ask") {
      try {
        if (!probe) noteKeepAsked(act, context);
      } catch {
        // The question is put all the same; the keep then refuses and says what to do.
      }
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: `${decision.question}\n\n${decision.reason}`,
          ...(DESCRIBED_TOOLS.has(tool) ? { updatedInput: { ...step.input, description: decision.question } } : {}),
        },
      });
    }
  }
  if (probe) return "";
  const now = places.now ?? Date.now();
  const weakSaid = weakText(weak, places.rootDir);
  recordEvents(
    places.rootDir,
    weak.map(({ rule, place }) => ({ at: new Date(now).toISOString(), kind: "said", rule, place, step: tool, session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }) })),
  );
  let said = "";
  if (mayBeCalled(tool, rules, settings.off)) {
    try {
      said = momentSaying(
        { tool, input: step.input, cwd: step.cwd },
        {
          ...places,
          now,
          session: step.session ?? "",
          ...(step.agent === undefined ? {} : { agent: step.agent }),
          loaded: rules,
          off: settings.off,
          ...(weakSaid === "" ? {} : { opening: weakSaid }),
        },
      ).text;
    } catch {
      // A saying that fails costs the step nothing.
      said = weakSaid;
    }
  } else said = weakSaid;
  return said === "" ? "" : JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: said } });
}
