import { homedir } from "node:os";
import { parseShell } from "../heavy/shell.js";
import { shellLineOf } from "../rules/powershell.js";
import { systemPaths } from "../utils/windows.js";
import { SECRET_FILE_NAMES, SECRET_HOME_PATHS, SECRET_INSTALL_FOLDERS } from "./list.js";

/**
 * The PreToolUse guard on the shell tool for the list of secrets files: a command that names one,
 * directly, by a path, behind a pipe, as a program's argument or as the target of a redirection, is
 * denied, with the reason and the command that answers with a file's names. Every other command is
 * allowed, and so is any input the guard cannot read: it never blocks what it cannot judge.
 *
 * It reads the command's words and nothing else, so it closes the shell as far as a look at the text
 * can. What stays open until the sandbox: a program that opens the file itself without the name in
 * the command (a script file that holds the path), a name put together by the shell (a variable, a
 * glob, a command substitution), and a file reached by the folder it sits in (`cd ~/.ssh`, then a
 * name that is not on the list).
 */

export type SecretsDecision = { decision: "allow" } | { decision: "deny"; reason: string; named: string[] };

export interface SecretsRequest {
  command: string;
  /** The home folder; the folder of the user running the hook when absent. */
  home?: string;
  /** The built command, for the command the reason gives to read a file's names. */
  cliPath?: string;
  /** The system the step is taken on; this one when not given. */
  platform?: NodeJS.Platform;
}

const NAME_PATTERNS: RegExp[] = SECRET_FILE_NAMES.map((name) => new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".+")}$`));

/** The words of a command's text: split where the shell splits, and at what puts a path inside a larger word. */
const DELIMITERS = /[\s'"`;|&<>(){}[\],=]+/;

/** The part of a word that lies below the home folder, or null when the word is not in the home. */
function belowHome(word: string, home: string): string | null {
  if (word === "~") return "";
  if (word.startsWith("~/")) return word.slice(2);
  const folder = home.replace(/\/+$/, "");
  if (word === folder) return "";
  return word.startsWith(`${folder}/`) ? word.slice(folder.length + 1) : null;
}

function isInHomeSecret(word: string, home: string): boolean {
  const below = belowHome(word, home)?.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (below === undefined || below === "") return false;
  return SECRET_HOME_PATHS.some((entry) => {
    const path = entry.replace(/\/$/, "");
    return below === path || (entry.endsWith("/") && below.startsWith(`${path}/`));
  });
}

function isSecretName(word: string): boolean {
  const name = word.slice(word.lastIndexOf("/") + 1);
  return name !== "" && NAME_PATTERNS.some((pattern) => pattern.test(name));
}

const INSTALL_FOLDERS: RegExp[] = SECRET_INSTALL_FOLDERS.map((entry) => new RegExp(`(^|/)${entry.replace(/\/$/, "")}(/|$)`));

/** The folder itself or anything in it, by a path from the root or a whole one. */
const isInInstallFolder = (word: string): boolean => INSTALL_FOLDERS.some((folder) => folder.test(word.replace(/\/(\.?\/)+/g, "/")));

/** A segment that is the command Duncan gives to read a file's names, with the file as its one argument; the guard lets it through. */
function isNamesCommand(words: string[]): boolean {
  const at = words.indexOf("env-names");
  return at >= 1 && at <= 2 && words.length === at + 2;
}

/** The command's text with the calls of the names command blanked out, so that the file they ask about is not counted. */
function withoutNamesCommands(command: string): string {
  const segments = parseShell(command);
  if (segments === null) return command;
  let text = command;
  for (const segment of segments) {
    if (!isNamesCommand(segment.words.map((word) => word.text))) continue;
    const start = segment.words[0].start;
    const end = segment.words[segment.words.length - 1].end;
    text = `${text.slice(0, start)}${" ".repeat(end - start)}${text.slice(end)}`;
  }
  return text;
}

/** The words of the command that name a file of the list. */
export function namedSecrets(command: string, home: string = homedir(), platform?: NodeJS.Platform): string[] {
  const text = withoutNamesCommands(command).replace(/\$\{HOME\}|\$HOME\b/g, "~");
  const { isWindows, comparable } = systemPaths(platform);
  // On Windows a path in one of its forms is looked at in the one form they share; a backslash that begins a word parts no path.
  const asPath = (word: string): string => (isWindows && !word.startsWith("\\") && /[\\/]/.test(word) ? comparable(word) : word);
  const homePath = isWindows ? comparable(home) : home;
  const found = text.split(DELIMITERS).filter((word) => word !== "" && (isSecretName(asPath(word)) || isInHomeSecret(asPath(word), homePath) || isInInstallFolder(asPath(word))));
  return [...new Set(found)];
}

export function decideSecretsGuard(request: SecretsRequest): SecretsDecision {
  const named = namedSecrets(request.command, request.home, request.platform);
  if (named.length === 0) return { decision: "allow" };
  const names = request.cliPath === undefined ? "env-names" : `node ${request.cliPath} env-names`;
  const inInstall = named.filter(isInInstallFolder);
  if (inInstall.length > 0) {
    const reason =
      `The command names ${inInstall.join(", ")}: the tables of a hand-over, which turn stand-ins back into names, are read by no session, in the shell as with the file tools. ` +
      `A person reads a result with its names at their own terminal; leave the folder out of the command and go on.`;
    return { decision: "deny", reason, named };
  }
  const reason =
    `The command names ${named.join(", ")}, which the list of secrets files keeps out of reach of a session, in the shell as with the file tools. ` +
    `To check a configuration without reading it, ask for the names a file defines: ${names} '{"project":"<project>","file":"<path from the project's codebase>"}' ` +
    `answers with the names, and the host of a value that is an address, never a value.`;
  return { decision: "deny", reason, named };
}

interface HookInput {
  tool_name?: unknown;
  tool_input?: { command?: unknown };
}

/** The hook's stdout for one PreToolUse input: a deny decision, or nothing to allow. */
export function runSecretsGuard(input: string, options: { home?: string; cliPath?: string; platform?: NodeJS.Platform } = {}): string {
  let parsed: HookInput;
  try {
    parsed = JSON.parse(input) as HookInput;
  } catch {
    return "";
  }
  if (parsed === null || typeof parsed !== "object") return "";
  const line = typeof parsed.tool_name === "string" ? shellLineOf(parsed.tool_name, parsed.tool_input) : undefined;
  if (line === undefined) return "";
  // A PowerShell line that could not be read still has its slashes written forward, so that a name in a path is found.
  const command = line.unread === undefined ? line.command : line.command.replace(/\\/g, "/");
  const decision = decideSecretsGuard({ command, ...options });
  if (decision.decision === "allow") return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}
