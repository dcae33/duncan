import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { namedPaths, onlyReads } from "./checks.js";
import { readCommand } from "./command.js";
import { recordEvents, type RuleEvent } from "./events.js";
import type { LoadedRule } from "./load.js";
import { HOOK_TEXT_LIMIT, listenerOf } from "./moments.js";
import { countForbidden, forbiddenBy, forbiddenShown, looksAt, type Forbidden } from "./text-checks.js";
import { countWeak, weakAdded, weakText, type WeakFile, type WeakSigns } from "./weak.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * A text a script writes is not on the line, so the check on texts cannot judge it before the step.
 * Before a shell step the hook notes, for each file the line names that a text rule speaks of, how
 * often each sign stands in it; once the step is done it counts again, and a sign that stands more
 * often than before is told to the agent and recorded. Weak signs that now stand together are told as
 * signs to weigh. Nothing is undone. A file the line does not name is not looked for.
 */

export const AFTER_FOLDER = "assistant/rules/after";
/** The largest file counted: more could not be read and counted in the time a hook has. */
export const LOOK_LIMIT_BYTES = 2 * 1024 * 1024;
/** The longest a shell step runs on the host; a note older than that belongs to a step that never ended. */
const STEP_LONGEST_MS = 10 * 60 * 1000;

type SignCount = Forbidden & { before: number };

interface Look {
  rule: string;
  place: string;
  line: string;
  instead?: string;
  file: string;
  /** Null when the file was too large to count before the step. */
  signs: SignCount[] | null;
  /** The rule's weak signs, and how often each stood in each section. */
  weak?: { signs: WeakSigns; before: ReturnType<typeof countWeak> };
}

interface AfterNote {
  at: string;
  tool?: string;
  listener: string;
  session: string | null;
  agent?: string;
  looks: Look[];
}

/** The note's file name: the step's id as the host gives it before and after, cut to safe characters. */
export const noteName = (toolUseId: string): string => `${toolUseId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120)}.json`;

export interface ShellStep {
  /** The host's tool; Bash when not given. */
  tool?: string;
  /** The line in the form the readers know. */
  command: string;
  cwd: string;
  session: string | null;
  agent?: string;
  toolUseId?: string;
}

/** The text of a file as far as a hook can count it: "" for a file that is not there, null for one too large. */
function textOf(path: string): string | null {
  try {
    if (statSync(path).size > LOOK_LIMIT_BYTES) return null;
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

/** Take away the notes of this listener's steps that never ended; a note of a step still running is younger. */
function clearStale(folder: string, listener: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const note = JSON.parse(readFileSync(join(folder, name), "utf-8")) as Partial<AfterNote>;
      if (note.listener === listener && now - Date.parse(note.at ?? "") > STEP_LONGEST_MS) rmSync(join(folder, name), { force: true });
    } catch {
      // A note that cannot be read is left to the step it belongs to.
    }
  }
}

/** Before a shell step: note how often each sign of each text rule stands in each file the line names. */
export function noteBefore(step: ShellStep, rules: LoadedRule[], context: { rootDir: string; home?: string; now: number; off?: string[]; weakTold?: WeakFile[] }): void {
  const folder = join(context.rootDir, AFTER_FOLDER);
  const listener = listenerOf(step.session ?? "", step.agent);
  clearStale(folder, listener, context.now);
  const textRules = rules.filter((rule) => rule.level === "checked" && rule.check?.kind === "text" && rule.check.files !== undefined && !(context.off ?? []).includes(rule.name));
  if (textRules.length === 0 || step.toolUseId === undefined || step.toolUseId === "") return;
  const home = context.home ?? homedir();
  const reading = readCommand(step.command, step.cwd, home);
  const paths = new Set<string>();
  for (const redirection of reading.redirections) if (redirection.path !== undefined && redirection.operator.includes(">")) paths.add(redirection.path);
  for (const run of reading.runs) {
    if (onlyReads(run)) continue;
    for (const argument of run.arguments) for (const path of namedPaths(argument, run.git?.folder ?? run.folder, home, reading.paths)) paths.add(path);
  }
  const looks: Look[] = [];
  for (const rule of textRules) {
    const check = rule.check;
    if (check?.kind !== "text") continue;
    for (const path of paths) {
      if (!looksAt(check, path, context.rootDir)) continue;
      const text = textOf(path);
      const isTold = (context.weakTold ?? []).some((told) => told.rule === rule.name && told.place === rule.source.place && told.file === path);
      looks.push({
        rule: rule.name,
        place: rule.source.place,
        line: rule.rule,
        ...(rule.instead === undefined ? {} : { instead: rule.instead }),
        file: path,
        signs: text === null ? null : forbiddenBy(check).map((sign) => ({ ...sign, before: countForbidden(text, sign) })),
        ...(text === null || check.weak === undefined || isTold ? {} : { weak: { signs: check.weak, before: countWeak(check.weak, text) } }),
      });
    }
  }
  if (looks.length === 0) return;
  const note: AfterNote = { at: new Date(context.now).toISOString(), listener, ...(step.tool === undefined ? {} : { tool: step.tool }), session: step.session, ...(step.agent === undefined ? {} : { agent: step.agent }), looks };
  mkdirSync(folder, { recursive: true });
  writePlain(join(folder, noteName(step.toolUseId)), JSON.stringify(note));
}

export interface Breach {
  rule: string;
  line: string;
  instead?: string;
  file: string;
  sign: string;
  more: number;
}

/** After the step: count again, take the note away, record what broke a rule, which weak signs are told and what could not be judged. */
export function lookAfter(rootDir: string, toolUseId: string, now: number): { breaches: Breach[]; weak: WeakFile[] } {
  const path = join(rootDir, AFTER_FOLDER, noteName(toolUseId));
  let note: AfterNote;
  try {
    note = JSON.parse(readFileSync(path, "utf-8")) as AfterNote;
  } catch {
    return { breaches: [], weak: [] };
  } finally {
    rmSync(path, { force: true });
  }
  const at = new Date(now).toISOString();
  const event = (look: Look, kind: RuleEvent["kind"]): RuleEvent => ({ at, kind, rule: look.rule, place: look.place, step: note.tool ?? "Bash", session: note.session, ...(note.agent === undefined ? {} : { agent: note.agent }) });
  const events: RuleEvent[] = [];
  const breaches: Breach[] = [];
  const weak: WeakFile[] = [];
  for (const look of note.looks ?? []) {
    const text = look.signs === null ? null : textOf(look.file);
    if (look.signs === null || text === null) {
      events.push(event(look, "cannot-judge"));
      continue;
    }
    const sections = look.weak === undefined ? [] : weakAdded(look.weak.signs, text, look.weak.before);
    if (sections.length > 0) {
      events.push(event(look, "said"));
      weak.push({ rule: look.rule, place: look.place, line: look.line, file: look.file, sections });
    }
    const broken = look.signs.map((sign) => ({ sign, more: countForbidden(text, sign) - sign.before })).filter(({ more }) => more > 0);
    if (broken.length === 0) continue;
    events.push(event(look, "broken"));
    const shown = relative(rootDir, look.file).startsWith("..") ? look.file : relative(rootDir, look.file);
    for (const { sign, more } of broken) breaches.push({ rule: look.rule, line: look.line, ...(look.instead === undefined ? {} : { instead: look.instead }), file: shown, sign: forbiddenShown(sign), more });
  }
  recordEvents(rootDir, events);
  return { breaches, weak };
}

const HEADER = "The step just done wrote into a file what a rule forbids. Nothing was undone; put it right now, before anything else:";

/** What the agent is told of the breaches, within what a hook's text carries. */
export function breachText(breaches: Breach[], limit = HOOK_TEXT_LIMIT): string {
  if (breaches.length === 0) return "";
  const lineOf = (breach: Breach): string =>
    `- ${breach.sign} in ${breach.file}, ${breach.more} more ${breach.more === 1 ? "time" : "times"} than before, breaks the rule "${breach.rule}": ${breach.line}${breach.instead === undefined ? "" : ` Instead: ${breach.instead}`}`;
  const lines = [HEADER];
  for (const [index, breach] of breaches.entries()) {
    const line = lineOf(breach);
    const rest = breaches.length - index;
    const files = [...new Set(breaches.slice(index).map((other) => other.file))];
    const closing = `- and ${rest} more ${rest === 1 ? "breach" : "breaches"} in ${files.join(", ")}; read each of these files and put them right.`;
    if ([...lines, line].join("\n").length + (index === breaches.length - 1 ? 0 : closing.length + 1) > limit) {
      lines.push(closing);
      break;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

/** The PostToolUse hook's stdout for a shell step: the breaches and the weak signs told, or nothing. */
export function runAfterLook(input: string, rootDir: string, now = Date.now()): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(input) as Record<string, unknown>;
  } catch {
    return "";
  }
  if (parsed === null || typeof parsed !== "object" || typeof parsed.tool_use_id !== "string" || parsed.tool_use_id === "") return "";
  const { breaches, weak } = lookAfter(rootDir, parsed.tool_use_id, now);
  const text = [breachText(breaches, weak.length === 0 ? HOOK_TEXT_LIMIT : HOOK_TEXT_LIMIT / 2 - 2), weakText(weak, rootDir)].filter((part) => part !== "").join("\n\n");
  return text === "" ? "" : JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } });
}
