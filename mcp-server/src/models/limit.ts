import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { commandAt } from "../self-improving/paths.js";

/**
 * The spending limit: four numbers in a file of their own at the install's root. A file that is wrong
 * is reported by its fields and is never taken for no limit, since that would let a key spend freely.
 */

export const LIMIT_FILE = "spending-limit.yaml";

/** The share of the day or the month at which a warning is given, when the file names none. */
export const DEFAULT_WARN_SHARE = 0.75;

export interface SpendingAmounts {
  /** Dollars. */
  month: number;
  day: number;
  session: number;
  /** Above zero and at most one. */
  warnShare: number;
}

export type LimitReading = { state: "none" } | { state: "set"; amounts: SpendingAmounts } | { state: "wrong"; problems: string[] };

const dollars = (field: string): z.ZodNumber => z.number({ error: `${field} must be a number of dollars` }).positive(`${field} must be above zero`).finite(`${field} must be a number of dollars`);

const fileSchema = z.strictObject({
  month: dollars("month"),
  day: dollars("day"),
  session: dollars("session"),
  warnShare: z
    .number({ error: "warnShare must be a number" })
    .gt(0, "warnShare must be above zero")
    .max(1, "warnShare must be at most one")
    .optional(),
});

export const limitPath = (rootDir: string): string => join(rootDir, LIMIT_FILE);

/** One line each, starting with the field at fault. */
function problemsOf(error: z.ZodError, candidate: unknown): string[] {
  const given = typeof candidate === "object" && candidate !== null ? candidate : {};
  return error.issues.flatMap((issue) => {
    if (issue.code === "unrecognized_keys") return issue.keys.map((key) => `${key}: does not belong here`);
    const field = issue.path.join(".");
    if (field === "") return [issue.message];
    if (!(field in given)) return [`${field}: is required`];
    return [`${field}: ${issue.message.replace(`${field} `, "")}`];
  });
}

/** The order the amounts must keep, as problems. */
function orderProblems(amounts: Pick<SpendingAmounts, "month" | "day" | "session">): string[] {
  const problems: string[] = [];
  if (amounts.session > amounts.day) problems.push("session: must be no more than day");
  if (amounts.day > amounts.month) problems.push("day: must be no more than month");
  return problems;
}

/** What the amounts are, or the problems with them. */
export function checkAmounts(candidate: unknown): { amounts: SpendingAmounts } | { problems: string[] } {
  const checked = fileSchema.safeParse(candidate);
  if (!checked.success) return { problems: problemsOf(checked.error, candidate) };
  const { month, day, session, warnShare = DEFAULT_WARN_SHARE } = checked.data;
  const problems = orderProblems({ month, day, session });
  return problems.length > 0 ? { problems } : { amounts: { month, day, session, warnShare } };
}

export function readSpendingLimit(rootDir: string): LimitReading {
  const path = limitPath(rootDir);
  if (!existsSync(path)) return { state: "none" };
  let content: unknown;
  try {
    content = parseYaml(readFileSync(path, "utf-8"));
  } catch {
    // The parser's message can quote the file, so it is not passed on.
    return { state: "wrong", problems: [`${path}: cannot be read as YAML`] };
  }
  const checked = checkAmounts(content);
  return "amounts" in checked ? { state: "set", amounts: checked.amounts } : { state: "wrong", problems: checked.problems.map((problem) => `${path}: ${problem}`) };
}

export class LimitWriteError extends Error {}

/** Replace the file whole, or leave the old one as it was. */
export function writeSpendingLimit(rootDir: string, amounts: SpendingAmounts): void {
  const checked = checkAmounts(amounts);
  if ("problems" in checked) throw new LimitWriteError(checked.problems.join("; "));
  const path = limitPath(rootDir);
  const temporary = `${path}.tmp`;
  try {
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(temporary, stringifyYaml(checked.amounts));
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new LimitWriteError(`${path} was not written, and holds what it held: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}`);
  }
}

/** The line a person types in a terminal to set amounts, which a refusal gives. */
export const limitLineFor = (rootDir: string, given: Record<string, unknown>): string => `${commandAt(rootDir)} models-limit '${JSON.stringify(given)}'`;

const AN_AMOUNT = "<dollars>";
const withBlanks = (rootDir: string, fields: readonly string[]): string => limitLineFor(rootDir, Object.fromEntries(fields.map((field) => [field, AN_AMOUNT]))).replaceAll(`"${AN_AMOUNT}"`, AN_AMOUNT);

/** The line that sets every amount, with the amounts left for the person to say. */
export const firstLimitLineFor = (rootDir: string): string => withBlanks(rootDir, ["month", "day", "session"]);

/** The line that raises one amount. */
export const raiseLineFor = (rootDir: string, field: "month" | "day" | "session"): string => withBlanks(rootDir, [field]);

/** The permission rules that keep an agent from changing the limit: the command anywhere in a command line, and edits to the amounts and to what is counted against them. The host reads a file rule in its Edit form only, which holds for every tool that writes a file. */
export const LIMIT_DENIALS: readonly string[] = ["Bash(*models-limit*)", ...[LIMIT_FILE, "assistant/models/**"].map((file) => `Edit(**/${file})`)];
