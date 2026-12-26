import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WaitingPage } from "../tasks/waiting.js";
import { oneLine, pageContent } from "./page.js";
import { keptAnswerFile, marksRecords, recordStem, REVIEWS_FOLDER, roundsUpTo, workName } from "./record.js";

/** The pages that wait for the person: that of the last round of each work, unless it went back or was answered. */
export async function waitingPages(rootDir: string, project?: string): Promise<WaitingPage[]> {
  const folder = join(rootDir, REVIEWS_FOLDER);
  const projects = project !== undefined ? [project] : existsSync(folder) ? (await readdir(folder)).sort() : [];
  const waiting: WaitingPage[] = [];
  for (const name of projects) {
    const latest = new Map<string, Awaited<ReturnType<typeof marksRecords>>[number]>();
    for (const entry of await marksRecords(rootDir, name)) {
      const { work, repository } = entry.record;
      latest.set(JSON.stringify(work.plan !== undefined ? [work.milestone ?? work.plan] : [work.spec, repository]), entry);
    }
    for (const last of latest.values()) {
      const { record } = last;
      const next = record.outcome?.next;
      if (next === undefined || next === "back" || existsSync(keptAnswerFile(rootDir, name, last.name))) continue;
      const rounds = await roundsUpTo(rootDir, name, last.name);
      const { title } = pageContent(record, rounds.map((round) => round.record));
      waiting.push({ project: name, name: recordStem(last.name), title: oneLine(title), work: workName(record.work), next, reviewed: record.at.slice(0, 10) });
    }
  }
  return waiting;
}
