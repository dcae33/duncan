import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { releaseLock, tryLock } from "../heavy/registry.js";
import { shellQuote } from "../heavy/shell.js";
import { mustBeClosed } from "./answer.js";
import { pageOf, pageText } from "./page.js";
import { ReviewChangeError } from "./plan.js";
import { asSessionReview, type MarksRecord, type OpenFinding, printReviewRecord, readAnyReview, type ReviewRecord, reviewsFolder, type Work } from "./record.js";

/** What holds the rounds of one work together: one review of it at a time, the findings' ids, and what is printed of a round. */

export const reviewLockOf = (rootDir: string, project: string, work: Work, repository: string): string =>
  join(reviewsFolder(rootDir, project), `running-${createHash("sha256").update(JSON.stringify([work.milestone ?? work.plan ?? null, work.plan === undefined ? [work.spec, repository] : null])).digest("hex").slice(0, 12)}.lock`);

/** Hold a work for one review, or refuse. A lock whose process is gone is taken over. Gives what lets it go. */
export function holdWork(rootDir: string, project: string, work: Work, repository: string): () => void {
  mkdirSync(reviewsFolder(rootDir, project), { recursive: true });
  const lock = reviewLockOf(rootDir, project, work, repository);
  // With no deadline a held lock is answered at once and not waited for.
  if (!tryLock(lock, Number.POSITIVE_INFINITY)) throw new ReviewChangeError("Refusing to review: a review of this work is running already");
  return () => releaseLock(lock);
}

/** The new findings with ids after every one the work has used. */
export function numbered<T>(findings: readonly T[], rounds: readonly { record: MarksRecord }[]): (T & { id: string })[] {
  const used = Math.max(0, ...rounds.flatMap(({ record }) => record.findings.map((finding) => Number(finding.id.slice(1)) || 0)));
  return findings.map((finding, at) => ({ ...finding, id: `f${used + at + 1}` }));
}

/**
 * The command that asks for the next review: within a count with a place for what the builder disputes,
 * and after the person's answer with the start confirmed before, since a new count asks for it.
 */
export function againLine(record: MarksRecord, disputed?: string): string {
  const { plan, spec } = record.work;
  const input = {
    project: record.project,
    ...(plan === undefined ? { spec, repository: record.repository } : { plan }),
    marks: true,
    model: record.model,
    ...(disputed === undefined ? { from: record.confirmedStart } : { disputes: [{ id: disputed, reason: "<why it is not so>" }] }),
  };
  return `node mcp-server/dist/cli.js review-change ${shellQuote(JSON.stringify(input))}`;
}

export const findingLines = (finding: OpenFinding): string[] => [
  "",
  `${finding.id}: ${finding.file}:${finding.line}${finding.certainty === "suspected" ? " (suspected)" : ""}`,
  `  What goes wrong: ${finding.wrong}`,
  `  The case: ${finding.case}`,
  ...(finding.certainty === "proven" ? [`  What was run: ${finding.ran ?? ""}`, `  What came back: ${finding.output ?? ""}`] : []),
  ...(finding.requirement === undefined ? [] : [`  Requirement: ${finding.requirement}`]),
];

function headOf(record: MarksRecord): string {
  const head = `Review of ${record.repository} at ${record.at}:`;
  if (record.outcome?.next === "back") return `${head} the work goes back to its builder.`;
  if (record.outcome?.next === "stopped") return `${head} stopped, and goes to the person: ${record.outcome.reasons.join("; ")}.`;
  return `${head} done, and goes to the person. What to look at stands on the page.`;
}

/** What the builder is printed of a round: no mark, no risk and no advice. */
export function printMarksRecord(record: MarksRecord): string[] {
  const weight = (finding: OpenFinding): number => (mustBeClosed(finding) ? 0 : finding.weight === "must-close" ? 1 : 2);
  const ordered = [...record.findings].sort((first, second) => weight(first) - weight(second));
  const firstly = ordered.filter((finding) => finding.weight === "must-close");
  const others = ordered.filter((finding) => finding.weight !== "must-close");
  const session = asSessionReview(record);
  const isBack = record.outcome?.next === "back";
  return [
    headOf(record),
    ...record.checks.failed.map((check) => `${check.check} failed (exit ${check.exitCode}${check.failing.length === 0 ? "" : `: ${check.failing.join(", ")}`}): ${check.command}`),
    ...(!isBack && ordered.length > 0 ? ["", "Open findings:"] : []),
    ...(isBack && firstly.length > 0 ? ["", "To be mended first:"] : []),
    ...firstly.flatMap(findingLines),
    ...(isBack && others.length > 0 ? ["", "The others:"] : []),
    ...others.flatMap(findingLines),
    ...(!isBack ? [] : ["", "Mend each, or dispute it with your reason, and ask for the review again. Leave disputes out where you dispute nothing:", againLine(record, ordered[0]?.id ?? "f1")]),
    // The last line of a findings-only print: the model, the tokens, the time and the sandbox.
    ...(session === null ? [] : ["", printReviewRecord(session).at(-1) as string]),
  ];
}

/** A record of either form as show prints it: the one named, or the last. */
export async function showReview(rootDir: string, project: string, show: true | string): Promise<{ record: string; outcome: ReviewRecord["outcome"] | MarksRecord["status"]; findings: string[] } | null> {
  const found = await readAnyReview(rootDir, project, show === true ? undefined : show);
  if (found === null) return null;
  if ("marks" in found) {
    // Work that went back is read by its builder, so its page is made only when the person asks for it.
    const page = found.marks.outcome?.next === "back" ? null : await pageOf(rootDir, project, found.name);
    return { record: found.name, outcome: found.marks.status, findings: page === null ? printMarksRecord(found.marks) : pageText(page.content) };
  }
  return { record: found.name, outcome: found.first.outcome, findings: printReviewRecord(found.first) };
}
