import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import type { Act, CheckAnswer, CheckContext } from "./checks.js";
import { matchesStar, namedPaths, onlyReads } from "./checks.js";
import { readCommand, wordAsWritten, type CommandReading, type ProgramRun } from "./command.js";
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
  const word = check.words?.find((candidate) => countWord(message, candidate) > 0);
  return word === undefined ? CLEAR : { answer: "breaks", on: `the message holds "${word}"` };
}

function checkMessage(check: MessageValues, act: Act, context: CheckContext): CheckAnswer {
  if (act.kind !== "command") return CLEAR;
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir());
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
  return { added: act.content, before: textBefore(resolve(act.cwd, act.path)) };
}

export function fileMatches(patterns: string[], path: string, rootDir: string): boolean {
  const absolute = resolve(path);
  const fromRoot = absolute.startsWith(`${rootDir}/`) ? absolute.slice(rootDir.length + 1) : absolute;
  return patterns.some((pattern) => (pattern.includes("/") ? matchesStar(pattern, fromRoot) || matchesStar(pattern, absolute) : matchesStar(pattern, basename(absolute))));
}

export type TextValues = Extract<Check, { kind: "text" }>;

/** One thing a text may not hold: a word or a phrase, found as itself, or a sign, found as it stands. */
export interface Forbidden {
  text: string;
  kind: "word" | "sign";
}

export const forbiddenBy = (check: TextValues): Forbidden[] => [
  ...[...(check.words ?? []), ...(check.phrases ?? [])].map((text) => ({ text, kind: "word" as const })),
  ...(check.signs ?? []).map((text) => ({ text, kind: "sign" as const })),
];
export const countForbidden = (inText: string, { text, kind }: Forbidden): number => (kind === "word" ? countWord(inText, text) : countSign(inText, text));
export const forbiddenShown = ({ text, kind }: Forbidden): string => (kind === "word" ? `"${text}"` : `the sign ${text}`);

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

/**
 * A shell line that writes a file of the rule's kind: judged as a write where the line holds the text
 * (a here document, or echo or printf, redirected into the file), and not judged where the text is made
 * when the line runs, such as a script that writes the file itself.
 */
function checkShellText(check: TextValues & { files: string[] }, act: Extract<Act, { kind: "command" }>, context: CheckContext): CheckAnswer {
  const reading = readCommand(act.command, act.cwd, context.home ?? homedir());
  const home = context.home ?? homedir();
  let unknown: string | undefined;
  for (const redirection of reading.redirections) {
    if (!TEXT_REDIRECTIONS.has(redirection.operator)) continue;
    if (redirection.path === undefined) {
      unknown ??= `a redirection's target (${redirection.target}) is only known when the line runs`;
      continue;
    }
    if (!fileMatches(check.files, redirection.path, context.rootDir)) continue;
    let written: string | undefined;
    if (redirection.inputs.length > 0 && (redirection.run === undefined || ["cat", "tee"].includes(redirection.run.program))) written = redirection.inputs.join("\n");
    else if (redirection.run !== undefined && SAYING_PROGRAMS.has(redirection.run.program)) {
      const words = redirection.run.arguments.filter((word, index) => !(redirection.run?.program === "echo" && index === 0 && /^-[neE]+$/.test(word))).map((word) => wordAsWritten(word, reading));
      written = words.some((word) => word === undefined) ? undefined : words.join(" ");
    }
    if (written === undefined) {
      unknown ??= `the text written to ${redirection.path} is only made when the line runs`;
      continue;
    }
    const found = judgeAdded(check, { added: written, before: redirection.operator.endsWith(">>") ? "" : (context.textBefore ?? readOrEmpty)(redirection.path) }, redirection.path);
    if (found.answer === "breaks") return found;
  }
  for (const run of reading.runs) {
    if (onlyReads(run) || SAYING_PROGRAMS.has(run.program) || NO_NEW_WORDS.has(run.program)) continue;
    const folder = run.git?.folder ?? run.folder;
    const named = run.arguments.flatMap((argument) => namedPaths(argument, folder, home)).find((path) => fileMatches(check.files, path, context.rootDir));
    if (named !== undefined) unknown ??= `${run.program} may write ${named}, with a text made when it runs`;
  }
  return unknown === undefined ? CLEAR : { answer: "cannot-judge", why: unknown };
}

function judgeAdded(check: TextValues, text: { added: string; before: string }, path: string): CheckAnswer {
  const added = forbiddenBy(check).find((forbidden) => countForbidden(text.added, forbidden) > countForbidden(text.before, forbidden));
  return added === undefined ? CLEAR : { answer: "breaks", on: `${forbiddenShown(added)} in ${path}` };
}

function checkText(check: TextValues, act: Act, context: CheckContext): CheckAnswer {
  const { files } = check;
  if (files === undefined) return CLEAR;
  if (act.kind === "command") return checkShellText({ ...check, files }, act, context);
  if (act.kind !== "write") return CLEAR;
  const path = resolve(act.cwd, act.path);
  if (!fileMatches(files, path, context.rootDir)) return CLEAR;
  const text = textOfWrite(act, context.textBefore ?? readOrEmpty);
  if (text === undefined) return { answer: "cannot-judge", why: `the text written to ${path} was not given` };
  return judgeAdded(check, text, path);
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
