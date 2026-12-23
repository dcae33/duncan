import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { systemPaths } from "../utils/windows.js";
import type { Act, CheckAnswer, CheckContext } from "./checks.js";
import { matchesStar, namedPaths, onlyReads } from "./checks.js";
import { readCommand, wordAsWritten, type CommandReading, type ProgramRun } from "./command.js";
import { findPattern, type PatternName } from "./patterns.js";
import type { Check } from "./record.js";

/**
 * The checks on words: the shape of a commit message, words that may not stand in a text written to
 * files of a kind, and what an order to an agent must hold. A text is judged on what the change adds,
 * so a word that stood in the file before does not stop a small edit.
 */

const CLEAR: CheckAnswer = { answer: "clear" };

const isWordCharacter = (character: string | undefined): boolean => character !== undefined && /[\p{L}\p{N}_]/u.test(character);

/** How often a word or phrase stands in a text as itself, not inside a longer word; case is ignored. */
export function countWord(text: string, word: string): number {
  const haystack = text.toLowerCase();
  const needle = word.toLowerCase();
  let count = 0;
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + needle.length)) {
    const before = isWordCharacter(needle[0]) ? haystack[index - 1] : undefined;
    const after = isWordCharacter(needle[needle.length - 1]) ? haystack[index + needle.length] : undefined;
    if (!isWordCharacter(before) && !isWordCharacter(after)) count++;
  }
  return count;
}

export function countSign(text: string, sign: string): number {
  let count = 0;
  for (let index = text.indexOf(sign); index !== -1; index = text.indexOf(sign, index + sign.length)) count++;
  return count;
}

/** A commit's message as the line gives it: each -m a paragraph; null when it comes from elsewhere, undefined when made at run time. */
export function commitMessage(run: ProgramRun, reading: CommandReading): string | null | undefined {
  const words = run.git?.arguments ?? [];
  const paragraphs: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word === "--") break;
    let value: string | undefined;
    if (word === "-m" || word === "--message") value = words[++index];
    else if (word.startsWith("--message=")) value = word.slice("--message=".length);
    else if (/^-[A-Za-z]*m./.test(word) && !word.startsWith("--")) value = word.slice(word.indexOf("m") + 1);
    else if (/^-[A-Za-z]*m$/.test(word) && !word.startsWith("--")) value = words[++index];
    else continue;
    if (value === undefined) return undefined;
    const written = wordAsWritten(value, reading);
    if (written === undefined) return undefined;
    paragraphs.push(written);
  }
  return paragraphs.length === 0 ? null : paragraphs.join("\n\n");
}

/** Whether a message ends with trailer lines, such as Signed-off-by: or Co-Authored-By:. */
export function hasTrailer(message: string): boolean {
  const paragraphs = message.trim().split(/\n\s*\n/);
  if (paragraphs.length < 2) return false;
  const last = paragraphs[paragraphs.length - 1].split("\n");
  return last.every((line) => /^[A-Za-z][A-Za-z0-9-]*: \S/.test(line));
}

export type MessageValues = Extract<Check, { kind: "message" }>;

/** The shape of one commit message, whole, against a rule's values. */
export function judgeCommitMessage(check: MessageValues, message: string): CheckAnswer {
  const lines = message.trim().split("\n");
  const maxLines = check["max-lines"];
  if (maxLines !== undefined && lines.length > maxLines) return { answer: "breaks", on: `the message has ${lines.length} lines, more than ${maxLines}` };
  const maxLength = check["max-length"];
  const long = maxLength === undefined ? undefined : lines.find((line) => line.length > maxLength);
  if (long !== undefined && maxLength !== undefined) return { answer: "breaks", on: `a line of the message has ${long.length} characters, more than ${maxLength}` };
  if (check["no-trailer"] === true && hasTrailer(message)) return { answer: "breaks", on: "the message ends with a trailer" };
  const found = forbiddenBy({ words: check.words, patterns: check.patterns }).find((forbidden) => countForbidden(message, forbidden) > 0);
  return found === undefined ? CLEAR : { answer: "breaks", on: `the message holds ${forbiddenShown(found)}` };
}

function checkMessage(check: MessageValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir(), context.platform);
  const commits = reading.runs.filter((run) => run.git?.subcommand === "commit");
  for (const run of commits) {
    const message = commitMessage(run, reading);
    if (message === null) return { answer: "cannot-judge", why: "the commit's message is not on the line" };
    if (message === undefined) return { answer: "cannot-judge", why: "part of the commit's message is only made when the line runs" };
    const judged = judgeCommitMessage(check, message);
    if (judged.answer === "breaks") return judged;
  }
  if (commits.length === 0 && reading.unreadable.length > 0) return { answer: "cannot-judge", why: "part of the line could not be read" };
  return CLEAR;
}

/** What a write tool adds to a file and what stood there before, as far as the act gives it. */
function textOfWrite(act: Extract<Act, { kind: "write" }>, textBefore: (path: string) => string): { added: string; before: string } | undefined {
  if (act.newText !== undefined) return { added: act.newText, before: act.oldText ?? "" };
  if (act.content === undefined) return undefined;
  return { added: act.content, before: textBefore(systemPaths().resolve(act.cwd, act.path)) };
}

export function fileMatches(patterns: string[], path: string, rootDir: string, platform?: NodeJS.Platform): boolean {
  const { resolve, slashed } = systemPaths(platform);
  const absolute = slashed(resolve(rootDir, path));
  const root = slashed(resolve(rootDir, "."));
  const fromRoot = absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute;
  return patterns.some((pattern) => (pattern.includes("/") ? matchesStar(pattern, fromRoot) || matchesStar(pattern, absolute) : matchesStar(pattern, basename(absolute))));
}

export type TextValues = Extract<Check, { kind: "text" }>;

/** Whether a check on texts looks at a file: one it names and does not leave out. */
export function looksAt(check: TextValues, path: string, rootDir: string, platform?: NodeJS.Platform): boolean {
  return check.files !== undefined && fileMatches(check.files, path, rootDir, platform) && !fileMatches(check["except-files"] ?? [], path, rootDir, platform);
}

/** One thing a text may not hold: a word or a phrase, found as itself, a sign, found as it stands, or a named pattern. */
export type Forbidden = { text: string; kind: "word" | "sign" } | { text: PatternName; kind: "pattern" };

/** The signs a check names, those it refuses or those that count only together. */
export const forbiddenBy = (named: Pick<TextValues, "words" | "phrases" | "signs" | "patterns">): Forbidden[] => [
  ...[...(named.words ?? []), ...(named.phrases ?? [])].map((text) => ({ text, kind: "word" as const })),
  ...(named.signs ?? []).map((text) => ({ text, kind: "sign" as const })),
  ...(named.patterns ?? []).map((text) => ({ text, kind: "pattern" as const })),
];
export function countForbidden(inText: string, { text, kind }: Forbidden): number {
  if (kind === "pattern") return findPattern(text, inText).length;
  return kind === "word" ? countWord(inText, text) : countSign(inText, text);
}
export const forbiddenShown = ({ text, kind }: Forbidden): string => (kind === "word" ? `"${text}"` : `the ${kind} ${text}`);

/** What a message to the person holds that a rule on the conversation forbids, and how often; none for a rule on files alone. */
export function slipsIn(check: TextValues, message: string): { shown: string; times: number }[] {
  if (check.conversation !== true) return [];
  return forbiddenBy(check)
    .map((forbidden) => ({ shown: forbiddenShown(forbidden), times: countForbidden(message, forbidden) }))
    .filter(({ times }) => times > 0);
}

/** Programs whose output is the words they are given, so the line holds what they write. */
const SAYING_PROGRAMS = new Set(["echo", "printf"]);
const TEXT_REDIRECTIONS = new Set([">", ">>", ">|", "&>", "&>>"]);
/** Programs that move, copy or remove files whole and write no words of their own into one. */
const NO_NEW_WORDS = new Set(["git", "cp", "mv", "rm", "mkdir", "touch", "chmod", "chown", "ln", "cat", "tee"]);

/** A file's text now; a new file had nothing before. */
function readOrEmpty(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

/** A text a step writes into a file of the rule's kind. */
interface Written {
  path: string;
  /** What the step adds and what stood in its place. */
  added: string;
  before: string;
  /** The file whole, as the step leaves it and as it was. */
  whole: () => { now: string; before: string };
}

interface WrittenTexts {
  texts: Written[];
  /** Why a text is not known. */
  unknown?: string;
  /** Every text not known goes to a file the line names, which the look after the step reads. */
  lookedAtAfter?: true;
}

/**
 * The texts a shell line writes into files of the rule's kind where the line holds them: a here
 * document, or echo or printf, redirected into the file. A text that is made when the line runs, such
 * as by a script that writes the file itself, is not known.
 */
function textsOfLine(check: TextValues, act: Extract<Act, { kind: "command" }>, context: CheckContext): WrittenTexts {
  const home = context.home ?? homedir();
  const reading = readCommand(act.command, act.cwd, home, context.platform);
  const texts: Written[] = [];
  let unknown: string | undefined;
  let isTargetUnknown = false;
  for (const redirection of reading.redirections) {
    if (!TEXT_REDIRECTIONS.has(redirection.operator)) continue;
    if (redirection.path === undefined) {
      isTargetUnknown = true;
      unknown ??= `a redirection's target (${redirection.target}) is only known when the line runs`;
      continue;
    }
    const { path } = redirection;
    if (!looksAt(check, path, context.rootDir, context.platform)) continue;
    let written: string | undefined;
    if (redirection.inputs.length > 0 && (redirection.run === undefined || ["cat", "tee"].includes(redirection.run.program))) written = redirection.inputs.join("\n");
    else if (redirection.run !== undefined && SAYING_PROGRAMS.has(redirection.run.program)) {
      const words = redirection.run.arguments.filter((word, index) => !(redirection.run?.program === "echo" && index === 0 && /^-[neE]+$/.test(word))).map((word) => wordAsWritten(word, reading));
      written = words.some((word) => word === undefined) ? undefined : words.join(" ");
    }
    if (written === undefined) {
      unknown ??= `the text written to ${path} is only made when the line runs`;
      continue;
    }
    const added = written;
    const textBefore = (): string => (context.textBefore ?? readOrEmpty)(path);
    const isAppended = redirection.operator.endsWith(">>");
    texts.push({ path, added, before: isAppended ? "" : textBefore(), whole: () => ({ now: isAppended ? `${textBefore()}${added}` : added, before: textBefore() }) });
  }
  for (const run of reading.runs) {
    if (onlyReads(run) || SAYING_PROGRAMS.has(run.program) || NO_NEW_WORDS.has(run.program)) continue;
    const folder = run.git?.folder ?? run.folder;
    const named = run.arguments.flatMap((argument) => namedPaths(argument, folder, home, reading.paths)).find((path) => looksAt(check, path, context.rootDir, context.platform));
    if (named !== undefined) unknown ??= `${run.program} may write ${named}, with a text made when it runs`;
  }
  return { texts, ...(unknown === undefined ? {} : { unknown, ...(isTargetUnknown ? {} : { lookedAtAfter: true }) }) };
}

/** What a step writes into files of the rule's kind, and why a text is not known where one is not. */
export function writtenTexts(check: TextValues, act: Act, context: CheckContext): WrittenTexts {
  if (check.files === undefined || act.kind === "agent") return { texts: [] };
  if (act.kind === "command") return textsOfLine(check, act, context);
  const path = systemPaths(context.platform).resolve(act.cwd, act.path);
  if (!looksAt(check, path, context.rootDir, context.platform)) return { texts: [] };
  const textBefore = context.textBefore ?? readOrEmpty;
  const text = textOfWrite(act, textBefore);
  if (text === undefined) return { texts: [], unknown: `the text written to ${path} was not given` };
  const whole = (): { now: string; before: string } => {
    if (act.newText === undefined) return { now: text.added, before: text.before };
    const file = textBefore(path);
    // Past steps, and several edits at once, are known by their own words alone.
    return text.before !== "" && file.includes(text.before) ? { now: file.replace(text.before, () => text.added), before: file } : { now: text.added, before: text.before };
  };
  return { texts: [{ path, ...text, whole }] };
}

/** A sign counts where the whole file has more of it after the change, since what stands around the changed lines may make code of them. */
function judgeAdded(check: TextValues, text: Written, path: string): CheckAnswer {
  const isMore = (forbidden: Forbidden, now: string, before: string): boolean => countForbidden(now, forbidden) > countForbidden(before, forbidden);
  const added = forbiddenBy(check).find((forbidden) => {
    if (!isMore(forbidden, text.added, text.before)) return false;
    const { now, before } = text.whole();
    return isMore(forbidden, now, before);
  });
  if (added === undefined) return CLEAR;
  const named = `${forbiddenShown(added)} in ${path}`;
  if (added.kind !== "pattern") return { answer: "breaks", on: named };
  return { answer: "breaks", on: `${forbiddenShown(added)} (${findPattern(added.text, text.added)[0]}) in ${path}`, named };
}

function checkText(check: TextValues, act: Act, context: CheckContext): CheckAnswer {
  const { texts, unknown, lookedAtAfter } = writtenTexts(check, act, context);
  for (const written of texts) {
    const found = judgeAdded(check, written, written.path);
    if (found.answer === "breaks") return found;
  }
  return unknown === undefined ? CLEAR : { answer: "cannot-judge", why: unknown, ...(lookedAtAfter === undefined ? {} : { lookedAtAfter }) };
}

type AgentValues = Extract<Check, { kind: "agent-order" }>;

function checkAgentOrder(check: AgentValues, act: Act): CheckAnswer {
  if (act.kind !== "agent") return CLEAR;
  if (act.prompt.trim() === "") return { answer: "cannot-judge", why: "the order to the agent was not given" };
  const missing = check["must-hold"]?.find((phrase) => countWord(act.prompt, phrase) === 0);
  if (missing !== undefined) return { answer: "breaks", on: `the order does not hold "${missing}"` };
  if (act.model !== undefined && check.models !== undefined && !check.models.some((pattern) => matchesStar(pattern, act.model ?? ""))) return { answer: "breaks", on: `the order names the model ${act.model}` };
  return CLEAR;
}

/** Run one check on words. */
export function runTextCheck(check: MessageValues | TextValues | AgentValues, act: Act, context: CheckContext): CheckAnswer {
  if (check.kind === "message") return checkMessage(check, act, context);
  if (check.kind === "text") return checkText(check, act, context);
  return checkAgentOrder(check, act);
}
