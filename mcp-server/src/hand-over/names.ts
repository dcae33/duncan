import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

/** The lists of names, and the finding of a name in a text however it is written. */

export const NAME_LIST_FILE = "masking.yaml";

export interface NameEntry {
  name: string;
  /** Each part of the name counts singly too. */
  parts: boolean;
}

export interface Lists {
  names: NameEntry[];
  /** Words that look like names and are left. */
  stay: string[];
}

/** A list that cannot be taken, which stops the hand-over. */
export class NameListError extends Error {}

const nameText = z.string().trim().min(1);

const listSchema = z.strictObject({
  names: z.array(z.union([nameText, z.strictObject({ name: nameText, parts: z.boolean().optional() })], { error: "a text, or a name with parts" })).optional(),
  stay: z.array(nameText).optional(),
});

export function parseNameList(text: string, source: string): Lists {
  // No fault repeats anything of the file: the parser's own words quote it.
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch {
    throw new NameListError(`${source} is not valid YAML`);
  }
  const checked = listSchema.safeParse(data ?? {});
  // A key written as a field word is named; any other could be a name.
  const unknownKeys = (issue: z.core.$ZodIssue): string[] => (issue.code === "unrecognized_keys" ? issue.keys.filter((key) => /^[a-z_-]{1,20}$/.test(key)) : []);
  if (!checked.success) {
    const faults = checked.error.issues.map((issue) => `${issue.path.join(".") || "the file"}: ${unknownKeys(issue).length > 0 ? `unknown key ${unknownKeys(issue).join(", ")}` : "not of the kind a list takes"}`);
    throw new NameListError(`${source}: ${faults.join("; ")}`);
  }
  return {
    names: (checked.data.names ?? []).map((entry) => (typeof entry === "string" ? { name: entry, parts: false } : { name: entry.name, parts: entry.parts ?? false })),
    stay: checked.data.stay ?? [],
  };
}

export interface ListFile {
  path: string;
  /** Whether its words that stay count; its names always do. */
  keeps: boolean;
}

export async function readLists(files: readonly ListFile[]): Promise<Lists & { missing: string[] }> {
  const lists: Lists & { missing: string[] } = { names: [], stay: [], missing: [] };
  for (const { path, keeps } of files) {
    let text: string;
    try {
      text = await readFile(path, "utf-8");
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ENOENT") throw new NameListError(`${path} cannot be read (${code})`);
      lists.missing.push(path);
      continue;
    }
    const read = parseNameList(text, path);
    lists.names.push(...read.names);
    if (keeps) lists.stay.push(...read.stay);
  }
  return lists;
}

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;

export interface PlainView {
  text: string;
  /** A span of the view as it stands in the text it was made from, signs inside it included. */
  back: (span: Span) => Span;
}

function rewritten(original: string, tokens: RegExp, write: (token: string) => string): PlainView {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (const match of original.matchAll(tokens)) {
    const written = write(match[0]);
    text += written;
    for (let unit = 0; unit < written.length; unit++) {
      starts.push(match.index);
      ends.push(match.index + match[0].length);
    }
  }
  return { text, back: ({ start, end }) => ({ start: starts[start], end: ends[end - 1] }) };
}

/** A text without the signs that draw nothing, so that none of them hides a value inside it. */
export const withoutIgnorable = (original: string): PlainView => rewritten(original, /./gsu, (sign) => (IGNORABLE.test(sign) ? "" : sign));

/** The value of a digit of any script, which Unicode lays out in runs of ten from nought. */
function asciiDigit(sign: string): string {
  const point = sign.codePointAt(0) as number;
  let nought = point;
  while (point - nought < 9 && /\p{Nd}/u.test(String.fromCodePoint(nought - 1))) nought -= 1;
  return String(point - nought);
}

/** One sign as the kinds of values are written: one space, one dash, the digits of ASCII. */
function plainSign(sign: string): string {
  if (IGNORABLE.test(sign) || sign === "\r") return "";
  if (/[\t\p{Zs}]/u.test(sign)) return " ";
  if (/[\p{Pd}\u2212]/u.test(sign)) return "-";
  return /(?![0-9])\p{Nd}/u.test(sign) ? asciiDigit(sign) : sign;
}

const ESCAPES = /\\+(?:(?:033|e|x1[bB]|u001[bB])\[[0-9;]*m|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[nrtfvb"'\/])|(?:%[0-9a-fA-F]{2})+|&(?:#[0-9]{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});|./gsu;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", commat: "@" };
const ACCENTS: Record<string, string> = { grave: "\u0300", acute: "\u0301", circ: "\u0302", tilde: "\u0303", uml: "\u0308", ring: "\u030a", cedil: "\u0327" };

function entity(name: string): string | undefined {
  if (name.startsWith("#")) {
    const point = Number(name[1] === "x" ? `0x${name.slice(2)}` : name.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : undefined;
  }
  const accented = /^([a-zA-Z])(grave|acute|circ|tilde|uml|ring|cedil)$/.exec(name);
  return accented ? `${accented[1]}${ACCENTS[accented[2]]}`.normalize("NFC") : ENTITIES[name];
}

/** The sign an escape stands for; anything else stays. */
function unescaped(token: string): string {
  if (token.length === 1) return token;
  if (token.startsWith("&")) return entity(token.slice(1, -1)) ?? token;
  if (token.startsWith("%")) {
    try {
      return decodeURIComponent(token);
    } catch {
      return token;
    }
  }
  const escape = token.replace(/^\\+/, "");
  if (escape.endsWith("m") && escape.includes("[")) return " ";
  if (escape.length > 1) return String.fromCharCode(parseInt(escape.slice(1), 16));
  return { n: "\n", r: "\r", t: "\t", f: " ", v: " ", b: " " }[escape] ?? escape;
}

const plainView = (original: string): PlainView => rewritten(original, /./gsu, plainSign);
const unescapedView = (original: string): PlainView => rewritten(original, ESCAPES, (token) => [...unescaped(token)].map(plainSign).join(""));

export interface Reading extends PlainView {
  /** The same reading of another stretch of the text. */
  read: (text: string) => string;
}

/**
 * The ways a text is looked at: as it stands, with the signs of values written plainly, and, where it
 * holds escapes, with each taken for the sign it stands for, as a pasted log or web address means it.
 */
export function readingsOf(original: string): Reading[] {
  const views = [plainView, ...(/[\\%&]/.test(original) ? [unescapedView] : [])];
  return [
    { text: original, back: (span) => span, read: (text) => text },
    ...views.map((view): Reading => ({ ...view(original), read: (text) => view(text).text })),
  ];
}

/** A text without capitals, composed letters and runs of space, and where each of its units stood before. */
interface Folded {
  text: string;
  starts: number[];
  ends: number[];
}

function fold(original: string): Folded {
  const folded: Folded = { text: "", starts: [], ends: [] };
  for (const match of original.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const end = match.index + match[0].length;
    let piece = match[0].normalize("NFD").toUpperCase().toLowerCase().normalize("NFD").replace(/’/g, "'");
    if (/^\s+$/.test(piece)) {
      if (folded.text.endsWith(" ")) {
        folded.ends[folded.ends.length - 1] = end;
        continue;
      }
      piece = " ";
    }
    folded.text += piece;
    for (let unit = 0; unit < piece.length; unit++) {
      folded.starts.push(match.index);
      folded.ends.push(end);
    }
  }
  return folded;
}

export interface Span {
  start: number;
  end: number;
}

/** Scripts that put no space between words, so that a letter beside a name ends nothing. */
const SPACELESS = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;

/** The short words that are written onto the front of a name. */
const ATTACHED: [RegExp, RegExp][] = [
  [/\p{sc=Arabic}/u, /^[\u0648\u0641]?(?:[\u0628\u0643]?\u0627\u0644|\u0644\u0644|[\u0628\u0643\u0644\u0633])?$/u],
  [/\p{sc=Hebrew}/u, /^[\u05d5\u05d4\u05d1\u05dc\u05de\u05e9\u05db\u05d3]{1,3}$/u],
];

const goesOn = (neighbour: string): boolean => /[\p{L}\p{M}]/u.test(neighbour) && !SPACELESS.test(neighbour);

function standsAlone(text: string, start: number, end: number, name: string): boolean {
  if (SPACELESS.test(name)) return true;
  if (goesOn([...text.slice(Math.max(0, end), end + 2)][0] ?? "")) return false;
  if (!goesOn([...text.slice(Math.max(0, start - 2), start)].pop() ?? "")) return true;
  const before = /[\p{L}\p{M}]+$/u.exec(text.slice(Math.max(0, start - 8), start))?.[0] ?? "";
  return ATTACHED.some(([script, words]) => script.test(name) && words.test(before));
}

const SPACELESS_NAME = /^(?:[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{M}\u30fc]| )+$/u;

/** The text without its spaces, for a name of a script that writes none between words and so may be parted anywhere. */
function closedUp({ text, starts, ends }: Folded): Folded {
  const closed: Folded = { text: "", starts: [], ends: [] };
  for (let unit = 0; unit < text.length; unit++) {
    if (text[unit] === " ") continue;
    closed.text += text[unit];
    closed.starts.push(starts[unit]);
    closed.ends.push(ends[unit]);
  }
  return closed;
}

/** Every place a name stands in a text as a word of its own. */
function occurrences(spaced: Folded, name: string): Span[] {
  const written = fold(name.trim()).text;
  const isParted = SPACELESS_NAME.test(written);
  const folded = isParted ? closedUp(spaced) : spaced;
  const wanted = isParted ? written.replace(/ /g, "") : written;
  const found: Span[] = [];
  if (wanted === "") return found;
  for (let at = folded.text.indexOf(wanted); at >= 0; at = folded.text.indexOf(wanted, at + 1)) {
    const after = at + wanted.length;
    if (!standsAlone(folded.text, at, after, wanted)) continue;
    found.push({ start: folded.starts[at], end: folded.ends[after - 1] });
  }
  return found;
}

const partsOf = (name: string): string[] => name.split(/[\s-]+/).filter((part) => part.replace(/\P{L}/gu, "").length > 1);

function findIn(text: string, lists: Lists): { found: Span[]; kept: string[] } {
  const folded = fold(text);
  const staying = lists.stay.flatMap((word) => occurrences(folded, word).map((span) => ({ ...span, word })));
  const found: Span[] = [];
  const kept = new Set<string>();
  for (const { name, parts } of lists.names) {
    for (const written of parts ? [name, ...partsOf(name)] : [name]) {
      for (const span of occurrences(folded, written)) {
        const stays = staying.find((one) => one.start <= span.start && one.end >= span.end);
        if (stays) kept.add(stays.word);
        else found.push(span);
      }
    }
  }
  return { found, kept: [...kept] };
}

/**
 * The listed names found in a text, and the words of the second list that kept one of them. Every
 * reading of the text is looked at: as it stands, a sign that draws nothing parts a name from an
 * ending written behind it, and without it the sign hides no name it stands in.
 */
export function findNames(text: string, lists: Lists): { found: Span[]; kept: string[] } {
  const found: Span[] = [];
  const kept = new Set<string>();
  for (const reading of readingsOf(text)) {
    const read = findIn(reading.text, { names: lists.names.map(({ name, parts }) => ({ name: reading.read(name), parts })), stay: lists.stay.map(reading.read) });
    found.push(...read.found.map(reading.back));
    for (const word of read.kept) kept.add(word);
  }
  return { found, kept: [...kept] };
}

/** A shorter form is part of too many ordinary words to be named. */
const SHORTEST_NAMED_INSIDE = 3;

/** The words that hold a listed name and are longer than it, in the order they stand. */
export function wordsHoldingNames(text: string, lists: Lists): string[] {
  const view = withoutIgnorable(text);
  const folded = fold(view.text);
  const found: (Span & { word: string })[] = [];
  const written = lists.names.flatMap(({ name, parts }) => (parts ? [name, ...partsOf(name)] : [name]));
  for (const name of written) {
    const wanted = fold(withoutIgnorable(name).text.trim()).text;
    if (wanted.length < SHORTEST_NAMED_INSIDE && !SPACELESS.test(wanted)) continue;
    for (let at = folded.text.indexOf(wanted); at >= 0; at = folded.text.indexOf(wanted, at + 1)) {
      const before = /[\p{L}\p{M}]*$/u.exec(folded.text.slice(0, at))?.[0] ?? "";
      const behind = /^[\p{L}\p{M}]*/u.exec(folded.text.slice(at + wanted.length))?.[0] ?? "";
      if (before === "" && behind === "") continue;
      const span = view.back({ start: folded.starts[at - before.length], end: folded.ends[at + wanted.length + behind.length - 1] });
      found.push({ ...span, word: text.slice(span.start, span.end) });
    }
  }
  return [...new Set(found.sort((a, b) => a.start - b.start).map(({ word }) => word))];
}
