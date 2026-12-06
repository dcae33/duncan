import { homedir } from "node:os";
import { resolve } from "node:path";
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
  command: string;
  cwd: string;
  /** The absolute path of the CLI that runs heavy-run. */
  cliPath: string;
  readPackage?: PackageReader;
}

export function heavyRunCommandLine(cliPath: string, argv: string[], cwd: string): string {
  return `node ${shellQuote(cliPath)} heavy-run ${shellQuote(JSON.stringify({ command: argv, cwd }))}`;
}

function changeDirectory(current: string, target: string | undefined): string {
  if (target === undefined || target === "~") return homedir();
  if (target.startsWith("~/")) return resolve(homedir(), target.slice(2));
  return resolve(current, target);
}

export function decideHeavyGuard(request: GuardRequest): GuardDecision {
  const segments = parseShell(request.command);
  if (segments === null) return { decision: "allow" };
  const readPackage = request.readPackage ?? defaultPackageReader;

  let cwd = request.cwd;
  const replacements: { start: number; end: number; text: string; kind: string }[] = [];
  for (const segment of segments) {
    const words = segment.words.map((word) => word.text);
    const argv = stripCommandPrefix(words);
    if (argv.length === 0) continue;
    if (argv[0] === "cd") {
      cwd = changeDirectory(cwd, argv[1]);
      continue;
    }
    const job = inferHeavyJob(argv, cwd, readPackage);
    if (job === null) continue;
    const first = segment.words[words.length - argv.length];
    const last = segment.words[segment.words.length - 1];
    replacements.push({ start: first.start, end: last.end, text: heavyRunCommandLine(request.cliPath, argv, cwd), kind: job.kind });
  }
  if (replacements.length === 0) return { decision: "allow" };

  let wrapped = request.command;
  for (const replacement of [...replacements].reverse()) {
    wrapped = wrapped.slice(0, replacement.start) + replacement.text + wrapped.slice(replacement.end);
  }
  const kinds = [...new Set(replacements.map((replacement) => replacement.kind))].join(", ");
  const reason =
    `Heavy jobs (${kinds}) run only through heavy-run, which splits test suites into shards that fit the memory ` +
    `left and makes builds wait their turn, so the machine is not overloaded (agent-rules, Hard Rules). ` +
    `Run this instead:\n${wrapped}`;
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
  const command = parsed.tool_input?.command;
  if (parsed.tool_name !== "Bash" || typeof command !== "string") return "";
  const cwd = typeof parsed.cwd === "string" && parsed.cwd !== "" ? parsed.cwd : process.cwd();
  const decision = decideHeavyGuard({ command, cwd, cliPath, readPackage });
  if (decision.decision === "allow") return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}
