import { join } from "node:path";
import { git } from "../knowledge/git.js";
import { type ClaimedState, keptFolder, treeOfFiles } from "./claimed-state.js";

/**
 * The tests made weaker since a task was claimed, read by code from the change and with no model: a test
 * file or a test taken out, a test skipped, an expectation that was there and changed, a limit made wider.
 * Nothing is refused, since a changed wish changes its test; the close names each and asks for the reason.
 * A test only moved or renamed is not named, and neither is an expectation that was added.
 */

export type Weakening = "file-removed" | "test-removed" | "test-skipped" | "expectation-changed" | "limit-wider";

export interface WeakerTest {
  /** The test file, from the repository's top, with the repository's folder from the codebases folder. */
  file: string;
  what: Weakening;
  detail: string;
}

const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/.*\.[cm]?[jt]sx?$|\.(test|spec)\.[cm]?[jt]sx?$/;
export const isReadTest = (path: string): boolean => TEST_FILE.test(path);
const TEST_TITLE = /^\s*x?(?:it|test)(?:\.(?:skip|only|todo|each\([^)]*\)))?\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/;
const SKIP = /\b(?:x(?:it|test|describe)|(?:it|test|describe)\.(?:skip|todo))\s*\(/g;
const EXPECTATION = /\bexpect\s*\(/;
/** Matchers whose number is a limit: an upper one grows wider, a lower one wider as it falls. */
const UPPER = /\.(toBeLessThan|toBeLessThanOrEqual)\s*\(\s*(-?[\d.]+)/;
const LOWER = /\.(toBeGreaterThan|toBeGreaterThanOrEqual)\s*\(\s*(-?[\d.]+)/;

interface FileDiff {
  status: string;
  before: string;
  after: string;
  removed: string[];
  added: string[];
  /** The file after the change, its blanks taken out, to tell an expectation only laid out anew. */
  afterSquashed: string;
}

/** The diff of the test files between two trees, file by file, renames found by git. */
async function testDiffs(repository: string, from: string, to: string, asText: boolean): Promise<FileDiff[]> {
  const names = (await git(repository, ["diff", "-M", "--name-status", "-z", from, to])) ?? "";
  const parts = names.split("\0").filter((part) => part !== "");
  const files: FileDiff[] = [];
  for (let at = 0; at < parts.length; ) {
    const status = parts[at];
    const paired = status.startsWith("R") || status.startsWith("C");
    const before = parts[at + 1];
    const after = paired ? parts[at + 2] : before;
    at += paired ? 3 : 2;
    if (!TEST_FILE.test(before) && !TEST_FILE.test(after)) continue;
    const diff = status === "D" ? "" : ((await git(repository, ["diff", "-M", "--unified=0", ...(asText ? ["--text"] : []), from, to, "--", ...new Set([before, after])])) ?? "");
    const lines = diff.split("\n");
    const afterText = status === "D" ? "" : ((await git(repository, ["show", `${to}:${after}`])) ?? "");
    files.push({
      afterSquashed: squashed(afterText),
      status,
      before,
      after,
      removed: lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).map((line) => line.slice(1)),
      added: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1)),
    });
  }
  return files;
}

const titles = (lines: string[]): string[] => lines.flatMap((line) => TEST_TITLE.exec(line)?.[2] ?? []);
const skips = (lines: string[]): number => lines.reduce((sum, line) => sum + (line.match(SKIP)?.length ?? 0), 0);
const numbersOut = (line: string): string => line.trim().replace(/-?\d+(\.\d+)?/g, "#");
/** Text with its blanks, and the commas a formatter adds before a closing bracket, taken out. */
const squashed = (text: string): string => text.replace(/\s+/g, "").replace(/,([}\])])/g, "$1");

/** What a change of one test file makes weaker. */
function weakeningsOf(file: FileDiff): Omit<WeakerTest, "file">[] {
  if (file.status === "D") return [{ what: "file-removed", detail: `the test file ${file.before} was taken out` }];
  const found: Omit<WeakerTest, "file">[] = [];
  const gone = titles(file.removed).filter((title) => !titles(file.added).includes(title));
  // A title that left while as many came is taken for a rename.
  const taken = gone.length - titles(file.added).filter((title) => !titles(file.removed).includes(title)).length;
  if (taken > 0) found.push({ what: "test-removed", detail: `${taken} test(s) fewer, among them: ${gone.map((title) => `"${title}"`).join(", ")}` });
  const skipped = skips(file.added) - skips(file.removed);
  if (skipped > 0) found.push({ what: "test-skipped", detail: `${skipped} test(s) or block(s) newly skipped` });

  const added = new Set(file.added.map((line) => line.trim()));
  const changed = file.removed.filter((candidate) => EXPECTATION.test(candidate) && !added.has(candidate.trim()) && !file.afterSquashed.includes(squashed(candidate)));
  for (const line of changed) {
    const twin = file.added.find((candidate) => numbersOut(candidate) === numbersOut(line));
    const wider = twin === undefined ? undefined : widened(line, twin);
    found.push(wider === undefined ? { what: "expectation-changed", detail: `was: ${line.trim()}` } : { what: "limit-wider", detail: wider });
  }
  return found;
}

/** How a limit grew between two lines that differ only in their numbers, or undefined when it did not. */
function widened(before: string, after: string): string | undefined {
  for (const [matcher, grows] of [[UPPER, 1], [LOWER, -1]] as const) {
    const [was, is] = [matcher.exec(before), matcher.exec(after)];
    if (was !== null && is !== null && (Number(is[2]) - Number(was[2])) * grows > 0) return `${was[1]}(${was[2]}) became ${is[1]}(${is[2]})`;
  }
  return undefined;
}

/** The tests made weaker between two trees of one repository; asText reads the lines of a file the repository calls binary. */
export async function weakerBetween(repository: string, from: string, to: string, prefix = "", asText = false): Promise<WeakerTest[]> {
  return (await testDiffs(repository, from, to, asText)).flatMap((file) => weakeningsOf(file).map((entry) => ({ file: `${prefix}${file.after}`, ...entry })));
}

/** The tests made weaker since the claim, in each repository it kept; none where nothing was kept. */
export async function weakerSinceClaim(claimed: ClaimedState | undefined, codebasesDir: string): Promise<WeakerTest[]> {
  if (claimed === undefined || "once" in claimed) return [];
  const found: WeakerTest[] = [];
  for (const kept of claimed.repositories) {
    const dir = keptFolder(codebasesDir, kept);
    const now = await treeOfFiles(dir);
    if (now !== null && now !== kept.tree) found.push(...(await weakerBetween(dir, kept.tree, now, `${kept.path}/`)));
  }
  return found;
}

/** The line of a close's answer that names them and asks for the reasons. */
export const describeWeaker = (found: WeakerTest[]): string =>
  `Tests made weaker since the claim: ${found.map((entry) => `${entry.file}: ${entry.detail}`).join("; ")}. Write the reason for each in the task's notes.`;
