import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import { isShellTool, shellLineOf } from "../rules/powershell.js";
import { systemPaths } from "../utils/windows.js";

/**
 * The PreToolUse guard on the host's session scratchpad: a write tool (Write, Edit, NotebookEdit)
 * whose path lies inside a session scratchpad, or a shell command that names one, is denied, and the
 * reason gives the repo's durable scratch folder, .ai/scratch/, instead. The scratchpad lives in /tmp
 * and is lost on a reboot or a WSL crash, with whatever an agent kept there. Reads and every other
 * tool pass, and so does any input the guard cannot read: it never blocks what it cannot judge.
 */

export type ScratchpadDecision = { decision: "allow" } | { decision: "deny"; reason: string };

/** The tools whose path argument writes a file, with the field that names it. */
const WRITE_TOOLS: Record<string, string> = { Write: "file_path", Edit: "file_path", NotebookEdit: "notebook_path" };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The temp folders the host keeps its per-user Claude folder under. */
export function defaultTempRoots(): string[] {
  return [...new Set(["/tmp", tmpdir()])];
}

/**
 * A session scratchpad: a folder named scratchpad anywhere under the host's per-user Claude temp
 * folder, `<tmp>/claude-<uid>/<project>/<session>/scratchpad`. The match ends at the folder name, so
 * a sibling such as scratchpad-old is not one.
 */
function scratchpadPattern(tempRoots: string[]): RegExp {
  const roots = tempRoots.map((root) => escapeRegExp(systemPaths().slashed(root).replace(/\/+$/, ""))).join("|");
  return new RegExp(`(?:${roots})/claude-\\d+/(?:[^/\\s'"\`;&|<>()]+/)*?scratchpad(?=[/\\s'"\`;&|<>()]|$)`);
}

export interface ScratchpadRequest {
  toolName: string;
  /** The tool's file path argument, for a write tool. */
  path?: string;
  /** The command line, for the shell tool. */
  command?: string;
  /** The absolute path of the durable scratch folder, `<repo>/.ai/scratch`. */
  scratchDir: string;
  tempRoots?: string[];
}

function reasonFor(scratchDir: string, suggestion: string | null): string {
  const folder = `${scratchDir.replace(/\/+$/, "")}/`;
  return (
    `The session scratchpad is lost on a reboot or a WSL crash. Keep intermediate files in .ai/scratch/ ` +
    `(${folder}, gitignored, create it as needed) and anything worth keeping beyond the task in the milestone ` +
    `notes or the project folder (agent-rules, Hard Rules).` +
    (suggestion === null ? "" : `\nWrite to ${suggestion} instead.`)
  );
}

export function decideScratchpadGuard(request: ScratchpadRequest): ScratchpadDecision {
  const pattern = scratchpadPattern(request.tempRoots ?? defaultTempRoots());

  if (isShellTool(request.toolName)) {
    if (typeof request.command !== "string" || !pattern.test(systemPaths().slashed(request.command))) return { decision: "allow" };
    return { decision: "deny", reason: reasonFor(request.scratchDir, null) };
  }

  if (!(request.toolName in WRITE_TOOLS) || typeof request.path !== "string" || request.path === "") return { decision: "allow" };
  const path = posix.normalize(systemPaths().slashed(request.path));
  const match = pattern.exec(path);
  if (match === null || match.index !== 0) return { decision: "allow" };
  const inside = relative(match[0], path);
  const suggestion = inside === "" ? null : join(request.scratchDir, inside);
  return { decision: "deny", reason: reasonFor(request.scratchDir, suggestion) };
}

interface HookInput {
  tool_name?: unknown;
  tool_input?: Record<string, unknown>;
}

/** The hook's stdout for one PreToolUse input: a deny decision, or nothing to allow. */
export function runScratchpadGuard(input: string, scratchDir: string, tempRoots?: string[]): string {
  let parsed: HookInput;
  try {
    parsed = JSON.parse(input) as HookInput;
  } catch {
    return "";
  }
  if (parsed === null || typeof parsed !== "object") return "";
  const toolName = parsed.tool_name;
  const toolInput = parsed.tool_input;
  if (typeof toolName !== "string" || toolInput === null || typeof toolInput !== "object") return "";
  const field = WRITE_TOOLS[toolName];
  const path = field === undefined ? undefined : toolInput[field];
  const decision = decideScratchpadGuard({
    toolName,
    path: typeof path === "string" ? path : undefined,
    command: shellLineOf(toolName, toolInput)?.command,
    scratchDir,
    tempRoots,
  });
  if (decision.decision === "allow") return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}
