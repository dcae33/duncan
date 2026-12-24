import { homedir } from "node:os";
import { fromPowerShell, shellLineOf } from "../rules/powershell.js";
import { fromCmd, handedOver, programName, systemPaths } from "../utils/windows.js";
import { type PackageReader, defaultPackageReader, inferHeavyJob, stripCommandPrefix } from "./infer.js";
import { parseShell, shellQuote } from "./shell.js";

/**
 * The PreToolUse guard on the shell tool: a heavy job (test suite, build, type-check, lint) typed
 * bare is denied, and the reason carries the same command line with each heavy part passed through
 * heavy-run, ready to paste. A command already passed through heavy-run, any command that is not
 * heavy, and any command the guard cannot parse are allowed: the guard never blocks what it cannot
 * judge.
 */

export type GuardDecision = { decision: "allow" } | { decision: "deny"; reason: string; wrapped: string };

export interface GuardRequest {
  /** The line in the form the readers know. */
  command: string;
  /** Set when the step was given to a shell the wrapped line is not written for. */
  isForAnotherShell?: boolean;
  cwd: string;
  /** The absolute path of the CLI that runs heavy-run. */
  cliPath: string;
  readPackage?: PackageReader;
  /** The system the step is taken on; this one when not given. */
  platform?: NodeJS.Platform;
}

export function heavyRunCommandLine(cliPath: string, argv: string[], cwd: string): string {
  return `node ${shellQuote(cliPath)} heavy-run ${shellQuote(JSON.stringify({ command: argv, cwd }))}`;
}

const VARIABLE = /\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@*#?$!-])/;

/** The parts of a word as written that the shell fills in, each apart from the text around it, quotes taken off. */
function wordParts(raw: string): { text: string; isFilledIn: boolean }[] {
  const parts: { text: string; isFilledIn: boolean }[] = [];
  const add = (text: string, isFilledIn = false): void => void parts.push({ text, isFilledIn });
  let quote = "";
  for (let index = 0; index < raw.length; index++) {
    const character = raw[index];
    if (quote === "" && (character === "'" || character === '"')) quote = character;
    else if (character === quote) quote = "";
    else if (quote === "'") add(character);
    else if (character === "\\" && (quote === "" || /[$`"\\]/.test(raw[index + 1] ?? ""))) add(raw[++index] ?? "");
    else {
      const variable = character === "$" ? VARIABLE.exec(raw.slice(index)) : null;
      if (variable?.index === 0) {
        add(variable[0], true);
        index += variable[0].length - 1;
      } else add(character);
    }
  }
  return parts;
}

const isFilledIn = (raw: string): boolean => wordParts(raw).some((part) => part.isFilledIn);

/** The heavy-run line of words as written: a variable stays outside the single quotes, so the shell fills it in as it would have. */
function heavyRunLineAsWritten(cliPath: string, argv: string[], raws: string[], cwd: string | undefined): string {
  if (cwd !== undefined && !raws.some(isFilledIn)) return heavyRunCommandLine(cliPath, argv, cwd);
  const inQuotes = (text: string): string => JSON.stringify(text).slice(1, -1).replace(/'/g, `'\\''`);
  const words = raws.map((raw) => `"${wordParts(raw).map((part) => (part.isFilledIn ? `'"${part.text}"'` : inQuotes(part.text))).join("")}"`);
  return `node ${shellQuote(cliPath)} heavy-run '{"command":[${words.join(",")}]${cwd === undefined ? "" : `,"cwd":"${inQuotes(cwd)}"`}}'`;
}

function changeDirectory(current: string, target: string | undefined, platform?: NodeJS.Platform): string {
  const { resolve } = systemPaths(platform);
  if (target === undefined || target === "~") return homedir();
  if (target.startsWith("~/")) return resolve(homedir(), target.slice(2));
  return resolve(current, target);
}

/** A heavy job of a line: where it stands and the line that runs it through heavy-run. */
interface HeavyPart {
  start: number;
  end: number;
  text: string;
  kinds: string[];
}

const MAX_DEPTH = 8;

/** The heavy jobs of a line in order, those in a text handed to another shell of Windows among them. */
function heavyParts(command: string, folder: string, request: GuardRequest, depth = 0): HeavyPart[] {
  const segments = parseShell(command);
  if (segments === null || depth > MAX_DEPTH) return [];
  const readPackage = request.readPackage ?? defaultPackageReader;

  let cwd = folder;
  // A folder named by a variable is known only when the line runs; heavy-run then takes the folder it is started in.
  let isFolderFilledIn = false;
  // A text for another shell has variables that this one does not know.
  const isBash = request.isForAnotherShell !== true && depth === 0;
  const parts: HeavyPart[] = [];
  for (const segment of segments) {
    const words = segment.words.map((word) => word.text);
    const argv = stripCommandPrefix(words);
    if (argv.length === 0) continue;
    const raws = segment.words.slice(words.length - argv.length).map((word) => command.slice(word.start, word.end));
    if (argv[0] === "cd") {
      isFolderFilledIn = raws.length > 1 && (isFilledIn(raws[1]) || (isFolderFilledIn && !/^[/~]/.test(argv[1])));
      cwd = changeDirectory(cwd, argv[1], request.platform);
      continue;
    }
    const start = segment.words[words.length - argv.length].start;
    const { end } = segment.words[segment.words.length - 1];
    const handed = handedOver(programName(argv[0], request.platform), argv.slice(1));
    if (handed !== undefined && !("unreadable" in handed)) {
      const inner = handed.language === "cmd" ? fromCmd(handed.text) : handed.language === "powershell" ? fromPowerShell(handed.text).command : handed.text;
      const within = heavyParts(inner, handed.folder === undefined ? cwd : changeDirectory(cwd, handed.folder, request.platform), request, depth + 1);
      if (within.length > 0) parts.push({ start, end, text: within.map((part) => part.text).join("; "), kinds: within.flatMap((part) => part.kinds) });
      continue;
    }
    const job = inferHeavyJob(argv, cwd, readPackage);
    if (job !== null) parts.push({ start, end, text: isBash ? heavyRunLineAsWritten(request.cliPath, argv, raws, isFolderFilledIn ? undefined : cwd) : heavyRunCommandLine(request.cliPath, argv, cwd), kinds: [job.kind] });
  }
  return parts;
}

export function decideHeavyGuard(request: GuardRequest): GuardDecision {
  const parts = heavyParts(request.command, request.cwd, request);
  if (parts.length === 0) return { decision: "allow" };

  let wrapped = request.command;
  for (const part of [...parts].reverse()) wrapped = wrapped.slice(0, part.start) + part.text + wrapped.slice(part.end);
  if (request.isForAnotherShell === true) wrapped = parts.map((part) => part.text).join("\n");
  const kinds = [...new Set(parts.flatMap((part) => part.kinds))].join(", ");
  const reason =
    `Heavy jobs (${kinds}) run only through heavy-run, which splits test suites into shards that fit the memory ` +
    `left and makes builds wait their turn, so the machine is not overloaded (agent-rules, Hard Rules). ` +
    (request.isForAnotherShell === true ? `Run this with the Bash tool instead, for which it is written, and the rest of the step on its own:\n${wrapped}` : `Run this instead:\n${wrapped}`);
  return { decision: "deny", reason, wrapped };
}

interface HookInput {
  tool_name?: unknown;
  tool_input?: { command?: unknown };
  cwd?: unknown;
}

/** The hook's stdout for one PreToolUse input: a deny decision, or nothing to allow. */
export function runHeavyGuard(input: string, cliPath: string, readPackage?: PackageReader): string {
  let parsed: HookInput;
  try {
    parsed = JSON.parse(input) as HookInput;
  } catch {
    return "";
  }
  const line = typeof parsed.tool_name === "string" ? shellLineOf(parsed.tool_name, parsed.tool_input) : undefined;
  if (line === undefined) return "";
  const cwd = typeof parsed.cwd === "string" && parsed.cwd !== "" ? parsed.cwd : process.cwd();
  const decision = decideHeavyGuard({ command: line.command, cwd, cliPath, readPackage, isForAnotherShell: parsed.tool_name !== "Bash" });
  if (decision.decision === "allow") return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}
