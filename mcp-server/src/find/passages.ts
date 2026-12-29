import { existsSync, readdirSync, type Dirent } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { KNOWLEDGE_DIR, TEMPLATE_FILE } from "../knowledge/layout.js";
import { oldestVerified, parsePage } from "../knowledge/page.js";
import type { WorkspaceFolder } from "../workspaces/resolve.js";
import { readInstallText } from "../utils/plain-read.js";

/** The records of an instance cut into passages: a numbered decision, a section, or a bullet or paragraph of a long section, each with the heading it stands under. */

export type PassageKind = "decision" | "knowledge" | "memory" | "convention" | "area" | "project" | "roadmap" | "spec" | "todo" | "summary" | "research" | "note" | "skill" | "rule" | "guide" | "now" | "history" | "later";

/** A record's file with what every passage of it shares. */
export interface RecordFile {
  /** Relative to the root, forward slashes. */
  file: string;
  kind: PassageKind;
  project?: string;
  workspace?: string;
  boundary?: string;
  /** For a project with shared pages alone: whether it lies in the repository or in the workspace. */
  shared?: true;
  own?: true;
  text: string;
}

export interface SkillNote {
  name: string;
  description: string;
  file: string;
}

export interface FindPlaces {
  rootDir: string;
  projectsDir: string;
  workspaces?: readonly WorkspaceFolder[];
  /** The skills in force; read only when a question is asked. */
  skills?: () => Promise<readonly SkillNote[]>;
  /** The engine's folder, whose rules and guides are searched beside the records. */
  engineDir?: string;
}

export interface CutPassage {
  record: RecordFile;
  line: number;
  /** The headings it stands under, the file's title first. */
  headings: string[];
  text: string;
  date?: string;
  /** The number of a numbered decision. */
  number?: number;
  /** Other names the passage is asked for by. */
  aliases: string[];
}

interface Place {
  path: string;
  kind: PassageKind;
}

const PROJECT_PLACES: readonly Place[] = [
  { path: KNOWLEDGE_DIR, kind: "knowledge" },
  { path: "decisions", kind: "decision" },
  { path: "specs", kind: "spec" },
  { path: join("state", "notes"), kind: "note" },
  { path: "research", kind: "research" },
  { path: "project.md", kind: "project" },
  { path: "roadmap.md", kind: "roadmap" },
  { path: "todos.md", kind: "todo" },
  { path: "summary.md", kind: "summary" },
  { path: "summary-archive.md", kind: "summary" },
];

/** The record history-move leaves of its last move. */
const LAST_MOVE = ".last-move.json";

/** Searched only in a project that has a page of now, so that one without it is answered as before. */
const PAGE_PLACES: readonly Place[] = [
  { path: "now.md", kind: "now" },
  { path: "later.md", kind: "later" },
  { path: "history", kind: "history" },
];

/** The line the move writes above each piece of a history. */
const MOVED_FROM = /^> From .+, moved \d{4}-\d{2}-\d{2}$/;

const WORKSPACE_PLACES: readonly Place[] = [
  { path: "memory", kind: "memory" },
  { path: "areas", kind: "area" },
  { path: "decisions", kind: "decision" },
  { path: "conventions.md", kind: "convention" },
];

/** What the engine says of its own working. */
const ENGINE_PLACES: readonly Place[] = [
  { path: join("domains", "it", "agent-rules.md"), kind: "rule" },
  { path: join("docs", "guides"), kind: "guide" },
];

export const enginePlaces = (engineDir: string | undefined): SearchedPlace[] => (engineDir === undefined ? [] : ENGINE_PLACES.map(({ path, kind }) => ({ path: join(engineDir, path), kind })));

export const isOfEngine = ({ record }: CutPassage): boolean => record.kind === "rule" || record.kind === "guide";

/** The memory index repeats the titles of its files, and the template of a page holds only instructions. */
const NOT_A_RECORD = new Set(["MEMORY.md", TEMPLATE_FILE]);

function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** The markdown files at a path, itself or below it, without archives and hidden folders. */
function markdownAt(path: string, isFlat = false): string[] {
  if (path.endsWith(".md")) return [path];
  return entriesOf(path).flatMap((entry) => {
    if (/^[_.]/.test(entry.name) || NOT_A_RECORD.has(entry.name) || entry.name === "node_modules") return [];
    if (entry.isDirectory()) return isFlat ? [] : markdownAt(join(path, entry.name));
    return entry.name.endsWith(".md") ? [join(path, entry.name)] : [];
  });
}

/** A folder or file to search, with the labels of what lies in it. */
export interface SearchedPlace {
  path: string;
  kind: PassageKind;
  project?: string;
  workspace?: string;
  boundary?: string;
  shared?: true;
  own?: true;
  /** The folders below are not searched. */
  isFlat?: true;
  /** Files below the path that count elsewhere. */
  passedOver?: ReadonlySet<string>;
}

/** Every place find reads: one project's with its own workspace's when a project is named, else all of them. */
export function searchedPlaces(places: FindPlaces, only?: { project: string; projectsDir: string }): SearchedPlace[] {
  const workspaces = places.workspaces?.length ? places.workspaces : [{ name: undefined, projectsDir: places.projectsDir, personalDir: join(places.rootDir, "assistant"), boundary: undefined }];
  return workspaces
    .filter((workspace) => only === undefined || workspace.projectsDir === only.projectsDir)
    .flatMap((workspace) => {
      const labels = { ...(workspace.name === undefined ? {} : { workspace: workspace.name }), ...(workspace.boundary === undefined ? {} : { boundary: workspace.boundary }) };
      const projects = only === undefined ? entriesOf(workspace.projectsDir).filter((entry) => !entry.name.startsWith(".") && !entry.isFile()).map((entry) => entry.name) : [only.project];
      const personalDir = workspace.personalDir;
      return [
        ...projects.flatMap((project) => {
          const folder = join(workspace.projectsDir, project);
          // What history-move took out stays findable, with the page or without.
          const own = existsSync(join(folder, "now.md"))
            ? [...PROJECT_PLACES, ...PAGE_PLACES]
            : existsSync(join(folder, "history", LAST_MOVE))
              ? [...PROJECT_PLACES, ...PAGE_PLACES.filter(({ kind }) => kind === "history")]
              : PROJECT_PLACES;
          return own.map(({ path, kind }) => ({ path: join(folder, path), kind, project, ...labels }));
        }),
        ...(personalDir === undefined ? [] : WORKSPACE_PLACES.map(({ path, kind }) => ({ path: join(personalDir, path), kind, ...labels }))),
      ];
    });
}

export const fromRoot = (rootDir: string, path: string): string => relative(rootDir, path).split(sep).join("/");

export function* recordsAt(rootDir: string, places: readonly SearchedPlace[]): Generator<RecordFile> {
  for (const { path, isFlat, passedOver, ...labels } of places) {
    for (const file of markdownAt(path, isFlat)) {
      if (passedOver?.has(file)) continue;
      let text: string;
      try {
        text = readInstallText(file);
      } catch {
        continue;
      }
      yield { file: fromRoot(rootDir, file), text, ...labels };
    }
  }
}

const DAY = /\b(\d{4}-\d{2}-\d{2})\b/;
const DATED_FIELD = /^\*\*(?:Date|Completed|Created|Updated)\*\*:.*?(\d{4}-\d{2}-\d{2})/m;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const NUMBERED = /^(\d+)\.\s/;
const BULLET = /^[-*]\s/;
const TABLE_ROW = /^\|/;
const FENCE = /^\s*(?:```|~~~)/;
/** The two that are asked of every line of the records look at a letter before they run a pattern. */
const isFence = (line: string): boolean => (line.includes("```") || line.includes("~~~")) && FENCE.test(line);
const isBlank = (line: string): boolean => line === "" || (line.charCodeAt(0) <= 32 && line.trim() === "");

/** A section longer than this is given by its bullets and paragraphs, so that an answer is not a page. */
const WHOLE_SECTION = 1200;
/** Neighbouring blocks of a long section stay together up to this, so that a lead stays with its list. */
const TOGETHER = 500;
/** Where a numbered decision says who took it and when. */
const DECISION_LEAD = 400;

interface Block {
  line: number;
  lines: string[];
  number?: number;
}

const textOf = (lines: readonly string[]): string => lines.join("\n").trim();
const lengthOf = (block: Block): number => block.lines.reduce((sum, line) => sum + line.length + 1, 0);

/** The blocks of a section: each top-level list item with what is indented under it, each paragraph, and each row of a table after its head. */
function blocksOf(lines: readonly string[], firstLine: number): Block[] {
  const blocks: Block[] = [];
  let isFenced = false;
  let isAfterBlank = true;
  lines.forEach((line, offset) => {
    const wasAfterBlank = isAfterBlank;
    isAfterBlank = isBlank(line);
    if (isAfterBlank) {
      blocks.at(-1)?.lines.push(line);
      return;
    }
    const first = line.charCodeAt(0);
    const isIndented = first <= 32;
    const number = !isFenced && first >= 48 && first <= 57 ? NUMBERED.exec(line)?.[1] : undefined;
    const isLaterRow = !isFenced && offset > 1 && TABLE_ROW.test(line) && TABLE_ROW.test(lines[offset - 2]);
    const isNew = !isFenced && (number !== undefined || isLaterRow || BULLET.test(line) || (wasAfterBlank && !isIndented));
    if (isNew) blocks.push({ line: firstLine + offset, lines: [line], ...(number === undefined ? {} : { number: Number(number) }) });
    else blocks.at(-1)?.lines.push(line);
    if (isFence(line)) isFenced = !isFenced;
  });
  return blocks;
}

function joinedShort(blocks: readonly Block[]): Block[] {
  const joined: Block[] = [];
  for (const block of blocks) {
    const last = joined.at(-1);
    if (last !== undefined && lengthOf(last) + lengthOf(block) <= TOGETHER) last.lines.push(...block.lines);
    else joined.push({ ...block, lines: [...block.lines] });
  }
  return joined;
}

function cutSection(record: RecordFile, lines: readonly string[], firstLine: number): Block[] {
  const blocks = blocksOf(lines, firstLine);
  if (blocks.length === 0) return [];
  const isNumbered = record.kind === "decision" && blocks.some((block) => block.number !== undefined);
  if (isNumbered) {
    const own: Block[] = [];
    // A paragraph after a numbered decision still belongs to it.
    for (const block of blocks) {
      if (block.number !== undefined || own.at(-1)?.number === undefined) own.push({ ...block, lines: [...block.lines] });
      else own.at(-1)?.lines.push(...block.lines);
    }
    return own;
  }
  if (blocks.reduce((sum, block) => sum + lengthOf(block), 0) <= WHOLE_SECTION) return [{ line: blocks[0].line, lines: blocks.flatMap((block) => block.lines) }];
  return joinedShort(blocks);
}

/** Cut one record into its passages. */
export function cutRecord(record: RecordFile): CutPassage[] {
  const lines = (record.text.includes("\r") ? record.text.replace(/\r\n/g, "\n") : record.text).split("\n");
  let start = 0;
  let aliases: string[] = [];
  let fileDate = DATED_FIELD.exec(record.text.slice(0, 2000))?.[1] ?? DAY.exec(basename(record.file))?.[1];
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    start = end === -1 ? 0 : end + 1;
  }
  if (record.kind === "knowledge") {
    const { page } = parsePage(record.text, basename(record.file, ".md"));
    aliases = [page.title, ...page.aliases];
    fileDate = oldestVerified(page) ?? undefined;
  }

  const passages: CutPassage[] = [];
  const open: { level: number; title: string }[] = [];
  let sectionStart = start;
  let headingLine: number | undefined;
  let sectionDate: string | undefined;
  const isHistory = record.kind === "history";
  // A history holds pieces of many days: no one of them is the day of the file.
  if (isHistory) fileDate = undefined;
  const close = (end: number): void => {
    if (end === sectionStart) return;
    const body = lines.slice(sectionStart, end);
    const blocks = cutSection(record, body, sectionStart + 1);
    const ownDate = sectionDate ?? body.map((line) => (line.startsWith("**") ? DATED_FIELD.exec(line)?.[1] : undefined)).find((date) => date !== undefined);
    blocks.forEach((block, index) => {
      const text = textOf(block.lines);
      if (text === "") return;
      const decided = block.number === undefined ? undefined : DAY.exec(text.slice(0, DECISION_LEAD))?.[1];
      const date = decided ?? ownDate ?? fileDate;
      const isWhole = blocks.length === 1 && block.number === undefined;
      passages.push({
        record,
        line: isWhole && index === 0 && headingLine !== undefined ? headingLine : block.line,
        headings: open.map(({ title }) => title),
        text,
        ...(date === undefined ? {} : { date }),
        ...(block.number === undefined ? {} : { number: block.number }),
        aliases,
      });
    });
  };

  let isFenced = false;
  for (let index = start; index < lines.length; index += 1) {
    if (isHistory && MOVED_FROM.test(lines[index])) {
      // Each piece stands under its own headings, never under those of the piece before it.
      close(index);
      while (open.length > 0 && open[open.length - 1].level > 1) open.pop();
      [sectionStart, headingLine, sectionDate, isFenced] = [index + 1, undefined, undefined, false];
      continue;
    }
    if (isFence(lines[index])) isFenced = !isFenced;
    const heading = isFenced || !lines[index].startsWith("#") ? null : HEADING.exec(lines[index]);
    if (heading === null) continue;
    close(index);
    while (open.length > 0 && open[open.length - 1].level >= heading[1].length) open.pop();
    open.push({ level: heading[1].length, title: heading[2] });
    sectionStart = index + 1;
    headingLine = index + 1;
    sectionDate = DAY.exec(heading[2])?.[1];
  }
  close(lines.length);
  return passages;
}

export const skillPassage = (skill: SkillNote): CutPassage => ({
  record: { file: skill.file, kind: "skill", text: skill.description },
  line: 1,
  headings: [skill.name],
  text: skill.description,
  aliases: [skill.name.split("-").join(" ")],
});
