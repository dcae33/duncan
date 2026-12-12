import { checkAmounts, limitLineFor, limitPath, readSpendingLimit, writeSpendingLimit, type SpendingAmounts } from "./limit.js";
import { readStanding } from "./spending.js";

/**
 * Changing the spending limit: the one act of the operator's own hand. It writes only after a person has
 * typed yes in a terminal, and it refuses, with the line to run, whenever an agent could be the one asking.
 */

export class LimitCommandError extends Error {}

export const LIMIT_FIELDS = ["month", "day", "session", "warnShare"] as const;

/** The variable an agent's host sets in what the agent runs, and not in the terminal of an editor a person types in, as it does CLAUDECODE. */
export const AGENT_VARIABLE = "CLAUDE_CODE_CHILD_SESSION";

export interface LimitTerminal {
  isTerminal: boolean;
  /** Show a text to the person. */
  show: (text: string) => void;
  /** Put the question and give the line typed. */
  ask: (question: string) => Promise<string>;
}

export interface LimitContext {
  rootDir: string;
  environment: NodeJS.ProcessEnv;
  terminal: LimitTerminal;
  now?: () => Date;
}

export interface LimitResult {
  changed: boolean;
  file: string;
  /** The amounts before, none when there was no usable file. */
  old: SpendingAmounts | null;
  /** The amounts as they stand after the command. */
  amounts: SpendingAmounts;
  /** Counted this month, spent and set aside together, when the count can be read. */
  spentThisMonthUsd: number | null;
  notes: string[];
}

const dollars = (amount: number): string => amount.toFixed(2);

const UNITS: Record<(typeof LIMIT_FIELDS)[number], string> = { month: "dollars", day: "dollars", session: "dollars", warnShare: "of the day or the month" };

/** The old and the new amounts side by side. */
function side(old: SpendingAmounts | null, next: SpendingAmounts): string {
  const figure = (amounts: SpendingAmounts | null, field: (typeof LIMIT_FIELDS)[number]): string =>
    amounts === null ? "not set" : field === "warnShare" ? String(amounts[field]) : dollars(amounts[field]);
  const width = Math.max(...LIMIT_FIELDS.map((field) => field.length));
  return [
    `${"".padEnd(width)}  ${"now".padEnd(10)}  ${"new".padEnd(10)}`,
    ...LIMIT_FIELDS.map((field) => `${field.padEnd(width)}  ${figure(old, field).padEnd(10)}  ${figure(next, field).padEnd(10)}  ${UNITS[field]}`),
  ].join("\n");
}

/** What the amounts are to be: the old ones with the given values over them, and every amount when there is no usable old file. */
function merged(old: SpendingAmounts | null, given: Record<string, unknown>): SpendingAmounts {
  const unknown = Object.keys(given).filter((field) => !(LIMIT_FIELDS as readonly string[]).includes(field));
  if (unknown.length > 0) throw new LimitCommandError(`Unknown field: ${unknown.join(", ")}. The fields are ${LIMIT_FIELDS.join(", ")}.`);
  if (old === null) {
    const missing = (["month", "day", "session"] as const).filter((field) => given[field] === undefined);
    if (missing.length > 0) throw new LimitCommandError(`There are no amounts yet, so month, day and session are all needed: ${missing.join(", ")} missing.`);
  }
  const checked = checkAmounts({ ...(old ?? {}), ...given });
  if ("problems" in checked) throw new LimitCommandError(`The amounts are refused, and nothing was changed: ${checked.problems.join("; ")}`);
  return checked.amounts;
}

export async function changeSpendingLimit(given: Record<string, unknown>, context: LimitContext): Promise<LimitResult> {
  const agent = context.environment[AGENT_VARIABLE];
  if (agent !== undefined && agent !== "") {
    throw new LimitCommandError(`Refused, nothing was changed: ${AGENT_VARIABLE} says an agent is running this command, and only a person changes the limit. A person types this in a terminal: ${limitLineFor(context.rootDir, given)}`);
  }
  if (!context.terminal.isTerminal) {
    throw new LimitCommandError(`Refused, nothing was changed: there is no terminal to confirm in, and only a person at a terminal changes the limit. Type this in one: ${limitLineFor(context.rootDir, given)}`);
  }

  const reading = readSpendingLimit(context.rootDir);
  const old = reading.state === "set" ? reading.amounts : null;
  const next = merged(old, given);
  const file = limitPath(context.rootDir);

  const notes: string[] = reading.state === "wrong" ? [`The file ${file} was wrong (${reading.problems.join("; ")}) and is replaced whole.`] : [];
  let spentThisMonthUsd: number | null = null;
  try {
    const { month } = readStanding(context.rootDir, next, (context.now ?? (() => new Date()))());
    spentThisMonthUsd = month.spentUsd + month.heldUsd;
    notes.push(`This month ${dollars(spentThisMonthUsd)} dollars is counted so far, set aside by sessions running now included.`);
  } catch (error) {
    notes.push(`What is spent this month is not known: ${(error as Error).message}`);
  }

  // The file is named in a line of its own: a question wider than the terminal is drawn twice as the answer is typed.
  context.terminal.show(`${side(old, next)}\n${notes.join("\n")}\nThese amounts would be written to ${file}.`);
  const answer = (await context.terminal.ask("Type yes to write them: ")).trim();
  if (answer !== "yes") return { changed: false, file, old, amounts: old ?? next, spentThisMonthUsd, notes: [...notes, "Nothing was changed."] };

  writeSpendingLimit(context.rootDir, next);
  return { changed: true, file, old, amounts: next, spentThisMonthUsd, notes };
}
