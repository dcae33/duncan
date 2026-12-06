import { appendJsonLine, readJsonLines } from "../utils/jsonl-store.js";

/**
 * Append-only questions store — a memory of what the repo gets asked.
 *
 * The corpus's questions were written by the machinery's authors; the operator's real questions
 * vanished with each session. This store keeps them: one JSON object per line at
 * assistant/activity/questions.jsonl (personal, gitignored by the /assistant/activity/ rule),
 * filled from two capture points — the query-graph command logging what it answers, and the
 * wrap-up playbook recording the session's conversational questions with a judgement of how well
 * they were served.
 *
 * Its readers are the knowledge base's gap query below, which tells the steward's maintain pass
 * which questions the pages could not answer, and the eval-mine funnel it was designed for — real
 * usage becoming draft eval rows through the same approval path plan-drift events take today.
 *
 * The knowledge fields (sourceKind, gap, closesGap) are optional, so the schema version stays 1:
 * records written before them parse unchanged, and a steward's record keeps the wrap-up source and
 * says answeredBy steward, so an older reader of the same store keeps accepting it.
 *
 * The postures are the shared JSONL ones (utils/jsonl-store.ts), which matter here for a reason
 * of this store's own: capture rides on a command that was answering a question, and losing the
 * record of the question must never cost the answer.
 */

/** Store home relative to the repo root; personal + gitignored. */
export const QUESTIONS_PATH = "assistant/activity/questions.jsonl";

/** Question-schema version, stamped on every appended record. */
export const QUESTIONS_SCHEMA_VERSION = 1;

/** Where a record came from: the graph command answering, or wrap-up harvesting the session. */
export type QuestionSource = "query-graph" | "wrap-up";

/** How well a question was served, judged at wrap-up; the graph path does not self-grade. */
export type QuestionQuality = "good" | "partial" | "poor" | "unanswered";

/** Where an answer came from: a knowledge page, the code itself, or nowhere. */
export type QuestionSourceKind = "knowledge" | "code" | "none";
export const QUESTION_SOURCE_KINDS: readonly QuestionSourceKind[] = ["knowledge", "code", "none"];

export interface QuestionRecord {
  /** Schema version. */
  v: number;
  /** ISO timestamp the question was recorded. */
  ts: string;
  /** The question, verbatim — lazy phrasing included; the phrasing IS the data. */
  question: string;
  /** Capture point (see QuestionSource). */
  source: QuestionSource;
  /** Project anchor, when the question had one. */
  project?: string;
  /** query-graph capture: how many facts the answer showed. */
  matched?: number;
  /** query-graph capture: how many facts the walk found in total. */
  total?: number;
  /** What answered it — query-graph, digest, catchup, files, none, or whatever served it. */
  answeredBy?: string;
  /** Wrap-up's honest judgement of the answer. */
  quality?: QuestionQuality;
  /** Anything worth remembering about the ask or the answer. */
  note?: string;
  /** Where the answer came from (see QuestionSourceKind). */
  sourceKind?: QuestionSourceKind;
  /** True when the ask filed a gap for the knowledge base's maintain pass. */
  gap?: boolean;
  /** The ts of an earlier gap record of the same project this answer now resolves. */
  closesGap?: string;
}

/** A record as supplied by a caller — the schema version is stamped on append. */
export type QuestionRecordInput = Omit<QuestionRecord, "v">;

export interface QuestionsReadResult {
  questions: QuestionRecord[];
  /** Count of non-blank lines that failed to parse as a valid record. */
  skipped: number;
}

/**
 * Append one question, stamping the schema version. Best-effort by the shared posture; the
 * query-graph seam ignores the result on purpose.
 */
export async function appendQuestion(
  storePath: string,
  record: QuestionRecordInput,
): Promise<boolean> {
  const stamped: QuestionRecord = { v: QUESTIONS_SCHEMA_VERSION, ...record };
  return appendJsonLine(storePath, stamped);
}

/** A line parses to a usable record only if it carries the required anchors. */
function isValidQuestion(value: unknown): value is QuestionRecord {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.ts === "string" &&
    typeof candidate.question === "string" &&
    (candidate.source === "query-graph" || candidate.source === "wrap-up")
  );
}

/** Read every question asked, tolerantly; a missing file means nothing has been asked yet. */
export async function readQuestions(storePath: string): Promise<QuestionsReadResult> {
  const { records, skipped } = await readJsonLines(storePath, isValidQuestion);
  return { questions: records, skipped };
}

/**
 * The open gaps: records with a project that the knowledge base did not answer (flagged as a gap,
 * answered from code or not at all, or judged unanswered) and that no later record of the same
 * project closes by naming their ts in closesGap. Store order is append order, so "later" is
 * "further down the file".
 */
export function openGaps(
  questions: readonly QuestionRecord[],
  filters: { project?: string; since?: string } = {},
): QuestionRecord[] {
  const isGap = (record: QuestionRecord): boolean =>
    record.gap === true || record.sourceKind === "code" || record.sourceKind === "none" || record.quality === "unanswered";
  return questions.filter((record, at) => {
    if (typeof record.project !== "string" || record.project === "" || !isGap(record)) return false;
    if (filters.project !== undefined && record.project !== filters.project) return false;
    if (filters.since !== undefined && record.ts.slice(0, 10) < filters.since) return false;
    return !questions.some(
      (later, laterAt) => laterAt > at && later.project === record.project && later.closesGap === record.ts,
    );
  });
}

export interface ProjectGaps {
  project: string;
  count: number;
  gaps: Array<Pick<QuestionRecord, "ts" | "question" | "sourceKind" | "quality" | "note">>;
}

/** Open gaps grouped by project, projects in name order and gaps in store order. */
export function gapsByProject(gaps: readonly QuestionRecord[]): ProjectGaps[] {
  const grouped = new Map<string, ProjectGaps>();
  for (const record of gaps) {
    const project = record.project as string;
    if (!grouped.has(project)) grouped.set(project, { project, count: 0, gaps: [] });
    const entry = grouped.get(project)!;
    entry.count += 1;
    entry.gaps.push({
      ts: record.ts,
      question: record.question,
      ...(record.sourceKind === undefined ? {} : { sourceKind: record.sourceKind }),
      ...(record.quality === undefined ? {} : { quality: record.quality }),
      ...(record.note === undefined ? {} : { note: record.note }),
    });
  }
  return [...grouped.values()].sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
}
