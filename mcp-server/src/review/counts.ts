import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isSameWork, keptAnswerFile, type MarksRecord, marksRecords, recordStem, reviewsFolder } from "./record.js";

/**
 * The person's kept answers: how often they differed from the review of the same model, brief and
 * project, and what a page says about answering. Read from the files each time and kept nowhere else.
 */

const keptAnswerSchema = z.object({
  answer: z.enum(["approve", "send-back"]),
  for: z.enum(["fault", "changed-wish"]).optional(),
  words: z.string().optional(),
  day: z.string(),
  /** The look the answered page asked for, or that the work had gone back. */
  outcome: z.string().optional(),
  model: z.string(),
  brief: z.string().optional(),
  /** Whether a reviewer's answer was read, and whether it found something that must be closed. */
  verdict: z.boolean(),
  mustClose: z.boolean(),
  /** The files the answer holds for. */
  state: z.record(z.string(), z.string()),
});

export type KeptAnswer = z.infer<typeof keptAnswerSchema>;

/** The kept answer to a record's page, or null when it has none that can be read. */
export async function readKeptAnswer(rootDir: string, project: string, name: string): Promise<KeptAnswer | null> {
  try {
    return keptAnswerSchema.parse(JSON.parse(await readFile(keptAnswerFile(rootDir, project, name), "utf-8")));
  } catch {
    return null;
  }
}

export interface Counts {
  agreed: number;
  letThrough: number;
  tooStrict: number;
  noVerdict: number;
  changedWish: number;
}

function bucketOf(kept: KeptAnswer): keyof Counts {
  if (kept.for === "changed-wish") return "changedWish";
  if (!kept.verdict) return "noVerdict";
  if (kept.answer === "approve") return kept.mustClose ? "tooStrict" : "agreed";
  return kept.mustClose ? "agreed" : "letThrough";
}

export async function countsOf(rootDir: string, project: string, model: string, brief: string | undefined): Promise<Counts> {
  const counts: Counts = { agreed: 0, letThrough: 0, tooStrict: 0, noVerdict: 0, changedWish: 0 };
  const names = await readdir(reviewsFolder(rootDir, project)).catch(() => [] as string[]);
  for (const name of names.filter((entry) => entry.endsWith(".answer"))) {
    const kept = await readKeptAnswer(rootDir, project, join(name.replace(/\.answer$/, ".json")));
    if (kept !== null && kept.model === model && kept.brief === brief) counts[bucketOf(kept)] += 1;
  }
  return counts;
}

const countsLine = ({ agreed, letThrough, tooStrict, noVerdict, changedWish }: Counts): string =>
  `Your answers in this project to reviews by this model with this brief: ${agreed} agreed with the review, ${letThrough} found a fault it let through, ${tooStrict} found it too strict. Counted apart: ${noVerdict} without a verdict, ${changedWish} for a changed wish.`;

/** Whether a later review of the same work took the place of a record's page. */
export async function isReplaced(rootDir: string, project: string, name: string, record: MarksRecord): Promise<boolean> {
  const after = (await marksRecords(rootDir, project)).filter((entry) => recordStem(entry.name) > recordStem(name));
  return after.some((entry) => isSameWork(entry.record, record.work, record.repository));
}

async function howToAnswer(rootDir: string, project: string, name: string, record: MarksRecord): Promise<string[]> {
  if (existsSync(keptAnswerFile(rootDir, project, name))) {
    const kept = await readKeptAnswer(rootDir, project, name);
    if (kept === null) return ["This page was answered."];
    const why = kept.for === "changed-wish" ? "because your wish changed" : "for a fault";
    return [kept.answer === "approve" ? `You approved this on ${kept.day}.` : `You sent this back on ${kept.day}, ${why}.`];
  }
  if (await isReplaced(rootDir, project, name, record)) return ["A later review of this work took the place of this page, so it takes no answer."];
  const input = JSON.stringify({ project, review: recordStem(name), answer: "approve" });
  return [
    "Approve it, or send it back in your own words and say whether that is for a fault or because your wish changed. You may also ask: a question is answered from the change, and this page stays open.",
    `The session saves your answer with review-answer '${input}' (to send back: "send-back", with "for" and "words"), shows you its text, and keeps it only on your yes.`,
  ];
}

/** What stands on a record's page beside the record itself. */
export async function extrasOf(rootDir: string, project: string, name: string, record: MarksRecord): Promise<{ counts: string; answer: string[] }> {
  return { counts: countsLine(await countsOf(rootDir, project, record.model, record.brief)), answer: await howToAnswer(rootDir, project, name, record) };
}
