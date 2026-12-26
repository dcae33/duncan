import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { lockDeadline, releaseLock, tryLock } from "../heavy/registry.js";
import { realOf } from "../secrets/install-folders.js";
import { appendPlain, replacePlain } from "../utils/plain-write.js";
import { charactersOf, isProjectsFolder, limitedFile, realFolder, textAt } from "./limits.js";
import { LARGEST_INSTALL_TEXT_BYTES, readPlainBytes } from "../utils/plain-read.js";

/**
 * What happened leaves a file of a project word for word, into the project's history, one file a
 * month. The whole move is written down first, then the months are added to and read back, and only
 * then is the source written without the pieces; a move that was stopped is finished from what was
 * written down. A month is only ever appended to, so that nothing another saved into it is lost.
 * Files are read and written byte for byte: every text here holds one sign for a byte.
 */

export const HISTORY_DIR = "history";
const UNDERWAY = ".move.json";
const LAST = ".last-move.json";
const LOCK = ".move.lock";
const HOLDER = "holder";

/** The places a move can be stopped at, which the tests play. */
export const MOVE_STEPS = ["written-down", "month-written", "months-written", "source-ready", "source-written"] as const;
export type MoveStep = (typeof MOVE_STEPS)[number];

export interface MoveRequest {
  rootDir: string;
  projectDir: string;
  project: string;
  /** From the project's folder. */
  file: string;
  /** Each a heading or item line as it stands, or the id the list of what could move gives. */
  take?: string[];
  /** Names the pieces from the file as it is once the project is held. */
  pick?: (source: string) => string[];
  today?: string;
  stop?: (step: MoveStep) => void;
}

export interface Listed {
  id: string;
  line: number;
  first: string;
  characters: number;
  date?: string;
}

export interface MoveAnswer {
  project: string;
  file: string;
  moved?: { first: string; to: string }[];
  /** Pieces that had changed since they were copied and so stayed. */
  left?: string[];
  alreadyDone?: true;
  /** A stopped move that was finished before this one. */
  finished?: string;
  movable?: Listed[];
  holds?: (Listed & { says: string[] })[];
  stopped?: string;
}

const bytesOf = (text: string): string => Buffer.from(text, "utf-8").toString("latin1");
const textOf = (bytes: string): string => Buffer.from(bytes, "latin1").toString("utf-8");
const markOf = (text: string): string => createHash("sha256").update(text, "latin1").digest("hex").slice(0, 16);

const readBytes = (path: string): string | null => {
  try {
    return readPlainBytes(path, { follow: true, limit: LARGEST_INSTALL_TEXT_BYTES }).bytes.toString("latin1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/** Plain signs only, so that a name in any script comes back as it was from a file written byte for byte. */
const stateOf = (value: unknown): string => JSON.stringify(value).replace(/[\u0080-\uffff]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The file a link leads to and who may read it, so that replacing it changes neither. */
function standing(path: string): { path: string; mode?: number } {
  try {
    const real = realpathSync(path);
    return { path: real, mode: statSync(real).mode & 0o7777 };
  } catch {
    return { path };
  }
}

/** Refuses a path that leads out of the project: a session writes there, and a link of its own must not carry a move elsewhere. */
function inProject(projectDir: string, path: string): { path: string; within: string } {
  const within = realOf(projectDir);
  const real = realOf(path);
  if (real !== within && !real.startsWith(`${within}${sep}`)) throw new Error(`${path} leads out of the project, so nothing is read or written there`);
  return { path: real, within };
}

/**
 * Whole or not at all, and on the disk before the next step is taken. With what the file held when it
 * was read, a save that came in between is not written over: the move stops and the next one goes on.
 */
function writeBytes(projectDir: string, named: string, text: string, held?: { text: string; ready: () => void }): void {
  const { path, mode } = standing(named);
  const { within } = inProject(projectDir, path);
  const ready = (): void => {
    if (held === undefined) return;
    held.ready();
    if (readBytes(path) !== held.text) throw new Error(`${path} changed while it was being written, so nothing was taken out of it; run the move again`);
  };
  replacePlain(path, Buffer.from(text, "latin1"), { within, mode, exactMode: true, flush: true, ready });
  if (readBytes(path) !== text) throw new Error(`${path} does not hold what was written to it; nothing was taken away`);
}

function appendBytes(projectDir: string, named: string, text: string): void {
  const { path, within } = inProject(projectDir, named);
  appendPlain(path, Buffer.from(text, "latin1"), { within, flush: true });
}

interface Lines {
  all: string[];
  /** Each line without its end and a byte order mark. */
  bare: string[];
  /** Set for a line that stands inside a fence that is closed again. */
  isFenced: boolean[];
}

// Backticks after the opening ones make it a span of code in a line, not a fence.
const FENCE = /^[ \t]*(`{3,}(?!.*`)|~{3,})/;

function linesOf(text: string): Lines {
  const all = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+/g) ?? [];
  const bare = all.map((line, at) => line.replace(/[\r\n]+$/, "").replace(at === 0 ? /^\xEF\xBB\xBF/ : /^(?!)/, ""));
  const isFenced = bare.map(() => false);
  for (let at = 0; at < bare.length; at += 1) {
    const opened = FENCE.exec(bare[at])?.[1];
    if (opened === undefined) continue;
    const end = bare.findIndex((line, other) => other > at && FENCE.exec(line)?.[1]?.startsWith(opened) === true && line.trim() === FENCE.exec(line)?.[1]);
    if (end === -1) continue;
    isFenced.fill(true, at, end + 1);
    at = end;
  }
  return { all, bare, isFenced };
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const RULE_LINE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

const headingLevel = ({ bare, isFenced }: Lines, at: number): number | undefined => (isFenced[at] ? undefined : HEADING.exec(bare[at])?.[1].length);
const isItem = ({ bare, isFenced }: Lines, at: number): boolean => !isFenced[at] && ITEM.test(bare[at]) && !RULE_LINE.test(bare[at]);
const indentOf = (line: string): number => /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;

interface Piece {
  /** The first line, and the line after the last. */
  start: number;
  end: number;
  level?: number;
  /** Named by its lines and not by a heading or an item, so it is those lines and nothing that stands under them. */
  isByLines?: boolean;
}

function sectionEnd(lines: Lines, start: number, level: number): number {
  let end = start + 1;
  while (end < lines.all.length && !((headingLevel(lines, end) ?? 7) <= level)) end += 1;
  return end;
}

/** An item with what is indented under it, and the lines that run on from it without a blank one. */
function itemEnd(lines: Lines, start: number): number {
  const indent = indentOf(lines.bare[start]);
  let end = start + 1;
  for (let at = start + 1; at < lines.all.length; at += 1) {
    const line = lines.bare[at];
    if (line.trim() === "") continue;
    const isUnder = indentOf(line) > indent;
    const runsOn = at === end && !isItem(lines, at) && headingLevel(lines, at) === undefined && !RULE_LINE.test(line) && !/^[ \t]*(?:[|>]|<a |```|~~~)/.test(line);
    if (!isUnder && !runsOn) break;
    end = at + 1;
  }
  return end;
}

function piecesOf(lines: Lines): Piece[] {
  return lines.all.flatMap((_line, start): Piece[] => {
    const level = headingLevel(lines, start);
    if (level !== undefined) return [{ start, end: sectionEnd(lines, start, level), level }];
    return isItem(lines, start) ? [{ start, end: itemEnd(lines, start) }] : [];
  });
}

const textIn = (lines: Lines, { start, end }: Piece): string => lines.all.slice(start, end).join("");
const idOf = (lines: Lines, piece: Piece): string => `L${piece.start + 1}:${markOf(textIn(lines, piece)).slice(0, 8)}`;

/** A day something carries, none that is still to come. */
function dayIn(text: string, today: string): string | undefined {
  return [...text.matchAll(/(?<!\d)\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/g)].map((found) => found[0]).find((day) => day <= today);
}

/** The day of a piece: of its first line, else within it, else of a heading it stands under. */
function dayOf(lines: Lines, piece: Piece, today: string): string | undefined {
  const own = dayIn(lines.bare[piece.start], today) ?? dayIn(textIn(lines, piece), today);
  if (own !== undefined) return own;
  let level = piece.level ?? 7;
  for (let at = piece.start - 1; at >= 0; at -= 1) {
    const above = headingLevel(lines, at);
    if (above === undefined || above >= level) continue;
    level = above;
    const day = dayIn(lines.bare[at], today);
    if (day !== undefined) return day;
  }
  return undefined;
}

const OPEN_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/;
const TICKED = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/;
const SAYS = /waits? for|waiting for|open:|next:/gi;

const listed = (lines: Lines, piece: Piece, today: string): Listed => {
  const day = dayOf(lines, piece, today);
  return { id: idOf(lines, piece), line: piece.start + 1, first: textOf(lines.bare[piece.start]).trimEnd(), characters: textOf(textIn(lines, piece)).length, ...(day === undefined ? {} : { date: day }) };
};

/** Ticked items and sections with no open item, the outermost of each; one that says something still waits is set apart. */
function couldMove(lines: Lines, today: string): Pick<MoveAnswer, "movable" | "holds"> {
  const movable: Listed[] = [];
  const holds: (Listed & { says: string[] })[] = [];
  let takenTo = 0;
  for (const piece of piecesOf(lines)) {
    if (piece.start < takenTo) continue;
    const own = lines.bare.slice(piece.start, piece.end);
    // A box inside a fence counts too: an item wrongly kept costs less than one wrongly offered.
    if (own.some((line) => OPEN_BOX.test(line))) continue;
    // The file's title would take the whole file with it.
    if (piece.level === 1) continue;
    if (piece.level === undefined && !TICKED.test(lines.bare[piece.start])) continue;
    const says = [...new Set((own.join("\n").match(SAYS) ?? []).map((word) => word.toLowerCase()))];
    if (says.length === 0) movable.push(listed(lines, piece, today));
    else holds.push({ ...listed(lines, piece, today), says });
    takenTo = piece.end;
  }
  return { movable, holds };
}

/** The pieces a list names, in the order of the file, a piece inside another taken with it. */
function named(lines: Lines, take: readonly string[]): Piece[] {
  const pieces = piecesOf(lines);
  const firsts = pieces.map((piece) => textOf(lines.bare[piece.start]).trimEnd());
  let byId: Map<string, Piece> | undefined;
  const wanted = take.map((asked): Piece => {
    const range = /^L(\d+)-(\d+)$/.exec(asked);
    if (range !== null) {
      const [start, end] = [Number(range[1]) - 1, Number(range[2])];
      if (start < 0 || end <= start || end > lines.all.length) throw new Error(`The file has no lines ${asked.slice(1)}. Nothing was moved.`);
      return { start, end, isByLines: true };
    }
    if (/^L\d+:[0-9a-f]{8}$/.test(asked)) {
      byId ??= new Map(pieces.map((piece) => [idOf(lines, piece), piece]));
      const found = byId.get(asked);
      if (found === undefined) throw new Error(`No piece is ${asked} any more; list what could move again. Nothing was moved.`);
      return found;
    }
    const found = pieces.filter((_piece, at) => firsts[at] === asked.trimEnd());
    if (found.length === 0) throw new Error(`No heading or item reads "${asked}". Nothing was moved.`);
    if (found.length > 1) throw new Error(`${found.length} pieces read "${asked}": name the ones meant by ${found.map((piece) => idOf(lines, piece)).join(", ")}. Nothing was moved.`);
    return found[0];
  });
  const merged: Piece[] = [];
  for (const piece of wanted.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1);
    if (last === undefined || piece.start >= last.end) merged.push({ ...piece });
    else if (piece.end > last.end) [last.end, last.isByLines] = [piece.end, last.isByLines || piece.isByLines];
  }
  return merged;
}

/** A heading's name in a link, as the hosts of markdown make it. */
const anchorOf = (heading: string): string =>
  heading
    .replace(/^\s*#+\s*|\s+#+\s*$/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "")
    .replace(/ /g, "-");

function markdownBelow(folder: string, skipped: string): string[] {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.name.startsWith(".") || entry.name === "node_modules" || path === skipped) return [];
    if (entry.isDirectory()) return markdownBelow(path, skipped);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

/** Where links are looked for: the project's workspace where the root knows it, else the project alone. Never a folder worked out from the path alone, which may be the whole disk. */
const linkedFolder = ({ rootDir, projectDir }: MoveRequest): string => (isProjectsFolder(realFolder(dirname(projectDir)), rootDir) ? dirname(dirname(projectDir)) : projectDir);

/** The anchors of the source that some file of its workspace links to, its own remaining text among them. */
function linkedAnchors(request: MoveRequest, source: string, remaining: string): Set<string> {
  const anchors = new Set<string>();
  const history = join(request.projectDir, HISTORY_DIR);
  const take = (from: string, text: string): void => {
    for (const found of text.matchAll(/(?:\]\(\s*<?|^\s*\[[^\]\n]+\]:\s*<?)([^)<>\s#]*)#([^)<>\s]+)/gm)) {
      let target: string;
      let anchor: string;
      try {
        target = decodeURIComponent(found[1]);
        anchor = decodeURIComponent(found[2]).toLowerCase();
      } catch {
        continue;
      }
      if (target === "" ? from === source : resolve(dirname(from), target) === source || resolve(request.rootDir, target) === source) anchors.add(anchor);
    }
  };
  for (const path of markdownBelow(linkedFolder(request), history)) take(path, path === source ? remaining : (textOf(readBytes(path) ?? "")));
  return anchors;
}

interface Taken {
  /** The piece as it stood, and where among the bytes of the source. */
  text: string;
  at: number;
  first: string;
  month: string;
  /** What stands in its place in the source. */
  behind: string;
  isByLines?: boolean;
}

interface Underway {
  request: string;
  file: string;
  before: string;
  after: string;
  taken: Taken[];
  months: { month: string; before: string | null; after: string; blocks: string[] }[];
}

const monthFile = (month: string): string => `${HISTORY_DIR}/${month}.md`;

/** Where each line starts, and after the last where the text ends. */
function offsetsOf({ all }: Lines): number[] {
  const offsets = [0];
  for (const line of all) offsets.push(offsets[offsets.length - 1] + line.length);
  return offsets;
}

/** The line left for a link, which a later move leaves where it is. */
const LEFT_FOR_LINK = /^<a id="([^"]*)"><\/a>/;

/** The source without the pieces, and each month with them. */
function planned(request: MoveRequest, source: string, today: string): Underway {
  const lines = linesOf(source);
  const pieces = named(lines, request.take!);
  const offsets = offsetsOf(lines);
  const taken: Taken[] = pieces.map((piece) => ({
    text: textIn(lines, piece),
    at: offsets[piece.start],
    first: textOf(lines.bare[piece.start]).trimEnd(),
    month: (dayOf(lines, piece, today) ?? today).slice(0, 7),
    behind: "",
    ...(piece.isByLines ? { isByLines: true } : {}),
  }));
  const without = (): string => {
    let from = 0;
    let kept = "";
    for (const one of taken) {
      kept += source.slice(from, one.at) + one.behind;
      from = one.at + one.text.length;
    }
    return kept + source.slice(from);
  };
  const path = join(request.projectDir, request.file);
  const linked = linkedAnchors(request, path, textOf(without()));
  if (linked.size > 0) {
    pieces.forEach((piece, at) => {
      for (let line = piece.start; line < piece.end; line += 1) {
        const end = lines.all[line].slice(lines.bare[line].length).replace(/^\xEF\xBB\xBF/, "") || "\n";
        const earlier = lines.isFenced[line] ? null : LEFT_FOR_LINK.exec(lines.bare[line]);
        if (earlier !== null && linked.has(textOf(earlier[1]))) taken[at].behind += lines.bare[line] + end;
        if (headingLevel(lines, line) === undefined) continue;
        const heading = textOf(lines.bare[line]);
        const anchor = anchorOf(heading);
        if (!linked.has(anchor)) continue;
        const target = relative(dirname(path), join(request.projectDir, monthFile(taken[at].month))).split(sep).join("/");
        taken[at].behind += bytesOf(`<a id="${anchor}"></a>"${heading.replace(/^\s*#+\s*/, "")}" moved to [${target}](${target}).`) + end;
      }
    });
  }
  const months = [...new Set(taken.map(({ month }) => month))].map((month) => {
    const at = join(request.projectDir, monthFile(month));
    // Before it is read: what a link leads to outside would be copied into the move's record.
    inProject(request.projectDir, at);
    const before = readBytes(at);
    const blocks = taken.filter((one) => one.month === month).map(({ text }) => `\n${bytesOf(`> From ${request.file}, moved ${today}`)}\n\n${text}${/[\r\n]$/.test(text) ? "" : "\n"}`);
    return { month, before, after: appended(before ?? `# History ${month}\n`, blocks), blocks };
  });
  return { request: requestMark(request), file: request.file, before: source, after: without(), taken, months };
}

const appended = (text: string, blocks: readonly string[]): string => `${text}${text === "" || /[\r\n]$/.test(text) ? "" : "\n"}${blocks.join("")}`;
const requestMark = ({ file, take }: MoveRequest): string => markOf(bytesOf(JSON.stringify([file, take])));

const countOf = (text: string, part: string): number => text.split(part).length - 1;

const changedSince = ({ first, month }: Taken): string => `${first}: changed since it was copied, so it stayed; its earlier words are in ${monthFile(month)}`;

/** Where a text stands as whole lines. */
function asLines(text: string, part: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    const isAtStart = at === 0 || /[\r\n]/.test(text[at - 1]) || (at === 3 && text.startsWith("\xEF\xBB\xBF"));
    const isAtEnd = /[\r\n]$/.test(part) || at + part.length === text.length || /[\r\n]/.test(text[at + part.length]);
    if (isAtStart && isAtEnd) found.push(at);
  }
  return found;
}

/** Where the piece still stands whole. */
function standsAt(text: string, one: Taken): number[] {
  if (one.isByLines) return asLines(text, one.text);
  const lines = linesOf(text);
  const offsets = offsetsOf(lines);
  // Only blank lines and separators may have come after the piece; anything more means it grew.
  return piecesOf(lines)
    .filter((piece) => {
      const found = textIn(lines, piece);
      return found.startsWith(one.text) && /^(?:[ \t\r\n]|-{3,})*$/.test(found.slice(one.text.length));
    })
    .map((piece) => offsets[piece.start]);
}

/** The source as it is now without the pieces, when it was changed after the move was written down: only a piece still whole goes. */
function takenFrom(current: string, underway: Underway): { text: string; stayed: Taken[] } {
  const stayed: Taken[] = [];
  let text = current;
  for (const one of [...underway.taken].reverse()) {
    const count = (within: string): number => (one.isByLines ? asLines(within, one.text).length : countOf(within, one.text));
    if (count(text) <= count(underway.after)) {
      // Not there as it was copied: it went already, or it was edited, which its first line still shows.
      const opening = bytesOf(one.first) || (/[^\r\n]+/.exec(one.text)?.[0] ?? one.text);
      if (countOf(current, opening) > countOf(underway.after, opening)) stayed.unshift(one);
      continue;
    }
    const at = standsAt(text, one).sort((a, b) => Math.abs(a - one.at) - Math.abs(b - one.at))[0];
    if (at === undefined) stayed.unshift(one);
    else text = text.slice(0, at) + one.behind + text.slice(at + one.text.length);
  }
  return { text, stayed };
}

/** What a month still has to get: the rest of an append that was stopped, else each block that is not there. */
function owed(current: string | null, { month, before, after, blocks }: Underway["months"][number]): string {
  const had = before ?? "";
  if (current === null) {
    if (before === null) return after;
  } else if (current.length >= had.length && after.startsWith(current)) return after.slice(current.length);
  const missing = blocks.filter((block, at) => countOf(current ?? "", block) < countOf(after, block) && blocks.indexOf(block) === at).flatMap((block) => Array<string>(countOf(after, block) - countOf(current ?? "", block)).fill(block));
  if (missing.length === 0) return "";
  if (current === null || current === "") return appended(`# History ${month}\n`, missing);
  const addition = missing.join("");
  // Another saved into the month before the append was stopped: it goes on from its line of the move.
  const mark = addition.slice(0, addition.indexOf("\n", 1) + 1);
  for (let at = current.indexOf(mark, current.startsWith(had) ? had.length : 0); at !== -1; at = current.indexOf(mark, at + 1)) {
    if (addition.startsWith(current.slice(at))) return addition.slice(current.length - at);
  }
  return appended(current, missing).slice(current.length);
}

/** `mine` throws once the project is another move's, and is asked before each write. */
function finish(projectDir: string, underway: Underway, stop: (step: MoveStep) => void, mine: () => void): { stayed: Taken[] } {
  for (const month of underway.months) {
    const path = join(projectDir, monthFile(month.month));
    inProject(projectDir, path);
    const addition = owed(readBytes(path), month);
    mine();
    if (addition !== "") appendBytes(projectDir, path, addition);
    stop("month-written");
  }
  for (const { month, after, blocks } of underway.months) {
    const written = readBytes(join(projectDir, monthFile(month))) ?? "";
    if (blocks.some((block) => countOf(written, block) < countOf(after, block))) throw new Error(`${monthFile(month)} does not hold every piece; nothing was taken out of ${underway.file}`);
  }
  stop("months-written");
  const source = join(projectDir, underway.file);
  const current = readBytes(source);
  let stayed: Taken[] = [];
  const held = {
    text: current ?? "",
    ready: (): void => {
      stop("source-ready");
      mine();
    },
  };
  if (current === underway.before) writeBytes(projectDir, source, underway.after, held);
  else if (current !== null && current !== underway.after) {
    const changed = takenFrom(current, underway);
    stayed = changed.stayed;
    if (changed.text !== current) writeBytes(projectDir, source, changed.text, held);
  }
  stop("source-written");
  mine();
  const history = join(projectDir, HISTORY_DIR);
  // Where a piece stayed, the same list again is not a move that was done.
  writeBytes(projectDir, join(history, LAST), stateOf({ request: stayed.length === 0 ? underway.request : "", after: markOf(readBytes(source) ?? "") }));
  rmSync(join(history, UNDERWAY), { force: true });
  return { stayed };
}

/** What a finished move answers: the pieces that went, and in words those that stayed. */
function outcome({ taken }: Underway, stayed: readonly Taken[]): { moved: { first: string; to: string }[]; left?: string[] } {
  const moved = taken.filter((one) => !stayed.includes(one)).map(({ first, month }) => ({ first, to: monthFile(month) }));
  return { moved, ...(stayed.length === 0 ? {} : { left: stayed.map(changedSince) }) };
}

const readState = <T>(path: string): T | undefined => {
  const text = readBytes(path);
  return text === null ? undefined : (JSON.parse(text) as T);
};

/** The lock with a name of one's own in it, so that a holder can tell whether the lock is still theirs. */
function takeLock(lock: string, deadline: number, token: string): boolean {
  try {
    if (!tryLock(lock, deadline)) return false;
    writeFileSync(join(lock, HOLDER), token, { flag: "wx" });
    return true;
  } catch (error) {
    // Another process took the folder away or named itself first: try again.
    if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

/** One move or close at a time in a project. */
export async function withHistoryLock<T>(projectDir: string, action: (mine: () => void) => T | Promise<T>): Promise<T> {
  const history = join(projectDir, HISTORY_DIR);
  mkdirSync(history, { recursive: true });
  const lock = join(history, LOCK);
  const deadline = lockDeadline();
  const token = `${process.pid} ${randomUUID()}`;
  while (!takeLock(lock, deadline, token)) await new Promise((wake) => setTimeout(wake, 20));
  const isMine = (): boolean => readBytes(join(lock, HOLDER)) === token;
  const mine = (): void => {
    if (!isMine()) throw new Error("Another move took over the history of this project, so this one stopped; run it again");
  };
  try {
    return await action(mine);
  } finally {
    if (isMine()) releaseLock(lock);
  }
}

function sourceOf({ projectDir, file }: MoveRequest): string {
  const path = resolve(projectDir, file);
  const within = relative(projectDir, path);
  if (within.startsWith("..") || within === "" || !file.endsWith(".md") || within.split(sep)[0].toLowerCase() === HISTORY_DIR) {
    throw new Error(`history-move takes a markdown file of the project outside its history, not "${file}"`);
  }
  inProject(projectDir, path);
  const text = readBytes(path);
  if (text === null) throw new Error(`The project has no file ${file}`);
  return text;
}

export async function historyMove(request: MoveRequest): Promise<MoveAnswer> {
  const { projectDir, project, file, take } = request;
  const today = request.today ?? new Date().toISOString().slice(0, 10);
  const stop = request.stop ?? (() => undefined);
  const history = join(projectDir, HISTORY_DIR);
  if (request.pick === undefined && (take === undefined || take.length === 0)) {
    const underway = existsSync(join(history, UNDERWAY));
    return { project, file, ...couldMove(linesOf(sourceOf(request)), today), ...(underway ? { stopped: "A move was stopped part way; any move of a list finishes it first." } : {}) };
  }
  sourceOf(request);
  // Not in the lock, which a close holds too and has to get through.
  inProject(projectDir, history);
  return withHistoryLock(projectDir, (mine) => {
    const answer: MoveAnswer = { project, file };
    const pending = readState<Underway>(join(history, UNDERWAY));
    if (pending !== undefined) {
      const done = outcome(pending, finish(projectDir, pending, stop, mine).stayed);
      if (pending.request === requestMark(request)) return { ...answer, ...done };
      answer.finished = `a stopped move of ${pending.file}${done.left === undefined ? "" : `; ${done.left.join("; ")}`}`;
    }
    const source = sourceOf(request);
    if (request.pick !== undefined) {
      request = { ...request, take: request.pick(source) };
      if (request.take!.length === 0) return { ...answer, moved: [] };
    }
    const last = readState<{ request: string; after: string }>(join(history, LAST));
    if (request.pick === undefined && last?.request === requestMark(request) && last.after === markOf(source)) return { ...answer, moved: [], alreadyDone: true };
    const underway = planned(request, source, today);
    mine();
    writeBytes(projectDir, join(history, UNDERWAY), stateOf(underway));
    stop("written-down");
    return { ...answer, ...outcome(underway, finish(projectDir, underway, stop, mine).stayed) };
  });
}

/** The lines a close writes a closing with: a third-level heading and next the day it was completed. */
const COMPLETED = /^\*\*Completed\*\*:/;
const closingsOf = (lines: Lines): { start: number; completed: string }[] =>
  lines.all.flatMap((_line, start) => {
    if (headingLevel(lines, start) !== 3) return [];
    const completed = lines.bare.find((line, at) => at > start && line.trim() !== "") ?? "";
    return COMPLETED.test(completed) ? [{ start, completed }] : [];
  });

/** The closings of a summary that have to leave for it to fit, oldest first; the one of the plan just closed and what follows it stay. */
function oldestOver(source: string, limit: number, closed: string, today: string): string[] {
  const lines = linesOf(source);
  const closings = closingsOf(lines);
  const kept = closings.filter(({ start }) => textOf(lines.bare[start]).trimEnd() === `### ${closed}`).at(-1)?.start ?? lines.all.length;
  let day = "";
  // A closing runs to the next one, with the third-level headings its notes hold; what stands under a higher heading is not of it.
  const parts = closings.map(({ start, completed }, at) => {
    day = dayIn(completed, today) ?? day;
    const next = closings[at + 1]?.start ?? lines.all.length;
    let end = start + 1;
    while (end < next && (headingLevel(lines, end) ?? 3) > 2) end += 1;
    return { piece: { start, end }, day };
  });
  let over = charactersOf(textOf(source)) - limit;
  const taken: Piece[] = [];
  for (const { piece } of parts.filter(({ piece }) => piece.start < kept).sort((a, b) => a.day.localeCompare(b.day) || a.piece.start - b.piece.start)) {
    if (over <= 0) break;
    over -= charactersOf(textOf(textIn(lines, piece)));
    taken.push(piece);
  }
  // Named by their lines: a closing is no one heading with what stands under it.
  return taken.map((piece) => `L${piece.start + 1}-${piece.end}`);
}

export interface Overflow {
  moved: number;
  /** Closings that had changed and so stayed. */
  left?: string[];
  /** A stopped move that was finished first. */
  finished?: string;
}

/** After a close in a project with the page: what stands over the summary's limit goes to the history. */
export async function moveOverflow(rootDir: string, projectDir: string, project: string, closed: string, today: string): Promise<Overflow> {
  const file = limitedFile(join(projectDir, "summary.md"), rootDir);
  if (file === undefined || charactersOf(textAt(file.path)) <= file.characters) return { moved: 0 };
  const { moved, left, finished } = await historyMove({ rootDir, projectDir, project, file: "summary.md", today, pick: (source) => oldestOver(source, file.characters, closed, today) });
  return { moved: moved?.length ?? 0, ...(left === undefined ? {} : { left }), ...(finished === undefined ? {} : { finished }) };
}
