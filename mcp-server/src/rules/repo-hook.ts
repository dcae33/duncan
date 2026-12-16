import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { refusalLine } from "./decide.js";
import { recordEvents, type RuleEvent } from "./events.js";
import { loadRules, type RulesPlaces } from "./load.js";
import { readRulesSettings } from "./settings.js";
import { judgeCommitMessage } from "./text-checks.js";

/**
 * What git itself can hold, whatever wrote it: the shape of a commit message. The repository's hook
 * hands over the file with the message; the rules are read from the install at that moment, so none of
 * them stands in the repository.
 */

/** The line git puts above the changes it shows in an editor; it and all below it are never kept. */
const SCISSORS = /^\S+ -{24} >8 -{24}$/m;

function askGit(words: string[], input?: string): string | undefined {
  const ran = spawnSync("git", words, { encoding: "utf-8", ...(input === undefined ? {} : { input }) });
  return ran.status === 0 ? ran.stdout : undefined;
}

/** The message as git will keep it: comment lines go when the person wrote it in an editor, or where the repository always takes them out. */
export function keptMessage(written: string, environment: NodeJS.ProcessEnv = process.env): string {
  // Git tells its hooks that no editor was opened by naming one that does nothing.
  const wasEdited = environment.GIT_EDITOR !== ":";
  const cleanup = askGit(["config", "--get", "commit.cleanup"])?.trim() || "default";
  const cut = wasEdited ? written.split(SCISSORS)[0] : written;
  const losesComments = cleanup === "strip" || (cleanup === "default" && wasEdited);
  if (!losesComments) return cut;
  return askGit(["stripspace", "--strip-comments"], cut) ?? cut.split("\n").filter((line) => !line.startsWith("#")).join("\n");
}

/** The refusal of a commit's message by the rules on messages that are on, or "" when none is broken; each refusal is recorded. */
export function refuseCommitMessage(messageFile: string, places: RulesPlaces, environment: NodeJS.ProcessEnv = process.env, now = new Date()): string {
  const { rules } = loadRules(places);
  const { off } = readRulesSettings(places.rootDir, rules.map((rule) => rule.name));
  const message = keptMessage(readFileSync(messageFile, "utf-8"), environment);
  const events: RuleEvent[] = [];
  const refusals: string[] = [];
  for (const rule of rules) {
    if (rule.check?.kind !== "message" || off.includes(rule.name)) continue;
    const judged = judgeCommitMessage(rule.check, message);
    if (judged.answer !== "breaks") continue;
    events.push({ at: now.toISOString(), kind: "refused", rule: rule.name, place: rule.source.place, step: "commit", session: null });
    // Git has nobody to ask, so a rule that asks refuses here too.
    refusals.push(refusalLine({ rule, acts: "refuse", on: judged.on }));
  }
  recordEvents(places.rootDir, events);
  return refusals.join("\n");
}
