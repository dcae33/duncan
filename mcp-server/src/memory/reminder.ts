/**
 * Reminders at the moment a rule applies: a memory's frontmatter names the commands and prompt words
 * that make it relevant and the one line to say, and the host's hooks inject that line when they match.
 * No model is involved. The memory files are the only source; nothing derived is kept beside them.
 *
 * A hook runs this on every prompt and shell call, so anything it cannot read counts as no reminder,
 * and it never decides whether a command runs.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";

export const MAX_REMINDERS = 3;
export const MAX_REMINDER_CHARS = 600;
/** A long session forgets too, so a rule may be said again after this long. */
export const REPEAT_AFTER_MS = 30 * 60 * 1000;
export const REMINDER_USE_LOG = "assistant/self-improving/reminder-uses.jsonl";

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

export type ReminderEvent = { prompt: string } | { command: string };

export function matchReminders(reminders: Reminder[], event: ReminderEvent): Reminder[] {
  return reminders.filter((reminder) =>
    "prompt" in event ? reminder.prompts.some((pattern) => pattern.test(event.prompt)) : reminder.commands.some((pattern) => pattern.test(event.command)),
  );
}

interface HookInput {
  hookEventName: string;
  sessionId: string;
  event: ReminderEvent;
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
  if (hookEventName === "UserPromptSubmit" && typeof parsed.prompt === "string") {
    return { hookEventName, sessionId, event: { prompt: parsed.prompt } };
  }
  const command = record(parsed.tool_input)?.command;
  if (hookEventName === "PreToolUse" && parsed.tool_name === "Bash" && typeof command === "string") {
    return { hookEventName, sessionId, event: { command } };
  }
  return null;
}

function readSaid(path: string): Record<string, number> {
  try {
    const parsed = record(JSON.parse(readFileSync(path, "utf-8")));
    return parsed === null ? {} : (parsed as Record<string, number>);
  } catch {
    return {};
  }
}

export interface ReminderContext {
  root: string;
  now: number;
  /** Where each session's record of what it was told is kept. */
  stateDir?: string;
}

/**
 * The hook's whole job: the JSON to print for one hook event, or "" for nothing to say. It says each
 * rule at most once per REPEAT_AFTER_MS in a session, and logs what it said; a later compaction run
 * folds that log into the use counts, so a hook never writes to a memory file.
 */
export function runMemoryReminder(raw: string, context: ReminderContext): string {
  const input = readHookInput(raw);
  if (input === null) return "";
  const matched = matchReminders(loadReminders(context.root), input.event);
  if (matched.length === 0) return "";

  const statePath = join(context.stateDir ?? tmpdir(), `duncan-reminders-${input.sessionId || "no-session"}.json`);
  const said = readSaid(statePath);
  const chosen: Reminder[] = [];
  let length = 0;
  for (const reminder of matched) {
    const last = said[reminder.path];
    if (typeof last === "number" && context.now - last < REPEAT_AFTER_MS) continue;
    if (chosen.length >= MAX_REMINDERS || length + reminder.rule.length > MAX_REMINDER_CHARS) break;
    chosen.push(reminder);
    length += reminder.rule.length;
  }
  if (chosen.length === 0) return "";

  try {
    for (const reminder of chosen) said[reminder.path] = context.now;
    writeFileSync(statePath, JSON.stringify(said), "utf-8");
  } catch {
    // Without the record a rule may be said twice, which is the smaller failure.
  }
  try {
    const log = join(context.root, REMINDER_USE_LOG);
    mkdirSync(dirname(log), { recursive: true });
    const date = new Date(context.now).toISOString().slice(0, 10);
    appendFileSync(log, chosen.map((reminder) => `${JSON.stringify({ date, path: reminder.path, event: input.hookEventName })}\n`).join(""), "utf-8");
  } catch {
    // A missed count must not cost the reminder.
  }

  const lines = chosen.map((reminder) => `- ${reminder.rule} (${reminder.path})`);
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: input.hookEventName,
      additionalContext: `Memory rules that apply now:\n${lines.join("\n")}`,
    },
  });
}
