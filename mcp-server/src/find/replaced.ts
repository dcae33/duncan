import type { CutPassage } from "./passages.js";

/** Which decisions a later one replaced, read from the words the records use for it; what is written another way is left as it is. */

/** Words by which a later decision says that an earlier one is replaced; "changes" says so of a part. */
const REPLACES = "replaces|supersedes|reverses|overrides|withdraws|revokes|changes";
const REFERENCES = String.raw`decisions? (\d+(?:(?:, (?:and )?| and )\d+)*)(?! of\b)|\x60?((?:[\w.-]+\/)*[\w.-]+\.md)`;
/** Up to a few words may stand between, as in "replaces the order of decisions 3 and 4". */
const FORWARD = new RegExp(String.raw`(?<!\b(?:not|nothing|never|nor|no) )\b(${REPLACES})\s+((?:(?!\b(?:see|as|unlike)\b)[^.;:()\n\x60]){0,60}?)\[?(?:${REFERENCES})`, "gi");
/** What the older text says of itself stands at the start of a sentence or in its status. */
const OF_ITSELF = String.raw`(?:^|[.:(*]\s*|\bthis (?:decision |section |rule )?(?:is |was |has been )?)`;
const BACKWARD = new RegExp(String.raw`${OF_ITSELF}(?:superseded|replaced|reversed|withdrawn|overridden) by\s+\[?(?:${REFERENCES})`, "im");
const NO_LONGER = /(?:^|[.:(*]\s*|\bthis (?:decision |section |rule )?)no longer (?:holds|applies)\b/im;
const ENDS = /[^.;:\n]*\bno longer (?:holds?|appl(?:y|ies))\b[^.;:\n]*/gi;
const IN_PART = /\b(?:part|parts|sentence|point|line|clause|bit)\b/i;

export interface Replaced {
  /** The passage that holds in its place, or undefined when none is named. */
  by?: CutPassage;
  isInPart: boolean;
}

const isNumbered = (passage: CutPassage): boolean => passage.number !== undefined;
const isDecision = (passage: CutPassage): boolean => passage.record.kind === "decision";
const placeOf = (passage: CutPassage): string => `${passage.record.file}:${passage.line}`;

function isLater(newer: CutPassage, older: CutPassage): boolean {
  if (newer.record.file === older.record.file && isNumbered(newer) && isNumbered(older)) return (newer.number ?? 0) > (older.number ?? 0);
  return newer.date !== undefined && older.date !== undefined && newer.date >= older.date;
}

/** Finds the passages a reference means, seen from the passage that makes it. */
class Decisions {
  private readonly byNumber = new Map<number, CutPassage[]>();
  private readonly byName = new Map<string, CutPassage[]>();

  constructor(passages: readonly CutPassage[]) {
    for (const passage of passages) {
      if (passage.number !== undefined) this.byNumber.set(passage.number, [...(this.byNumber.get(passage.number) ?? []), passage]);
      const name = passage.record.file.split("/").at(-1) ?? "";
      this.byName.set(name, [...(this.byName.get(name) ?? []), passage]);
    }
  }

  numbered(number: number, from: CutPassage): CutPassage[] {
    const all = this.byNumber.get(number) ?? [];
    const inFile = all.filter((passage) => passage.record.file === from.record.file);
    if (inFile.length > 0) return inFile.slice(0, 1);
    const inProject = all.filter((passage) => passage.record.project === from.record.project && passage.record.workspace === from.record.workspace);
    // Two files that both hold the number leave open which is meant.
    return inProject.length === 1 ? inProject : [];
  }

  inFile(path: string, from: CutPassage): CutPassage[] {
    return (this.byName.get(path.split("/").at(-1) ?? "") ?? []).filter((passage) => passage.record.workspace === from.record.workspace && passage.record.file !== from.record.file);
  }

  meant(numbers: string | undefined, path: string | undefined, from: CutPassage): CutPassage[] {
    if (numbers !== undefined) return (numbers.match(/\d+/g) ?? []).flatMap((number) => this.numbered(Number(number), from));
    return path === undefined ? [] : this.inFile(path, from);
  }
}

/** Every passage that was replaced, with the one that holds in its place at the end of the chain. */
export function replacedPassages(passages: readonly CutPassage[]): Map<CutPassage, Replaced> {
  const decisions = passages.filter(isDecision);
  const known = new Decisions(decisions);
  const direct = new Map<CutPassage, Replaced>();
  const note = (older: CutPassage, by: CutPassage, isInPart: boolean): void => {
    const before = direct.get(older);
    // A whole replacement says more than one in part, and the last one said is the one that holds.
    if (older === by || !isLater(by, older) || (before !== undefined && !before.isInPart && isInPart)) return;
    if (before?.by === undefined || before.isInPart !== isInPart || isLater(by, before.by)) direct.set(older, { by, isInPart });
  };
  for (const passage of decisions) {
    for (const [, verb, between, numbers, path] of passage.text.matchAll(FORWARD)) {
      const isInPart = /^changes$/i.test(verb) || IN_PART.test(between);
      for (const older of known.meant(numbers, path, passage)) note(older, passage, isInPart);
    }
    const own = BACKWARD.exec(passage.text);
    if (own !== null) {
      const [newer] = known.meant(own[1], own[2], passage);
      if (newer !== undefined) for (const older of isNumbered(passage) ? [passage] : known.inFile(passage.record.file, newer)) note(older, newer, false);
    } else if (NO_LONGER.test(passage.text) && !direct.has(passage)) direct.set(passage, { isInPart: false });
  }

  const held = new Map<CutPassage, Replaced>();
  for (const [older, { by, isInPart }] of direct) {
    const seen = new Set([older]);
    let last = by;
    while (last !== undefined && !seen.has(last)) {
      seen.add(last);
      const next = direct.get(last);
      if (next?.by === undefined || next.isInPart) break;
      last = next.by;
    }
    held.set(older, { ...(last === undefined ? {} : { by: last }), isInPart });
  }
  return held;
}

/** How a replaced passage is marked. */
export const replacedMark = ({ by, isInPart }: Replaced): string => (by === undefined ? "nothing named; its own text says that it no longer holds" : `${placeOf(by)}${isInPart ? " (in part)" : ""}`);

/** Where a text has a sentence saying that something no longer holds, from and to. */
export const sentencesThatEnd = (text: string): [number, number][] => (!/\bno longer\b/i.test(text) ? [] : [...text.matchAll(ENDS)].map((one) => [one.index, one.index + one[0].length]));
