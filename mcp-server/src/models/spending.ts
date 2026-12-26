import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { firstLimitLineFor, limitPath, raiseLineFor, readSpendingLimit, type SpendingAmounts } from "./limit.js";
import type { SignIn } from "../workspaces/model-setting.js";

/**
 * The count of what sessions cost and the check made before each one. Money is kept in millionths of a
 * dollar so that sums are exact, and every doubtful case is counted as more and never as less.
 */

export const SPENDING_RULE = "spending-limit";

/** A session with less than this to spend does nothing with it. */
export const MIN_CAP_USD = 0.05;

const MICROS = 1_000_000;
const toMicrosUp = (dollars: number): number => Math.ceil(dollars * MICROS - 1e-6);
const toMicrosDown = (dollars: number): number => Math.floor(dollars * MICROS + 1e-6);
const toDollars = (micros: number): number => micros / MICROS;
const usd = (micros: number): string => `${(Math.ceil(micros / 10_000) / 100).toFixed(2)} dollars`;

const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 25;

export const spendingDir = (rootDir: string): string => join(rootDir, "assistant", "models", "spending");

const two = (value: number): string => String(value).padStart(2, "0");
/** The machine's local calendar month and day of a time. */
const monthOf = (time: Date): string => `${time.getFullYear()}-${two(time.getMonth() + 1)}`;
const dayOf = (time: Date): string => `${monthOf(time)}-${two(time.getDate())}`;
export const spendingFile = (rootDir: string, time: Date): string => join(spendingDir(rootDir), `${monthOf(time)}.jsonl`);

const startEntry = z.strictObject({ kind: z.literal("start"), id: z.string().min(1), at: z.iso.datetime(), purpose: z.string(), capUsd: z.number().min(0).nullable() });
const endEntry = z.strictObject({
  kind: z.literal("end"),
  id: z.string().min(1),
  at: z.iso.datetime(),
  /** What is counted. */
  costUsd: z.number().min(0),
  /** What the CLI reported, when it did. */
  reportedUsd: z.number().min(0).nullable(),
  basis: z.enum(["reported", "cap", "not-started"]),
  conversation: z.string().optional(),
});
const entrySchema = z.discriminatedUnion("kind", [startEntry, endEntry]);
type StartEntry = z.infer<typeof startEntry>;
type EndEntry = z.infer<typeof endEntry>;

export class SpendingCountError extends Error {}

interface Counted {
  id: string;
  at: Date;
  purpose: string;
  /** Millionths: the cap set aside, or what the end counted. */
  micros: number;
  /** Whether an end was entered. */
  ended: boolean;
}

/** Every session of a month, read in full; a file that cannot be read says which, and the line. */
function readMonth(file: string): Counted[] {
  if (!existsSync(file)) return [];
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    throw new SpendingCountError(`the count ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"}), so no session on a key starts`);
  }
  const starts = new Map<string, StartEntry>();
  const ends = new Map<string, number>();
  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    const broken = (why: string): never => {
      throw new SpendingCountError(`the count ${file} cannot be read in full: line ${index + 1} ${why}, so no session on a key starts until it is mended`);
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return broken("is not JSON");
    }
    const entry = entrySchema.safeParse(parsed);
    if (!entry.success) return broken("is not an entry of the count");
    if (entry.data.kind === "start") {
      if (starts.has(entry.data.id)) broken("starts a session that has started");
      starts.set(entry.data.id, entry.data);
    } else {
      // Two ends for one session count the greater.
      ends.set(entry.data.id, Math.max(ends.get(entry.data.id) ?? 0, toMicrosUp(entry.data.costUsd)));
    }
  });
  for (const id of ends.keys()) {
    if (!starts.has(id)) throw new SpendingCountError(`the count ${file} cannot be read in full: it ends a session that never started, so no session on a key starts until it is mended`);
  }
  return [...starts.values()].map((start) => ({
    id: start.id,
    at: new Date(start.at),
    purpose: start.purpose,
    ended: ends.has(start.id),
    micros: ends.get(start.id) ?? toMicrosUp(start.capUsd ?? 0),
  }));
}

/** What the sessions of a period came to. */
export interface Period {
  amountUsd: number;
  /** Counted from sessions that ended. */
  spentUsd: number;
  /** Set aside by sessions with no end yet. */
  heldUsd: number;
  leftUsd: number;
}

export interface Standing {
  amounts: SpendingAmounts;
  day: Period;
  month: Period;
  /** The sessions with no end, which count as their caps. */
  running: number;
}

function periodOf(sessions: Counted[], amountUsd: number): Period & { counted: number } {
  const spent = sessions.filter((session) => session.ended).reduce((sum, session) => sum + session.micros, 0);
  const held = sessions.filter((session) => !session.ended).reduce((sum, session) => sum + session.micros, 0);
  const left = Math.max(0, toMicrosDown(amountUsd) - spent - held);
  return { amountUsd, spentUsd: toDollars(spent), heldUsd: toDollars(held), leftUsd: toDollars(left), counted: spent + held };
}

/** What is spent and left now, read from the count; a count that cannot be read throws. */
export function readStanding(rootDir: string, amounts: SpendingAmounts, time: Date): Standing {
  const month = readMonth(spendingFile(rootDir, time));
  const today = month.filter((session) => dayOf(session.at) === dayOf(time));
  const { counted: _day, ...day } = periodOf(today, amounts.day);
  const { counted: _month, ...inMonth } = periodOf(month, amounts.month);
  return { amounts, day, month: inMonth, running: month.filter((session) => !session.ended).length };
}

/** Taken with a file made whole or not at all, so that two processes cannot both have the last of the money. */
async function withLock<T>(rootDir: string, wait: number, body: () => T): Promise<T> {
  const lockFile = join(spendingDir(rootDir), "lock");
  mkdirSync(spendingDir(rootDir), { recursive: true });
  const giveUp = Date.now() + wait;
  for (;;) {
    try {
      const handle = openSync(lockFile, "wx");
      writeSync(handle, `${process.pid}\n`);
      closeSync(handle);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= giveUp) {
        throw new SpendingCountError(`another process holds ${lockFile}, so no session on a key starts. If none is running Duncan, remove that file`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  try {
    return body();
  } finally {
    rmSync(lockFile, { force: true });
  }
}

export interface SessionEnd {
  /** The cost the CLI printed; none when it printed none, which counts the whole cap. */
  costUsd?: number;
  /** The conversation the CLI says the session belongs to, so a continued one is counted for what it added. */
  conversation?: string;
  /** The process never started, so its cap is given back. */
  notStarted?: boolean;
}

export interface SpendingRequest {
  signIn: SignIn;
  /** The job's own cap. */
  capUsd?: number;
  /** What the session is for, as the count records it. */
  purpose: string;
}

export type SpendingAnswer =
  | {
      allowed: true;
      /** The cap to start with: none for a gateway with no amounts and a job with no cap. */
      capUsd?: number;
      /** Set when the warning share of the day or the month is passed. */
      warning?: string;
      /** Told when the session ends, however it ends; counts nothing on the subscription. */
      ended: (end: SessionEnd) => Promise<void>;
    }
  | { allowed: false; rule: typeof SPENDING_RULE; reason: string };

export type SpendingChecker = (request: SpendingRequest) => Promise<SpendingAnswer>;

export interface SpendingOptions {
  now?: () => Date;
  /** How long to wait for another process to finish its own check. */
  lockWaitMs?: number;
}

const refuse = (reason: string): SpendingAnswer => ({ allowed: false, rule: SPENDING_RULE, reason });
const nothingToCount = (capUsd: number | undefined): SpendingAnswer => ({ allowed: true, ...(capUsd === undefined ? {} : { capUsd }), ended: async () => {} });

function nextOpening(period: "day" | "month", time: Date): string {
  const opens = period === "day" ? new Date(time.getFullYear(), time.getMonth(), time.getDate() + 1) : new Date(time.getFullYear(), time.getMonth() + 1, 1);
  return `${dayOf(opens)} at 00:00, this machine's time`;
}

/** The sentence for a share of the day or the month that is passed, given what is counted in each in millionths; none when neither is. */
function warningOf(amounts: SpendingAmounts, dayMicros: number, monthMicros: number): string | undefined {
  const passed = (counted: number, amountUsd: number): boolean => counted >= amounts.warnShare * toMicrosUp(amountUsd);
  const share = `${Math.round(amounts.warnShare * 100)}%`;
  const parts = [
    ...(passed(dayMicros, amounts.day) ? [`${usd(dayMicros)} of the day's ${usd(toMicrosUp(amounts.day))}`] : []),
    ...(passed(monthMicros, amounts.month) ? [`${usd(monthMicros)} of the month's ${usd(toMicrosUp(amounts.month))}`] : []),
  ];
  return parts.length === 0 ? undefined : `${parts.join(" and ")} is counted, past the warning at ${share}`;
}

/** The warning of a standing: what is spent and set aside against the share. */
export function warningOfStanding(standing: Standing): string | undefined {
  const counted = (period: Period): number => toMicrosUp(period.spentUsd) + toMicrosUp(period.heldUsd);
  return warningOf(standing.amounts, counted(standing.day), counted(standing.month));
}

/** The sentence for a limit that is reached: the amount, what was spent, and when it opens again. */
function reachedSentence(rootDir: string, period: "day" | "month", counted: ReturnType<typeof periodOf>, time: Date): string {
  const held = counted.heldUsd > 0 ? `, ${usd(toMicrosUp(counted.heldUsd))} of it set aside by sessions running now` : "";
  return `the ${period}'s amount of ${usd(toMicrosUp(counted.amountUsd))} is reached: ${usd(counted.counted)} counted${held}. It opens again on ${nextOpening(period, time)}, or a person raises it in a terminal with ${raiseLineFor(rootDir, period)}`;
}

/** Why no session starts on this sign-in for want of a spending limit that can be read; nothing when none is wanting. */
export function limitProblem(rootDir: string, signIn: Exclude<SignIn, "subscription">): string | undefined {
  const limit = readSpendingLimit(rootDir);
  if (limit.state === "wrong") return `the spending limit cannot be read, so no session on a ${signIn} starts: ${limit.problems.join("; ")}`;
  if (limit.state === "none" && signIn === "key") return `a key pays for every session and no amounts are set in ${limitPath(rootDir)}, so no session starts. A person sets them in a terminal: ${firstLimitLineFor(rootDir)}`;
  return undefined;
}

/**
 * The check on spending. On the subscription it answers the job's own cap and counts nothing. On a key
 * it refuses until amounts are set, and sets the cap aside in the same step it is answered in.
 */
export function createSpendingChecker(rootDir: string, options: SpendingOptions = {}): SpendingChecker {
  const now = options.now ?? (() => new Date());
  return async (request) => {
    if (request.signIn === "subscription") return nothingToCount(request.capUsd);

    const problem = limitProblem(rootDir, request.signIn);
    if (problem !== undefined) return refuse(problem);
    const limit = readSpendingLimit(rootDir);
    const amounts = limit.state === "set" ? limit.amounts : undefined;

    try {
      return await withLock(rootDir, options.lockWaitMs ?? LOCK_WAIT_MS, () => setAside(rootDir, request, amounts, now));
    } catch (error) {
      if (error instanceof SpendingCountError) return refuse(error.message);
      return refuse(`the count in ${spendingDir(rootDir)} cannot be written (${(error as NodeJS.ErrnoException).code ?? "unknown error"}), so no session on a ${request.signIn} starts`);
    }
  };
}

function setAside(rootDir: string, request: SpendingRequest, amounts: SpendingAmounts | undefined, now: () => Date): SpendingAnswer {
  const time = now();
  const file = spendingFile(rootDir, time);
  const month = readMonth(file);
  const today = month.filter((session) => dayOf(session.at) === dayOf(time));

  let capMicros: number | undefined = request.capUsd === undefined ? undefined : toMicrosDown(request.capUsd);
  let warning: string | undefined;
  if (amounts !== undefined) {
    const day = periodOf(today, amounts.day);
    const inMonth = periodOf(month, amounts.month);
    const options: { amount: number; reached?: "day" | "month" }[] = [
      { amount: toMicrosDown(amounts.session) },
      { amount: toMicrosDown(amounts.day) - day.counted, reached: "day" },
      { amount: toMicrosDown(amounts.month) - inMonth.counted, reached: "month" },
    ];
    const smallest = options.reduce((least, option) => (option.amount <= least.amount ? option : least));
    const jobs = capMicros;
    const cap = jobs === undefined ? smallest.amount : Math.min(jobs, smallest.amount);
    if (cap < toMicrosUp(MIN_CAP_USD)) {
      if (jobs !== undefined && jobs < smallest.amount) return refuse(`the session's own cap of ${usd(jobs)} is under the ${usd(toMicrosUp(MIN_CAP_USD))} that a session needs`);
      if (smallest.reached === "day") return refuse(reachedSentence(rootDir, "day", day, time));
      if (smallest.reached === "month") return refuse(reachedSentence(rootDir, "month", inMonth, time));
      return refuse(`the session's amount of ${usd(toMicrosUp(amounts.session))} is under the ${usd(toMicrosUp(MIN_CAP_USD))} that a session needs`);
    }
    capMicros = cap;
    warning = warningOf(amounts, day.counted + cap, inMonth.counted + cap);
  } else if (capMicros !== undefined && capMicros < toMicrosUp(MIN_CAP_USD)) {
    return refuse(`the session's own cap of ${usd(capMicros)} is under the ${usd(toMicrosUp(MIN_CAP_USD))} that a session needs`);
  }

  const id = randomUUID();
  const capUsd = capMicros === undefined ? undefined : toDollars(capMicros);
  appendEntry(file, { kind: "start", id, at: time.toISOString(), purpose: request.purpose, capUsd: capUsd ?? null });
  return {
    allowed: true,
    ...(capUsd === undefined ? {} : { capUsd }),
    ...(warning === undefined ? {} : { warning }),
    ended: async (end) => enterEnd(file, id, capUsd ?? 0, end, now()),
  };
}

function appendEntry(file: string, entry: StartEntry | EndEntry): void {
  mkdirSync(join(file, ".."), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

/** What a conversation was already counted for, in the entries of the file; a file that cannot be read counts for nothing. */
function countedForConversation(file: string, conversation: string): number {
  try {
    return readFileSync(file, "utf-8")
      .split("\n")
      .filter((line) => line.includes(conversation))
      .map((line) => entrySchema.parse(JSON.parse(line)))
      .reduce((sum, entry) => (entry.kind === "end" && entry.conversation === conversation ? sum + toMicrosUp(entry.costUsd) : sum), 0);
  } catch {
    return 0;
  }
}

/** The end of a session. If it cannot be entered the session stays counted as its cap, which is the safe side. */
function enterEnd(file: string, id: string, capUsd: number, end: SessionEnd, time: Date): void {
  const reported = end.costUsd !== undefined && Number.isFinite(end.costUsd) && end.costUsd >= 0 ? end.costUsd : undefined;
  const base = { kind: "end" as const, id, at: time.toISOString() };
  let entry: EndEntry;
  if (end.notStarted === true) {
    entry = { ...base, costUsd: 0, reportedUsd: null, basis: "not-started" };
  } else if (reported === undefined) {
    entry = { ...base, costUsd: capUsd, reportedUsd: null, basis: "cap" };
  } else {
    // A continued conversation reports its whole total, so only what it added is counted.
    const before = end.conversation === undefined ? 0 : countedForConversation(file, end.conversation);
    const added = Math.max(0, toMicrosUp(reported) - before);
    entry = { ...base, costUsd: toDollars(added), reportedUsd: reported, basis: "reported", ...(end.conversation === undefined ? {} : { conversation: end.conversation }) };
  }
  try {
    appendEntry(file, entry);
  } catch {
    // Left without an end, the session counts as its cap.
  }
}
