import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVENT_KINDS, readEvents, type RuleEventKind } from "./events.js";
import { loadRules, type RulesPlaces } from "./load.js";
import { probeHook, type ProbeAnswer } from "./probe.js";
import { RULE_LEVELS, type RuleLevel } from "./record.js";
import { readRulesSettings, RULES_SETTINGS_FILE } from "./settings.js";
import { checkSheet, SHEET_FILE, type SheetCheck } from "./sheet.js";

/**
 * The status of the rules on an install, read only: the rules by level and by where they come from,
 * every rule file accounted for once, what is off, the files that could not be taken, how often each
 * rule spoke, and whether the host here holds them at all, asked of its hook. The short form is what a session's start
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
  /** For each place, how many rules of each level. */
  byPlaceAndLevel: Record<string, Record<RuleLevel, number>>;
  account: RulesAccount;
  off: string[];
  unreadable: { place: string; file: string; faults: string[] }[];
  settingsFaults: string[];
  events: { byRule: Record<string, Record<RuleEventKind, number>>; broken: number };
  hosts: HostHold[];
  reach: string;
}

/** Where the rules reach, said plainly: what a session started elsewhere does not get. */
export const REACH =
  "The rules reach a session started at the root: the sheet with its instructions, the checks and the sayings through its hooks. A session started in a folder below the root, such as a codebase, gets none of the root's instructions, the sheet included.";

/** Every rule file counted once: in the sheet, held by a check, called by a moment, off, or unreadable. */
export interface RulesAccount {
  files: number;
  sheet: number;
  held: number;
  moment: number;
  off: number;
  unreadable: number;
}

export function rulesStatus(places: RulesPlaces, options: { probe?: (places: RulesPlaces) => ProbeAnswer } = {}): RulesStatus {
  const { rules, faults } = loadRules(places);
  const settings = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  const off = new Set(settings.off);
  const byLevel = Object.fromEntries(RULE_LEVELS.map((level) => [level, 0])) as Record<RuleLevel, number>;
  const byPlace: Record<string, number> = {};
  const byPlaceAndLevel: Record<string, Record<RuleLevel, number>> = {};
  const account: RulesAccount = { files: rules.length + faults.length, sheet: 0, held: 0, moment: 0, off: 0, unreadable: faults.length };
  for (const rule of rules) {
    byLevel[rule.level]++;
    byPlace[rule.source.place] = (byPlace[rule.source.place] ?? 0) + 1;
    byPlaceAndLevel[rule.source.place] ??= Object.fromEntries(RULE_LEVELS.map((level) => [level, 0])) as Record<RuleLevel, number>;
    byPlaceAndLevel[rule.source.place][rule.level]++;
    if (off.has(rule.name)) account.off++;
    else if (rule.level === "always") account.sheet++;
    else if (rule.level === "checked") account.held++;
    else account.moment++;
  }
  const hook = (options.probe ?? probeHook)(places);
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
    byPlaceAndLevel,
    account,
    off: settings.off,
    unreadable: faults.map((fault) => ({ place: fault.place, file: fault.file, faults: fault.faults.map((each) => `${each.field}: ${each.reason}`) })),
    settingsFaults: settings.faults,
    events: { byRule, broken },
    hosts: [
      { host: "Claude Code", holds: hook.holds, why: hook.holds ? hook.why : `the checked rules hold nothing here: ${hook.why}` },
      { host: "other hosts (Gemini CLI, Cursor, Codex and the rest)", holds: false, why: "they run no hook of Duncan's, so there the rules are words the agent reads" },
    ],
    reach: REACH,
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

/** Whether the root's init file for Claude Code loads the sheet by its import line. */
export function sheetLoaded(rootDir: string): boolean {
  try {
    return readFileSync(join(rootDir, "CLAUDE.md"), "utf-8").split(/\r?\n/).some((line) => line.trim() === `@${SHEET_FILE}`);
  } catch {
    return false;
  }
}

/** The room the changes of the sheet take at the start, so the titles keep theirs. */
const SHEET_LINES_LIMIT = 3000;

/** What the start says of the sheet: nothing when it is current, else what the session read that no longer holds. */
export function sheetLines(check: SheetCheck): string[] {
  if (check.state === "current") return [];
  if (check.fault !== undefined) return [`${SHEET_FILE} is behind the rules and could not be made again (${check.fault}); the rule files in each workspace's memory/rules/ say what holds now.`];
  if (check.state === "missing") return [`${SHEET_FILE} was missing, so this session was given none of the rules always present. It is made now: read it before any work.`];
  const changes = [
    ...check.added.map((line) => `- added: ${line}`),
    ...check.changed.map((change) => `- changed: ${change.before} -> now: ${change.after}`),
    ...check.removed.map((line) => `- taken away: ${line}`),
  ];
  const lines = [`${SHEET_FILE} changed after this session read it, and is made again. Act on these as they are now:`];
  for (const [index, change] of changes.entries()) {
    if ([...lines, change].join("\n").length > SHEET_LINES_LIMIT) {
      lines.push(`- and ${changes.length - index} more changes: read ${SHEET_FILE}.`);
      break;
    }
    lines.push(change);
  }
  return lines;
}

/** Everything a session's start says of its rules, in order: whether they hold, what is off or unreadable, and what changed in the sheet. */
export function startLines(places: RulesPlaces): string[] {
  const status = rulesStatus(places);
  const lines: string[] = [];
  const claude = status.hosts[0];
  if (!claude.holds) lines.push(`${claude.why.charAt(0).toUpperCase()}${claude.why.slice(1)}. Tell the person before any work; rules-status says more.`);
  lines.push(...shortStatus(status));
  if (sheetLoaded(places.rootDir)) lines.push(...sheetLines(checkSheet(places, { refresh: true })));
  return lines;
}
