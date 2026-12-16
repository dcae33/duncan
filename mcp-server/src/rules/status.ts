import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EVENT_KINDS, readEvents, type RuleEventKind } from "./events.js";
import { loadRules, type RulesPlaces } from "./load.js";
import { RULE_LEVELS, type RuleLevel } from "./record.js";
import { readRulesSettings, RULES_SETTINGS_FILE } from "./settings.js";

/**
 * The status of the rules on an install, read only: the rules by level and by where they come from,
 * what is off, the files that could not be taken, how often each
 * rule spoke, and whether the host here holds them at all. The short form is what a session's start
 * says, and says nothing when there is nothing to say.
 */

export interface RuleShown {
  name: string;
  level: RuleLevel;
  place: string;
  file: string;
  off: boolean;
}

export interface HostHold {
  host: string;
  holds: boolean;
  why: string;
}

export interface RulesStatus {
  rules: RuleShown[];
  byLevel: Record<RuleLevel, number>;
  byPlace: Record<string, number>;
  off: string[];
  unreadable: { place: string; file: string; faults: string[] }[];
  settingsFaults: string[];
  events: { byRule: Record<string, Record<RuleEventKind, number>>; broken: number };
  hosts: HostHold[];
}

const HOOK_ENTRY = "rules-guard.sh";
/** What the rules guard needs from the engine to run at all. */
const ENTRY_FILES = [".claude/hooks/rules-guard.sh", "mcp-server/dist-hooks/rules-guard.mjs", "mcp-server/dist/rules/decide.js"];

/** Whether Claude Code's settings of this root run the rules guard before a step, and whether the engine has what it runs. */
function claudeHolds(rootDir: string, engineDir: string): HostHold {
  let settings: unknown;
  try {
    settings = JSON.parse(readFileSync(join(rootDir, ".claude", "settings.json"), "utf-8"));
  } catch {
    return { host: "Claude Code", holds: false, why: "its settings, .claude/settings.json, could not be read, so no hook of the rules runs" };
  }
  const groups = (settings as { hooks?: { PreToolUse?: { hooks?: { command?: unknown }[] }[] } } | null)?.hooks?.PreToolUse ?? [];
  const named = Array.isArray(groups) && groups.some((group) => Array.isArray(group?.hooks) && group.hooks.some((hook) => typeof hook?.command === "string" && hook.command.includes(HOOK_ENTRY)));
  if (!named) return { host: "Claude Code", holds: false, why: `its settings run no ${HOOK_ENTRY} before a step, so the rules are words only` };
  const missing = ENTRY_FILES.filter((file) => !existsSync(join(engineDir, file)));
  if (missing.length > 0) return { host: "Claude Code", holds: false, why: `the engine lacks ${missing.join(", ")}, so the hook lets every step through` };
  return { host: "Claude Code", holds: true, why: `its settings run ${HOOK_ENTRY} before each shell step, write, edit and start of an agent` };
}

export function rulesStatus(places: RulesPlaces): RulesStatus {
  const { rules, faults } = loadRules(places);
  const settings = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  const off = new Set(settings.off);
  const byLevel = Object.fromEntries(RULE_LEVELS.map((level) => [level, 0])) as Record<RuleLevel, number>;
  const byPlace: Record<string, number> = {};
  for (const rule of rules) {
    byLevel[rule.level]++;
    byPlace[rule.source.place] = (byPlace[rule.source.place] ?? 0) + 1;
  }
  const { events, broken } = readEvents(places.rootDir);
  const byRule: Record<string, Record<RuleEventKind, number>> = {};
  for (const event of events) {
    byRule[event.rule] ??= Object.fromEntries(EVENT_KINDS.map((kind) => [kind, 0])) as Record<RuleEventKind, number>;
    byRule[event.rule][event.kind]++;
  }
  return {
    rules: rules.map((rule) => ({ name: rule.name, level: rule.level, place: rule.source.place, file: rule.source.file, off: off.has(rule.name) })),
    byLevel,
    byPlace,
    off: settings.off,
    unreadable: faults.map((fault) => ({ place: fault.place, file: fault.file, faults: fault.faults.map((each) => `${each.field}: ${each.reason}`) })),
    settingsFaults: settings.faults,
    events: { byRule, broken },
    hosts: [
      claudeHolds(places.rootDir, places.engineDir),
      { host: "other hosts (Gemini CLI, Cursor, Codex and the rest)", holds: false, why: "they run no hook of Duncan's, so there the rules are words the agent reads" },
    ],
  };
}

/** The lines a session's start says: the rules that are off, and the files that could not be read; none when there is nothing to say. */
export function shortStatus(status: RulesStatus): string[] {
  const lines: string[] = [];
  if (status.off.length > 0) lines.push(`Rules off on this install, by the owner's ${RULES_SETTINGS_FILE}: ${status.off.join(", ")}. They hold nothing here.`);
  const unread = [...status.unreadable.map((file) => `${file.file} (${file.faults.join("; ")})`), ...status.settingsFaults];
  if (unread.length > 0) lines.push(`Rule files that could not be read, so what they say does not hold: ${unread.join("; ")}. rules-status says more.`);
  return lines;
}
