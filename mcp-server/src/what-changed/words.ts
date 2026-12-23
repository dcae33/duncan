import type { ChangeLine } from "../utils/repository-change.js";

/** A stretch of a line, as start and end offsets in its text. */
export type Stretch = [start: number, end: number];

// Longest product of two token counts compared; a longer pair goes unmarked so a huge line stays cheap.
const LARGEST_COMPARISON = 250_000;
// Below this share of the longer side in common, marking would mark nearly everything.
const SMALLEST_SHARED = 0.4;

const tokensOf = (text: string): string[] => text.match(/\w+|\s+|[^\w\s]/gu) ?? [];

function stretchesOf(tokens: string[], kept: Set<number>): Stretch[] {
  const stretches: Stretch[] = [];
  let position = 0;
  tokens.forEach((token, at) => {
    const end = position + token.length;
    if (!kept.has(at)) {
      const last = stretches[stretches.length - 1];
      if (last !== undefined && last[1] === position) last[1] = end;
      else stretches.push([position, end]);
    }
    position = end;
  });
  return stretches;
}

function comparePair(removed: string, added: string): [Stretch[], Stretch[]] | null {
  const left = tokensOf(removed);
  const right = tokensOf(added);
  if (left.length * right.length > LARGEST_COMPARISON) return null;
  const table = Array.from({ length: left.length + 1 }, () => new Uint32Array(right.length + 1));
  for (let row = left.length - 1; row >= 0; row--) {
    for (let column = right.length - 1; column >= 0; column--) {
      table[row][column] =
        left[row] === right[column] ? table[row + 1][column + 1] + 1 : Math.max(table[row + 1][column], table[row][column + 1]);
    }
  }
  const keptLeft = new Set<number>();
  const keptRight = new Set<number>();
  for (let row = 0, column = 0; row < left.length && column < right.length; ) {
    if (left[row] === right[column]) {
      keptLeft.add(row++);
      keptRight.add(column++);
    } else if (table[row + 1][column] >= table[row][column + 1]) row++;
    else column++;
  }
  // Shared spaces alone do not make two lines alike, so only words and signs count toward the share.
  const wordsOf = (tokens: string[], kept?: Set<number>) =>
    tokens.filter((token, at) => token.trim() !== "" && (kept === undefined || kept.has(at))).length;
  if (wordsOf(left, keptLeft) < SMALLEST_SHARED * Math.max(wordsOf(left), wordsOf(right))) return null;
  return [stretchesOf(left, keptLeft), stretchesOf(right, keptRight)];
}

/**
 * The words that differ inside each changed line, one list per input line and empty where nothing is
 * marked. Only a block of removed lines followed by as many added lines is compared, pair by pair.
 */
export function markWords(lines: Pick<ChangeLine, "kind" | "text">[]): Stretch[][] {
  const marks: Stretch[][] = lines.map(() => []);
  for (let at = 0; at < lines.length; at++) {
    if (lines[at].kind !== "removed") continue;
    let removedEnd = at;
    while (lines[removedEnd]?.kind === "removed") removedEnd++;
    let addedEnd = removedEnd;
    while (lines[addedEnd]?.kind === "added") addedEnd++;
    if (removedEnd - at === addedEnd - removedEnd) {
      for (let offset = 0; offset < removedEnd - at; offset++) {
        const pair = comparePair(lines[at + offset].text, lines[removedEnd + offset].text);
        if (pair !== null) {
          marks[at + offset] = pair[0];
          marks[removedEnd + offset] = pair[1];
        }
      }
    }
    at = addedEnd - 1;
  }
  return marks;
}
