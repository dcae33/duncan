import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { CoreDeps } from "../commands/core.js";
import { ENGINE_FOLDER } from "../config-root.js";
import { checkApply, patchedBody } from "../self-improving/apply.js";
import { readMetadata } from "../self-improving/metadata.js";
import type { ProposalType } from "../self-improving/proposal.js";
import { retireSkill, retireSkillInInstance } from "../self-improving/retire.js";
import { removeWrapper } from "../self-improving/skill-wrappers.js";
import { syncSkillsMap } from "../self-improving/skills-map.js";
import { openTelemetryDb, TELEMETRY_DB_PATH } from "../self-improving/telemetry.js";
import { promote } from "../self-improving/usage.js";
import { applyInInstance } from "../self-improving/workspace-apply.js";
import { ensureDir } from "../utils/files.js";
import { withoutVersionInUse } from "../workspaces/engine-mentions.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { checkNameFree, engineDirForReading, layerWriteTarget, resolveNamedItems } from "../workspaces/layers.js";
import { findProject } from "../workspaces/resolve.js";
import { writeTarget } from "../workspaces/personal.js";
import { workspaceRulesFolders } from "./load.js";
import { keepMoveGroup, takeMoveBack } from "./move-keep.js";
import { closeProposal, contentOf, openProposal, ProposalFault, proposalText, MADE_KINDS, saveProposal, type EstablishedInput, type LearnedInput, type ProposalContent, type RetiredSkillInput, type RuleInput, rulesOf } from "./proposals.js";
import type { Rule, RuleLevel } from "./record.js";
import { changeRepositoryHook } from "./repository.js";
import { rulesSet } from "./set.js";
import { sheetMadeAgain } from "./sheet.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Where something is kept on the person's word: the two commands that save a proposal and keep it by
 * its name and mark, and the work behind each kind, which the commands that take the whole input do
 * through the same functions.
 */

/** The parts of the configuration the keeping needs. */
export interface KeepPlaces {
  rootDir: string;
  engineDir: string;
  instance: LoadedInstance;
}

/** A note's text as it is kept: a file of the engine folder in use is named without its version, so a release leaves the note right. Where the engine is the root it stays. */
export function noteText(text: string, places: Pick<KeepPlaces, "rootDir" | "engineDir">): string {
  // A root may name no engine at all, and its folder is then no answer but an error.
  const [rootDir, engineDir] = [places.rootDir, engineDirForReading(places)];
  if (dirname(engineDir) !== join(resolve(rootDir), ENGINE_FOLDER)) return text;
  return withoutVersionInUse(text, basename(engineDir), (inside) => existsSync(join(engineDir, inside)));
}

const NOTE_TYPES: readonly ProposalType[] = ["memory-fact", "profile-fact", "convention-rule"];

/** What the loop learned, with its text as a note is kept; a skill is no note and stays as it is. */
function learnedAsNote(input: LearnedInput, places: KeepPlaces): LearnedInput {
  const { proposal } = input;
  if (!NOTE_TYPES.includes(proposal.type)) return input;
  return { ...input, proposal: { ...proposal, change: noteText(proposal.change, places), ...(proposal.description === undefined ? {} : { description: noteText(proposal.description, places) }) } };
}

/** Keep one thing the loop learned: in workspace mode where its project or the named workspace puts it, else as the proposal says. */
export async function keepLearned(input: LearnedInput, places: KeepPlaces): Promise<unknown> {
  const { proposal, date, source, project, workspace, replace } = learnedAsNote(input, places);
  const result = await applyInInstance(
    places.instance,
    { ...proposal, target: resolve(places.rootDir, proposal.target) },
    { approved: true, date, source, rootDir: places.rootDir, engineDir: engineDirForReading(places) },
    { ...(workspace === undefined ? {} : { workspace }), ...(project === undefined ? {} : { project }), ...(replace === true ? { replace } : {}) },
  );
  return {
    written: result.written,
    ...(result.workspace === undefined ? {} : { workspace: result.workspace, reason: result.reason }),
    ...(result.clash === undefined ? {} : { clash: result.clash }),
  };
}

export async function keepEstablished({ target, date, scope }: EstablishedInput, places: KeepPlaces, telemetryDb: string = TELEMETRY_DB_PATH): Promise<unknown> {
  const targetPath = resolve(places.rootDir, target);
  if (!existsSync(targetPath)) throw new Error(`promote target "${target}" not found`);
  const dbPath = resolve(places.rootDir, telemetryDb);
  await ensureDir(dirname(dbPath));
  const db = openTelemetryDb(dbPath);
  try {
    return await promote(targetPath, { date, db, scope });
  } finally {
    db.close();
  }
}

/** Retire a skill; with workspaces the target names it, whether the engine or a workspace holds it. */
export async function keepRetired({ target, date, reason, workspace, project }: RetiredSkillInput, places: KeepPlaces): Promise<unknown> {
  const targetPath = resolve(places.rootDir, target);
  const name = basename(dirname(targetPath));
  const options = { approved: true, date, reason };
  if (places.instance.mode === "instance") return retireSkillInInstance(places.instance, places.engineDir, name, options, { ...(workspace === undefined ? {} : { workspace }), ...(project === undefined ? {} : { project }) });
  if (!existsSync(targetPath)) throw new Error(`retire target "${target}" not found`);
  const result = await retireSkill(targetPath, options);
  await syncSkillsMap(dirname(dirname(targetPath)));
  await removeWrapper(places.rootDir, name);
  return result;
}

/** The path of a rule's file, when it still is what the person was shown: one that is new is not there yet, one that changes has the text it had. */
function ruleFile({ file, was }: RuleInput, rootDir: string): string {
  const path = resolve(rootDir, file);
  if (!path.endsWith(".md") || !workspaceRulesFolders(rootDir).some(({ folder }) => folder === dirname(path))) throw new ProposalFault(`${file} is no rule's file of a workspace mounted here.`);
  const now = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
  if (now !== was) throw new ProposalFault(`The rule's file ${file} ${now === undefined ? "is gone" : was === undefined ? "is there already" : "changed"} since the proposal was made: propose it again with rules-propose and show the person its new text.`);
  return path;
}

/** What a main session was given at its start, and so has to take from the answer. */
const READ_AT_START: Partial<Record<RuleLevel | NonNullable<Rule["for"]>, string>> = {
  always: " This session read its sheet at its start, so act on the line as it stands here.",
  "main-session": " A main session is given it at its start, so act on the line as it stands here.",
};

/** Write a rule's file, or take it away, and make the sheet of the rules always present again; a sheet that cannot be written is said and undoes nothing. */
export function keepRule(input: RuleInput, places: KeepPlaces): unknown {
  const path = ruleFile(input, places.rootDir);
  const { before, after } = rulesOf(input);
  if (input.text === undefined) rmSync(path);
  else {
    mkdirSync(dirname(path), { recursive: true });
    writePlain(path, input.text);
  }
  const sheet = sheetMadeAgain({ rootDir: places.rootDir, engineDir: engineDirForReading(places) });
  if (after === undefined) return { removed: input.file, rule: before?.rule, holds: "No longer, from the next step on.", sheet };
  return {
    written: input.file,
    rule: after.rule,
    holds: `From the next step on.${READ_AT_START[after.for ?? after.level] ?? ""}`,
    sheet,
  };
}

/** The same places with the engine folder a rule is read from. */
export const movePlaces = (places: KeepPlaces): KeepPlaces => ({ rootDir: places.rootDir, engineDir: engineDirForReading(places), instance: places.instance });

function keepContent(content: ProposalContent, places: KeepPlaces, deps: CoreDeps): unknown {
  switch (content.kind) {
    case "learned":
      return keepLearned(content.input, places);
    case "established":
      return keepEstablished(content.input, places);
    case "retired-skill":
      return keepRetired(content.input, places);
    case "rule":
      return keepRule(content.input, places);
    case "rules-move":
      return keepMoveGroup(content.input, movePlaces(places));
    case "rules-move-back":
      return takeMoveBack(content.input, movePlaces(places));
    case "rules-settings":
      return rulesSet(content.input, places);
    case "repository-hook":
      return changeRepositoryHook(content.input, places.rootDir);
    case "plan-looks":
      return import("../commands/core.js").then(({ settleLooksCore }) => settleLooksCore(content.input, deps));
    case "review-answer":
      if (deps.keepReviewAnswer === undefined) throw new Error("The part for the review of a change is not in this engine, so no answer to a review can be kept.");
      return deps.keepReviewAnswer(content.input, places.rootDir);
    case "hand-over":
      return import("../hand-over/hand.js").then(({ keepHandOver }) => keepHandOver(content.input, places));
    case "hand-over-allowance":
      return import("../hand-over/allowance.js").then(({ keepAllowance }) => keepAllowance(content.input, places));
    case "knowledge-carry":
      return import("../knowledge/carry.js").then(({ keepCarry }) => keepCarry(content.input, places.rootDir, findProject(places.instance, content.input.request.project)?.dir));
    case "knowledge":
      return import("../knowledge/propose.js").then(({ keepKnowledge }) => keepKnowledge(content.input, places.rootDir, findProject(places.instance, content.input.project)?.dir));
  }
}

/** The file of a skill as the install sees it, or a refusal in the words of the command that would look for it. */
function skillFile(places: KeepPlaces, target: string, refusal: string): string {
  const path = resolve(places.rootDir, target);
  const held = places.instance.mode === "instance" ? resolveNamedItems(places.instance, engineDirForReading(places), "skills").items.find((item) => item.name === basename(dirname(path)))?.file : path;
  if (held === undefined || !existsSync(held)) throw new Error(refusal);
  return held;
}

/** Refuse at the saving what the keeping would refuse, so that the person is not asked for nothing. */
async function checkContent(content: ProposalContent, places: KeepPlaces): Promise<void> {
  if (content.kind === "rules-settings" || content.kind === "repository-hook" || content.kind === "rule" || content.kind === "rules-move" || content.kind === "rules-move-back" || content.kind === "plan-looks" || content.kind === "review-answer" || content.kind === "knowledge" || content.kind === "knowledge-carry" || content.kind === "hand-over" || content.kind === "hand-over-allowance") return;
  if (content.kind === "established") {
    if (!existsSync(resolve(places.rootDir, content.input.target))) throw new Error(`promote target "${content.input.target}" not found`);
    return;
  }
  const { workspace, project } = content.input;
  if (places.instance.mode === "instance") writeTarget(places.instance, { workspace, project });
  if (content.kind === "retired-skill") {
    skillFile(places, content.input.target, `retire refused: no skill "${basename(dirname(content.input.target))}" in this instance`);
    return;
  }
  const { proposal, replace } = content.input;
  checkApply(proposal);
  if (proposal.type === "skill-create") {
    const name = basename(dirname(resolve(places.rootDir, proposal.target)));
    const target = layerWriteTarget(places.instance, "skills", { workspace, project });
    if (places.instance.mode === "instance") checkNameFree(places.instance, "skills", name, target.workspace ?? places.instance.default, replace === true);
  }
  if (proposal.type === "skill-patch") {
    const file = skillFile(places, proposal.target, `apply refused: skill-patch target "${proposal.target}" does not exist`);
    patchedBody(proposal, (await readMetadata(file)).body);
  }
  if (proposal.type === "decay") {
    const path = resolve(places.rootDir, proposal.target.split("#")[0]);
    if (path.endsWith("SKILL.md")) skillFile(places, path, `retire refused: "${proposal.target}" not found`);
    else if (!existsSync(path)) throw new Error(`archive refused: "${proposal.target}" not found`);
  }
}

export interface SavedAnswer {
  name: string;
  mark: string;
  /** What the person is shown, word for word. */
  text: string;
  /** The command that keeps it, once the person has said yes. */
  keep: string;
}

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Check a proposal as its keeping would and save it; nothing else is written. */
export async function proposalSave(data: unknown, places: KeepPlaces): Promise<SavedAnswer> {
  if (!isFields(data) || Object.keys(data).some((field) => !["kind", "input"].includes(field))) throw new ProposalFault("proposal-save takes kind and input, and nothing else.");
  if (data.kind === "rule") throw new ProposalFault("A rule is proposed with rules-propose, which makes its record, tries it on past sessions and saves it.");
  if (data.kind === "hand-over") throw new ProposalFault("A hand-over is made and saved by the command hand-over, which masks it, so that no agent writes what the person says yes to.");
  if (MADE_KINDS.includes(String(data.kind))) throw new ProposalFault("A group of a move is saved with rules-move-save, which checks its plan first, and its taking back with rules-move-back.");
  if (data.kind === "plan-looks") throw new ProposalFault("The looks of a plan are saved by complete, from the plan as it was built, so that no agent writes what the person says yes to.");
  if (data.kind === "review-answer") throw new ProposalFault("An answer to a review is saved by review-answer, from the page as it is on record, so that no agent writes what the person says yes to.");
  if (data.kind === "knowledge-carry") throw new ProposalFault("Pages are carried with knowledge-place, which works the question out from the files.");
  if (data.kind === "knowledge") throw new ProposalFault("Pages of knowledge are saved with knowledge-propose, which checks each statement and its source.");
  const taken = data.kind === "hand-over-allowance" ? (await import("../hand-over/allowance.js")).proposedAllowance(data.input, places) : data.input;
  const given = contentOf(data.kind, taken);
  const content = given.kind === "learned" ? { ...given, input: learnedAsNote(given.input, places) } : given;
  await checkContent(content, places);
  return savedAnswer(content, places);
}

/** Save a content that was checked, and answer what the person is shown and how it is kept. */
export function savedAnswer(content: ProposalContent, places: KeepPlaces): SavedAnswer {
  const text = proposalText(content, places);
  const { name, mark } = saveProposal(places.rootDir, content);
  return { name, mark, text, keep: `./duncan keep '${JSON.stringify({ name, mark, approved: true })}'` };
}

/** Keep the proposal a name and a mark speak of, as it was shown, and close it. The deps are for the close of a plan, which a yes to its looks makes. */
export async function keep(data: unknown, places: KeepPlaces, deps: CoreDeps = {}): Promise<unknown> {
  if (!isFields(data) || Object.keys(data).some((field) => !["name", "mark", "approved"].includes(field)) || typeof data.name !== "string" || typeof data.mark !== "string") throw new ProposalFault("keep takes name, mark and approved:true, and nothing else.");
  if (data.approved !== true) throw new ProposalFault("keep needs approved:true, which stands for the person's own yes to the text they were shown.");
  const saved = openProposal(places.rootDir, data.name, data.mark);
  const kept = await keepContent(saved.content, places, deps);
  closeProposal(places.rootDir, saved);
  return { kept: saved.name, kind: saved.content.kind, result: kept };
}
