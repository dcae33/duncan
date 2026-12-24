import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { matchesStar, subcommandOf } from "./checks.js";
import { readCommand, type CommandReading } from "./command.js";
import { recordEvents, type RuleEvent } from "./events.js";
import { loadMemoryMoments, loadRules, workspaceFolders, type LoadedRule, type RulesPlaces } from "./load.js";
import { duncanRunOf } from "./memory-guard.js";
import { isShellTool, shellLineOf } from "./powershell.js";
import type { Moment } from "./record.js";
import { readRulesSettings } from "./settings.js";
import { clearOldSlips, dropSlips, readSlips, type Slip } from "./slips.js";
import { cleanId, listenerOf, readSaid, saidFile } from "./told.js";
import { systemPaths } from "../utils/windows.js";

export { forgetSaid, listenerOf } from "./told.js";

/**
 * Which rules a moment calls: a prompt, or a step an agent is about to take. A command is read for
 * what it does, a file by its path, the project and the workspace by where the path or the step's
 * folder lies. Every rule that applies is said, whole as far as a hook's text carries, the rest by
 * name and file, so that none is dropped without a word.
 */

/** Where the host names no conversation, nothing tells of a new one, so a rule is said again after this long. */
export const REPEAT_AFTER_MS = 30 * 60 * 1000;
/** Where the sayings of the memory files of today are logged, for their use counts. */
export const REMINDER_USE_LOG = "assistant/self-improving/reminder-uses.jsonl";

/** The longest text of a hook the host gives the model whole; past it, the model gets a preview. */
export const HOOK_TEXT_LIMIT = 10_000;

export type MomentEvent = { prompt: string; cwd?: string } | { tool: string; input: Record<string, unknown>; cwd: string };

export interface CalledRule {
  /** The rule's name, or the memory file's name for a memory of today. */
  name: string;
  line: string;
  /** From the root. */
  file: string;
  place: string;
  /** How it was called: by the step itself, or only by words of a prompt. */
  by: "step" | "prompt";
  narrowed: boolean;
  /** A memory file of today, whose sayings count into its use. */
  memory: boolean;
}

export interface MomentAnswer {
  /** Said whole, in order. */
  said: CalledRule[];
  /** Too many to say whole: named with their files. */
  named: CalledRule[];
  /** Too many even to name: counted, and listed by the command the text gives. */
  unnamed: CalledRule[];
  /** The text for the hook, or "" when nothing is to be said. */
  text: string;
}

export interface MomentContext extends RulesPlaces {
  now: number;
  session: string;
  /** A subagent has heard nothing of what its session was told, so it is counted apart. */
  agent?: string;
  stateDir?: string;
  home?: string;
  /** The rules and the names that are off, when the caller has read them already. */
  loaded?: LoadedRule[];
  off?: string[];
  /** What stands first in the text, within the same room. */
  opening?: string;
}

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

interface Where {
  /** Paths from the root a step reads and changes. */
  reads: string[];
  changes: string[];
  commands: { program: string; subcommand: string | null; line: string }[];
  steps: string[];
  prompt?: string;
  /** Folders the step works in, from the root, for its project and workspace. */
  folders: string[];
}

/** A path from the root, parted by forward slashes as the moments of the rules write theirs. */
function fromRoot(root: string, path: string, cwd: string): string {
  const { resolve, slashed } = systemPaths();
  return slashed(relative(root, resolve(cwd, path)));
}

function whereOf(event: MomentEvent, context: RulesPlaces & { home?: string }): Where {
  const root = context.rootDir;
  if ("prompt" in event) return { reads: [], changes: [], commands: [], steps: [], prompt: event.prompt, folders: event.cwd === undefined ? [] : [fromRoot(root, event.cwd, root)] };
  const where: Where = { reads: [], changes: [], commands: [], steps: [], folders: [fromRoot(root, event.cwd, root)] };
  const path = event.input.file_path ?? event.input.notebook_path;
  if (typeof path === "string") {
    if (event.tool === "Read") where.reads.push(fromRoot(root, path, event.cwd));
    if (WRITE_TOOLS.has(event.tool)) where.changes.push(fromRoot(root, path, event.cwd));
  }
  const command = event.input.command;
  const line = shellLineOf(event.tool, event.input);
  if (line !== undefined && typeof command === "string") {
    let reading: CommandReading;
    try {
      reading = readCommand(line.command, event.cwd, context.home ?? homedir());
    } catch {
      return where;
    }
    for (const run of reading.runs) {
      where.commands.push({ program: run.program, subcommand: subcommandOf(run), line: command });
      if (run.folder !== undefined) where.folders.push(fromRoot(root, run.folder, root));
      const duncan = duncanRunOf(run, reading);
      if (duncan !== undefined) where.steps.push(duncan.command);
    }
    for (const redirection of reading.redirections) if (redirection.path !== undefined && redirection.operator.includes(">")) where.changes.push(fromRoot(root, redirection.path, root));
    if (where.commands.length === 0) where.commands.push({ program: "", subcommand: null, line: command });
  }
  return where;
}

/** A kind of file ("*.scss"), a folder from the root ending in a slash, or a path with stars from the root. */
function pathFits(value: string, path: string): boolean {
  if (value.endsWith("/")) return path.startsWith(value) || `${path}/` === value;
  if (!value.includes("/")) return matchesStar(value, basename(path));
  return matchesStar(value, path);
}

const wordFits = (word: string, text: string): boolean => {
  const at = text.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return false;
  const isLetter = (character: string | undefined): boolean => character !== undefined && /[\p{L}\p{N}_]/u.test(character);
  for (let start = at; start >= 0; start = text.toLowerCase().indexOf(word.toLowerCase(), start + 1)) {
    if (!isLetter(text[start - 1]) && !isLetter(text[start + word.length])) return true;
  }
  return false;
};

function patternFits(source: string, line: string): boolean {
  try {
    return new RegExp(source).test(line);
  } catch {
    return false;
  }
}

/** The workspace and project a path from the root lies in, by the instance's folders and the codebases. */
function placeOf(path: string, workspaces: { place: string; folder: string }[]): { workspace?: string; project?: string } {
  const found: { workspace?: string; project?: string } = {};
  for (const { place, folder } of workspaces) {
    if (path === folder || path.startsWith(`${folder}/`)) {
      found.workspace = place;
      const project = /^projects\/([^/]+)/.exec(path.slice(folder.length + 1))?.[1];
      if (project !== undefined) found.project = project;
    }
  }
  const codebase = /^codebases\/([^/]+)/.exec(path)?.[1];
  if (codebase !== undefined) found.project = codebase;
  return found;
}

/** How a moment calls on a step: by the step, by words only, or not at all. */
function calledBy(when: Moment, where: Where, workspaces: () => { place: string; folder: string }[]): { by: "step" | "prompt"; narrowed: boolean } | undefined {
  const byStep =
    when.commands.some((value) => {
      const [program, subcommand] = value.split(/\s+/, 2);
      return where.commands.some((command) => command.program === program && (subcommand === undefined || command.subcommand === subcommand));
    }) ||
    when.commandPatterns.some((source) => where.commands.some((command) => patternFits(source, command.line))) ||
    when.reads.some((value) => where.reads.some((path) => pathFits(value, path))) ||
    when.changes.some((value) => where.changes.some((path) => pathFits(value, path))) ||
    when.steps.some((step) => where.steps.includes(step));
  const byPrompt = where.prompt !== undefined && when.prompts.some((word) => wordFits(word, where.prompt as string));
  if (!byStep && !byPrompt) return undefined;
  const narrowed = when.projects.length > 0 || when.workspaces.length > 0;
  if (narrowed) {
    const places = [...where.reads, ...where.changes, ...where.folders].map((path) => placeOf(path, workspaces()));
    if (when.projects.length > 0 && !places.some((place) => place.project !== undefined && when.projects.includes(place.project))) return undefined;
    if (when.workspaces.length > 0 && !places.some((place) => place.workspace !== undefined && when.workspaces.includes(place.workspace))) return undefined;
  }
  return { by: byStep ? "step" : "prompt", narrowed };
}

/** Whether a moment calls on one event, for a rule that is not in force yet. */
export const momentCalls = (when: Moment, event: MomentEvent, context: RulesPlaces & { home?: string }): boolean =>
  calledBy(when, whereOf(event, context), () => foldersOf(context.rootDir)) !== undefined;

const foldersOf = (rootDir: string): { place: string; folder: string }[] => workspaceFolders(rootDir).map(({ place, dir }) => ({ place, folder: fromRoot(rootDir, dir, rootDir) }));

/** Every rule a moment calls, the most narrowly matched first and one called by the step before one called by a word. */
export function calledRules(event: MomentEvent, context: MomentContext): CalledRule[] {
  const where = whereOf(event, context);
  let folders: { place: string; folder: string }[] | undefined;
  const workspaces = (): { place: string; folder: string }[] => (folders ??= foldersOf(context.rootDir));
  const rules = context.loaded ?? loadRules(context).rules;
  const off = context.off ?? readRulesSettings(context.rootDir, rules.map((rule) => rule.name)).off;
  const candidates = [
    ...rules.filter((rule) => rule.level === "moment" && rule.when !== undefined && !off.includes(rule.name)).map((rule) => ({ name: rule.name, line: rule.rule, file: rule.source.file, place: rule.source.place, when: rule.when as Moment, memory: false })),
    // A memory of today names commands and words only, so a read or a write never calls one.
    ...("prompt" in event || isShellTool(event.tool) ? loadMemoryMoments(context.rootDir) : []).map((memory) => ({ name: basename(memory.file, ".md"), line: memory.rule, file: memory.file, place: memory.place, when: memory.when, memory: true })),
  ];
  const called: CalledRule[] = [];
  for (const { when, ...rule } of candidates) {
    try {
      const fit = calledBy(when, where, workspaces);
      if (fit !== undefined) called.push({ ...rule, ...fit });
    } catch {
      // A fault in one rule silences no other.
    }
  }
  const rank = (rule: CalledRule): number => (rule.by === "step" ? 0 : 2) + (rule.narrowed ? 0 : 1);
  return called.map((rule, index) => ({ rule, index })).sort((first, second) => rank(first.rule) - rank(second.rule) || first.index - second.index).map(({ rule }) => rule);
}

const HEADER = "Rules that apply now; act on each at this step:";
const NAMED_HEADER = "More rules apply here than fit in this message; read each file before you go on:";

/** Where the whole list of a step's rules is kept when even their names do not fit, one file a listener. */
export const CALLED_FOLDER = "assistant/rules/called";

const calledCommand = (listener: string): string => `./duncan rules-called '${JSON.stringify({ listener })}'`;
const unnamedLine = (count: number, listener: string): string =>
  `${count} more ${count === 1 ? "rule applies" : "rules apply"} here than this message can name. List every rule this step calls, with its line and file, and read them before you go on: ${calledCommand(listener)}`;

/**
 * The text of the rules to say: whole lines while they fit the hook's text, then the rest by name and
 * file, and past that their count with the one command that lists them all.
 */
export function sayingOf(rules: CalledRule[], listener = "no-session", limit = HOOK_TEXT_LIMIT): MomentAnswer {
  if (rules.length === 0) return { said: [], named: [], unnamed: [], text: "" };
  const nameLine = (rule: CalledRule): string => `- ${rule.name} (${rule.file})`;
  const wholeLine = (rule: CalledRule): string => `- ${rule.line} (${rule.file})`;
  const lengthOf = (lines: string[]): number => lines.reduce((sum, line) => sum + line.length + 1, 0);
  // Room for the closing line whatever the count, so that it always fits once the names stop.
  const closingRoom = unnamedLine(rules.length, listener).length + 2;
  const said: CalledRule[] = [];
  let index = 0;
  for (; index < rules.length; index++) {
    const rest = rules.slice(index + 1);
    const withThis = lengthOf([HEADER, ...said.map(wholeLine), wholeLine(rules[index])]);
    // The names of all that would follow must fit too, or a rule could go unsaid.
    const restRoom = rest.length === 0 ? 0 : NAMED_HEADER.length + 2 + lengthOf(rest.map(nameLine));
    if (withThis + restRoom > limit) break;
    said.push(rules[index]);
  }
  const named: CalledRule[] = [];
  const unnamed: CalledRule[] = [];
  const rest = rules.slice(index);
  const allNamesFit = lengthOf([HEADER, ...said.map(wholeLine), "", NAMED_HEADER, ...rest.map(nameLine)]) <= limit;
  for (const rule of rest) {
    const room = lengthOf([HEADER, ...said.map(wholeLine), "", NAMED_HEADER, ...named.map(nameLine), nameLine(rule)]) + (allNamesFit ? 0 : closingRoom);
    if (unnamed.length === 0 && room <= limit) named.push(rule);
    else unnamed.push(rule);
  }
  const lines = [HEADER, ...said.map(wholeLine)];
  if (named.length > 0 || unnamed.length > 0) lines.push("", NAMED_HEADER, ...named.map(nameLine));
  if (unnamed.length > 0) lines.push("", unnamedLine(unnamed.length, listener));
  return { said, named, unnamed, text: lines.join("\n") };
}

export const SLIP_HEADER = "Your last message to the person broke a rule on how you write to them. Do not write that message again; the rule holds from this message on:";
const SIGNS_SHOWN = 5;

export const WEAK_SLIP_HEADER = "Your last message to the person held several signs that mean something only together. They are signs to weigh and no breach, and no message is written again; from this one on, write plainly what they stood in for:";

/** The text of the slips that wait, within half of what a hook carries, so that the rules a prompt calls have their room. */
function slipText(slips: Slip[]): string {
  const lineOf = ({ rule, line, instead, found }: Slip): string => {
    const signs = found.slice(0, SIGNS_SHOWN).map(({ shown, times }) => `${shown} ${times === 1 ? "once" : `${times} times`}`);
    const more = found.length - signs.length;
    return `- ${line} (${rule}) It held ${signs.join(", ")}${more > 0 ? `, and ${more} more` : ""}.${instead === undefined ? "" : ` Instead: ${instead}`}`;
  };
  const lines: string[] = [];
  for (const [index, slip] of slips.entries()) {
    if (slip.weak !== slips[index - 1]?.weak || index === 0) lines.push(slip.weak === true ? WEAK_SLIP_HEADER : SLIP_HEADER);
    if ([...lines, lineOf(slip)].join("\n").length > HOOK_TEXT_LIMIT / 2) {
      lines.push(`- and ${slips.length - index} more rules; ./duncan rules-status '{}' shows how often each was broken and said.`);
      break;
    }
    lines.push(lineOf(slip));
  }
  return lines.join("\n");
}

/** What the last turn's messages broke, said once at the next prompt and recorded as said; "" when nothing waits. */
function slipSaying(context: MomentContext, listener: string): string {
  try {
    clearOldSlips(context.rootDir, context.now);
    const slips = readSlips(context.rootDir, listener)?.slips ?? [];
    if (slips.length === 0) return "";
    const text = slipText([...slips.filter(({ weak }) => weak !== true), ...slips.filter(({ weak }) => weak === true)]);
    dropSlips(context.rootDir, listener);
    const session = context.session === "" ? null : context.session;
    recordEvents(context.rootDir, slips.map(({ rule, place }): RuleEvent => ({ at: new Date(context.now).toISOString(), kind: "said", rule, place, step: "prompt", session })));
    return text;
  } catch {
    return "";
  }
}

/** The file that keeps the whole list of the rules a listener's last step called, when they did not all fit. */
export const calledFile = (rootDir: string, listener: string): string => join(rootDir, CALLED_FOLDER, `${cleanId(listener) || "no-session"}.json`);

/** The whole list kept for a listener, or null when none was kept. */
export function readCalled(rootDir: string, listener: string): { at: string; rules: { name: string; line: string; file: string }[] } | null {
  try {
    const parsed = JSON.parse(readFileSync(calledFile(rootDir, listener), "utf-8")) as { at?: unknown; rules?: unknown };
    if (typeof parsed.at !== "string" || !Array.isArray(parsed.rules)) return null;
    return { at: parsed.at, rules: parsed.rules as { name: string; line: string; file: string }[] };
  } catch {
    return null;
  }
}

/** A step was refused, so the rules that speak of it were not heeded and are said at the next one. */
export function forgetCalled(event: MomentEvent, context: MomentContext): void {
  const file = saidFile(listenerOf(context.session, context.agent), context.stateDir);
  const heard = readSaid(file);
  if (Object.keys(heard).length === 0) return;
  const called = calledRules(event, context).filter((rule) => rule.file in heard);
  if (called.length === 0) return;
  for (const rule of called) delete heard[rule.file];
  writeFileSync(file, JSON.stringify(heard), "utf-8");
}

/**
 * What to say at a moment, once in a conversation, for a session and for each of its subagents apart. Each rule said is a line in the record of events, and the sayings of
 * memory files of today are logged for their use counts. At a prompt, what the last messages broke
 * stands first.
 */
export function momentSaying(event: MomentEvent, context: MomentContext): MomentAnswer {
  const listener = listenerOf(context.session, context.agent);
  const opening = context.opening ?? ("prompt" in event ? slipSaying(context, listener) : "");
  const called = calledRules(event, context);
  if (called.length === 0) return { said: [], named: [], unnamed: [], text: opening };
  const statePath = saidFile(listener, context.stateDir);
  const heard = readSaid(statePath);
  const fresh = called.filter((rule) => {
    const last = heard[rule.file];
    return typeof last !== "number" || (context.session === "" && context.now - last >= REPEAT_AFTER_MS);
  });
  const separator = opening === "" ? "" : "\n\n";
  const answer = sayingOf(fresh, listener, HOOK_TEXT_LIMIT - opening.length - separator.length);
  if (answer.text === "") return { ...answer, text: opening };
  const told = [...answer.said, ...answer.named];
  try {
    for (const rule of told) heard[rule.file] = context.now;
    writeFileSync(statePath, JSON.stringify(heard), "utf-8");
  } catch {
    // Without the record a rule may be said twice, which is the smaller failure.
  }
  const at = new Date(context.now).toISOString();
  if (answer.unnamed.length > 0) {
    try {
      const file = calledFile(context.rootDir, listener);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ at, rules: fresh.map(({ name, line, file: ruleFile }) => ({ name, line, file: ruleFile })) }), "utf-8");
    } catch {
      // The count is still said; the command then says that no list was kept.
    }
  }
  const step = "prompt" in event ? "prompt" : event.tool;
  const session = context.session === "" ? null : context.session;
  recordEvents(
    context.rootDir,
    told.map((rule): RuleEvent => ({ at, kind: "said", rule: rule.name, place: rule.place, step, session, ...(context.agent === undefined ? {} : { agent: context.agent }) })),
  );
  const memories = answer.said.filter((rule) => rule.memory);
  if (memories.length > 0) {
    try {
      const log = join(context.rootDir, REMINDER_USE_LOG);
      mkdirSync(dirname(log), { recursive: true });
      const date = at.slice(0, 10);
      const hookEvent = "prompt" in event ? "UserPromptSubmit" : "PreToolUse";
      appendFileSync(log, memories.map((rule) => `${JSON.stringify({ date, path: rule.file, event: hookEvent })}\n`).join(""), "utf-8");
    } catch {
      // A missed count must not cost the saying.
    }
  }
  return { ...answer, text: `${opening}${separator}${answer.text}` };
}
