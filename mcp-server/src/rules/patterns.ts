/**
 * The signs of a machine's text that are no fixed word: a frame of a sentence, a layout, what a chat
 * program leaves behind. A rule names one by its name and carries no expression of its own. Each is
 * found by its form alone, so the same text always gives the same answer. Code and quoted lines are not
 * read, since nobody writes those as their own sentence.
 */

/** A run of signs in a text, by where it starts and ends. */
type Span = [start: number, end: number];

export interface Pattern {
  /** What it finds, as a sentence for a person. */
  finds: string;
  /** The published finding it comes from. */
  source: string;
  /** Where it stands in a text whose code and quoted lines are blank. */
  find: (prose: string) => Span[];
}

const SHOWN_LENGTH = 80;

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** Blank what stands in inline code in one paragraph: a run of backticks up to the next run of the same length. */
function withoutInlineCode(paragraph: string): string {
  const runs = [...paragraph.matchAll(/`+/g)].map((run) => ({ start: run.index, length: run[0].length }));
  const nextOfLength = new Map<number, number>();
  const closing = new Array<number | undefined>(runs.length);
  for (let index = runs.length - 1; index >= 0; index--) {
    closing[index] = nextOfLength.get(runs[index].length);
    nextOfLength.set(runs[index].length, index);
  }
  let prose = "";
  let from = 0;
  for (let index = 0; index < runs.length; index++) {
    const close = closing[index];
    if (close === undefined) continue;
    const end = runs[close].start + runs[close].length;
    prose += paragraph.slice(from, runs[index].start) + blank(paragraph.slice(runs[index].start, end));
    from = end;
    index = close;
  }
  return prose + paragraph.slice(from);
}

/** A text with its fenced blocks and quoted lines blank, every other character where it stood. */
export function withoutBlocks(text: string): string {
  let fence: string | undefined;
  const lines = text.split("\n").map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (mark !== undefined && mark.startsWith(fence) && line.trim() === mark) fence = undefined;
      return blank(line);
    }
    if (mark !== undefined && !line.slice(line.indexOf(mark) + mark.length).includes("`")) {
      fence = mark;
      return blank(line);
    }
    return /^\s{0,3}>/.test(line) ? blank(line) : line;
  });
  return lines.join("\n");
}

/** The same with its inline code blank too. */
export const proseOf = (text: string): string => withoutBlocks(text).split(/(\n[^\S\n]*\n)/).map(withoutInlineCode).join("");

/** A paragraph's lines as one, so that a sentence broken over two lines is found; every character keeps its place. */
const unwrapped = (prose: string): string => prose.replace(/\n(?=[^\S\n]*[^\s#*+-])/g, " ");

const spansOf = (expression: RegExp, text: string): Span[] => [...text.matchAll(expression)].map((match) => [match.index, match.index + match[0].length]);

/** Part of one sentence; a point inside a name or a number does not end it. */
const WITHIN = String.raw`(?:[^.!?;\n]|\.(?=\S))`;
/** The start of a second half that says what the thing is. */
const IT_IS = String.raw`(?:it|they|this|that|these)(?:['\u2019](?:s|re)| is| are)`;
const HEAD = "(?:an?|the|about|your|our|their)";

const NOT_JUST_BUT = new RegExp(String.raw`\bnot (?:just|only|merely|simply) ${WITHIN}{1,120}?(?:\bbut\b|[,;\u2013\u2014] ?${IT_IS}\b)`, "gi");
const NOT_THIS_ITS_THAT = new RegExp(String.raw`(?:\b(?:is|are) not|\b(?:is|are)n['\u2019]t|['\u2019](?:s|re) not) ${HEAD} ${WITHIN}{1,80}?[,;.\u2013\u2014]\s{0,2}${IT_IS} ${HEAD}\b`, "gi");
const CLAUSE_VERBS = "highlighting|underscoring|emphasi[sz]ing|showcasing|reflecting|fostering|ensuring";
const CLAUSE_ON_THE_END = new RegExp(String.raw`, (?:${CLAUSE_VERBS}) (?!(?:and|or|of|for)\b)[\p{L}\p{N}]${WITHIN}{4,200}?(?=[.!?](?:\s|$)|\n|$)`, "giu");
const CLOSING_WORDS = /(?<=^|\n[^\S\n]*\n)(?:in conclusion\b|in summary\b|overall,|despite these challenges\b)/gi;
const CHAT_MARKUP = /\boaicite\b|\boai_citation\b|(?<![\p{L}\p{N}_])(?:cite)?turn\d+(?:search|news|view|fetch|file|image)\d+/gu;
const PLACEHOLDER = /\bINSERT_(?:[A-Z0-9]+_)*(?:URL|LINK|HERE)\b|\bPASTE_(?:[A-Z0-9]+_)+HERE\b|\b(?:19|20)\d\d-XX-XX\b/g;
const TEMPLATE_FIELD = /\{\{[^{}\n]{1,80}\}\}|<%/;

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s{1,3}/;
const BOLD_OPENING = /^(?:\*\*(?! )[^*]{1,80}(?::\*\*|\*\*:)|__(?! )[^_]{1,80}(?::__|__:))\s+["\u201c(]?\p{Lu}/u;
const LEAST_ITEMS = 3;

/** The lists in which three items or more, and more than half, open with a bold phrase, a colon and a new sentence; a term in code is an entry of a reference. */
function boldLists(prose: string): Span[] {
  const found: Span[] = [];
  let list: { start: number; end: number; items: number; bold: number } | undefined;
  const close = (): void => {
    if (list !== undefined && list.bold >= LEAST_ITEMS && list.bold * 2 > list.items) found.push([list.start, list.end]);
    list = undefined;
  };
  let position = 0;
  for (const line of prose.split("\n")) {
    const mark = LIST_ITEM.exec(line);
    if (mark !== null) {
      list ??= { start: position, end: position + line.length, items: 0, bold: 0 };
      list.items++;
      if (BOLD_OPENING.test(line.slice(mark[0].length))) list.bold++;
    } else if (/^\S/.test(line)) close();
    position += line.length + 1;
  }
  close();
  return found;
}

/** Marks that say how something stands, such as done or failed, which a list of states is made of. */
const STATE_MARKS = String.raw`\u2611\u26a0\u2705\u2714\u2716\u274c\u274e\u{1f534}\u{1f535}\u{1f7e0}-\u{1f7eb}`;
const EMOJI_OPENING = new RegExp(String.raw`^[^\S\n]*(?:#{1,6}|[-*+]|\d{1,3}[.)])[^\S\n]+(?:\*\*)?(?![${STATE_MARKS}])(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\ufe0f)[^\n]{0,80}`, "gmu");

const WIKIPEDIA = "Signs of AI writing, English Wikipedia, https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing";
const REINHART = "Reinhart and others, Do LLMs write like humans?, https://arxiv.org/abs/2410.16107";

/** The closed set of patterns a rule can name. */
export const PATTERNS = {
  "chat-markup": {
    finds: "What a chat program leaves of its own markup for sources, such as oaicite or turn0search0.",
    source: WIKIPEDIA,
    find: (prose) => spansOf(CHAT_MARKUP, prose),
  },
  "unfilled-placeholder": {
    finds: "A place in capitals that was never filled in, such as INSERT_SOURCE_URL or 2025-XX-XX; a template with fields of its own is passed over.",
    source: WIKIPEDIA,
    find: (prose) => (TEMPLATE_FIELD.test(prose) ? [] : spansOf(PLACEHOLDER, prose)),
  },
  "not-just-but": {
    finds: "A sentence built as not just this, but that, also with only, merely or simply.",
    source: WIKIPEDIA,
    find: (prose) => spansOf(NOT_JUST_BUT, unwrapped(prose)),
  },
  "not-this-it-is-that": {
    finds: "A thing named by what it is not and then by what it is: it's not a tool, it's a partner; also over two short sentences.",
    source: WIKIPEDIA,
    find: (prose) => spansOf(NOT_THIS_ITS_THAT, unwrapped(prose)),
  },
  "clause-on-the-end": {
    finds: "A clause hung on the end of a sentence that says what it shows, such as: , highlighting the need for care.",
    source: `${WIKIPEDIA}; ${REINHART}`,
    find: (prose) => spansOf(CLAUSE_ON_THE_END, unwrapped(prose)),
  },
  "closing-words": {
    finds: "A paragraph that opens with In conclusion, In summary, Overall or Despite these challenges.",
    source: WIKIPEDIA,
    find: (prose) => spansOf(CLOSING_WORDS, prose),
  },
  "bold-list": {
    finds: "A list in which most items open with a bold phrase, a colon and a new sentence.",
    source: WIKIPEDIA,
    find: boldLists,
  },
  "emoji-opening": {
    finds: "An emoji before the words of a heading or a list's item; a mark that says how something stands is passed over.",
    source: WIKIPEDIA,
    find: (prose) => spansOf(EMOJI_OPENING, prose),
  },
} satisfies Record<string, Pattern>;

export type PatternName = keyof typeof PATTERNS;
export const PATTERN_NAMES = Object.keys(PATTERNS) as PatternName[];

/** Each place where a pattern stands in a text, with its words as they stand there, cut short. */
export function findPattern(name: PatternName, text: string): string[] {
  return PATTERNS[name].find(proseOf(text)).map(([start, end]) => {
    const words = text.slice(start, end).replace(/\s+/g, " ").replace(/^, /, "");
    return words.length > SHOWN_LENGTH ? `${words.slice(0, SHOWN_LENGTH).trimEnd()}...` : words;
  });
}
