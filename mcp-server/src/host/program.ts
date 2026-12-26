import { readlinkSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isInside, readOwnedLine } from "../models/credential.js";
import type { ProgramSetting } from "../workspaces/part-settings.js";
import { createRefusalLog } from "./refusals.js";

/** The program that runs the host, and the pass it shows with each request. A refusal never carries a part of the pass. */

export class ProgramProblem extends Error {}

const PASS_SIGNS = { least: 32, most: 512 };
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

const LINKS_FOLLOWED = 40;

const linkedTo = (path: string): string | undefined => {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
};

/** Every entry the path leads through, link by link. */
function entriesOf(path: string): string[] {
  const entries: string[] = [];
  let rest = resolve(path).split(sep).slice(1);
  let at: string = sep;
  let links = 0;
  while (rest.length > 0 && links <= LINKS_FOLLOWED) {
    const next = join(at, rest[0]);
    rest = rest.slice(1);
    entries.push(next);
    const target = linkedTo(next);
    if (target === undefined) at = next;
    else {
      links += 1;
      rest = [...resolve(at, target).split(sep).slice(1), ...rest];
      at = sep;
    }
  }
  return entries;
}

const realOf = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return resolve(folder);
  }
};

/** The pass as its file holds it; the file must be outside the folders given: the install and its workspaces. */
export function readProgramPass(setting: ProgramSetting, outside: readonly string[]): string {
  const refuse = (why: string): ProgramProblem => new ProgramProblem(`The pass file ${setting.passFile} ${why}.`);
  // Stricter than for the credential: a session that can write a link on the way could point it at a pass it knows.
  const folders = outside.flatMap((folder) => [resolve(folder), realOf(folder)]);
  if (entriesOf(setting.passFile).some((entry) => folders.some((folder) => isInside(folder, entry)))) throw refuse("is inside the install or a workspace; keep it outside both");
  const { value } = readOwnedLine(setting.passFile, outside, refuse);
  if (!VISIBLE_ASCII.test(value)) throw refuse("holds a space or a sign that is not visible ASCII");
  if (value.length < PASS_SIGNS.least) throw refuse(`holds fewer than ${PASS_SIGNS.least} signs`);
  if (value.length > PASS_SIGNS.most) throw refuse(`holds more than ${PASS_SIGNS.most} signs`);
  return value;
}

const isTenfold = (count: number): boolean => /^10*$/.test(String(count));

export interface WrongTries {
  note: () => void;
  close: () => void;
}

/**
 * Every refusal to somebody without the pass goes through here. It is counted by the hour and said,
 * with nothing of what was tried, and never shuts the pass: any program of the machine could
 * otherwise stop the host.
 */
export function createWrongTries(rootDir: string, say: (line: string) => void = (line) => console.error(line), now: () => Date = () => new Date()): WrongTries {
  const log = createRefusalLog(rootDir, now);
  let hour = "";
  let count = 0;
  return {
    note: () => {
      log.note("127.0.0.1");
      const present = `${now().toISOString().slice(0, 13)}:00Z`;
      if (present !== hour) {
        hour = present;
        count = 0;
      }
      count += 1;
      // Said at the first and at each tenfold, so a flood of tries is no flood of lines.
      if (isTenfold(count)) say(`Refused without the pass in the hour from ${hour}: ${count} so far.`);
    },
    close: log.close,
  };
}
