import { resolve } from "node:path";
import { z } from "zod";
import type { Change, ChangedFile, ChangeLine } from "../utils/repository-change.js";

export const MOST_STOPS = 7;

const required = z
  .string({ error: (issue) => (issue.input === undefined ? "is missing" : "must be text") })
  .trim()
  .min(1, "is empty");
const lineNumber = z.number({ error: "must be a line number" }).int("must be a whole number").min(1, "must be 1 or more");

const noteSchema = z.strictObject({ line: lineNumber, say: required });
const pieceSchema = z.strictObject({
  repository: required.optional(),
  file: required,
  from: lineNumber,
  to: lineNumber,
  notes: z.array(noteSchema).optional(),
  leftOut: required.optional(),
});
const stopSchema = z.strictObject({
  title: required,
  before: required,
  now: required,
  code: z.array(pieceSchema, { error: "is missing" }).min(1, "needs at least one piece of code"),
});
const repositorySchema = z.strictObject({ folder: required, from: required, to: required.optional() });
const givenSchema = z.strictObject({
  project: required,
  name: required.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be kebab-case"),
  title: required,
  lead: required,
  repositories: z.array(repositorySchema, { error: "is missing" }).min(1, "needs at least one repository"),
  stops: z
    .array(stopSchema, { error: "is missing" })
    .min(1, "needs at least one stop")
    .max(MOST_STOPS, `has more than ${MOST_STOPS} stops`),
});

export type Given = z.infer<typeof givenSchema>;
export type GivenStop = z.infer<typeof stopSchema>;
export type GivenPiece = z.infer<typeof pieceSchema>;

function describePath(path: PropertyKey[], stops: unknown): string {
  const [first, second, ...rest] = path;
  if (first === "stops" && typeof second === "number") {
    const title = (Array.isArray(stops) ? (stops[second] as { title?: unknown } | undefined)?.title : undefined) as unknown;
    const label = `stop ${second + 1}${typeof title === "string" && title.trim() !== "" ? ` "${title}"` : ""}`;
    return rest.length === 0 ? label : `${label}, ${rest.map(String).join(" ")}`;
  }
  return path.map(String).join(" ");
}

/** The input's shape, checked first: every problem at once, each naming its stop. */
export function parseGiven(raw: unknown): { given: Given } | { problems: string[] } {
  const result = givenSchema.safeParse(raw);
  if (result.success) return { given: result.data };
  const stops = typeof raw === "object" && raw !== null ? (raw as { stops?: unknown }).stops : undefined;
  return {
    problems: result.error.issues.map((issue) => {
      const where = describePath(issue.path, stops);
      const keys = issue.code === "unrecognized_keys" ? `has unknown ${issue.keys.length === 1 ? "field" : "fields"} ${issue.keys.join(", ")}` : null;
      return where === "" ? (keys ?? issue.message) : `${where} ${keys ?? issue.message}`;
    }),
  };
}

/** Where a line sits for a piece: its own number, or for a removed line the number of the line that follows it. */
function positions(file: ChangedFile): number[] {
  const own = (line: ChangeLine): number | null => (file.status === "deleted" ? line.before : line.after);
  const numbers = file.lines.map(own);
  let next = numbers.reduce<number>((largest, number) => Math.max(largest, number ?? 0), 0) + 1;
  const result: number[] = new Array(file.lines.length);
  for (let at = file.lines.length - 1; at >= 0; at--) {
    next = numbers[at] ?? next;
    result[at] = next;
  }
  return result;
}

export interface PieceView {
  lines: ChangeLine[];
  /** Where each shown line sits in the file's own lines. */
  indices: number[];
  /** The number the piece's lines carry: after the change, or before it for a removed file. */
  numberOf: (line: ChangeLine) => number | null;
  changedShown: number;
}

/** The lines of a file a piece shows, in order, with the removed lines that sit among them. */
export function pieceView(file: ChangedFile, from: number, to: number): PieceView {
  const place = positions(file);
  const byBefore = file.status === "deleted";
  const indices = file.lines.map((_, at) => at).filter((at) => place[at] >= from && place[at] <= to);
  const lines = indices.map((at) => file.lines[at]);
  return {
    lines,
    indices,
    numberOf: (line) => (byBefore ? line.before : line.after),
    changedShown: lines.filter((line) => line.kind !== "unchanged").length,
  };
}

const TASK = /(?<![\w.])P\d+\.\d+(?!\w|\.\d)/;
const REQUIREMENT = /(?<![\w-])FR-\d+(?![\w-])/;
const CRITERION = /(?<![\w-])SC-\d+(?![\w-])/;

const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Words naming a task, requirement, criterion or milestone by identifier; text between backticks is code and is left alone. */
export function identifiersIn(text: string, milestoneNames: string[]): string[] {
  const prose = text.replace(/`[^`]*`/g, " ");
  const found: string[] = [];
  for (const pattern of [TASK, REQUIREMENT, CRITERION]) {
    const match = pattern.exec(prose);
    if (match !== null) found.push(match[0]);
  }
  // A one-word name reads as ordinary prose, so only a name written as an identifier counts.
  for (const name of milestoneNames.filter((candidate) => /[-\d]/.test(candidate))) {
    if (new RegExp(`(?<![\\w-])${escapePattern(name)}(?![\\w-])`).test(prose)) found.push(name);
  }
  return found;
}

/** The input against the change that was read; every problem at once, each naming its stop. */
export function checkGiven(given: Given, changes: Change[], milestoneNames: string[]): string[] {
  const problems: string[] = [];
  const reader = (where: string, field: string, text: string | undefined): void => {
    if (text === undefined) return;
    for (const identifier of identifiersIn(text, milestoneNames)) {
      problems.push(`${where}: ${field} names "${identifier}" by its identifier; say what it is instead`);
    }
  };
  reader("page", "the title", given.title);
  reader("page", "the lead", given.lead);
  const folders = given.repositories.map((repository) => resolve(repository.folder));
  given.stops.forEach((stop, stopAt) => {
    const where = `stop ${stopAt + 1} "${stop.title}"`;
    reader(where, "the title", stop.title);
    reader(where, "before", stop.before);
    reader(where, "now", stop.now);
    stop.code.forEach((piece, pieceAt) => {
      const place = `${where}, piece ${pieceAt + 1}`;
      reader(place, "the sentence on the lines left out", piece.leftOut);
      piece.notes?.forEach((note) => reader(place, `the note on line ${note.line}`, note.say));
      let repositoryAt = 0;
      if (piece.repository !== undefined) {
        repositoryAt = folders.indexOf(resolve(piece.repository));
        if (repositoryAt < 0) return void problems.push(`${place}: repository ${piece.repository} is not one of the page's repositories`);
      } else if (given.repositories.length > 1) {
        return void problems.push(`${place}: names no repository, and the page has ${given.repositories.length}`);
      }
      const file = changes[repositoryAt]?.files.find((candidate) => candidate.path === piece.file);
      if (file === undefined) return void problems.push(`${place}: ${piece.file} is not in the change`);
      if (piece.to < piece.from) return void problems.push(`${place}: the last line ${piece.to} comes before the first ${piece.from}`);
      const view = pieceView(file, piece.from, piece.to);
      if (view.changedShown === 0) {
        return void problems.push(`${place}: lines ${piece.from} to ${piece.to} of ${piece.file} hold no changed line`);
      }
      const shown = new Set(view.lines.map(view.numberOf).filter((number): number is number => number !== null));
      for (const note of piece.notes ?? []) {
        if (!shown.has(note.line)) problems.push(`${place}: the note on line ${note.line} is on a line the piece does not show`);
      }
    });
  });
  return problems;
}
