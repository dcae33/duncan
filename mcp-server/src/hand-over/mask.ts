import { SECRET_RULES, scanText } from "../product/scan.js";
import { findNames, readingsOf, withoutIgnorable, wordsHoldingNames, type Lists, type Reading, type Span } from "./names.js";

/** Masking and its way back. Nothing here opens a file or knows who calls it. */

export const KINDS = ["PERSON", "EMAIL", "PHONE", "ACCOUNT", "LINK"] as const;
export type Kind = (typeof KINDS)[number];

export interface MaskTable {
  /** The value each stand-in stands for. */
  values: Record<string, string>;
  /** What had the shape of a stand-in before masking, which the way back leaves. */
  ownShapes: string[];
}

export interface Masked {
  texts: string[];
  table: MaskTable;
  /** The number of values of each kind. */
  counts: Record<Kind, number>;
  /** Groups of six digits or more that were left. */
  left: string[];
  /** Words that hold a listed name and are longer than it, so that it was not replaced. */
  inside: string[];
  /** Words of the second list that kept a listed name in the text. */
  kept: string[];
}

interface Find extends Span {
  kind: Kind;
}

const SHAPE = new RegExp(`(?:${KINDS.join("|")})_\\d+`, "g");

/** The text with every stand-in shape made into signs no rule takes, of the same length. */
const blanked = (text: string): string => text.replace(SHAPE, (shape) => "\u0001".repeat(shape.length));

const spansOf = (text: string, pattern: RegExp): (Span & { value: string })[] =>
  [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length, value: match[0] }));

const EMAIL = /[\p{L}\p{M}\p{N}._%+'-]+[@\uff20](?:(?:[\p{L}\p{M}\p{N}-]+\.)+\p{L}{2,}|localhost(?![\p{L}\p{N}.-]))/gu;

function findEmails(text: string): Span[] {
  return spansOf(text, EMAIL).flatMap(({ start, end, value }) => {
    const [local, domain] = value.split(/[@\uff20]/);
    // The user of a git remote and name@1.2.3-rc have the form of an address and are none.
    const isRemote = local === "git" && (/^:\S/.test(text.slice(end)) || text.slice(0, start).endsWith("//"));
    if (isRemote || /^v?\d+\.\d+(?:\.|$)/.test(domain)) return [];
    return [{ start: start + (local.length - local.replace(/^'+/, "").length), end }];
  });
}

/** The length of an account number by its country, which keeps a hash that happens to divide from counting. */
const ACCOUNT_LENGTHS: Record<string, number> = Object.fromEntries(
  ("AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 " +
    "GT28 HN28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 " +
    "PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30")
    .split(" ")
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);

function checkDigitsHold(account: string): boolean {
  let rest = 0;
  for (const sign of account.slice(4) + account.slice(0, 4)) {
    const value = parseInt(sign, 36);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

function findAccounts(text: string): Span[] {
  const found: Span[] = [];
  for (const { start, value } of spansOf(text, /(?<![\p{L}\p{N}])[A-Za-z]{2}(?=\d\d)/gu)) {
    const length = ACCOUNT_LENGTHS[value.toUpperCase()];
    if (length === undefined) continue;
    let account = "";
    let at = start;
    while (account.length < length) {
      if (/[A-Za-z0-9]/.test(text[at] ?? "")) account += text[at];
      else if (!(/[ \n.\-]/.test(text[at] ?? "") && /[A-Za-z0-9]/.test(text[at + 1] ?? ""))) break;
      at += 1;
    }
    if (account.length === length && !/\p{L}/u.test(text[at] ?? "") && checkDigitsHold(account.toUpperCase())) found.push({ start, end: at });
  }
  return found;
}

/** The check digit of a payment card. */
function holdsCardDigit(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, at) => total + (at % 2 === 0 ? Number(digit) : (Number(digit) * 2) % 9 || (digit === "9" ? 9 : 0)), 0);
  return sum % 10 === 0;
}

const CARD_RUN = /(?<![\p{L}\p{N}_+])[1-9](?:[ \-]?\d){12,}/gu;
/** The groups a card is printed in: four by four, or the form of fifteen digits. */
const CARD_GROUPS = /(?<![\p{L}\p{N}_+])(?:[1-9]\d{3}([ \-])\d{4}\1\d{4}\1\d{4}|[1-9]\d{3}([ \-])\d{6}\2\d{5})(?![\p{L}\p{N}])/gu;
const CARD_WORD = /(?<!\p{L})(?:card|cards|creditcard|debitcard|cardnumber|karte|kreditkarte|debitkarte|kartennummer|carte|carta|tarjeta|visa|mastercard|amex|maestro)(?!\p{L})/iu;

/** A long number counts only where it is written as a card or called one, since one in ten of any has a check digit that holds. */
function findCards(text: string): Span[] {
  const grouped = spansOf(text, CARD_GROUPS).filter(({ value }) => holdsCardDigit(value.replace(/\D/g, "")));
  const behindAWord: Span[] = [];
  let lineStart = 0;
  for (const line of text.split("\n")) {
    const word = line.search(CARD_WORD);
    for (const { start, value } of word < 0 ? [] : spansOf(line, CARD_RUN)) {
      if (start < word) continue;
      // The longest run of groups from its first digit, so that a date behind it hides it not.
      const ends = [...value.matchAll(/\d+/g)].map((group) => group.index + group[0].length).reverse();
      const end = ends.find((at) => {
        const digits = value.slice(0, at).replace(/\D/g, "");
        return digits.length >= 13 && digits.length <= 19 && holdsCardDigit(digits);
      });
      if (end !== undefined) behindAWord.push({ start: lineStart + start, end: lineStart + start + end });
    }
    lineStart += line.length + 1;
  }
  return [...grouped, ...behindAWord];
}

const INTERNATIONAL = /(?<![\p{L}\p{N}+])(?:\+|00)[1-9](?:[ .\-/()]{0,3}\d)+(?!\p{L})/gu;
const PHONE_WORD = /(?<!\p{L})(?:tel|telephone|telephonenumber|phone|phonenumber|mobile|mobilenumber|mob|cell|fax|call|telefon|telefonnummer|handy|handynummer|natel|mobil|mobilnummer|rufnummer|téléphone|portable|telefono|teléfono|cellulare|whatsapp)(?!\p{L})/giu;
const DIGIT_GROUP = /(?<![\p{L}\p{N}_+])(?:\+|\()?\d(?:(?:[ .\-/]|[ ]?[()][ ]?)?\d){5,}(?![\p{L}\p{N}_])/gu;

const DATE = String.raw`(?:\d{4}[-./]\d\d?[-./]\d\d?|\d\d?[-./]\d\d?[-./]\d{4})(?!\d)`;
const DATE_OR_ADDRESS = new RegExp(String.raw`^(?:${DATE}|\d{1,3}(?:\.\d{1,3}){3}(?!\d))(?:$|[ T])`);

const digitsOf = (value: string): number => value.replace(/\D/g, "").length;

/** A run of digits parted where a date or a second number begins, which would else make it too long to be taken. */
function numbersIn({ start, value }: Span & { value: string }): (Span & { value: string })[] {
  const numbers: (Span & { value: string })[] = [];
  const dateHere = new RegExp(`^${DATE}`);
  let from = 0;
  let to = 0;
  const end = (): void => {
    if (to > from) numbers.push({ start: start + from, end: start + to, value: value.slice(from, to) });
  };
  let skipped = 0;
  for (const group of value.matchAll(/(?:\+|\()?\d+/g)) {
    if (group.index < skipped) continue;
    const rest = value.slice(group.index);
    const date = dateHere.exec(rest)?.[0];
    const isSecond = /^(?:\+|\(?0)/.test(rest) && digitsOf(value.slice(from, to)) >= 9 && digitsOf(rest) >= 7;
    if (date !== undefined || isSecond) {
      end();
      from = to = date === undefined ? group.index : group.index + date.length;
      skipped = to;
      if (date !== undefined) continue;
    }
    to = group.index + group[0].length;
  }
  end();
  return numbers;
}

function findPhones(text: string): Span[] {
  const international = spansOf(text, INTERNATIONAL)
    .flatMap(numbersIn)
    .filter(({ value }) => digitsOf(value) >= 7);
  const behindAWord: Span[] = [];
  let lineStart = 0;
  for (const line of text.split("\n")) {
    const word = line.search(PHONE_WORD);
    if (word >= 0) {
      for (const run of spansOf(line, DIGIT_GROUP).flatMap(numbersIn)) {
        if (run.start > word && digitsOf(run.value) >= 6 && !DATE_OR_ADDRESS.test(run.value)) behindAWord.push({ start: lineStart + run.start, end: lineStart + run.end });
      }
    }
    lineStart += line.length + 1;
  }
  return [...international, ...behindAWord];
}

const CURRENCY = String.raw`(?:CHF|EUR|USD|GBP|Fr\.|[€$£])`;

/** A group of digits, also one glued to a letter or an underscore. */
const LEFT_GROUP = /(?:\+|\()?\d(?:(?:[ .\-/]|[ ]?[()][ ]?)?\d){5,}/gu;
const CLOCK = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d+)?)?(?:Z|[+\-]\d\d:?\d\d)?`;
/** A date, with the time behind it, and a time alone. */
const WHEN = new RegExp(String.raw`(?<!\d)(?:${DATE}(?:[T ]${CLOCK})?|${CLOCK}(?!\d))`, "g");
/** What begins a line of a log as a time: seconds or milliseconds of the epoch, a date and time run together, the seconds since a start. */
const LOG_TIME = /^\s*\[?\s*(?:1\d{9}(?:\d{3})?(?:\.\d+)?|20\d{6}[T_\-]?\d{6}(?:[.,]\d+)?Z?|(?<=\[\s*)\d+\.\d{6})(?![\p{L}\p{N}])/u;

/** Every group of six digits or more that is no date, time, address, version or amount, and whether it stands alone. */
function digitsLeft(written: string): { value: string; isAlone: boolean }[] {
  const blank = (found: string): string => "\u0002".repeat(found.length);
  const line = written.replace(LOG_TIME, blank).replace(WHEN, blank);
  return spansOf(line, LEFT_GROUP).flatMap(({ start, end, value }) => {
    if (digitsOf(value) < 6 || DATE_OR_ADDRESS.test(value)) return [];
    const before = line.slice(0, start);
    const isVersion = /(?:(?<!\p{L})v|version ?)$/iu.test(before) || /^[1-9]\d{0,2}(?:\.\d{1,3}){2,}$/.test(value);
    const isAmount = new RegExp(`${CURRENCY} ?$`).test(before) || new RegExp(`^ ?${CURRENCY}`).test(line.slice(end)) || /^\d{1,3}(?:[ .]\d{3})*[.,]\d\d$/.test(value);
    const isAlone = !/[\p{L}\p{N}_]$/u.test(before) && !/^[\p{L}\p{N}_]/u.test(line.slice(end));
    return isVersion || isAmount ? [] : [{ value, isAlone }];
  });
}

/** Each value once, those that may be a telephone or an account number first, so that a log does not drown them. */
function groupsNamed(found: readonly { value: string; isAlone: boolean }[]): string[] {
  const isFirst = ({ value, isAlone }: { value: string; isAlone: boolean }): boolean => isAlone && digitsOf(value) >= 9 && digitsOf(value) <= 15;
  const ordered = [...found.filter(isFirst), ...found.filter((group) => !isFirst(group))];
  const byValue = new Map<string, string>();
  for (const { value } of ordered) {
    const key = value.replace(/[^\d+]/g, "");
    if (!byValue.has(key)) byValue.set(key, value);
  }
  return [...byValue.values()];
}

const QUOTED_VALUE = String.raw`=(?:"[^"\s]*"|'[^'\s]*')`;
const LINK_REST = String.raw`(?:${QUOTED_VALUE}|[^\s<>"'\x60])`;
const LINK = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:[a-z][a-z0-9+.-]*:\/\/|www\.)${LINK_REST}+`, "giu");
/** A web address written without a scheme, which counts where it has a path. */
const BARE_LINK = new RegExp(String.raw`(?<![\p{L}\p{N}@._/:\-])(?:[\p{L}\p{N}\-]+\.)+\p{L}{2,}(?::\d+)?\/${LINK_REST}*`, "giu");

function isLongRandom(path: string): boolean {
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(path)) return true;
  if ((path.match(/[A-Za-z0-9]{16,}/g) ?? []).some((run) => /\d/.test(run) && /[A-Za-z]/.test(run))) return true;
  return (path.match(/[A-Za-z0-9_-]{24,}/g) ?? []).some((run) => /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run));
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function carriesAPerson(link: string, lists: Lists): boolean {
  const [, user, path] = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:([^/?#]*)@)?[^/?#]*(.*)$/is.exec(link) as RegExpExecArray;
  if (user !== undefined && user !== "git") return true;
  if (/[?#]/.test(path)) return true;
  const plain = decoded(path);
  return findNames(plain, lists).found.length > 0 || findEmails(plain).length > 0 || isLongRandom(path);
}

function findLinks(text: string, written: (span: Span) => string, lists: Lists): Span[] {
  return [...spansOf(text, LINK), ...spansOf(text, BARE_LINK)].flatMap(({ start, value }) => {
    const span = { start, end: start + value.replace(/[.,;:!?)\]}]+$/, "").length };
    return carriesAPerson(written(span), lists) ? [span] : [];
  });
}

/** Whether what a find begins with, up to where another of its kind does, is the end of a written escape. */
const isEscapeTail = (text: string, from: number, to: number): boolean =>
  (text[from - 1] === "\\" && /^(?:[nrtfvb]|[nr]\\[nrt]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2})$/.test(text.slice(from, to))) || /^(?:\\+[nrt])+$|^(?:%(?:0[9aAdD]|20))+$/.test(text.slice(from, to));

/** What one pass over a text finds of the five kinds: a digit right behind a find is taken with it, and finds that overlap are one. */
function findsOnce(original: string, text: string, lists: Lists): { finds: Find[]; kept: string[] } {
  const names = findNames(text, lists);
  const withDigits = (seen: string, { start, end }: Span): Span => ({ start, end: end + (/^\p{Nd}*/u.exec(seen.slice(end)) as RegExpExecArray)[0].length });
  const inText = ({ text: seen, back, read }: Reading): Find[] =>
    (
      [
        ["LINK", findLinks(seen, (span) => read(original.slice(back(span).start, back(span).end)), lists)],
        ["EMAIL", findEmails(seen)],
        ["ACCOUNT", [...findAccounts(seen), ...findCards(seen)]],
        ["PHONE", findPhones(seen)],
      ] as const
    ).flatMap(([kind, spans]) => spans.map((span) => ({ kind, ...back(withDigits(seen, span)) })));
  const read = readingsOf(text).flatMap(inText);
  // A reading that knows no escape takes its last letters for the start of an address.
  const taken = read.filter((find) => !read.some((other) => other.kind === find.kind && other.end === find.end && other.start > find.start && isEscapeTail(original, find.start, other.start)));
  const all: Find[] = [
    ...taken,
    ...names.found.map((span): Find => ({ kind: "PERSON", ...withDigits(text, span) })),
  ].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const finds: Find[] = [];
  // The longest wins, and takes in what a shorter one holds beyond it, so that nothing of either is left.
  for (const find of all) {
    const overlapping = finds.filter((other) => find.start < other.end && find.end > other.start);
    if (overlapping.length === 0) {
      finds.push({ ...find });
      continue;
    }
    const [winner, ...others] = overlapping;
    winner.start = Math.min(find.start, ...overlapping.map((other) => other.start));
    winner.end = Math.max(find.end, ...overlapping.map((other) => other.end));
    for (const other of others) finds.splice(finds.indexOf(other), 1);
  }
  return { finds, kept: names.kept };
}

/** Passes until one finds nothing: a number that stands right behind a find shows only once that find is out of the way. */
function findsIn(original: string, lists: Lists): { finds: Find[]; kept: string[] } {
  let text = blanked(original);
  const finds: Find[] = [];
  const kept = new Set<string>();
  for (;;) {
    const pass = findsOnce(original, text, lists);
    for (const word of pass.kept) kept.add(word);
    // A link is taken from the text as it was, so one that holds a stand-in shape is found again and again.
    const fresh = pass.finds.filter((find) => text.slice(find.start, find.end).replace(/\u0001/g, "") !== "");
    if (fresh.length === 0) return { finds: finds.sort((a, b) => a.start - b.start), kept: [...kept] };
    for (const { start, end } of fresh) text = text.slice(0, start) + "\u0001".repeat(end - start) + text.slice(end);
    finds.push(...fresh);
  }
}

/** Two spellings of one value answer to one key. */
function keyOf(kind: Kind, written: string): string {
  const readings = readingsOf(written);
  const value = readings[readings.length - 1].text;
  if (kind === "PHONE") return value.replace(/[^\d+]/g, "");
  if (kind === "ACCOUNT") return value.replace(/[\s.\-]/g, "").toUpperCase();
  if (kind === "LINK") return value;
  return value.normalize("NFC").toUpperCase().toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");
}

/** `random` answers a whole number from nought to below the bound. */
export function maskTexts(texts: readonly string[], lists: Lists, random: (bound: number) => number): Masked {
  const read = texts.map((text) => findsIn(text, lists));
  const ownShapes = [...new Set(texts.flatMap((text) => text.match(SHAPE) ?? []))];
  const standIns = new Map<string, string>();
  const values: Record<string, string> = {};
  const counts = {} as Record<Kind, number>;
  for (const kind of KINDS) {
    const first = new Map<string, string>();
    read.forEach(({ finds }, index) => {
      for (const find of finds) {
        if (find.kind !== kind) continue;
        const value = texts[index].slice(find.start, find.end);
        if (!first.has(keyOf(kind, value))) first.set(keyOf(kind, value), value);
      }
    });
    const taken = ownShapes.filter((shape) => shape.startsWith(`${kind}_`)).map((shape) => shape.slice(kind.length + 1));
    const above = Math.max(0, ...taken.filter((number) => number.length <= 9).map(Number));
    const numbers = Array.from({ length: first.size }, (_, at) => above + at + 1);
    for (let at = numbers.length - 1; at > 0; at--) {
      const other = random(at + 1);
      [numbers[at], numbers[other]] = [numbers[other], numbers[at]];
    }
    [...first].forEach(([key, value], at) => {
      const standIn = `${kind}_${numbers[at]}`;
      standIns.set(`${kind} ${key}`, standIn);
      values[standIn] = value;
    });
    counts[kind] = first.size;
  }
  const masked = texts.map((text, index) => {
    let out = "";
    let from = 0;
    for (const { kind, start, end } of read[index].finds) {
      out += text.slice(from, start) + standIns.get(`${kind} ${keyOf(kind, text.slice(start, end))}`);
      from = end;
    }
    out += text.slice(from);
    return out;
  });
  return { texts: masked, table: { values, ownShapes }, counts, ...remaining(masked, lists) };
}

/** What still stands in texts that the person should be told of; a stand-in is none of it. */
export function remaining(texts: readonly string[], lists: Lists): Pick<Masked, "left" | "inside" | "kept"> {
  const shown = texts.map(blanked);
  const left = shown.flatMap((text) => readingsOf(text).slice(-1)[0].text.split("\n").flatMap(digitsLeft));
  return {
    left: groupsNamed(left),
    inside: [...new Set(shown.flatMap((text) => wordsHoldingNames(text, lists)))],
    kept: [...new Set(shown.flatMap((text) => findNames(text, lists).kept))],
  };
}

export function unmask(text: string, table: MaskTable): { text: string; unknown: string[] } {
  const unknown = new Set<string>();
  const out = text.replace(SHAPE, (shape) => {
    if (Object.hasOwn(table.values, shape)) return table.values[shape];
    if (!table.ownShapes.includes(shape)) unknown.add(shape);
    return shape;
  });
  return { text: out, unknown: [...unknown] };
}

/** The kinds of which something still stands in a masked text. */
export function secondLook(masked: string, lists: Lists): Kind[] {
  return [...new Set(findsIn(masked, lists).finds.map(({ kind }) => kind))];
}

export interface SecretFind {
  place: string;
  line: number;
  kind: string;
}

export function secretsIn(texts: readonly { place: string; text: string }[]): SecretFind[] {
  return texts.flatMap(({ place, text }) => {
    // Line by line of the text as written, so that a find behind a written line end keeps its place.
    const finds = [text, ...readingsOf(text).map((reading) => reading.text.replace(/\n/g, (end, at) => (text[reading.back({ start: at, end: at + 1 }).start] === "\n" ? end : " ")))].flatMap((seen) => scanText(place, seen, SECRET_RULES));
    return [...new Map(finds.map(({ line, pattern }) => [`${line} ${pattern}`, { place, line, kind: pattern }])).values()];
  });
}
