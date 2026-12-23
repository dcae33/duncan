import { engineDirForReading } from "../workspaces/layers.js";
import { bornRule, changedRule, type AlikeRule } from "./birth.js";
import { noteText, savedAnswer, type KeepPlaces, type SavedAnswer } from "./keep.js";
import { ProposalFault, type RuleInput } from "./proposals.js";
import { trialText, tryRule, type TrialOptions } from "./trial.js";

/**
 * A rule as the person gave it, written down by an agent in the fields of a record, or a change of one:
 * made into its record, compared with the rules that are there, tried on the past weeks' sessions and
 * saved as a proposal. Nothing is written into the memory.
 */
export async function proposeRule(data: unknown, places: KeepPlaces, trial: Partial<TrialOptions> = {}): Promise<SavedAnswer> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ProposalFault("rules-propose takes a rule in the fields of its record as a JSON object.");
  const rulesPlaces = { rootDir: places.rootDir, engineDir: engineDirForReading(places) };
  // The text alone: what a check looks for is a pattern and stays as given.
  const fields = Object.fromEntries(Object.entries(data).map(([field, value]) => [field, typeof value === "string" ? noteText(value, rulesPlaces) : value]));
  const birthPlaces = { ...rulesPlaces, instance: places.instance };
  const options = { ...rulesPlaces, ...trial };
  const given = (reason: string): string => `${reason} (given by ${String(fields["given-by"])} on ${String(fields["given-on"])})`;

  let input: RuleInput;
  if (fields.changes === undefined) {
    const { rule, place, file, text, whyNotStronger, alike, howItDiffers } = bornRule(fields, birthPlaces);
    input = {
      place,
      file,
      text,
      reason: given(String(fields.reason).trim()),
      ...(whyNotStronger === undefined ? {} : { whyNotStronger }),
      ...(alike.length === 0 ? {} : { alike: alike.map(alikeLine).join("\n") }),
      ...(howItDiffers === undefined ? {} : { howItDiffers }),
      trial: trialText(await tryRule(rule, options)),
    };
  } else {
    const { before, after, place, file, was, text, loosens, reason, whyNotStronger } = changedRule(fields, birthPlaces);
    input = {
      place,
      file,
      was,
      ...(text === undefined ? {} : { text }),
      reason: given(reason),
      ...(whyNotStronger === undefined ? {} : { whyNotStronger }),
      ...(loosens.length === 0 ? {} : { loosens: loosens.join("; ") }),
      trial: trialText(await tryRule({ before, after: after ?? null }, options)),
    };
  }
  return savedAnswer({ kind: "rule", input }, places);
}

const alikeLine = ({ name, line, place, file }: AlikeRule): string => `- ${name ?? "a core rule"}, of ${place}: "${line}" (${file})`;
