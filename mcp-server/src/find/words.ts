import { STOP_WORDS, stem, tokens } from "../knowledge/words.js";

/** The words a question is asked in, and where a text holds them. */

export interface AskedWord {
  /** The form it shares with its other forms, or the day it names. */
  root: string;
  /** What a text is scanned for: the start its other forms share. */
  start: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = MONTHS.map((month) => `${month}|${month.slice(0, 3)}`).join("|");
const WRITTEN_DAY = new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\.?|(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?),?\\s+(\\d{4})\\b`, "gi");

const NUMBERS: Readonly<Record<string, string>> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", twenty: "20", thirty: "30", forty: "40", fifty: "50", hundred: "100", thousand: "1000",
};

/** Words that ask rather than say what is asked for, beside those the knowledge search leaves out. */
const ASKING = new Set(["now", "get", "got", "tell", "please", "want", "need", "know", "thing", "look", "first", "then", "okay", "yes", "go", "make", "made", "do", "is", "am", "my", "me", "we", "us", "he", "she", "his", "her", "him", "own", "without", "within", "such", "take", "takes", "every", "everybody", "person"]);

/** Everyday words of two letters, which a capital at the start of a sentence makes no name. */
const SHORT_WORDS = new Set("am an as at be by do go he hi if in is it me my no of oh ok on or so to up us we".split(" "));

const ENDINGS = /(?:ization|ational|ation|ition|ment|ance|ence|ness|able|ible|ion|ity|ive|ful|al|er|or|ly)$/;
const SHORTEST_START = 5;

/** Fold accents without moving any letter, so that a place in the folded text is one in the text. */
export const foldInPlace = (text: string): string => text.replace(/[\u00c0-\u024f]/g, (letter) => letter.normalize("NFKD")[0]).toLowerCase();

const withDays = (text: string): string =>
  text.replace(WRITTEN_DAY, (_all, day: string | undefined, month: string | undefined, monthFirst: string | undefined, dayAfter: string | undefined, year: string) => {
    const at = MONTHS.findIndex((name) => name.startsWith((month ?? monthFirst ?? "").toLowerCase().slice(0, 3))) + 1;
    return `day${year}${String(at).padStart(2, "0")}${(day ?? dayAfter ?? "").padStart(2, "0")}`;
  });

function startOf(root: string): string {
  if (/^\d|^day\d/.test(root)) return root;
  const bare = root.replace(ENDINGS, "");
  return bare.length >= SHORTEST_START ? bare : root;
}

/** Two letters that are a name and no everyday word: written as one, with a capital or a digit. */
const shortNames = (question: string): Set<string> => new Set([...question.matchAll(/(?<![\w'])(?:[A-Z][a-zA-Z]|[A-Z]\d)(?![\w'])/g)].map(([name]) => name.toLowerCase()).filter((name) => !SHORT_WORDS.has(name)));

/** The words of a question that say what is asked for, each once. */
export function askedWords(question: string): AskedWord[] {
  const written = withDays(foldInPlace(question)).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "day$1$2$3");
  const short = shortNames(question);
  const kept = tokens(written).filter((token) => (token.length >= 3 || /^\d+$/.test(token) || short.has(token)) && !STOP_WORDS.has(token) && !ASKING.has(token));
  return [...new Set(kept.map((token) => (/^day\d/.test(token) ? token : stem(NUMBERS[token] ?? token))))].map((root) => ({ root, start: startOf(root) }));
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The ways a text writes a word that the question holds. */
function writtenAs({ root, start }: AskedWord): string {
  const day = /^day(\d{4})(\d{2})(\d{2})$/.exec(root);
  if (day !== null) {
    const month = MONTHS[Number(day[2]) - 1];
    const names = `(?:${month}|${month.slice(0, 3)})\\.?`;
    const number = `0?${Number(day[3])}(?:st|nd|rd|th)?`;
    return `${day[1]}-${day[2]}-${day[3]}|${number}\\s+${names},?\\s+${day[1]}|${names}\\s+${number},?\\s+${day[1]}`;
  }
  const inWords = Object.keys(NUMBERS).find((name) => NUMBERS[name] === root);
  if (/^\d/.test(root)) return `${escaped(root)}(?![\\w])${inWords === undefined ? "" : `|${inWords}(?![\\w])`}`;
  // The last letter may be the one that folding changed: story and stories, organise and organize.
  const shortened = start.length > 3 ? start.replace(/[iyz]$/, "") : start;
  if (root.length === 2) return `${escaped(root)}(?![a-z0-9])`;
  return `${escaped(shortened).replace(/z/g, "[sz]").replace(/licens/, "licen[cs]")}[a-z0-9]*`;
}

export interface FoundWord {
  /** The place of the word among those asked. */
  word: number;
  at: number;
  /** Whether it is the word itself or a relative that only starts alike. */
  isSame: boolean;
}

/** A reader that gives each place where a text already folded holds one of the asked words. */
export function wordFinder(words: readonly AskedWord[]): (folded: string) => FoundWord[] {
  if (words.length === 0) return () => [];
  const pattern = new RegExp(`(?<![a-z0-9])(?:${words.map((word) => writtenAs(word)).join("|")})`, "g");
  const byRoot = new Map(words.map(({ root }, index) => [root, index]));
  const meant = (written: string): Omit<FoundWord, "at"> | null => {
    const root = askedDay(written) ?? stem(NUMBERS[written] ?? written);
    const same = byRoot.get(root);
    if (same !== undefined) return { word: same, isSame: true };
    const relative = words.findIndex(({ start }) => start.length >= SHORTEST_START && root.startsWith(start));
    return relative === -1 ? null : { word: relative, isSame: false };
  };
  const known = new Map<string, Omit<FoundWord, "at"> | null>();
  return (folded) => {
    const found: FoundWord[] = [];
    for (const { 0: written, index } of folded.matchAll(pattern)) {
      let word = known.get(written);
      if (word === undefined) known.set(written, (word = meant(written)));
      if (word !== null) found.push({ ...word, at: index });
    }
    return found;
  };
}

function askedDay(written: string): string | undefined {
  if (!/\d{4}/.test(written) || !/[\s-]/.test(written)) return undefined;
  return withDays(written).replace(/^(\d{4})-(\d{2})-(\d{2})$/, "day$1$2$3");
}

/** The title says what a passage is about: when it holds less than half of what was asked, the passage is about something else. */
export const TITLED_SHARE = 0.5;
