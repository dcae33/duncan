/**
 * Verify-quality predicates.
 *
 * A task's `verify` is meant to be a command whose outcome says something. `assessVerify` is the mild
 * check that it is a command at all and not prose: the validate engine keeps it for plans made before.
 * `assessProof` is what a new plan is held to, at its making and its review: the line is read by the
 * command reader the rules have, and refused when it only prints, when its failure is swallowed by what
 * follows it, or when it is no command. What the reader cannot read is let through and said so.
 */

import { readCommand, type ListedCommand, type ProgramRun } from "../rules/command.js";

export interface VerifyQualityResult {
  runnable: boolean;
  reason: string;
}

/** Common command leads seen in this repo's plans and typical stacks. */
const KNOWN_COMMANDS = new Set([
  "npm", "npx", "pnpm", "yarn", "node", "deno", "bun",
  "python", "python3", "pytest", "pip", "ruff", "mypy",
  "cargo", "rustc", "go", "java", "mvn", "gradle",
  "ng", "vite", "jest", "vitest", "tsc", "eslint", "prettier",
  "make", "bash", "sh", "zsh", "cd", "ls", "cat", "grep", "rg",
  "find", "test", "curl", "wget", "git", "docker", "kubectl",
  "echo", "diff", "sed", "awk", "sort", "head", "tail", "wc",
]);

/** Phrases that mark natural-language prose rather than a command. */
const PROSE_LEADS = /^(make sure|ensure|verify that|verifies that|check that|confirm that|confirm |it should|the |all |each |this |should |that |when )/i;

/** Shell operators / redirections that imply an actual command line. */
const SHELL_OPERATORS = /(\s&&\s|\s\|\|\s|\s\|\s|;\s|\s>\s|\s>>\s|\$\()/;

export function assessVerify(verify: string): VerifyQualityResult {
  // Strip a leading shell negation ("! grep ...") before inspecting the lead.
  const trimmed = verify.trim().replace(/^!\s*/, "");

  if (trimmed === "") {
    return { runnable: false, reason: "verify is empty" };
  }

  if (SHELL_OPERATORS.test(trimmed)) {
    return { runnable: true, reason: "contains shell operators (command pipeline)" };
  }

  if (PROSE_LEADS.test(trimmed)) {
    return { runnable: false, reason: "reads as prose (natural-language lead)" };
  }

  const firstToken = trimmed.split(/\s+/)[0];

  if (firstToken.startsWith("./") || firstToken.startsWith("/") || firstToken.includes("/")) {
    return { runnable: true, reason: "invokes an executable path" };
  }

  if (KNOWN_COMMANDS.has(firstToken)) {
    return { runnable: true, reason: `leads with a known command (${firstToken})` };
  }

  // A single bare token that looks like a binary name (no spaces, no sentence
  // punctuation) is treated as runnable; anything with sentence-like prose is not.
  const looksLikeSentence = /\s/.test(trimmed) && /[.!?]$/.test(trimmed);
  if (!/\s/.test(trimmed) && /^[a-z][\w-]*$/.test(firstToken)) {
    return { runnable: true, reason: "bare command token" };
  }
  if (looksLikeSentence) {
    return { runnable: false, reason: "reads as a sentence (prose)" };
  }

  return {
    runnable: false,
    reason: `unrecognized lead "${firstToken}" — not a known command or path`,
  };
}

/** What a new plan's proof is judged by: refused, let through, or let through unread. */
export interface ProofAssessment {
  /** False when the line is refused; `reason` then says why and how to write it so that it can fail. */
  runnable: boolean;
  reason: string;
  /** What the reader could not read, when it let the line through without judging all of it. */
  unread?: string;
  /** True when every check of the line only looks for a word or a file. */
  looksOnly: boolean;
}

/** Programs whose only outcome is what they print. */
const PRINTERS = new Set(["echo", "printf", "true", ":", "pwd"]);
/** Programs that end well whatever they were given, so that a pipe into one hides what came before. */
const ALWAYS_SUCCEED = new Set([...PRINTERS, "tee", "cat", "head", "tail", "sort", "uniq", "less", "more", "wc", "tr", "column", "cut", "nl", "fold", "fmt"]);
/** Programs that only look whether a word or a file is there. */
const LOOKERS = new Set(["grep", "egrep", "fgrep", "rg", "test", "[", "[[", "ls", "find", "stat", "file", "cat", "wc", "head", "tail", "cd"]);

/** The command a run of heavy-run is given, and the folder it names, or null when the run is none. */
export function heavyRunOf(run: ProgramRun): { command: string[]; cwd?: string; limitMinutes?: number } | null {
  const at = run.arguments.indexOf("heavy-run");
  if (at === -1) return null;
  try {
    const given = JSON.parse(run.arguments[at + 1] ?? "") as { command?: unknown; cwd?: unknown; limitMinutes?: unknown };
    if (!Array.isArray(given.command) || given.command.length === 0 || !given.command.every((word) => typeof word === "string")) return null;
    return { command: given.command as string[], ...(typeof given.cwd === "string" ? { cwd: given.cwd } : {}), ...(typeof given.limitMinutes === "number" && given.limitMinutes > 0 ? { limitMinutes: given.limitMinutes } : {}) };
  } catch {
    return null;
  }
}

/** The program a run stands for, a heavy-run looked through to the command it is given. */
function programOf(run: ProgramRun): string {
  return heavyRunOf(run)?.command[0].split("/").pop() ?? run.program;
}

interface Pipeline {
  members: ListedCommand[];
  /** The operator after the pipeline's last command. */
  operator: string | null;
}

function pipelinesOf(list: readonly ListedCommand[]): Pipeline[] {
  const pipelines: Pipeline[] = [];
  let members: ListedCommand[] = [];
  for (const command of list) {
    members.push(command);
    if (command.operator === "|" || command.operator === "|&") continue;
    pipelines.push({ members, operator: command.operator });
    members = [];
  }
  if (members.length > 0) pipelines.push({ members, operator: null });
  return pipelines;
}

const isIn = (set: ReadonlySet<string>) => (command: ListedCommand): boolean => command.run !== undefined && set.has(programOf(command.run));

const EXITS = new Set(["exit", "return"]);
const isExit = (command: ListedCommand): boolean => command.run !== undefined && EXITS.has(command.run.program);

const holdsCheck = (pipeline: Pipeline): boolean => pipeline.members.some((member) => !isIn(PRINTERS)(member) && !isExit(member));
const shown = (pipeline: Pipeline): string =>
  pipeline.members.map((member) => (member.run === undefined ? "( )" : isExit(member) ? [member.run.program, ...member.run.arguments].join(" ") : programOf(member.run))).join(" | ");

/** The exit statuses a part of the line can end with: 0, not 0, or either. */
interface Statuses {
  pass: boolean;
  fail: boolean;
}

const NONE: Statuses = { pass: false, fail: false };
const PASSES: Statuses = { pass: true, fail: false };
const FAILS: Statuses = { pass: false, fail: true };
const EITHER: Statuses = { pass: true, fail: true };
const either = (first: Statuses, second: Statuses): Statuses => ({ pass: first.pass || second.pass, fail: first.fail || second.fail });
const anyOf = (statuses: Statuses): boolean => statuses.pass || statuses.fail;

/** What a walk ends with: the statuses the line goes on with, and those it was ended with by an exit. */
interface Walked {
  goesOn: Statuses;
  ended: Statuses;
}

/** A part of the line as the shell runs it: a command, a `{ }` group, or a compound such as an if or a loop. */
interface Unit {
  kind: "command" | "group" | "compound";
  first: ListedCommand;
  body: ListedCommand[];
  operator: string | null;
}

const OPENERS = new Set(["{", "if", "while", "until", "for", "select", "case"]);
const CLOSERS = new Set(["}", "fi", "done", "esac"]);

function unitsOf(list: readonly ListedCommand[]): Unit[] {
  const units: Unit[] = [];
  for (let index = 0; index < list.length; index++) {
    const command = list[index];
    const opener = command.keywords?.[0];
    if (opener === undefined || !OPENERS.has(opener)) {
      units.push({ kind: "command", first: command, body: [command], operator: command.operator });
      continue;
    }
    let depth = 0;
    let close = list.length - 1;
    for (let inner = index; inner < list.length; inner++) {
      for (const word of list[inner].keywords ?? []) depth += OPENERS.has(word) ? 1 : CLOSERS.has(word) ? -1 : 0;
      if (depth <= 0) {
        close = inner;
        break;
      }
    }
    const closed = depth <= 0;
    const isGroup = closed && opener === "{" && command.keywords?.length === 1 && list[close].keywords?.length === 1;
    const { keywords: _opened, ...inside } = command;
    units.push({
      kind: isGroup ? "group" : "compound",
      first: command,
      body: isGroup ? [inside, ...list.slice(index + 1, close)] : list.slice(index, close + 1),
      operator: closed ? list[close].operator : null,
    });
    index = close;
  }
  return units;
}

/** The statuses of an exit or return: its number's, or the status before it when it has none. */
function exitStatuses(command: ListedCommand, before: Statuses): Statuses {
  const [given] = command.run?.arguments ?? [];
  if (given === undefined) return before;
  if (!/^\d+$/.test(given)) return EITHER;
  return Number(given) % 256 === 0 ? PASSES : FAILS;
}

/** What a unit ends with when it runs after `before`; `alone` when it is its pipeline's only member, so that an exit ends the line. */
function unitStatuses(unit: Unit, before: Statuses, pipefail: boolean, alone: boolean): Walked {
  const settle = (walked: Walked): Walked => (alone ? walked : { goesOn: either(walked.goesOn, walked.ended), ended: NONE });
  if (unit.kind === "compound") return { goesOn: EITHER, ended: NONE };
  if (unit.kind === "group") return settle(walk(unit.body, before, pipefail));
  const command = unit.first;
  if (command.subshell !== undefined) {
    const inner = walk(readCommand(command.subshell, "/").list, before, pipefail);
    return { goesOn: either(inner.goesOn, inner.ended), ended: NONE };
  }
  if (command.run === undefined) return { goesOn: before, ended: NONE };
  if (isExit(command)) return settle({ goesOn: NONE, ended: exitStatuses(command, before) });
  return { goesOn: isIn(ALWAYS_SUCCEED)(command) ? PASSES : EITHER, ended: NONE };
}

const turned = (statuses: Statuses): Statuses => ({ pass: statuses.fail, fail: statuses.pass });

function pipelineStatuses(members: Unit[], before: Statuses, pipefail: boolean): Walked {
  if (members.length === 1) {
    const walked = unitStatuses(members[0], before, pipefail, true);
    return members[0].first.negated ? { goesOn: turned(walked.goesOn), ended: walked.ended } : walked;
  }
  const each = members.map((member) => unitStatuses(member, before, pipefail, false).goesOn);
  const last = each[each.length - 1];
  const statuses = pipefail ? { pass: each.every((member) => member.pass), fail: each.some((member) => member.fail) } : last;
  return { goesOn: members[0].first.negated ? turned(statuses) : statuses, ended: NONE };
}

/**
 * Walk a list as the shell runs it: `a || b && c` is `(a || b) && c`, a part skipped by && or || leaves the
 * status as it was, only the last list after `;` decides unless an exit ended the line before, and a list
 * sent to the background with `&` gives 0.
 */
function walk(list: readonly ListedCommand[], start: Statuses, pipefail: boolean): Walked {
  const units = unitsOf(list);
  let goesOn = start;
  let ended = NONE;
  let index = 0;
  while (index < units.length && anyOf(goesOn)) {
    let status = goesOn;
    let listEnded = NONE;
    let gate: string | null = null;
    for (;;) {
      const members: Unit[] = [units[index]];
      while (units[index].operator === "|" || units[index].operator === "|&") {
        if (index + 1 >= units.length) break;
        members.push(units[++index]);
      }
      const runs = gate === "&&" ? { pass: status.pass, fail: false } : gate === "||" ? { pass: false, fail: status.fail } : status;
      const skipped = gate === "&&" ? { pass: false, fail: status.fail } : gate === "||" ? { pass: status.pass, fail: false } : NONE;
      if (anyOf(runs)) {
        const walked = pipelineStatuses(members, runs, pipefail);
        listEnded = either(listEnded, walked.ended);
        status = either(skipped, walked.goesOn);
      } else {
        status = skipped;
      }
      gate = units[index].operator;
      index++;
      if ((gate !== "&&" && gate !== "||") || index >= units.length) break;
    }
    if (gate === "&") {
      goesOn = PASSES;
    } else {
      ended = either(ended, listEnded);
      goesOn = status;
    }
  }
  return { goesOn, ended };
}

/** Whether the pipeline, run after a failure as an alternative, always ends well. */
function endsWell(pipeline: Pipeline, pipefail: boolean): boolean {
  const members = pipeline.members.map(({ keywords: _keywords, ...member }, index) => ({ ...member, operator: index === pipeline.members.length - 1 ? null : member.operator }));
  const walked = walk(members, FAILS, pipefail);
  return !walked.goesOn.fail && !walked.ended.fail;
}

/** Why the line's failure never reaches its exit code, or null when it can fail. */
function swallowed(list: readonly ListedCommand[]): string | null {
  const pipelines = pipelinesOf(list);
  const pipefail = list.some((command) => command.run?.program === "set" && command.run.arguments.includes("pipefail"));
  for (const pipeline of pipelines) {
    const [last] = pipeline.members.slice(-1);
    const hidden = pipeline.members.slice(0, -1).find((member) => !isIn(ALWAYS_SUCCEED)(member));
    if (!pipefail && hidden !== undefined && isIn(ALWAYS_SUCCEED)(last) && !last.negated) {
      return `the failure of ${shown({ members: [hidden], operator: null })} is swallowed by the pipe into ${shown({ members: [last], operator: null })}, so it passes whatever the work did; drop the pipe, or begin the line with set -o pipefail`;
    }
  }
  const walked = walk(list, PASSES, pipefail);
  if (walked.goesOn.fail || walked.ended.fail) return null;
  for (const [index, pipeline] of pipelines.entries()) {
    const next = pipelines[index + 1];
    if (pipeline.operator === "||" && next !== undefined && holdsCheck(pipeline) && endsWell(next, pipefail)) {
      return `the failure of ${shown(pipeline)} is swallowed by the alternative || ${shown(next)}, which is always true, so it passes whatever the work did; drop the alternative, or end it with a command that fails`;
    }
  }
  // Only the last group of a list decides its exit code: what stands before a `;` or `&` is not heard.
  const lastGroupStart = pipelines.reduce((start, pipeline, index) => (pipeline.operator === ";" || pipeline.operator === "&" ? (index + 1 < pipelines.length ? index + 1 : start) : start), 0);
  if (lastGroupStart > 0 && pipelines.slice(0, lastGroupStart).some(holdsCheck)) {
    return `the failure of what comes first is swallowed by what follows it, since ${shown(pipelines[lastGroupStart])} always ends well and only the last command after a ; decides; join the checks with && in place of ;`;
  }
  const subshells = list.filter((command) => command.subshell !== undefined);
  for (const command of subshells) {
    const inner = swallowed(readCommand(command.subshell ?? "", "/").list);
    if (inner !== null) return inner;
  }
  return null;
}

/** The line's own commands, with those inside a subshell in its place. */
function commandsOf(list: readonly ListedCommand[]): ListedCommand[] {
  return list.flatMap((command) => (command.subshell !== undefined ? commandsOf(readCommand(command.subshell, "/").list) : command.run !== undefined ? [command] : []));
}

/** Judge a new plan's proof: a command whose failure reaches its exit code, read as the rules read commands. */
export function assessProof(verify: string): ProofAssessment {
  const trimmed = verify.trim();
  const command = assessVerify(trimmed);
  if (!command.runnable || PROSE_LEADS.test(trimmed.replace(/^!\s*/, ""))) {
    return { runnable: false, reason: `it is no command: ${command.runnable ? "reads as prose (natural-language lead)" : command.reason}; write the command whose failure shows the work is missing`, looksOnly: false };
  }
  const reading = readCommand(trimmed, "/");
  const unread = reading.unreadable.length === 0 ? undefined : reading.unreadable.map((part) => `${part.text} (${part.reason})`).join("; ");
  if (unread !== undefined) return { runnable: true, reason: "let through unread", unread, looksOnly: false };
  const commands = commandsOf(reading.list);
  if (commands.length > 0 && commands.every(isIn(PRINTERS))) {
    return { runnable: false, reason: "it only prints, so it passes whatever the work did; run the check itself, a command that fails when the work is missing", looksOnly: false };
  }
  const cause = swallowed(reading.list);
  if (cause !== null) return { runnable: false, reason: cause, looksOnly: false };
  const checks = commands.filter((listed) => !isIn(PRINTERS)(listed));
  return { runnable: true, reason: "a command that can fail", looksOnly: checks.length > 0 && checks.every(isIn(LOOKERS)) };
}

/**
 * Apply the proof predicate to a plan's invariants list, returning one entry-named failure per invariant
 * it refuses (empty when all pass). Same gate as task verifies: an invariant that cannot fail holds no line.
 */
export function assessInvariants(invariants: string[]): string[] {
  const failures: string[] = [];
  for (const [index, invariant] of invariants.entries()) {
    const assessment = assessProof(invariant);
    if (!assessment.runnable) {
      failures.push(`invariants[${index}] "${invariant}": ${assessment.reason}`);
    }
  }
  return failures;
}
