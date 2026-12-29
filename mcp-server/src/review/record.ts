import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { replacePlain } from "../utils/plain-write.js";

/**
 * The record of a review: machine data under assistant/reviews/{project}/, never tracked, one file per
 * review, written whole or not at all. A session cannot write it, so the release build can read it.
 */

export const REVIEWS_FOLDER = join("assistant", "reviews");
export const REVIEW_RECORD_FORMAT = 1;
/** The record of a review with marks, a format of its own, which an engine that reads the first passes over. */
export const MARKS_RECORD_FORMAT = 2;

export const FINDING_KINDS = ["defect", "requirement-not-met"] as const;
export const CERTAINTIES = ["proven", "shown", "suspected"] as const;

const findingSchema = z.object({
  kind: z.enum(FINDING_KINDS),
  certainty: z.enum(CERTAINTIES),
  /** From the repository's top. */
  file: z.string(),
  line: z.number().int().min(0),
  wrong: z.string(),
  case: z.string(),
  ran: z.string().optional(),
  output: z.string().optional(),
  requirement: z.string().optional(),
  /** False when the file the finding names is not in the repository. */
  placed: z.boolean(),
});

const recordSchema = z.object({
  format: z.literal(REVIEW_RECORD_FORMAT),
  at: z.string(),
  project: z.string(),
  repository: z.string(),
  startCommit: z.string(),
  currentCommit: z.string(),
  /** The hash of each file of the repository as it was read. */
  state: z.record(z.string(), z.string()),
  documents: z.array(z.string()),
  model: z.string(),
  session: z.object({
    sandbox: z.enum(["sandboxed", "open"]).optional(),
    signInFound: z.string().optional(),
    refusedHosts: z.array(z.string()).default([]),
  }),
  /** The folder holding the text of the change the reviewer was given. */
  changeFolder: z.string().optional(),
  keptFiles: z.object({
    folder: z.string(),
    files: z.array(z.string()),
    /** Written by the session and no file, so not read: a line that says what stood there is kept in its place. */
    notKept: z.array(z.string()).optional(),
    /** Why the files could not be kept. */
    failed: z.string().optional(),
  }),
  tokens: z.object({ input: z.number(), output: z.number() }),
  durationMs: z.number(),
  outcome: z.enum(["read", "unread", "ended-early"]),
  /** Why a session ended early. */
  reason: z.string().optional(),
  findings: z.array(findingSchema),
  /** The whole answer, for one that could not be read. */
  answer: z.string().optional(),
});

const checkSchema = z.object({ check: z.string(), command: z.string() });

const checksSchema = z.object({
  passed: z.array(checkSchema.extend({ provenBy: z.string().optional() })),
  failed: z.array(checkSchema.extend({ exitCode: z.number(), failing: z.array(z.string()) })),
  notTried: z.array(checkSchema.extend({ why: z.string() })),
  wholeSuite: z.string().optional(),
});

export const MARKS = ["good", "small-gaps", "must-close", "not-judged", "does-not-apply"] as const;
export const PARTS = [1, 2, 3, 4, 5] as const;
export const WEIGHTS = ["must-close", "small"] as const;
/** What the risk is asked for by name. */
export const RISK_QUESTIONS = ["signInAccess", "keysSecrets", "personalData", "changedDefault", "dataLoss", "irreversible"] as const;

const commandEvidence = z.object({ ran: z.string().min(1), failed: z.boolean(), lines: z.string() });
const lineEvidence = z.object({ file: z.string().min(1), line: z.number().int().min(0), text: z.string().optional() });

/** What a mark or a requirement rests on: a command that was run, or a file and a line that was read. */
export const evidenceSchema = z.union([commandEvidence, lineEvidence]);

/** A piece of evidence as the record keeps it, with why it was struck out when it was. */
const keptEvidenceSchema = z.union([commandEvidence.extend({ struck: z.string().optional() }), lineEvidence.extend({ struck: z.string().optional() })]);

const markedFindingSchema = findingSchema.extend({ part: z.number().int().min(1).max(5), weight: z.enum(WEIGHTS) });

export const riskSchema = z.object({
  level: z.enum(["low", "high"]),
  reason: z.string().min(1),
  asked: z.record(z.enum(RISK_QUESTIONS), z.object({ yes: z.boolean(), saw: z.string() })),
});

export const SIGN_KINDS = ["sensitive-path", "agent-instructions", "packages", "build-deploy", "project-path", "check-settings", "silenced-check", "weaker-tests", "unknown-author", "local-main", "unreadable", "sensitive-page"] as const;

/** The risk as it stands: what code saw, then what the reviewer added. The project's file is kept as prints of it, never as what it holds. */
const standingRiskSchema = z.object({
  level: z.enum(["low", "high"]),
  reasons: z.array(z.string()),
  signs: z.array(z.object({ kind: z.enum(SIGN_KINDS), files: z.array(z.string()) })),
  notLooked: z.array(z.string()),
  authors: z.array(z.string()),
  projectFile: z.object({ fingerprint: z.string().nullable(), paths: z.number(), people: z.number(), entries: z.array(z.string()), changed: z.string().optional() }),
});

/** A finding with the id it keeps from the round that found it until it is gone. */
const openFindingSchema = markedFindingSchema.extend({ id: z.string() });

export const NEXT_STEPS = ["stopped", "back", "full-look", "quick-look"] as const;

/** What a reviewer's answer with marks holds beside its findings, with each mark as given and as it stands. */
const judgedSchema = z.object({
  parts: z.array(z.object({ part: z.number().int(), given: z.enum(MARKS), mark: z.enum(MARKS), why: z.string().optional(), evidence: z.array(keptEvidenceSchema) })),
  requirements: z.array(z.object({ id: z.string(), met: z.boolean(), evidence: z.array(keptEvidenceSchema) })),
  trial: z.object({ file: z.string(), broke: z.string(), command: z.string() }).optional(),
  risk: riskSchema,
  earlier: z.array(z.object({ id: z.string(), state: z.enum(["gone", "still-there"]), evidence: z.array(keptEvidenceSchema) })),
  title: z.string(),
  changed: z.string(),
  couldGoWrong: z.string(),
  unsure: z.string(),
  tries: z.array(z.string()),
  /** How many requirements rest on something run, on reading and on nothing. */
  restsOn: z.object({ run: z.number(), read: z.number(), nothing: z.number() }).optional(),
});

const marksRecordSchema = z.object({
  format: z.literal(MARKS_RECORD_FORMAT),
  at: z.string(),
  project: z.string(),
  repository: z.string(),
  /** The working copy that was checked and read, from the install's root. */
  folder: z.string(),
  /** What the rounds are counted by: the plan's file, or the spec's where there is no plan. */
  work: z.object({ plan: z.string().optional(), spec: z.string().optional(), milestone: z.string().optional() }),
  round: z.number().int().min(1),
  /** Where this round's change starts, the start the person confirmed at the first round, and where the main branch parted then or since. */
  startCommit: z.string(),
  confirmedStart: z.string(),
  mainPoint: z.string().nullable(),
  currentCommit: z.string(),
  state: z.record(z.string(), z.string()),
  documents: z.array(z.string()),
  model: z.string(),
  size: z.object({ files: z.number(), linesAdded: z.number(), linesRemoved: z.number() }),
  disputes: z.array(z.object({ id: z.string(), reason: z.string() })),
  checks: checksSchema,
  /** How the round went; "check-failed" has no session, and so none of what one leaves. */
  status: z.enum(["read", "unread", "ended-early", "check-failed"]),
  reason: z.string().optional(),
  /** Every finding open after this round, those carried over from earlier ones among them. */
  findings: z.array(openFindingSchema),
  /** Whether the change holds program code, for which reading alone does not do. */
  programCode: z.boolean().optional(),
  /** What happens next, worked out from the rest of the record. */
  outcome: z.object({ next: z.enum(NEXT_STEPS), reasons: z.array(z.string()) }).optional(),
  /** The fingerprint of the brief the session was given. */
  brief: z.string().optional(),
  /** What part 1 was to be answered for, in the words of the spec or the plan. */
  asked: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
  /** The looks of the plan's Done When, which only the person can settle. */
  looks: z.array(z.object({ outcome: z.string(), open: z.string(), see: z.string() })).optional(),
  /** Why the change starts where it does, where that is not simply the commit confirmed. */
  startNote: z.string().optional(),
  /** The commits since the plan's first claim that the change leaves out. */
  leftOut: z.object({ commits: z.number(), first: z.array(z.string()) }).optional(),
  /** Absent only in a record written before the risk was rated. */
  risk: standingRiskSchema.optional(),
  /** Present when the answer was read. */
  judged: judgedSchema.optional(),
  answer: z.string().optional(),
  session: recordSchema.shape.session.optional(),
  changeFolder: z.string().optional(),
  keptFiles: recordSchema.shape.keptFiles.optional(),
  tokens: recordSchema.shape.tokens.optional(),
  durationMs: z.number().optional(),
});

export type Finding = z.infer<typeof findingSchema>;
export type ReviewRecord = z.infer<typeof recordSchema>;
export type MarksRecord = z.infer<typeof marksRecordSchema>;
export type MarkedFinding = z.infer<typeof markedFindingSchema>;
export type OpenFinding = z.infer<typeof openFindingSchema>;
export type Outcome = NonNullable<MarksRecord["outcome"]>;
export type Judged = z.infer<typeof judgedSchema>;
export type Risk = z.infer<typeof standingRiskSchema>;
export type RiskSign = Risk["signs"][number];
export type Mark = (typeof MARKS)[number];
export type Evidence = z.infer<typeof keptEvidenceSchema>;
export type ReviewChecks = z.infer<typeof checksSchema>;
export type Work = MarksRecord["work"];

export const reviewsFolder = (rootDir: string, project: string): string => join(rootDir, REVIEWS_FOLDER, project);

/** The name a record of the time would have: the date and time first, so the files sort by when they ran, and a number after it for two in the same second. */
export function nextRecordName(rootDir: string, project: string, at: string): string {
  const stamp = at.replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  for (let number = 1; ; number += 1) {
    const name = `${stamp}-${String(number).padStart(2, "0")}.json`;
    if (!existsSync(join(reviewsFolder(rootDir, project), name))) return name;
  }
}

/** Write a record under the name given, or the next free name when none is. */
export async function writeReviewRecord(rootDir: string, record: ReviewRecord | MarksRecord, name?: string): Promise<{ name: string; file: string }> {
  const folder = reviewsFolder(rootDir, record.project);
  await mkdir(folder, { recursive: true });
  const chosen = name !== undefined && !existsSync(join(folder, name)) ? name : nextRecordName(rootDir, record.project, record.at);
  const file = join(folder, chosen);
  replacePlain(file, `${JSON.stringify(record, null, 1)}\n`);
  return { name: chosen, file };
}

const RANK = { proven: 0, shown: 1, suspected: 2 } as const;

const asText = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/** The text between the braces that close the one opened at the start, strings taken whole; null when it does not close. */
export function balancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  for (let position = start; position < text.length; position += 1) {
    const character = text[position];
    if (inString) {
      if (character === "\\") position += 1;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}" && (depth -= 1) === 0) return text.slice(start, position + 1);
  }
  return null;
}

/** The first object in the text that holds a list of findings, whatever words or fence surround it. */
function answerObject(text: string): { findings: unknown[] } | null {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    const candidate = balancedObject(text, start);
    if (candidate === null) continue;
    try {
      const parsed = JSON.parse(candidate) as { findings?: unknown };
      if (Array.isArray(parsed.findings)) return { findings: parsed.findings };
    } catch {
      // Not JSON: look at the next brace.
    }
  }
  return null;
}

/** A path as the repository names it, from its top. */
function fromTop(repositoryDir: string, file: string): string {
  return (isAbsolute(file) ? relative(repositoryDir, file) : file.replace(/^\.\//, "")).split("\\").join("/");
}

export function readFinding(raw: unknown, repositoryDir: string): Finding | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  const kind = FINDING_KINDS.find((candidate) => candidate === given.kind);
  const certainty = CERTAINTIES.find((candidate) => candidate === given.certainty);
  const file = asText(given.file);
  const wrong = asText(given.wrong);
  const where = asText(given.case);
  if (kind === undefined || certainty === undefined || file === undefined || wrong === undefined || where === undefined) return null;
  if (typeof given.line !== "number" || !Number.isInteger(given.line) || given.line < 0) return null;
  const ran = asText(given.ran);
  const output = asText(given.output);
  const requirement = asText(given.requirement);
  const path = fromTop(repositoryDir, file);
  // The word proven claims a run, so a finding that names none is shown.
  const proven = certainty === "proven" && ran !== undefined;
  return {
    kind,
    certainty: certainty === "proven" && !proven ? "shown" : certainty,
    file: path,
    line: given.line,
    wrong,
    case: where,
    ...(ran === undefined ? {} : { ran }),
    ...(output === undefined ? {} : { output }),
    ...(requirement === undefined ? {} : { requirement }),
    placed: !path.startsWith("../") && existsSync(join(repositoryDir, path)),
  };
}

export type ReadAnswer = { outcome: "read"; findings: Finding[] } | { outcome: "unread"; findings: []; answer: string };

/** The reviewer's final text read into findings; text that cannot be read in the fixed shape is kept whole and holds none. */
export function readAnswer(answer: string, repositoryDir: string): ReadAnswer {
  const unread: ReadAnswer = { outcome: "unread", findings: [], answer };
  const object = answerObject(answer);
  if (object === null) return unread;
  const findings = object.findings.map((raw) => readFinding(raw, repositoryDir));
  return findings.some((finding) => finding === null) ? unread : { outcome: "read", findings: findings as Finding[] };
}

/** The names of a project's records, oldest first. */
async function recordNames(rootDir: string, project: string): Promise<string[]> {
  try {
    return (await readdir(reviewsFolder(rootDir, project))).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

async function readRecordFile(rootDir: string, project: string, name: string): Promise<ReviewRecord | null> {
  try {
    const checked = recordSchema.safeParse(JSON.parse(await readFile(join(reviewsFolder(rootDir, project), name), "utf-8")));
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

/** One record by its name, with or without .json; none when there is no such file or it does not parse. */
export async function readReviewRecord(rootDir: string, project: string, name: string): Promise<ReviewRecord | null> {
  const file = name.endsWith(".json") ? name : `${name}.json`;
  return basename(file) === file ? readRecordFile(rootDir, project, file) : null;
}

/** The last record of a project that parses; one that does not counts as none. */
export async function readLastReviewRecord(rootDir: string, project: string): Promise<{ name: string; record: ReviewRecord } | null> {
  for (const name of (await recordNames(rootDir, project)).reverse()) {
    const record = await readRecordFile(rootDir, project, name);
    if (record !== null) return { name, record };
  }
  return null;
}

async function readMarksRecordFile(rootDir: string, project: string, name: string): Promise<MarksRecord | null> {
  try {
    const checked = marksRecordSchema.safeParse(JSON.parse(await readFile(join(reviewsFolder(rootDir, project), name), "utf-8")));
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
}

/** Where the person's answer to a record's page is kept, under a name the listing of records does not take. */
export const keptAnswerFile = (rootDir: string, project: string, name: string): string => join(reviewsFolder(rootDir, project), name.replace(/\.json$/, ".answer"));

export const recordStem = (name: string): string => name.replace(/\.json$/, "");

/** A work named by the file of its plan or spec, where that is a plain name. */
export function workName({ plan, spec }: Work): string {
  const name = (plan ?? spec ?? "").replace(/\.md$/, "");
  return /^[A-Za-z0-9._-]+$/.test(name) ? name : plan === undefined ? "a spec" : "a plan";
}

/** The records with marks of a project, oldest first. */
export async function marksRecords(rootDir: string, project: string): Promise<{ name: string; record: MarksRecord }[]> {
  const records: { name: string; record: MarksRecord }[] = [];
  for (const name of await recordNames(rootDir, project)) {
    const record = await readMarksRecordFile(rootDir, project, name);
    if (record !== null) records.push({ name, record });
  }
  return records;
}

/** A work with a plan is known by the plan's file or its milestone, so another date in the name is the same work; without one, by its spec and repository. */
export const isSameWork = (record: MarksRecord, work: Work, repository: string): boolean => {
  if (work.plan === undefined) return record.work.plan === undefined && record.work.spec === work.spec && record.repository === repository;
  return record.work.plan === work.plan || (work.milestone !== undefined && record.work.milestone === work.milestone);
};

/** The rounds of a work since the person last answered, oldest first. */
export async function workRounds(rootDir: string, project: string, work: Work, repository: string): Promise<{ name: string; record: MarksRecord }[]> {
  const rounds: { name: string; record: MarksRecord }[] = [];
  for (const entry of await marksRecords(rootDir, project)) {
    if (!isSameWork(entry.record, work, repository)) continue;
    rounds.push(entry);
    if (existsSync(keptAnswerFile(rootDir, project, entry.name))) rounds.length = 0;
  }
  return rounds;
}

/** The rounds of one record's work that led to it, itself the last, also once it was answered. */
export async function roundsUpTo(rootDir: string, project: string, name: string): Promise<{ name: string; record: MarksRecord }[]> {
  const records = await marksRecords(rootDir, project);
  const target = records.find((entry) => entry.name === name);
  if (target === undefined) return [];
  const rounds: { name: string; record: MarksRecord }[] = [];
  for (const entry of records) {
    if (!isSameWork(entry.record, target.record.work, target.record.repository)) continue;
    rounds.push(entry);
    if (entry.name === name) break;
    if (existsSync(keptAnswerFile(rootDir, project, entry.name))) rounds.length = 0;
  }
  return rounds;
}

/** A round that had a session, in the shape of a findings-only record, for what reads the two alike. */
export function asSessionReview(record: MarksRecord): ReviewRecord | null {
  if (record.status === "check-failed" || record.session === undefined || record.keptFiles === undefined || record.tokens === undefined) return null;
  return {
    format: REVIEW_RECORD_FORMAT,
    at: record.at,
    project: record.project,
    repository: record.repository,
    startCommit: record.startCommit,
    currentCommit: record.currentCommit,
    state: record.state,
    documents: record.documents,
    model: record.model,
    session: record.session,
    ...(record.changeFolder === undefined ? {} : { changeFolder: record.changeFolder }),
    keptFiles: record.keptFiles,
    tokens: record.tokens,
    durationMs: record.durationMs ?? 0,
    outcome: record.status,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    findings: record.findings,
    ...(record.answer === undefined ? {} : { answer: record.answer }),
  };
}

/** One record of either form by its name, or the last that parses. */
export async function readAnyReview(rootDir: string, project: string, asked?: string): Promise<{ name: string; first: ReviewRecord } | { name: string; marks: MarksRecord } | null> {
  const wanted = asked === undefined || asked.endsWith(".json") ? asked : `${asked}.json`;
  const names = wanted === undefined ? (await recordNames(rootDir, project)).reverse() : basename(wanted) === wanted ? [wanted] : [];
  for (const name of names) {
    const first = await readRecordFile(rootDir, project, name);
    if (first !== null) return { name: asked ?? name, first };
    const marks = await readMarksRecordFile(rootDir, project, name);
    if (marks !== null) return { name: asked ?? name, marks };
  }
  return null;
}

/** The last review that had a session, of either form: a round stopped by a check does not hide it. */
export async function readLastSessionReview(rootDir: string, project: string): Promise<{ name: string; record: ReviewRecord } | null> {
  for (const name of (await recordNames(rootDir, project)).reverse()) {
    const first = await readRecordFile(rootDir, project, name);
    if (first !== null) return { name, record: first };
    const marks = await readMarksRecordFile(rootDir, project, name);
    const record = marks === null ? null : asSessionReview(marks);
    if (record !== null) return { name, record };
  }
  return null;
}

/** The lines that print a record for a person: the proven findings first, then the shown, then the suspected. */
export function printReviewRecord(record: ReviewRecord): string[] {
  const lines = [`Review of ${record.repository} at ${record.at}: ${record.outcome === "ended-early" ? `ended early, ${record.reason ?? "no reason given"}` : record.outcome === "unread" ? "the answer could not be read in its fixed shape and is kept whole in the record" : `${record.findings.length} findings`}`];
  const ordered = [...record.findings].sort((first, second) => RANK[first.certainty] - RANK[second.certainty]);
  for (const finding of ordered) {
    lines.push(
      "",
      `${finding.certainty}, ${finding.kind}: ${finding.file}:${finding.line}${finding.placed ? "" : " (not placed: the repository does not hold this file)"}`,
      `  What goes wrong: ${finding.wrong}`,
      `  The case: ${finding.case}`,
      ...(finding.certainty === "proven" ? [`  What was run: ${finding.ran ?? ""}`, `  What came back: ${finding.output ?? ""}`] : []),
      ...(finding.requirement === undefined ? [] : [`  Requirement: ${finding.requirement}`]),
    );
  }
  const seconds = Math.round(record.durationMs / 1000);
  lines.push("", `Model ${record.model}, ${record.tokens.input} tokens in and ${record.tokens.output} out, ${seconds} seconds, session ${record.session.sandbox ?? "not started"}`);
  return lines;
}
