import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bashStart, type StartingSystem } from "../utils/windows.js";
import { GIT_RULE } from "./git-guard.js";
import { loadRules, workspaceFolders, type RulesPlaces } from "./load.js";
import { MEMORY_RULE } from "./memory-guard.js";
import { readRulesSettings, RULES_SETTINGS_FILE } from "./settings.js";

/**
 * Whether the rules hold here, asked of the hook itself: a hook that cannot run is silent so that the
 * work goes on, and silence is no proof. The hook the host's settings name is started as the host
 * starts it, with an invented step a shipped rule refuses; only that refusal counts. The step is marked
 * as a probe, so the hook records nothing and notes nothing, and the step itself is never run.
 */

/** The field of a hook's input that marks the probe; the host never sends it. */
export const PROBE_FIELD = "duncan_probe";

export const HOOK_SCRIPT = "rules-guard.sh";

export type ProbeReason = "no-settings" | "no-entry" | "no-script" | "no-build" | "no-program" | "no-package" | "rules-off" | "no-answer";

export interface ProbeAnswer {
  holds: boolean;
  /** Why not, in a word, when it does not hold. */
  reason?: ProbeReason;
  why: string;
}

type Group = { matcher?: unknown; hooks?: { command?: unknown }[] };

/** The command of the hook of the rules that the settings run before a step of this tool, if any. */
function hookCommand(settings: unknown, tool: string): string | undefined {
  const groups = (settings as { hooks?: { PreToolUse?: unknown } } | null)?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return undefined;
  for (const group of groups as Group[]) {
    const matcher = typeof group?.matcher === "string" && group.matcher !== "" ? group.matcher : ".*";
    let fits: boolean;
    try {
      fits = new RegExp(`^(?:${matcher})$`).test(tool);
    } catch {
      fits = false;
    }
    if (!fits || !Array.isArray(group.hooks)) continue;
    const found = group.hooks.find((hook) => typeof hook?.command === "string" && hook.command.includes(HOOK_SCRIPT));
    if (found !== undefined) return found.command as string;
  }
  return undefined;
}

/** The script a hook's command starts, with the root put for the variable the host sets. */
function scriptOf(command: string, rootDir: string): string | undefined {
  const named = new RegExp(`["']?([^"'\\s]*${HOOK_SCRIPT.replace(".", "\\.")})["']?`).exec(command)?.[1];
  if (named === undefined) return undefined;
  return resolve(rootDir, named.replace(/\$\{CLAUDE_PROJECT_DIR(?::-[^}]*)?\}|\$CLAUDE_PROJECT_DIR/g, rootDir));
}

/** The invented step: a push, which the git rule refuses, or a write into a workspace's memory. */
function probeStep(places: RulesPlaces): { tool: string; input: Record<string, unknown> } | undefined {
  const { rules } = loadRules(places);
  const { off } = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  // The hook reads the shipped rules from its own engine folder, so only the owner's word takes one away.
  const on = (name: string): boolean => !off.includes(name);
  if (on(GIT_RULE)) return { tool: "Bash", input: { command: "git push origin main", description: "A step the rules refuse, to see that they hold" } };
  const workspace = workspaceFolders(places.rootDir)[0];
  if (on(MEMORY_RULE) && workspace !== undefined) return { tool: "Write", input: { file_path: join(workspace.dir, "memory", "rules-probe.md"), content: "A step the rules refuse." } };
  return undefined;
}

const HOLDS = `its settings run ${HOOK_SCRIPT} before each shell step, read, write, edit and start of an agent, and it refused an invented step as the shipped rules have it`;

/** Ask the hook the root's settings name whether it holds the rules, and if not, why as far as can be seen. */
export function probeHook(places: RulesPlaces, options: { timeoutMs?: number; environment?: NodeJS.ProcessEnv; system?: Omit<StartingSystem, "environment"> } = {}): ProbeAnswer {
  const rootDir = places.rootDir;
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(join(rootDir, ".claude", "settings.json"), "utf-8"));
  } catch {
    return { holds: false, reason: "no-settings", why: "its settings, .claude/settings.json, could not be read, so no hook of the rules runs" };
  }
  const step = probeStep(places);
  if (step === undefined) return { holds: false, reason: "rules-off", why: `the shipped rules ${GIT_RULE} and ${MEMORY_RULE} are off by the owner's ${RULES_SETTINGS_FILE}, so no step can show that the hook holds` };
  const command = hookCommand(settings, step.tool);
  if (command === undefined) return { holds: false, reason: "no-entry", why: `its settings run no ${HOOK_SCRIPT} before a step, so the rules are words only` };

  const environment = { ...(options.environment ?? process.env), CLAUDE_PROJECT_DIR: rootDir };
  const input = JSON.stringify({ session_id: "rules-probe", cwd: rootDir, hook_event_name: "PreToolUse", tool_name: step.tool, tool_input: step.input, [PROBE_FIELD]: true });
  const inBash = (text: string) => bashStart(text, { ...options.system, environment });
  const asked = inBash(command);
  const ran = spawnSync(asked.program, asked.args, { input, encoding: "utf-8", cwd: rootDir, env: asked.environment, windowsHide: true, timeout: options.timeoutMs ?? 10_000 });
  try {
    const answer = JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: unknown } };
    if (answer.hookSpecificOutput?.permissionDecision === "deny") return { holds: true, why: HOLDS };
  } catch {
    // No refusal: find why below.
  }

  const script = scriptOf(command, rootDir);
  if (script === undefined || !existsSync(script)) return { holds: false, reason: "no-script", why: `the hook's script ${script ?? HOOK_SCRIPT} is missing, so it lets every step through` };
  const engine = resolve(dirname(script), "..", "..");
  const decide = join(engine, "mcp-server", "dist", "rules", "decide.js");
  if (!existsSync(join(engine, "mcp-server", "dist-hooks", "rules-guard.mjs")) || !existsSync(decide)) return { holds: false, reason: "no-build", why: `the engine at ${engine} has no build of the hook (mcp-server/dist), so it lets every step through` };
  const looked = inBash("command -v node");
  const node = spawnSync(looked.program, looked.args, { encoding: "utf-8", env: looked.environment, windowsHide: true });
  if (node.status !== 0) return { holds: false, reason: "no-program", why: "node cannot be found on the PATH the hook is given, so it lets every step through" };
  const loaded = spawnSync("node", ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(decide).href)});`], { encoding: "utf-8", env: { ...environment, NODE_OPTIONS: "" }, timeout: options.timeoutMs ?? 10_000 });
  if (loaded.status !== 0) {
    const first = loaded.stderr.split("\n").find((line) => /Error/.test(line)) ?? loaded.stderr.split("\n")[0] ?? "";
    return { holds: false, reason: "no-package", why: `the hook's code cannot be loaded (${first.trim()}), so it lets every step through` };
  }
  return { holds: false, reason: "no-answer", why: `${HOOK_SCRIPT} ran and refused nothing that a shipped rule refuses, so the checked rules cannot be counted on here` };
}
