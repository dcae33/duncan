import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVENT_KINDS, readEvents, type RuleEventKind } from "./events.js";
import { followRules, NOT_IN_ADVICE, UNSEEN, type Follow } from "./follow.js";
import { loadRules, type LoadedRule, type RulesPlaces } from "./load.js";
import { probeHook, type ProbeAnswer } from "./probe.js";
import { codebasesReached, pointersAtStart, type CodebaseReached } from "./reach.js";
import { RULE_LEVELS, type RuleLevel } from "./record.js";
import { repositoriesWithHook } from "./repository.js";
import { readRulesSettings, RULES_SETTINGS_FILE } from "./settings.js";
import { checkSheet, mainSessionRules, SHEET_FILE, type SheetCheck } from "./sheet.js";

/**
 * The status of the rules on an install, read only: the rules by level and by where they come from,
 * every rule file accounted for once, what is off, the files that could not be taken, whether each rule
 * is followed and what that proposes, and whether the host here holds them at all, asked of its hook.
 * The short form is what a session's start says, and says nothing when there is nothing to say; it reads
 * no event, since that record grows with every step.
 */

export interface RuleShown {
  name: string;
  level: RuleLevel;
  /** For whom, where a rule always present is not for every session and subagent. */
  for?: LoadedRule["for"];
  place: string;
  file: string;
  off: boolean;
}

export interface HostHold {
  host: string;
  holds: boolean;
  why: string;
}

/** What stands, without what happened. */
export interface RulesStanding {
  rules: RuleShown[];
  byLevel: Record<RuleLevel, number>;
  byPlace: Record<string, number>;
  /** For each place, how many rules of each level. */
  byPlaceAndLevel: Record<string, Record<RuleLevel, number>>;
  account: RulesAccount;
  off: string[];
  unreadable: { place: string; file: string; faults: string[] }[];
  settingsFaults: string[];
  hosts: HostHold[];
}

export interface RulesStatus extends RulesStanding {
  events: { byRule: Record<string, Record<RuleEventKind, number>>; broken: number };
  /** The figures of each rule for the past weeks and in all, and what they propose. */
  follow: Follow;
  /** What the figures cannot hold, each in a sentence. */
  unseen: string[];
  reach: RulesReach;
}

/** Where the rules reach on this install, each place looked at when it is asked. */
export interface RulesReach {
  root: string;
  codebases: CodebaseReached[];
  /** The repositories that were given the hook for commit messages. */
  repositories: { repository: string; holds: boolean; why: string }[];
}

const ROOT_REACH =
  "Every session starts at the root, and the rules reach it there: the sheet with its instructions, the checks and the sayings through its hooks. A codebase has pointers for a session started there by mistake: the root's hooks, the sheet at its start, and the word that it belongs at the root.";

/** What each state of a repository's hook means for its commit messages. */
const REPOSITORY_HOOK = {
  current: { holds: true, why: "its hook is Duncan's: git refuses a commit message a rule forbids, whatever wrote it" },
  "other-own": { holds: true, why: "its hook is Duncan's, but of an older version or another install; put it in again for this one" },
  foreign: { holds: false, why: "another hook for commit messages stands where Duncan's was, so nothing checks them there" },
  none: { holds: false, why: "its hook for commit messages is gone, so nothing checks them there" },
} as const;

const reachOf = (rootDir: string): RulesReach => ({
  root: ROOT_REACH,
  codebases: codebasesReached(rootDir),
  repositories: repositoriesWithHook(rootDir).map(({ repository, found }) => ({ repository, ...REPOSITORY_HOOK[found] })),
});

/** Every rule file counted once: in the sheet, given to the main session alone, held by a check, called by a moment, off, or unreadable. */
export interface RulesAccount {
  files: number;
  sheet: number;
  mainSession: number;
  held: number;
  moment: number;
  off: number;
  unreadable: number;
}

export interface StatusOptions {
  probe?: (places: RulesPlaces) => ProbeAnswer;
  now?: Date;
}

function standingOf(places: RulesPlaces, options: StatusOptions = {}): { standing: RulesStanding; loaded: LoadedRule[] } {
  const { rules, faults } = loadRules(places);
  const settings = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  const off = new Set(settings.off);
  const byLevel = Object.fromEntries(RULE_LEVELS.map((level) => [level, 0])) as Record<RuleLevel, number>;
  const byPlace: Record<string, number> = {};
  const byPlaceAndLevel: Record<string, Record<RuleLevel, number>> = {};
  const account: RulesAccount = { files: rules.length + faults.length, sheet: 0, mainSession: 0, held: 0, moment: 0, off: 0, unreadable: faults.length };
  for (const rule of rules) {
    byLevel[rule.level]++;
    byPlace[rule.source.place] = (byPlace[rule.source.place] ?? 0) + 1;
    byPlaceAndLevel[rule.source.place] ??= Object.fromEntries(RULE_LEVELS.map((level) => [level, 0])) as Record<RuleLevel, number>;
    byPlaceAndLevel[rule.source.place][rule.level]++;
    if (off.has(rule.name)) account.off++;
    else if (rule.for === "main-session") account.mainSession++;
    else if (rule.level === "always") account.sheet++;
    else if (rule.level === "checked") account.held++;
    else account.moment++;
  }
  const hook = (options.probe ?? probeHook)(places);
  const standing: RulesStanding = {
    rules: rules.map((rule) => ({ name: rule.name, level: rule.level, ...(rule.for === undefined ? {} : { for: rule.for }), place: rule.source.place, file: rule.source.file, off: off.has(rule.name) })),
    byLevel,
    byPlace,
    byPlaceAndLevel,
    account,
    off: settings.off,
    unreadable: faults.map((fault) => ({ place: fault.place, file: fault.file, faults: fault.faults.map((each) => `${each.field}: ${each.reason}`) })),
    settingsFaults: settings.faults,
    hosts: [
      { host: "Claude Code", holds: hook.holds, why: hook.holds ? hook.why : `the checked rules hold nothing here: ${hook.why}` },
      { host: "other hosts (Gemini CLI, Cursor, Codex and the rest)", holds: false, why: "they run no hook of Duncan's, so there the rules are words the agent reads; what holds there is the hook for commit messages of a repository that has it" },
    ],
  };
  return { standing, loaded: rules };
}

export function rulesStatus(places: RulesPlaces, options: StatusOptions = {}): RulesStatus {
  const { standing, loaded } = standingOf(places, options);
  const record = readEvents(places.rootDir);
  const byRule: Record<string, Record<RuleEventKind, number>> = {};
  for (const event of record.events) {
    byRule[event.rule] ??= Object.fromEntries(EVENT_KINDS.map((kind) => [kind, 0])) as Record<RuleEventKind, number>;
    byRule[event.rule][event.kind]++;
  }
  const follow = followRules(places, { rules: loaded, record, ...(options.now === undefined ? {} : { now: options.now }) });
  return { ...standing, events: { byRule, broken: record.broken }, follow, unseen: [...RULE_LEVELS.map((level) => UNSEEN[level]), NOT_IN_ADVICE], reach: reachOf(places.rootDir) };
}

/** The lines a session's start says: the rules that are off, and the files that could not be read; none when there is nothing to say. */
export function shortStatus(status: RulesStanding): string[] {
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
  // Behind by headings alone, no rule changed: the sheet is made again and there is nothing to act on.
  if (changes.length === 0 && check.madeAgain === true) return [];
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

/** The room of the rules for the main session alone at the start, which the titles that follow give up. */
const MAIN_SESSION_LIMIT = 4000;

/** The rules for the main session alone, each whole; one that does not fit is named as missing. */
export function mainSessionLines(rules: LoadedRule[]): string[] {
  if (rules.length === 0) return [];
  const lines = [`Rules for the main session alone, ${rules.length} in all. Act on each line as it stands; no agent you start is given them, and ${SHEET_FILE} does not hold them:`];
  const missing: string[] = [];
  for (const { name, rule } of rules) {
    if ([...lines, `- ${rule}`].join("\n").length > MAIN_SESSION_LIMIT) missing.push(name);
    else lines.push(`- ${rule}`);
  }
  if (missing.length > 0) lines.push(`- and ${missing.length} that did not fit here, so this session lacks them: ${missing.join(", ")}. Read each one's file before any work; rules-status names the files.`);
  return lines;
}

/** Everything a session's start says of its rules, in order: whether they hold, the ones for the main session alone, what is off or unreadable, what changed in the sheet, and the codebases given their pointers now or not to be given them. */
export function startLines(places: RulesPlaces): string[] {
  const { standing: status } = standingOf(places);
  const lines: string[] = [];
  const claude = status.hosts[0];
  if (!claude.holds) lines.push(`${claude.why.charAt(0).toUpperCase()}${claude.why.slice(1)}. Tell the person before any work; rules-status says more.`);
  lines.push(...mainSessionLines(mainSessionRules(places)), ...shortStatus(status));
  if (sheetLoaded(places.rootDir)) lines.push(...sheetLines(checkSheet(places, { refresh: true })));
  lines.push(...pointersAtStart(places.rootDir));
  return lines;
}
