import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type KeepPlaces, savedAnswer, type SavedAnswer } from "../rules/keep.js";
import { looksOf, type PlanReview, type ReviewAnswerInput } from "../tasks/waiting.js";
import { parseDoneWhen } from "../templates/plan.js";
import { diffStates, readState } from "../tests-for/change.js";
import { todayDate } from "../utils/history.js";
import { replacePlain } from "../utils/plain-write.js";
import { mustBeClosed } from "./answer.js";
import { isReplaced, type KeptAnswer, readKeptAnswer } from "./counts.js";
import { commandLines, wordsFor } from "./lines.js";
import { LOOK_WORDS, oneLine } from "./page.js";
import { keptAnswerFile, type MarksRecord, marksRecords, recordStem, workName } from "./record.js";
import { againLine, findingLines, holdWork } from "./rounds.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The person's answer to a review's page: saved for their yes, written only by the keeping of that
 * yes, and what the close of a reviewed plan asks of it.
 */

const WORDS_LIMIT = 2000;
const NAMED_AT_MOST = 10;

const givenSchema = z
  .object({
    project: z.string().min(1),
    review: z.string().min(1),
    answer: z.enum(["approve", "send-back"], { message: "answer must be approve or send-back" }),
    for: z.enum(["fault", "changed-wish"], { message: "for must be fault or changed-wish" }).optional(),
    words: z.string().trim().min(1).max(WORDS_LIMIT).optional(),
    title: z.string().trim().min(1).optional(),
    text: z.string().trim().min(1).optional(),
  })
  .strict();

export const ANSWER_FIELDS = Object.keys(givenSchema.shape);

function readGiven(data: unknown): z.infer<typeof givenSchema> {
  const read = givenSchema.safeParse(data);
  if (read.success) return read.data;
  const faults = read.error.issues.map((issue) => (issue.code === "unrecognized_keys" ? `review-answer does not take ${issue.keys.join(", ")}` : `${issue.path.join(".")}: ${issue.message}`));
  throw new Error(`Invalid review-answer input: ${faults.join("; ")}.`);
}

interface Page {
  name: string;
  record: MarksRecord;
}

/** The page an answer is for: there, not answered, and of the latest round of its work. */
async function openPage(rootDir: string, project: string, review: string): Promise<Page> {
  const found = (await marksRecords(rootDir, project)).find((entry) => recordStem(entry.name) === recordStem(review));
  if (found === undefined) throw new Error(`No review with marks named ${review} is on record for ${project}.`);
  if (existsSync(keptAnswerFile(rootDir, project, found.name))) throw new Error(`The review ${recordStem(found.name)} was answered already; a page is answered once.`);
  if (await isReplaced(rootDir, project, found.name, found.record)) throw new Error(`A later review of this work took the place of ${recordStem(found.name)}: answer that one.`);
  return found;
}

/** The files that are not as they were reviewed, or null when the reviewed folder is gone. */
async function changedSince(rootDir: string, record: MarksRecord, state: MarksRecord["state"]): Promise<string[] | null> {
  const folder = join(rootDir, record.folder);
  if (!existsSync(folder)) return null;
  const { added, changed, removed } = diffStates(state, await readState(folder));
  return [...added, ...changed, ...removed];
}

const named = (files: readonly string[]): string => `${files.slice(0, NAMED_AT_MOST).map(oneLine).join(", ")}${files.length > NAMED_AT_MOST ? ` and ${files.length - NAMED_AT_MOST} more` : ""}`;

async function refuseChanged(rootDir: string, record: MarksRecord): Promise<void> {
  const files = await changedSince(rootDir, record, record.state);
  if (files === null) throw new Error(`Not approved: the folder that was reviewed, ${record.folder}, is not there.`);
  if (files.length > 0) throw new Error(`Not approved: files changed since this review: ${named(files)}. Ask for a new review.`);
}

/** Check an answer as its keeping would and save it for the person's yes; no answer is written. */
export async function saveReviewAnswer(data: unknown, places: KeepPlaces): Promise<SavedAnswer> {
  const given = readGiven(data);
  const { project, answer, words } = given;
  if (answer === "send-back" && given.for === undefined) throw new Error("A send-back says whether it is for a fault or a changed wish: give for as fault or changed-wish.");
  if (answer === "send-back" && words === undefined) throw new Error("A send-back takes the person's own words: give words.");
  if (answer === "approve" && given.for !== undefined) throw new Error("for belongs to a send-back.");
  if (answer === "send-back" && (given.title !== undefined || given.text !== undefined)) throw new Error("title and text belong to an approval.");
  const { name, record } = await openPage(places.rootDir, project, given.review);
  if (answer === "approve") await refuseChanged(places.rootDir, record);
  const input: ReviewAnswerInput = {
    project,
    review: recordStem(name),
    work: workName(record.work),
    look: LOOK_WORDS[record.outcome?.next ?? "full-look"],
    answer,
    ...(given.for === undefined ? {} : { for: given.for }),
    ...(words === undefined ? {} : { words: oneLine(words) }),
    ...(answer === "approve" ? wordsFor(record, given) : {}),
  };
  return savedAnswer({ kind: "review-answer", input }, places);
}

/** Whether a reviewer's verdict was read, and whether it held something that must be closed, for the counts. */
const verdictOf = (record: MarksRecord): Pick<KeptAnswer, "verdict" | "mustClose"> => ({
  verdict: record.status === "read",
  mustClose: record.outcome?.next === "back" || (record.judged?.parts.some((part) => part.mark === "must-close") ?? false) || record.findings.some(mustBeClosed),
});

function forTheBuilder(record: MarksRecord, input: ReviewAnswerInput): string[] {
  return [
    `The person sent the work back, ${input.for === "changed-wish" ? "because their wish changed" : "for a fault"}. Their words: "${input.words ?? ""}"`,
    ...(record.findings.length === 0 ? [] : ["", "Open findings:", ...record.findings.flatMap(findingLines)]),
    "",
    "Mend, then ask for the review again:",
    againLine(record),
  ];
}

/** Keep the answer the person said yes to; with an approval, give the words and the lines. Closes nothing. */
export async function keepReply(input: ReviewAnswerInput, rootDir: string): Promise<unknown> {
  const { record: first } = await openPage(rootDir, input.project, input.review);
  // Held as a review holds it, so that none ends between the look at the page and the writing.
  const release = holdWork(rootDir, input.project, first.work, first.repository);
  try {
    const { name, record } = await openPage(rootDir, input.project, input.review);
    const isApproval = input.answer === "approve";
    if (isApproval) await refuseChanged(rootDir, record);
    const lines = isApproval ? await commandLines(join(rootDir, record.folder), input.title as string) : [];
    const kept: KeptAnswer = {
      answer: input.answer,
      ...(input.for === undefined ? {} : { for: input.for }),
      ...(input.words === undefined ? {} : { words: input.words }),
      day: todayDate(),
      ...(record.outcome === undefined ? {} : { outcome: record.outcome.next }),
      model: record.model,
      ...(record.brief === undefined ? {} : { brief: record.brief }),
      ...verdictOf(record),
      state: record.state,
    };
    replacePlain(keptAnswerFile(rootDir, input.project, name), `${JSON.stringify(kept, null, 1)}\n`);
    if (!isApproval) return { answer: input.answer, forTheBuilder: forTheBuilder(record, input), note: "The plan stays open until a new review of this work is approved." };
    return {
      answer: input.answer,
      message: input.title,
      pullRequest: { title: input.title, text: input.text },
      lines,
      note: "Nothing was committed, pushed or closed: give the person these as they stand, for them to run. complete then closes the plan.",
    };
  } finally {
    release();
  }
}

/** How a plan stands that was reviewed with marks, by the latest review of it; null for one never reviewed. */
export async function reviewOfPlan(rootDir: string, project: string, milestone: string, planFile: string | null): Promise<PlanReview | null> {
  const plan = planFile === null ? undefined : basename(planFile);
  const isThisWork = ({ work }: MarksRecord): boolean => work.milestone === milestone || (plan !== undefined && work.plan === plan);
  const last = (await marksRecords(rootDir, project)).filter((entry) => isThisWork(entry.record)).at(-1);
  if (last === undefined) return null;
  if (planFile === null) return { missing: `the plan was reviewed with marks and its file is not in plans/ of the project, so what was approved cannot be compared with it.` };
  const { name, record } = last;
  const reviewed = record.at.slice(0, 10);
  const kept = await readKeptAnswer(rootDir, project, name);
  if (kept === null) {
    const went = record.outcome?.next === "back" ? "; that work went back to its builder" : "";
    return { missing: `the plan was reviewed with marks and the latest review, of ${reviewed}, has no answer of yours yet${went}.` };
  }
  if (kept.answer === "send-back") return { missing: `you sent it back on ${kept.day}; a new review of it has to be approved.` };
  const files = await changedSince(rootDir, record, kept.state);
  if (files === null) return { missing: `the folder that was reviewed, ${record.folder}, is not there, so its files cannot be compared with the approved ones.` };
  if (files.length > 0) return { missing: `files changed since your approval: ${named(files)}. Ask for a new review.` };
  // The approval is the yes to the looks, so it covers only those the page showed.
  if (!isDeepStrictEqual(looksOf(parseDoneWhen(readInstallText(planFile))), record.looks ?? [])) {
    return { missing: "the looks of the plan are not those on the page you approved: one was added, changed or removed since. Ask for a new review." };
  }
  return { approvedOn: kept.day };
}
