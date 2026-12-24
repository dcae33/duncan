/**
 * Reminders at the person's prompt: a memory's frontmatter names the commands and prompt words that
 * make it relevant and the one line to say, and a rule of the level moment names its words. No model is
 * involved. The memory files are the only source; nothing derived is kept beside them. Before a step,
 * the rules guard says what applies, so this answers the prompt alone and nothing is said twice.
 *
 * A hook runs this on every prompt, so anything it cannot read counts as no reminder.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { forgetSaid, momentSaying, REMINDER_USE_LOG, REPEAT_AFTER_MS } from "../rules/moments.js";

/** The longest line a memory's reminder may have, as the clean-up of the memory checks it. */
export const MAX_REMINDER_CHARS = 600;
export { REMINDER_USE_LOG, REPEAT_AFTER_MS };

export interface Reminder {
  /** The memory file, relative to the root. */
  path: string;
  workspace: string | null;
  rule: string;
  commands: RegExp[];
  prompts: RegExp[];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
}

/** A pattern that does not compile is skipped: one bad memory must not silence the others. */
function compiled(sources: string[], build: (source: string) => RegExp): RegExp[] {
  const patterns: RegExp[] = [];
  for (const source of sources) {
    try {
      patterns.push(build(source));
    } catch {
      // Skipped, see above.
    }
  }
  return patterns;
}

function wordPattern(word: string): RegExp {
  return new RegExp(`\\b${word.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
}

/** The reminder a memory file declares, or null when it declares none. */
export function parseReminder(text: string, path: string, workspace: string | null): Reminder | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (match === null) return null;
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]);
  } catch {
    return null;
  }
  const metadata = record(record(parsed)?.metadata);
  const rule = metadata?.rule;
  const triggers = record(metadata?.triggers);
  if (typeof rule !== "string" || rule.trim() === "" || triggers === null) return null;
  const commands = compiled(strings(triggers.commands), (source) => new RegExp(source));
  const prompts = compiled(strings(triggers.prompts), wordPattern);
  if (commands.length === 0 && prompts.length === 0) return null;
  return { path, workspace, rule: rule.trim(), commands, prompts };
}

/** The memory folders of a root: each mounted workspace's, or the legacy one. */
function memoryFolders(root: string): { folder: string; workspace: string | null }[] {
  let instance: string;
  try {
    instance = readFileSync(join(root, "instance.yaml"), "utf-8");
  } catch {
    return [{ folder: "assistant/memory", workspace: null }];
  }
  let rows: unknown;
  try {
    rows = record(parseYaml(instance))?.workspaces;
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const folders: { folder: string; workspace: string | null }[] = [];
  for (const row of rows) {
    const name = record(row)?.name;
    const path = record(row)?.path;
    if (typeof name !== "string" || typeof path !== "string") continue;
    if (path.startsWith("/") || path.includes("..")) continue;
    folders.push({ folder: `${path}/memory`, workspace: name });
  }
  return folders;
}

export function loadReminders(root: string): Reminder[] {
  const reminders: Reminder[] = [];
  for (const { folder, workspace } of memoryFolders(root)) {
    let names: string[];
    try {
      names = readdirSync(join(root, folder));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (!name.endsWith(".md") || name === "MEMORY.md" || name === "CORE.md") continue;
      try {
        const reminder = parseReminder(readFileSync(join(root, folder, name), "utf-8"), `${folder}/${name}`, workspace);
        if (reminder !== null) reminders.push(reminder);
      } catch {
        // An unreadable memory is no reminder.
      }
    }
  }
  return reminders;
}

interface HookInput {
  hookEventName: string;
  sessionId: string;
  prompt: string;
}

function readHookInput(raw: string): HookInput | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = record(JSON.parse(raw));
  } catch {
    return null;
  }
  if (parsed === null) return null;
  const hookEventName = parsed.hook_event_name;
  const sessionId = typeof parsed.session_id === "string" ? parsed.session_id.replace(/[^A-Za-z0-9-]/g, "") : "";
  if (hookEventName === "UserPromptSubmit" && typeof parsed.prompt === "string") return { hookEventName, sessionId, prompt: parsed.prompt };
  return null;
}

/** The conversation whose start says that it was just compacted, or null for any other event. */
function compactedSession(raw: string): string | null {
  try {
    const parsed = record(JSON.parse(raw));
    return parsed?.hook_event_name === "SessionStart" && parsed.source === "compact" && typeof parsed.session_id === "string" ? parsed.session_id : null;
  } catch {
    return null;
  }
}

export interface ReminderContext {
  root: string;
  now: number;
  /** Where each session's record of what it was told is kept. */
  stateDir?: string;
  /** The engine folder, for the product's own rules; without it, the root. */
  engineDir?: string;
}

/**
 * The hook's whole job: the JSON to print for one hook event, or "" for nothing to say. Which rules a
 * moment calls, rules of the level moment and memory files of today alike, is the moments module's;
 * a memory file's saying is logged there, and a later compaction run folds the log into the use counts.
 */
export function runMemoryReminder(raw: string, context: ReminderContext): string {
  const compacted = compactedSession(raw);
  if (compacted !== null) {
    forgetSaid(compacted, context.stateDir);
    return "";
  }
  const input = readHookInput(raw);
  if (input === null) return "";
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const cwd = typeof parsed.cwd === "string" ? parsed.cwd : context.root;
  const agent = typeof parsed.agent_id === "string" ? parsed.agent_id : undefined;
  const answer = momentSaying({ prompt: input.prompt, cwd }, {
    rootDir: context.root,
    engineDir: context.engineDir ?? context.root,
    now: context.now,
    session: input.sessionId,
    ...(agent === undefined ? {} : { agent }),
    ...(context.stateDir === undefined ? {} : { stateDir: context.stateDir }),
  });
  if (answer.text === "") return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: input.hookEventName, additionalContext: answer.text } });
}
