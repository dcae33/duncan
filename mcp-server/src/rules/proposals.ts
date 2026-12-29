import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { proposalSchema, validateProposal, type Proposal } from "../self-improving/proposal.js";
import { checkInWords, ruleInWords } from "./in-words.js";
import type { RulesPlaces } from "./load.js";
import { moveBackText, moveGroupText, readMoveBack, readMoveGroup, type MoveBack, type MoveGroup } from "./move-group.js";
import { readRule, type Rule } from "./record.js";
import { repositoryHookText, type RepositoryHookInput } from "./repository.js";
import { ALLOWANCE_ACTIONS, allowanceText, type AllowanceChange } from "../hand-over/allowed.js";
import { readHandOverContent, shownText, type HandOverContent } from "../hand-over/shown.js";
import { parseSetInput, rulesSet, type SetInput } from "./set.js";
import { RULES_SETTINGS_FILE } from "./settings.js";
import { knowledgeText, type KnowledgeInput, type ProposedFile } from "../knowledge/proposed.js";
import type { CarryInput } from "../knowledge/carry.js";
import { looksText, type Look, type LooksInput, reviewAnswerText, type ReviewAnswerInput } from "../tasks/waiting.js";
import { writePlain } from "../utils/plain-write.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * What is to be shown to the person before it is kept: one file of machine data for each saved
 * proposal, with a short name and a mark made from its exact content. The text the person reads is
 * made from the content each time and never read from the file, and a file changed after it was saved
 * no longer fits the mark it was shown under, so what is kept is what was shown.
 */

export const PROPOSALS_FOLDER = "assistant/rules/proposals";

/** Each kind, with the command that keeps the same thing from its whole input; for a rule, a group of a move, a repository's hook, the looks of a plan, pages of knowledge and a hand-over and an answer to a review, the one that saves it, since no other keeps one. */
export const PROPOSAL_KINDS = { learned: "apply-proposal", established: "promote", "retired-skill": "retire", rule: "rules-propose", "rules-move": "rules-move-save", "rules-move-back": "rules-move-back", "rules-settings": "rules-set", "repository-hook": "proposal-save", "plan-looks": "complete", "review-answer": "review-answer", knowledge: "knowledge-propose", "knowledge-carry": "knowledge-place", "hand-over": "hand-over", "hand-over-allowance": "proposal-save" } as const;
export type ProposalKind = keyof typeof PROPOSAL_KINDS;
/** The kinds that change the memory of a place; the owner's switch of the rule on the memory speaks of these alone. */
export const MEMORY_KINDS = ["learned", "established", "retired-skill", "rule", "rules-move", "rules-move-back"] as const;
/** The kinds that a command of their own makes, so that nothing the text says is made up by an agent. */
export const MADE_KINDS: readonly string[] = ["rule", "rules-move", "rules-move-back", "hand-over"];
export const isOfMemory = (kind: ProposalKind): boolean => (MEMORY_KINDS as readonly string[]).includes(kind);

export interface LearnedInput {
  proposal: Proposal;
  date: string;
  source?: string;
  project?: string;
  workspace?: string;
  replace?: boolean;
}

export interface EstablishedInput {
  target: string;
  date: string;
  scope?: string;
}

export interface RetiredSkillInput {
  target: string;
  date: string;
  reason?: string;
  project?: string;
  workspace?: string;
}

/** A new rule, a change of one or one taken away: the file as it was and as it will be, and what the person is told beside them. */
export interface RuleInput {
  place: string;
  /** From the root. */
  file: string;
  /** The whole text the file will have; absent for a rule taken away. */
  text?: string;
  /** The whole text it has; absent for a new rule. */
  was?: string;
  reason: string;
  trial: string;
  whyNotStronger?: string;
  alike?: string;
  howItDiffers?: string;
  loosens?: string;
}

export type ProposalContent =
  | { kind: "learned"; input: LearnedInput }
  | { kind: "established"; input: EstablishedInput }
  | { kind: "retired-skill"; input: RetiredSkillInput }
  | { kind: "rule"; input: RuleInput }
  | { kind: "rules-move"; input: MoveGroup }
  | { kind: "rules-move-back"; input: MoveBack }
  | { kind: "rules-settings"; input: SetInput }
  | { kind: "repository-hook"; input: RepositoryHookInput }
  | { kind: "plan-looks"; input: LooksInput }
  | { kind: "review-answer"; input: ReviewAnswerInput }
  | { kind: "knowledge"; input: KnowledgeInput }
  | { kind: "knowledge-carry"; input: CarryInput }
  | { kind: "hand-over"; input: HandOverContent }
  | { kind: "hand-over-allowance"; input: AllowanceChange };

export interface SavedProposal {
  name: string;
  content: ProposalContent;
  /** The day and time it was kept; a kept one is closed. */
  keptAt?: string;
}

/** Why a proposal cannot be saved or read, in words for the agent. */
export class ProposalFault extends Error {}

/** How long a proposal nobody answered, or one that was kept, stays on the machine. */
const STAYS_FOR_MS = 14 * 24 * 60 * 60 * 1000;
const NAME_FORM = /^[a-z0-9][a-z0-9-]{0,80}$/;
/** Half of the digest, which still leaves no way to make two contents of one mark. */
export const MARK_LENGTH = 32;

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields a kind takes and no other, each a text but for those named apart, so that nothing is kept that the text does not say. */
function fieldsOf(kind: ProposalKind, data: unknown, needed: string[], optional: string[], others: string[] = []): Fields {
  if (!isFields(data)) throw new ProposalFault(`A proposal of the kind ${kind} needs its fields as a JSON object.`);
  const allowed = [...needed, ...optional, ...others];
  const unknown = Object.keys(data).filter((field) => !allowed.includes(field));
  if (unknown.length > 0) throw new ProposalFault(`A proposal of the kind ${kind} does not take ${unknown.join(", ")} (allowed: ${allowed.join(", ")}).`);
  const wrong = [...needed, ...optional].filter((field) => (data[field] !== undefined || needed.includes(field)) && (typeof data[field] !== "string" || data[field].trim() === ""));
  if (wrong.length > 0) throw new ProposalFault(`A proposal of the kind ${kind} needs ${wrong.join(", ")} as a text.`);
  return Object.fromEntries(allowed.filter((field) => data[field] !== undefined).map((field) => [field, data[field]]));
}

/** The content of a proposal, read from what an agent or a file gives; a fault names the field. */
export function contentOf(kind: unknown, data: unknown): ProposalContent {
  switch (kind) {
    case "learned": {
      const { proposal, ...input } = fieldsOf(kind, data, ["date"], ["source", "project", "workspace"], ["proposal", "replace"]);
      const { valid, errors } = validateProposal(proposal);
      if (!valid) throw new ProposalFault(`The proposal is not valid: ${errors.join("; ")}.`);
      if (input.replace !== undefined && typeof input.replace !== "boolean") throw new ProposalFault("A proposal of the kind learned needs replace as true or false.");
      return { kind, input: { ...input, proposal: proposalSchema.parse(proposal) } as LearnedInput };
    }
    case "established":
      return { kind, input: fieldsOf(kind, data, ["target", "date"], ["scope"]) as unknown as EstablishedInput };
    case "retired-skill":
      return { kind, input: fieldsOf(kind, data, ["target", "date"], ["reason", "project", "workspace"]) as unknown as RetiredSkillInput };
    case "rule": {
      const input = fieldsOf(kind, data, ["place", "file", "reason", "trial"], ["text", "was", "whyNotStronger", "alike", "howItDiffers", "loosens"]) as unknown as RuleInput;
      rulesOf(input);
      return { kind, input };
    }
    case "rules-move": {
      const read = readMoveGroup(data);
      if ("faults" in read) throw new ProposalFault(`The proposal holds no group of a move that can be read: ${read.faults.join("; ")}.`);
      return { kind, input: read.group };
    }
    case "rules-move-back": {
      const read = readMoveBack(data);
      if ("faults" in read) throw new ProposalFault(`The proposal holds no taking back that can be read: ${read.faults.join("; ")}.`);
      return { kind, input: read.back };
    }
    case "rules-settings":
      return { kind, input: parseSetInput(data) };
    case "repository-hook": {
      const input = fieldsOf(kind, data, ["repository", "action"], []) as unknown as RepositoryHookInput;
      if (!["put", "take-out"].includes(input.action)) throw new ProposalFault("A proposal of the kind repository-hook needs action as put or take-out.");
      return { kind, input };
    }
    case "plan-looks": {
      const { looks, ...input } = fieldsOf(kind, data, ["project", "milestone", "builtAt"], [], ["looks"]);
      const isLook = (look: unknown): look is Look => isFields(look) && ["outcome", "open", "see"].every((field) => typeof look[field] === "string") && Object.keys(look).length === 3;
      if (!Array.isArray(looks) || looks.length === 0 || !looks.every(isLook)) throw new ProposalFault("A proposal of the kind plan-looks needs looks as a list of outcome, open and see.");
      return { kind, input: { ...(input as Omit<LooksInput, "looks">), looks } };
    }
    case "review-answer": {
      const input = fieldsOf(kind, data, ["project", "review", "work", "look", "answer"], ["for", "words", "title", "text"]) as unknown as ReviewAnswerInput;
      if (!["approve", "send-back"].includes(input.answer)) throw new ProposalFault("A proposal of the kind review-answer needs answer as approve or send-back.");
      return { kind, input };
    }
    case "knowledge": {
      const { files, shared, ...input } = fieldsOf(kind, data, ["project", "place", "date"], [], ["files", "shared"]);
      const isShared = (value: unknown): value is KnowledgeInput["shared"] => isFields(value) && typeof value.repository === "string" && ["string", "undefined"].includes(typeof value.copy) && (value.listed === null || (Array.isArray(value.listed) && value.listed.every((line) => typeof line === "string"))) && Object.keys(value).every((field) => ["repository", "copy", "listed"].includes(field));
      if (shared !== undefined && !isShared(shared)) throw new ProposalFault("A proposal of the kind knowledge needs shared as repository, copy and listed.");
      const isEntries = (value: unknown): boolean => Array.isArray(value) && value.every((entry) => Number.isInteger(entry) && entry > 0);
      const isFile = (file: unknown): file is ProposedFile => isFields(file) && typeof file.file === "string" && typeof file.text === "string" && ["string", "undefined"].includes(typeof file.was) && (file.heldBack === undefined || isEntries(file.heldBack)) && Object.keys(file).every((field) => ["file", "text", "was", "heldBack"].includes(field));
      if (!Array.isArray(files) || files.length === 0 || !files.every(isFile)) throw new ProposalFault("A proposal of the kind knowledge needs files as a list of file, text and was.");
      return { kind, input: { ...(input as Omit<KnowledgeInput, "files" | "shared">), ...(shared === undefined ? {} : { shared: shared as KnowledgeInput["shared"] }), files } };
    }
    case "knowledge-carry": {
      const { request, steps, ...input } = fieldsOf(kind, data, ["place", "date", "text"], [], ["request", "steps"]);
      const isStep = (step: unknown): boolean => isFields(step) && Object.values(step).every((value) => typeof value === "string") && (typeof step.file === "string" ? typeof step.text === "string" : typeof step.clear === "string" ? typeof step.was === "string" : typeof step.from === "string" && typeof step.to === "string" && typeof step.was === "string");
      if (!isFields(request) || typeof request.project !== "string" || !Array.isArray(steps) || steps.length === 0 || !steps.every(isStep)) throw new ProposalFault("A proposal of the kind knowledge-carry needs its request and its steps.");
      return { kind, input: { ...(input as Omit<CarryInput, "request" | "steps">), request: request as unknown as CarryInput["request"], steps: steps as CarryInput["steps"] } };
    }
    case "hand-over": {
      const read = readHandOverContent(data);
      if ("fault" in read) throw new ProposalFault(`The proposal holds no hand-over that can be read, at ${read.fault}.`);
      return { kind, input: read.content };
    }
    case "hand-over-allowance": {
      const { folders, ...input } = fieldsOf(kind, data, ["action", "workspace", "receiver"], [], ["folders"]);
      if (!(ALLOWANCE_ACTIONS as readonly unknown[]).includes(input.action)) throw new ProposalFault(`A proposal of the kind ${kind} needs action as ${ALLOWANCE_ACTIONS.join(" or ")}.`);
      if (!Array.isArray(folders) || folders.length === 0 || !folders.every((folder) => typeof folder === "string")) throw new ProposalFault(`A proposal of the kind ${kind} needs the receiver's folders, which proposal-save takes from the setting.`);
      return { kind, input: { ...(input as Omit<AllowanceChange, "folders">), folders } };
    }
    default:
      throw new ProposalFault(`No kind of proposal is named ${String(kind)} (the kinds: ${Object.keys(PROPOSAL_KINDS).join(", ")}).`);
  }
}

/** The same value with the fields of every object in one order, so that the same content has one form. */
function inOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inOrder);
  if (!isFields(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((field) => [field, inOrder(value[field])]));
}

export const markOf = (content: ProposalContent): string => createHash("sha256").update(JSON.stringify(inOrder(content))).digest("hex").slice(0, MARK_LENGTH);

const placeOf = ({ workspace, project }: { workspace?: string; project?: string }): string =>
  workspace !== undefined ? `the workspace ${workspace}` : project !== undefined ? `the workspace of the project ${project}` : "the default workspace";

const HOW_PATCHED = { append: "added at the end of the skill", section: "added to a section of the skill", replace: "put in place of the skill's whole text" } as const;

function learnedText({ proposal, date, source, replace, ...place }: LearnedInput): string {
  const { patch } = proposal;
  return [
    `Keep a ${proposal.type} in ${placeOf(place)}: ${proposal.target} (layer ${proposal.layer}), dated ${date}.`,
    ...(proposal.description === undefined ? [] : [`What it is: ${proposal.description}`]),
    ...(proposal.type === "skill-patch" ? [`How: ${HOW_PATCHED[patch?.mode ?? "append"]}${patch?.anchor === undefined ? "" : `, under ${patch.anchor}`}${patch?.allowShrink === true ? ", also when it becomes much shorter" : ""}.`] : []),
    ...(replace === true ? ["It may take a name that another workspace holds."] : []),
    "The text that will be kept, whole:",
    proposal.change,
    "",
    `Noted with it: ${[...(source === undefined ? [] : [source]), ...proposal.evidence.map((reference) => reference.ref)].join("; ")} (key ${proposal.dedupKey}).`,
  ].join("\n");
}

/** The rule as it is and as it will be, read from the texts of its file. */
export function rulesOf({ was, text }: RuleInput): { before?: Rule; after?: Rule } {
  const read = (fileText: string): Rule => {
    const reading = readRule(fileText);
    if ("faults" in reading) throw new ProposalFault(`The proposal holds no rule that can be read: ${reading.faults.map(({ field, reason }) => `${field} ${reason}`).join("; ")}.`);
    return reading.rule;
  };
  if (was === undefined && text === undefined) throw new ProposalFault("A proposal of the kind rule needs the rule's text as it will be or as it was.");
  return { ...(was === undefined ? {} : { before: read(was) }), ...(text === undefined ? {} : { after: read(text) }) };
}

function ruleProposalText(input: RuleInput): string {
  const { before, after } = rulesOf(input);
  const { place, file, reason, whyNotStronger, alike, howItDiffers, loosens, trial } = input;
  const name = (after ?? before)?.name;
  const [was, willBe] = [before, after].map((rule) => (rule === undefined ? new Map<string, string>() : ruleInWords(rule)));
  const isChange = before !== undefined && after !== undefined;
  const lines = [...new Set([...was.keys(), ...willBe.keys()])].flatMap((heading) => {
    const [old, now] = [was.get(heading), willBe.get(heading)];
    return isChange && old !== now ? [`${heading}, until now: ${old ?? "(nothing)"}`, `${heading}, from now on: ${now ?? "(nothing)"}`] : [`${heading}: ${now ?? old}`];
  });
  const hasNewCheck = before?.check !== undefined && after?.check !== undefined && checkInWords(before.check) !== checkInWords(after.check);
  return [
    `${isChange ? "Change the" : after === undefined ? "Take away the" : "Keep a new"} rule ${name} ${after !== undefined && before === undefined ? "in" : "of"} the workspace ${place}.`,
    ...lines,
    `Why: ${reason}`,
    ...(loosens === undefined ? [] : [`This loosens it: ${loosens}.`]),
    ...(hasNewCheck ? ["What it checks is not the same: what that newly catches or lets through is in the trial below."] : []),
    ...(whyNotStronger === undefined ? [] : [`Code could hold it at a stronger level. Why not: ${whyNotStronger}`]),
    ...(alike === undefined ? [] : [`Much like it is kept already:\n${alike}`]),
    ...(howItDiffers === undefined ? [] : [`How this one differs: ${howItDiffers}`]),
    `Its file${after === undefined ? ", which goes" : ""}: ${file}`,
    "",
    trial,
  ].join("\n");
}

function settingsText(input: SetInput, places: RulesPlaces, ruleNames?: string[]): string {
  const answer = rulesSet(input, places, { write: false, ...(ruleNames === undefined ? {} : { ruleNames }) });
  const shown = (list: string[]): string => (list.length === 0 ? "none" : list.join(", "));
  return [
    `Change ${answer.setting} on this install, in ${RULES_SETTINGS_FILE}:`,
    `Before: ${shown(answer.before)}`,
    `After: ${shown(answer.after)}`,
    ...(answer.changed ? [] : ["(It would change nothing.)"]),
  ].join("\n");
}

/** What the person is shown: what will be kept, whole, and where. A change of the settings, or of a repository's hook, that cannot be made is refused here. */
export function proposalText(content: ProposalContent, places: RulesPlaces, ruleNames?: string[]): string {
  switch (content.kind) {
    case "learned":
      return learnedText(content.input);
    case "established":
      return `Mark ${content.input.target} as established${content.input.scope === undefined ? "" : ` for ${content.input.scope}`}, dated ${content.input.date}. Its text is not changed.`;
    case "retired-skill": {
      const { target, date, reason, workspace, project } = content.input;
      const where = workspace === undefined && project === undefined ? "" : ` in ${placeOf({ workspace, project })}`;
      return `Retire the skill ${target}${where}, dated ${date}${reason === undefined ? "" : `, because: ${reason}`}. It is archived, not deleted.`;
    }
    case "rule":
      return ruleProposalText(content.input);
    case "rules-move":
      return moveGroupText(content.input);
    case "rules-move-back":
      return moveBackText(content.input);
    case "rules-settings":
      return settingsText(content.input, places, ruleNames);
    case "repository-hook":
      return repositoryHookText(content.input, places.rootDir);
    case "plan-looks":
      return looksText(content.input);
    case "knowledge":
      return knowledgeText(content.input);
    case "knowledge-carry":
      return content.input.text;
    case "review-answer":
      return reviewAnswerText(content.input);
    case "hand-over":
      return shownText(content.input);
    case "hand-over-allowance":
      return allowanceText(content.input);
  }
}

function aboutOf(content: ProposalContent): string {
  switch (content.kind) {
    case "rule":
      return basename(content.input.file, ".md");
    case "rules-move":
    case "rules-move-back":
      return `${content.input.workspace}-${content.input.group}`;
    case "rules-settings":
      return `${content.input.rule}-${content.input.action}`;
    case "repository-hook":
      return `${basename(content.input.repository)}-${content.input.action}`;
    case "learned":
      return targetName(content.input.proposal.target);
    case "plan-looks":
      return `${content.input.project}-${content.input.milestone}`;
    case "knowledge":
      return content.input.project;
    case "knowledge-carry":
      return content.input.request.project;
    case "review-answer":
      return `${content.input.project}-${content.input.work}`;
    case "hand-over":
      return `${content.input.form}-${content.input.receiver}`;
    case "hand-over-allowance":
      return `${content.input.workspace}-${content.input.receiver}`;
    default:
      return targetName(content.input.target);
  }
}

/** A short name a person can read and say, from what the proposal is about. */
function nameFor(content: ProposalContent): string {
  const about = aboutOf(content);
  const kind = content.kind === "learned" ? content.input.proposal.type : content.kind;
  return `${kind}-${about}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/-+$/, "");
}

const targetName = (target: string): string => (basename(target) === "SKILL.md" ? basename(dirname(target)) : basename(target).replace(/\.md\b/, ""));

const fileOf = (rootDir: string, name: string): string => join(rootDir, PROPOSALS_FOLDER, `${name}.json`);

function writeSaved(rootDir: string, { name, content, keptAt }: SavedProposal): void {
  mkdirSync(join(rootDir, PROPOSALS_FOLDER), { recursive: true });
  writePlain(fileOf(rootDir, name), `${JSON.stringify({ ...content, ...(keptAt === undefined ? {} : { keptAt }) }, null, 2)}\n`);
}

const isSaved = (rootDir: string, name: string): boolean => statSync(fileOf(rootDir, name), { throwIfNoEntry: false }) !== undefined;

/** Save a proposal, or find it where the same content waits already; an answered one or another content never loses its file. */
export function saveProposal(rootDir: string, content: ProposalContent, now = Date.now()): { name: string; mark: string } {
  clearOldProposals(rootDir, now);
  const mark = markOf(content);
  // The note may be of a question that was answered with no; what is saved again is asked about again.
  rmSync(askedNoteOf(rootDir, mark), { force: true });
  const base = nameFor(content);
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base}-${number}`;
    if (!isSaved(rootDir, name)) {
      writeSaved(rootDir, { name, content });
      return { name, mark };
    }
    if (holdsOpen(rootDir, name, mark)) return { name, mark };
  }
}

function holdsOpen(rootDir: string, name: string, mark: string): boolean {
  try {
    const saved = readProposal(rootDir, name);
    return saved.keptAt === undefined && markOf(saved.content) === mark;
  } catch {
    return false;
  }
}

/** A saved proposal by its name; one that is not there or cannot be read is a fault that names it. */
export function readProposal(rootDir: string, name: string): SavedProposal {
  if (!NAME_FORM.test(name) || !isSaved(rootDir, name)) throw new ProposalFault(`No proposal is saved under the name ${name}.`);
  try {
    const { kind, input, keptAt } = JSON.parse(readInstallText(fileOf(rootDir, name))) as Fields;
    return { name, content: contentOf(kind, input), ...(typeof keptAt === "string" ? { keptAt } : {}) };
  } catch (error) {
    throw new ProposalFault(`The saved proposal ${name} cannot be read: ${(error as Error).message}`);
  }
}

/** The mark and the kind of each saved proposal that is still open; a file that cannot be read cannot be kept either, and is left out. */
export function openMarks(rootDir: string): { mark: string; kind: ProposalKind }[] {
  let files: string[];
  try {
    files = readdirSync(join(rootDir, PROPOSALS_FOLDER));
  } catch {
    return [];
  }
  return files.flatMap((file) => {
    try {
      const { content, keptAt } = readProposal(rootDir, basename(file, ".json"));
      return keptAt === undefined ? [{ mark: markOf(content), kind: content.kind }] : [];
    } catch {
      return [];
    }
  });
}

/** The proposal that a name and a mark speak of, still open and as it was shown; anything else is a fault that says what to do. */
export function openProposal(rootDir: string, name: string, mark: string): SavedProposal {
  const saved = readProposal(rootDir, name);
  if (saved.keptAt !== undefined) throw new ProposalFault(`The proposal ${name} was kept already, on ${saved.keptAt.slice(0, 10)}; nothing is kept twice.`);
  if (markOf(saved.content) !== mark) throw new ProposalFault(`The proposal ${name} does not fit the mark ${mark}: it changed after it was shown. Save it again and show the person its new text.`);
  return saved;
}

/** A proposal that was made again is taken away, so that no yes can be given to it. */
export const dropProposal = (rootDir: string, name: string): void => rmSync(fileOf(rootDir, readProposal(rootDir, name).name), { force: true });

export const ASKED_NOTE_ENDING = ".asked";
/** The empty file that says the person was asked about a mark; it lies with the proposals, is guarded as they are and goes as they do. */
const askedNoteOf = (rootDir: string, mark: string): string => join(rootDir, PROPOSALS_FOLDER, `${mark}${ASKED_NOTE_ENDING}`);

export const noteAsked = (rootDir: string, { content }: SavedProposal): void => writePlain(askedNoteOf(rootDir, markOf(content)), "");

export const wasAsked = (rootDir: string, mark: string): boolean => statSync(askedNoteOf(rootDir, mark), { throwIfNoEntry: false })?.isFile() === true;

/** A kept proposal is closed, so that it is not kept again. */
export function closeProposal(rootDir: string, saved: SavedProposal, now = Date.now()): void {
  writeSaved(rootDir, { ...saved, keptAt: new Date(now).toISOString() });
  rmSync(askedNoteOf(rootDir, markOf(saved.content)), { force: true });
}

/** Take away what has lain longer than its time, answered or not; also a file that cannot be read. */
export function clearOldProposals(rootDir: string, now = Date.now()): void {
  const folder = join(rootDir, PROPOSALS_FOLDER);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(folder, name);
    const saved = statSync(path, { throwIfNoEntry: false });
    if (saved !== undefined && now - saved.mtimeMs > STAYS_FOR_MS) rmSync(path, { force: true });
  }
}
