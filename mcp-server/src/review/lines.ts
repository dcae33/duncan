import { join } from "node:path";
import { shellQuote } from "../heavy/shell.js";
import { git } from "../knowledge/git.js";
import { oneLine } from "./page.js";
import type { MarksRecord } from "./record.js";
import { mainParting } from "./work.js";

/** What a person gets with an approval: the words of the commit and the pull request, and the lines they run themselves. */

export interface Words {
  title: string;
  text: string;
}

/** The most the text of a pull request may take. */
const TEXT_LIMIT = 4000;
const TITLE_LIMIT = 150;

function withinText(text: string): string {
  if (text.length <= TEXT_LIMIT) return text;
  const head = text.slice(0, TEXT_LIMIT);
  const end = Math.max(...[".", "!", "?"].map((mark) => head.lastIndexOf(mark)));
  return end > 0 ? head.slice(0, end + 1) : head.slice(0, head.lastIndexOf(" "));
}

const withinTitle = (title: string): string => (title.length <= TITLE_LIMIT ? title : title.slice(0, title.lastIndexOf(" ", TITLE_LIMIT)));

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What of the work's own bookkeeping the words hold, which whoever uses the product cannot read; undefined when none. */
export function bookkeepingIn(record: MarksRecord, words: Words): string | undefined {
  const said = `${words.title}\n${words.text}`;
  const stem = record.work.plan?.replace(/\.md$/, "");
  const { milestone } = record.work;
  const whole = (name: string): string => `(?<![\\w-])${literal(name)}(?![\\w-])`;
  const sought: [string, RegExp][] = [
    ["an id", /\b(?:P\d+\.\d+|(?:FR|SC|done)-\d+|f\d+)\b/],
    ["a mark of the review", /\b(?:must[- ]be[- ]closed|must[- ]close|small[- ]gaps|not[- ]judged|does[- ]not[- ]apply)\b/i],
    ["a model's name", new RegExp(`\\b(?:claude|opus|sonnet|haiku|fable)\\b|${whole(record.model)}`, "i")],
    ...(stem === undefined ? [] : [["the plan's name", new RegExp(whole(stem), "i")] as [string, RegExp]]),
    // A name of one word is also a word of the language, so it counts only where it is called a plan's.
    ...(milestone === undefined ? [] : [["the plan's name", new RegExp(milestone.includes("-") ? whole(milestone) : `\\b(?:plan|milestone) ${literal(milestone)}\\b`, "i")] as [string, RegExp]]),
  ];
  return sought.find(([, pattern]) => pattern.test(said))?.[0];
}

/** The words of an approval: what the reviewer wrote where it can be used, else what the session words. */
export function wordsFor(record: MarksRecord, given: Partial<Words>): Words {
  const { judged } = record;
  const written = judged === undefined ? undefined : { title: oneLine(judged.title), text: oneLine(judged.changed) };
  const unfit = written === undefined ? "no reviewer's words" : bookkeepingIn(record, written);
  const hasGiven = given.title !== undefined || given.text !== undefined;
  if (unfit === undefined && written !== undefined) {
    if (hasGiven) throw new Error("The commit message and the pull request text stay as the reviewer wrote what changed: leave title and text out.");
    return { title: withinTitle(written.title), text: withinText(written.text) };
  }
  const why = written === undefined ? "No reviewer wrote what changed" : `What the reviewer wrote holds ${unfit}`;
  if (given.title === undefined || given.text === undefined) throw new Error(`${why}: give title and text, saying what changed for whoever uses the product, with no plan, task, mark or model in them.`);
  const words = { title: oneLine(given.title), text: oneLine(given.text) };
  const held = bookkeepingIn(record, words);
  if (held !== undefined) throw new Error(`The title and text hold ${held}: word them anew.`);
  return { title: withinTitle(words.title), text: withinText(words.text) };
}

const branchNameOf = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 50).replace(/-+$/, "") || "reviewed-change";

/** The files that differ from the last commit and still need staging or a commit. */
async function uncommittedIn(folder: string): Promise<{ toStage: string[]; any: boolean }> {
  const listing = (await git(folder, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"])) ?? "";
  const entries = listing.split("\0").filter((entry) => entry !== "");
  // A removal that is staged already cannot be named to git add.
  return { toStage: entries.filter((entry) => !entry.startsWith("D ")).map((entry) => entry.slice(3)), any: entries.length > 0 };
}

async function freeBranch(folder: string, wanted: string): Promise<string> {
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? wanted : `${wanted}-${number}`;
    if ((await git(folder, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) === null) return name;
  }
}

/** The lines that branch, commit and push the reviewed files, each whole in itself. Nothing here runs them. */
export async function commandLines(folder: string, title: string): Promise<string[]> {
  const current = (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() ?? "";
  const needsBranch = current === "" || (await mainParting(folder)).onMain;
  const branch = needsBranch ? await freeBranch(folder, branchNameOf(title)) : current;
  const { toStage, any } = await uncommittedIn(folder);
  // A name with a line break would pass for a line of its own.
  if (toStage.some((path) => /[\x00-\x1f]/.test(path))) throw new Error("A file's name holds a control character, so no lines can be given: rename it and ask for a new review.");
  const line = (...words: string[]): string => ["git", "-C", folder, ...words].map(shellQuote).join(" ");
  return [
    ...(needsBranch ? [line("switch", "-c", branch)] : []),
    ...(toStage.length === 0 ? [] : [line("add", "--", ...toStage.map((path) => join(folder, path)))]),
    ...(any ? [line("commit", "-m", title)] : []),
    line("push", "-u", "origin", branch),
  ];
}
