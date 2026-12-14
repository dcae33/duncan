import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { z } from "zod";

/**
 * The record of a review: machine data under assistant/reviews/{project}/, never tracked, one file per
 * review, written whole or not at all. A session cannot write it, so the release build can read it.
 */

export const REVIEWS_FOLDER = join("assistant", "reviews");
export const REVIEW_RECORD_FORMAT = 1;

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
  keptFiles: z.object({ folder: z.string(), files: z.array(z.string()) }),
  tokens: z.object({ input: z.number(), output: z.number() }),
  durationMs: z.number(),
  outcome: z.enum(["read", "unread", "ended-early"]),
  /** Why a session ended early. */
  reason: z.string().optional(),
  findings: z.array(findingSchema),
  /** The whole answer, for one that could not be read. */
  answer: z.string().optional(),
});

export type Finding = z.infer<typeof findingSchema>;
export type ReviewRecord = z.infer<typeof recordSchema>;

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
export async function writeReviewRecord(rootDir: string, record: ReviewRecord, name?: string): Promise<{ name: string; file: string }> {
  const folder = reviewsFolder(rootDir, record.project);
  await mkdir(folder, { recursive: true });
  const chosen = name !== undefined && !existsSync(join(folder, name)) ? name : nextRecordName(rootDir, record.project, record.at);
  const file = join(folder, chosen);
  // Written beside the file and renamed over it, so a reader never sees half of it.
  const beside = `${file}.${process.pid}.tmp`;
  await writeFile(beside, `${JSON.stringify(record, null, 1)}\n`);
  await rename(beside, file);
  return { name: chosen, file };
}

const RANK = { proven: 0, shown: 1, suspected: 2 } as const;

const asText = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/** The text between the braces that close the one opened at the start, strings taken whole; null when it does not close. */
function balancedObject(text: string, start: number): string | null {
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

function readFinding(raw: unknown, repositoryDir: string): Finding | null {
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
