import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parse as parseYaml, parseDocument, type Node } from "yaml";
import { RULES_FOLDER } from "./load.js";
import { ruleOf, type GroupRule } from "./move-group.js";
import { CORE_FILE } from "./sheet.js";

/**
 * What the keeping of a group writes into a workspace, worked out in full before the first file is
 * touched: the records, the core rules and the conventions without the lines that moved, and each
 * memory file without the trigger of its reminder. Every other byte of those files stays.
 */

export const MEMORY = "memory";
export const CONVENTIONS = "conventions.md";
export const CORE_PATH = join(MEMORY, CORE_FILE);

/** A file as it is and as it will be, from the workspace's folder; undefined where there is none. */
export interface FileChange {
  file: string;
  was: string | undefined;
  now: string | undefined;
}

/** A move as it is written down while it runs, with both versions of each file. */
export interface Underway {
  workspace: string;
  group: string;
  startedAt: string;
  /** The report it commits, which says whether it got that far. */
  report: string;
  changes: FileChange[];
}

/** Where that stands, from the root; machine data, there only while a move runs or after one stopped halfway. */
export const UNDERWAY_FILE = "assistant/rules/move-underway.json";

/** Why a rule cannot be taken out of its file, or a record not be written, with the file named. */
export class MoveFault extends Error {}

export const textMark = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

export function readOrNone(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8");
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/** The refusal of a note that cannot be trusted: nothing is put back from it and nothing is kept. */
export function noteRefusal(reason: string): MoveFault {
  return new MoveFault(
    `The note of a move that stopped halfway, ${UNDERWAY_FILE}, ${reason}. Nothing was put back and nothing was kept. The person reads the note: if the move was their own, they give each file the text it had before and remove the note; if not, they remove the note. Then they run the command again. The person does this, since an agent cannot change or remove the note.`,
  );
}

const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrAbsent = (value: unknown): boolean => value === undefined || isText(value);
const isChange = (value: unknown): boolean => {
  const change = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return isText(change.file) && isTextOrAbsent(change.was) && isTextOrAbsent(change.now);
};

/** Why what the note holds is no note, or nothing when it is one. */
function shapeFault(note: unknown, now: Date): string | undefined {
  const { workspace, group, startedAt, report, changes } = (typeof note === "object" && note !== null ? note : {}) as Record<string, unknown>;
  if (![workspace, group, startedAt, report].every(isText) || !Array.isArray(changes) || changes.length === 0 || !changes.every(isChange)) return "it has another shape";
  const started = Date.parse(startedAt as string);
  if (Number.isNaN(started)) return "its start time is no time";
  if (started > now.getTime()) return "its start time lies ahead of now";
  return undefined;
}

/** The note of a move under way, nothing when there is none, or its refusal when it cannot be read as one. */
export function underwayMove(rootDir: string, now = new Date()): Underway | undefined {
  let text: string | undefined;
  try {
    text = readOrNone(join(rootDir, UNDERWAY_FILE));
  } catch (error) {
    throw noteRefusal(`cannot be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
  if (text === undefined) return undefined;
  let note: unknown;
  try {
    note = JSON.parse(text);
  } catch {
    throw noteRefusal("cannot be read: it is not JSON");
  }
  const fault = shapeFault(note, now);
  if (fault !== undefined) throw noteRefusal(`cannot be read: ${fault}`);
  return note as Underway;
}

const RECORDS = join(MEMORY, RULES_FOLDER);
export const isRecordFile = (file: string): boolean => file.startsWith(`${RECORDS}/`);

const LIST_MARK = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** A line as a rule states it, without the mark of a list. */
export const plainLine = (line: string): string => line.replace(LIST_MARK, "").trim();
export const isBullet = (line: string): boolean => LIST_MARK.test(line) && plainLine(line) !== "";
const isHeading = (line: string): boolean => line.startsWith("#");
const isBlank = (line: string): boolean => line.trim() === "";
const indentOf = (line: string): number => line.length - line.trimStart().length;

/** A text's lines, each with its own line end, so that what is left is left to the byte. */
const wholeLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

const withoutCoreLine = (text: string, line: string): string =>
  wholeLines(text).filter((each) => isHeading(each) || plainLine(each) !== line).join("");

/** A text without a statement and the lines below it that belong to it, and those lines. */
function withoutStatement(text: string, line: string): { left: string; below: string[] } {
  const lines = wholeLines(text);
  const left: string[] = [];
  const below: string[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    if (isHeading(lines[at]) || plainLine(lines[at]) !== line) {
      left.push(lines[at]);
      continue;
    }
    const indent = indentOf(lines[at]);
    const belongs = (next: number): boolean => {
      if (next >= lines.length || isHeading(lines[next])) return false;
      if (isBlank(lines[next])) return next + 1 < lines.length && !isBlank(lines[next + 1]) && indentOf(lines[next + 1]) > indent;
      return indentOf(lines[next]) > indent || (!isBullet(lines[next]) && !isBlank(lines[next - 1]));
    };
    while (belongs(at + 1)) {
      at += 1;
      if (!isBlank(lines[at])) below.push(lines[at].trim());
    }
  }
  return { left: left.join(""), below };
}

/** A memory file without the trigger of its reminder, cut out by its place in the text; checked to say all the rest as before. */
function withoutTrigger(text: string, file: string): string {
  const source = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const start = text.indexOf("\n") + 1;
  const metadata = parseDocument(source).get("metadata");
  const trigger = isMap<Node, Node>(metadata) ? metadata.items.find(({ key: name }) => isScalar(name) && name.value === "triggers") : undefined;
  const [from, to] = [trigger?.key.range?.[0], trigger?.value?.range?.[2]];
  if (from === undefined || to === undefined) throw new MoveFault(`${file} has no trigger that can be taken out.`);
  const left = `${source.slice(0, source.lastIndexOf("\n", from - 1) + 1)}${source.slice(to)}`.replace(/\r?\n$/, "");
  const before = parseYaml(source) as { metadata: Record<string, unknown> };
  const rest = { ...before, metadata: Object.fromEntries(Object.entries(before.metadata).filter(([field]) => field !== "triggers")) };
  let after: unknown;
  try {
    after = parseYaml(left);
  } catch {
    after = undefined;
  }
  if (!isDeepStrictEqual(after, rest)) throw new MoveFault(`The trigger of ${file} cannot be taken out by itself: it has to stand on lines of its own under metadata.`);
  return `${text.slice(0, start)}${left}${text.slice(start + source.length)}`;
}

/** A statement taken out of the conventions, when nothing that belongs to it would be lost. */
function withoutConvention(text: string, { line, records = [], gone }: GroupRule): string {
  if (isHeading(line)) throw new MoveFault(`"${line}" (${CONVENTIONS}) is a heading: name a line below it.`);
  const { left, below } = withoutStatement(text, line);
  const lost = below.find((each) => !records.some((record) => record.includes(each)));
  if (lost !== undefined) throw new MoveFault(`"${line}" (${CONVENTIONS}) has lines below it that would go with it: ${gone === undefined ? `no record holds "${lost}". Put them into the text of a record` : `"${lost}" is one of them. Take them out first, or let the line stay`}.`);
  return left;
}

/** All that the keeping of these rules changes in a workspace's folder; the records first, so that a stop between two files leaves no rule without its place. */
export function changesOf(rules: GroupRule[], folder: string): FileChange[] {
  const records = rules.flatMap(({ records: texts = [] }) => texts.map((now) => ({ file: join(RECORDS, `${ruleOf(now).name}.md`), was: undefined, now })));
  for (const { file } of records) if (readOrNone(join(folder, file)) !== undefined) throw new MoveFault(`${file} is there already.`);

  const changed = new Map<string, FileChange & { now: string }>();
  const change = (file: string, make: (text: string) => string): void => {
    const was = changed.get(file)?.was ?? readOrNone(join(folder, file));
    if (was === undefined) throw new MoveFault(`${file} is gone.`);
    changed.set(file, { file, was, now: make(changed.get(file)?.now ?? was) });
  };
  for (const rule of rules) {
    if (rule.stays !== undefined) continue;
    if (rule.origin === "reminder") change(rule.file, (text) => withoutTrigger(text, rule.file));
    else if (rule.file === CORE_PATH) change(rule.file, (text) => withoutCoreLine(text, rule.line));
    else if (rule.file === CONVENTIONS) change(rule.file, (text) => withoutConvention(text, rule));
  }
  return [...records, ...changed.values()];
}
