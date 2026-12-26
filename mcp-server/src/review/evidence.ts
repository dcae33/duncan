import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { stripAnsi } from "../heavy/results.js";
import { shellQuote } from "../heavy/shell.js";
import { fingerprint } from "../tests-for/change.js";
import type { FileState } from "../tests-for/passed.js";
import { correctParts, isAnyUnmet, stillOpen } from "./answer.js";
import type { Evidence, Judged, MarkedFinding, OpenFinding } from "./record.js";
import { isTestFile } from "./risk.js";
import { type LineCommand, readLine } from "./shell-line.js";
import { writesFile } from "./shell-writes.js";

/**
 * Whether the evidence of an answer is there: its commands, how each went and the lines quoted against
 * the events of the session, and its files and lines against the files as the session began. What is
 * not there is struck out. Whether it shows what it is said to show, code cannot tell.
 */

export interface EvidenceCheck {
  judged: Judged;
  findings: readonly MarkedFinding[];
  /** The findings that were open as the session began. */
  open?: readonly OpenFinding[];
  /** The session's output, one event a line. */
  events: string;
  /** The session's working folder as its steps name it, and where its files are read now. */
  folder: string;
  copy: string;
  state: FileState;
  /** The folder the copy was made from, which the session could not write. */
  repository: string;
  cliPath: string;
}

interface Step {
  tool: string;
  input: Record<string, unknown>;
  text: string;
  isError: boolean;
}

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("\n") : "");

/** The steps of the session that came back, in the order they were taken. */
function stepsOf(events: string): Step[] {
  const taken = new Map<string, Block>();
  const steps: Step[] = [];
  for (const line of events.split("\n")) {
    let blocks: unknown;
    try {
      blocks = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
    } catch {
      continue;
    }
    for (const block of Array.isArray(blocks) ? (blocks as Block[]) : []) {
      if (block.type === "tool_use") taken.set(String(block.id), block);
      const step = block.type === "tool_result" ? taken.get(String(block.tool_use_id)) : undefined;
      if (step !== undefined) steps.push({ tool: String(step.name), input: step.input ?? {}, text: textOf(block.content), isError: block.is_error === true });
    }
  }
  return steps;
}

const squeezed = (line: string): string => stripAnsi(line).replace(/\s+/g, " ").trim();

const NO_OUTPUT = "(Bash completed with no output)";

/** A long output as the host gives it: a note, the file it was put in, and only its beginning. */
const PREVIEW = /^<persisted-output>[\s\S]*?\nPreview \([^\n]*\):\n([\s\S]*?)\n?(?:<\/persisted-output>)?$/;
const CUT_MARK = /^(\.\.\.|…|.*\[\d+ (lines|characters) truncated\].*)$/;

/** The lines that came back whole. Next to a place where the output was cut, a line may be part of one, so it is left out. */
function linesOf(text: string): Set<string> {
  const preview = PREVIEW.exec(text);
  const lines = (preview?.[1] ?? text).split("\n").map(squeezed);
  const whole = lines.filter((line, at) => !CUT_MARK.test(line) && !CUT_MARK.test(lines[at + 1] ?? "") && !CUT_MARK.test(lines[at - 1] ?? ""));
  return new Set(whole.filter((line) => line !== "" && line !== NO_OUTPUT));
}

/** The exit code of a heavy job that could not start, and of one that was ended: neither says how the command goes. */
const NO_VERDICT = new Set(["75", "124"]);

const unquoted = (command: string): string => squeezed(command.replace(/["']/g, ""));

/** The command the line for heavy jobs runs, for a text that is that line and nothing else. */
function heavyInner(command: string, cliPath: string): string | undefined {
  const rest = command.trim().replace(/^cd [^;&|\n]+(&&|;|\n)\s*/, "");
  const start = [shellQuote(cliPath), cliPath, `'${cliPath}'`, `"${cliPath}"`].map((path) => `node ${path} heavy-run `).find((line) => rest.startsWith(line));
  const argument = start === undefined ? undefined : /^'((?:[^']|'\\'')*)'(?:\s+2>&1)?$/.exec(rest.slice(start.length).trim())?.[1];
  if (argument === undefined) return undefined;
  try {
    const inner = (JSON.parse(argument.replace(/'\\''/g, "'")) as { command?: unknown }).command;
    return Array.isArray(inner) ? unquoted(inner.join(" ")) : undefined;
  } catch {
    // Not the line's shape: the command goes by its own words only.
    return undefined;
  }
}

/**
 * Whether the command shows the end of what comes down the pipe and nothing else, so that a made-up exit line
 * in sight has the job's own after it. What picks or cuts lines, as grep and head do, can drop that one.
 */
function showsTheEnd({ words: [program, ...rest], isFed }: LineCommand): boolean {
  if (isFed) return false;
  if (program === "cat") return rest.length === 0;
  if (program !== "tail") return false;
  return rest.length === 0 || (rest.length === 1 && /^-\d+$/.test(rest[0])) || (rest.length === 2 && rest[0] === "-n" && /^\d+$/.test(rest[1]));
}

interface Reading {
  /**
   * Whose exit code the step has: the command's; unknown, since the line goes on after its command; or
   * told only by the heavy job's own line, behind a pipe.
   */
  exit: "own" | "other" | "heavy-line";
  /** The names the step's command goes by: as given, without what follows it, and as the heavy line runs it. */
  names: string[];
}

function readingOf(command: string, cliPath: string): Reading {
  const { commands, background } = readLine(command);
  let rest = commands;
  while (rest.length > 1 && rest[0].words[0] === "cd" && ["&&", ";", "\n"].includes(rest[1].joint)) rest = rest.slice(1);
  const cut = rest.findIndex((entry, index) => index > 0 && entry.joint !== "&&");
  const main = cut < 0 ? command : command.slice(0, rest[cut].at);
  const inner = heavyInner(main, cliPath);
  const names = [...new Set([command, main].map(unquoted)), ...(inner === undefined ? [] : [inner])];
  if (cut < 0 && !background) return { exit: "own", names };
  const isShown = !background && inner !== undefined && rest.slice(cut).every((entry) => entry.joint === "|" && showsTheEnd(entry));
  return { exit: isShown ? "heavy-line" : "other", names };
}

/** The exit code the heavy job wrote of itself: that of its summary, or of its one run; a part of several says too little. */
function writtenExit(text: string): string | undefined {
  const lines = stripAnsi(text).split("\n");
  const last = (pattern: RegExp): string | undefined => lines.flatMap((line) => pattern.exec(line)?.[1] ?? []).at(-1);
  return last(/^heavy-run summary: .*, exit (\d+) in /) ?? last(/^ {2}run: exit (\d+), /);
}

const isShellRun = (step: Step): boolean => step.tool === "Bash" && step.input.run_in_background !== true;

/** How a shell step went, or null where that cannot be told: denied, timed out, put in the background or gone on after its command. */
function outcomeOf(step: Step, cliPath: string): "passed" | "failed" | null {
  if (!isShellRun(step)) return null;
  const { exit } = readingOf(String(step.input.command), cliPath);
  if (exit === "other") return null;
  if (exit === "heavy-line") {
    // The host keeps only the beginning of a long output, where the job's own line may be missing.
    if (PREVIEW.test(step.text)) return null;
    const written = writtenExit(step.text);
    return written === undefined || NO_VERDICT.has(written) ? null : written === "0" ? "passed" : "failed";
  }
  if (!step.isError) return "passed";
  const code = /^Exit code (\d+)/.exec(step.text)?.[1];
  return code === undefined || NO_VERDICT.has(code) ? null : "failed";
}

const RUN_BY_ITSELF = "how the command went cannot be told from the line it ran in, which goes on after it: run the command by itself";

/** Why a command and its lines are not there, or undefined. */
function commandMissing(piece: Extract<Evidence, { ran: string }>, steps: readonly Step[], cliPath: string): string | undefined {
  const wanted = unquoted(piece.ran);
  const named = steps.filter(isShellRun).map((step) => ({ step, reading: readingOf(String(step.input.command), cliPath) }));
  const runs = named.filter(({ reading }) => reading.names.includes(wanted)).flatMap(({ step }) => (outcomeOf(step, cliPath) === null ? [] : [step]));
  if (runs.length === 0) {
    const wentOn = named.some(({ step, reading }) => reading.exit !== "own" && (reading.names.includes(wanted) || unquoted(String(step.input.command)).includes(wanted)));
    if (wentOn) return RUN_BY_ITSELF;
    return "no such command ran in the session";
  }
  const alike = runs.filter((step) => (outcomeOf(step, cliPath) === "failed") === piece.failed);
  if (alike.length === 0) return piece.failed ? "the command did not fail" : "the command did not pass";
  const quoted = piece.lines.split("\n").map(squeezed).filter((line) => line !== "");
  const holds = alike.some((step) => {
    const lines = linesOf(step.text);
    return quoted.length === 0 ? lines.size === 0 : quoted.every((line) => lines.has(line));
  });
  return holds ? undefined : "the lines quoted did not come back from it";
}

/** A path as the copy names it, from its top, or null for one that is not in it as the session began. */
function inState(file: string, check: EvidenceCheck): string | null {
  const path = (isAbsolute(file) ? relative(check.folder, file) : file.replace(/^\.\//, "")).split("\\").join("/");
  return Object.hasOwn(check.state, path) ? path : null;
}

/** Why a file and a line are not there, or undefined. The file is read where it is still as the session began. */
async function lineMissing(piece: Extract<Evidence, { file: string }>, check: EvidenceCheck): Promise<string | undefined> {
  const path = inState(piece.file, check);
  if (path === null) return "the copy held no such file as the session began";
  for (const folder of [check.repository, check.copy]) {
    const file = join(folder, path);
    const entry = await lstat(file).catch(() => null);
    if (entry === null || !entry.isFile() || (await fingerprint(file)) !== check.state[path]) continue;
    const lines = (await readFile(file, "utf-8")).split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    if (piece.line < 1 || piece.line > lines.length) return "the file had no such line";
    return piece.text === undefined || squeezed(piece.text) === squeezed(lines[piece.line - 1]) ? undefined : "the line did not say that";
  }
  return "the file cannot be read as it was when the session began";
}

const WRITING_TOOLS = new Set(["Write", "Edit"]);

function touches(step: Step, path: string, folder: string): boolean {
  if (step.isError) return false;
  if (WRITING_TOOLS.has(step.tool)) {
    const named = String(step.input.file_path);
    return (isAbsolute(named) ? relative(folder, named) : named.replace(/^\.\//, "")) === path;
  }
  return step.tool === "Bash" && writesFile(String(step.input.command ?? ""), path, folder);
}

/** Whether the command passed, then a step touched the file named as broken, then the same command failed. */
function trialHolds(check: EvidenceCheck, steps: readonly Step[]): boolean {
  const { trial } = check.judged;
  const path = trial === undefined ? null : inState(trial.file, check);
  // A test broken on purpose fails whatever the behaviour does.
  if (trial === undefined || path === null || isTestFile(path)) return false;
  const wanted = unquoted(trial.command);
  let stage: "nothing" | "passed" | "touched" = "nothing";
  for (const step of steps) {
    const outcome = outcomeOf(step, check.cliPath);
    const isTheCommand = outcome !== null && readingOf(String(step.input.command), check.cliPath).names.includes(wanted);
    if (isTheCommand && outcome === "failed" && stage === "touched") return true;
    if (isTheCommand && outcome === "passed") stage = "passed";
    else if (stage === "passed" && touches(step, path, check.folder)) stage = "touched";
  }
  return false;
}

const stands = (piece: Evidence): boolean => piece.struck === undefined;

/** How many of the requirements rest on something run, how many on reading only, and how many on nothing. */
export function restsOn(requirements: Judged["requirements"]): { run: number; read: number; nothing: number } {
  const count = { run: 0, read: 0, nothing: 0 };
  for (const { evidence } of requirements) {
    const there = evidence.filter(stands);
    count[there.some((piece) => "ran" in piece) ? "run" : there.length > 0 ? "read" : "nothing"] += 1;
  }
  return count;
}

/**
 * The answer with what is not there struck out and the marks worked out again from those the reviewer
 * gave: the evidence first, then the trial of part 3, and last the open findings, so that a part with a
 * finding that must be closed stays so.
 */
export async function checkEvidence(check: EvidenceCheck): Promise<Judged> {
  const steps = stepsOf(check.events);
  const checked = async (evidence: readonly Evidence[]): Promise<Evidence[]> =>
    Promise.all(
      evidence.map(async (piece) => {
        const struck = "ran" in piece ? commandMissing(piece, steps, check.cliPath) : await lineMissing(piece, check);
        return struck === undefined ? piece : { ...piece, struck };
      }),
    );
  const requirements = await Promise.all(check.judged.requirements.map(async (entry) => ({ ...entry, evidence: await checked(entry.evidence) })));
  const hasTrial = trialHolds(check, steps);
  const parts = await Promise.all(
    check.judged.parts.map(async (part) => {
      const evidence = await checked(part.evidence);
      // The first part is answered requirement by requirement, so it rests on what they rest on too.
      const restsOnSomething = [...evidence, ...(part.part === 1 ? requirements.flatMap((entry) => entry.evidence) : [])].some(stands);
      const isUnproven = part.given !== "does-not-apply" && (!restsOnSomething || (part.part === 3 && (part.given === "good" || part.given === "small-gaps") && !hasTrial));
      return { ...part, evidence, mark: isUnproven ? ("not-judged" as const) : part.given };
    }),
  );
  const earlier = await Promise.all(
    check.judged.earlier.map(async (entry) => {
      const evidence = await checked(entry.evidence);
      return { ...entry, evidence, state: entry.state === "gone" && evidence.some(stands) ? ("gone" as const) : ("still-there" as const) };
    }),
  );
  const open = [...check.findings, ...stillOpen(check.open ?? [], earlier)];
  return { ...check.judged, parts: correctParts(parts, open, isAnyUnmet(requirements)), requirements, earlier, restsOn: restsOn(requirements) };
}
