import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { UsageReading } from "../utils/claude-output.js";
import { consoleAddress } from "../dashboard/port.js";
import type { SignIn } from "../workspaces/model-setting.js";
import { type JobFindings, nightFindings, recordPath, renderFindings } from "./findings.js";
import { MONEY_FILE, type NightMoney } from "./gating.js";
import { NightError, type NightPaths } from "./paths.js";
import { pendingEntries } from "./queue.js";
import { nightDates, readNightRecords, type CompactionFigures, type CostBasis, type JobKind, type JobOutcome, type JobRecord, type JobSandbox, type NightPlan } from "./records.js";
import { compareSnapshots, saidOfSnapshots, type RepositoryChange, type Snapshot } from "./snapshot.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The morning report, recomputed from the night's records: what changed outside the night's own files
 * first, then the usage, each job, the skips with their rules, and the queue left for the next night.
 * Text and JSON are two renderings of one object, so they carry the same figures.
 */

export interface UsageFigures {
  status: string;
  isUsingOverage: boolean;
  fiveHour: { utilization: number; resetsAt: number };
  sevenDay: { utilization: number; resetsAt: number };
  takenAt: string;
}

export interface JobFigures {
  compaction?: CompactionFigures;
  jobId: string;
  kind: JobKind;
  source: string;
  startedAt: string;
  endedAt: string;
  outcome: JobOutcome;
  tokens?: number;
  /** The CLI's figure for the job: counted against the limit or notional, as costBasis says. */
  notionalCostUsd?: number;
  costBasis?: CostBasis;
  /** How the job's sessions ran; absent for a job that started none and for a record written before it was recorded. */
  sandbox?: JobSandbox;
  refusedHosts?: string[];
  fiveHourChange?: number;
  sevenDayChange?: number;
  roundId?: string;
  /** The round's page in the console, for a benchmark job that ran a round. */
  roundPage?: string;
  runCount?: number;
  exitCode?: number | null;
  detail?: string;
}

export interface SkipFigures {
  jobId: string;
  rule: string;
  figures: Record<string, unknown>;
  detail?: string;
}

/** What the night spent and what is left, on a key or a gateway. */
export interface MoneyFigures {
  /** What the night's jobs were counted at, from their records. */
  countedUsd: number;
  limit: "none" | "wrong" | "set" | "not-recorded";
  problem?: string;
  amounts?: { month: number; day: number; session: number; warnShare: number };
  day?: { amountUsd: number; spentUsd: number; heldUsd: number; leftUsd: number };
  month?: { amountUsd: number; spentUsd: number; heldUsd: number; leftUsd: number };
  /** Sessions with no end, counted as their caps. */
  running?: number;
  warning?: string;
  /** A gateway's key budget where it was known at the end of the night. */
  budget?: { known: true; maxUsd: number; spentUsd: number; leftUsd: number } | { known: false; reason: string };
}

export interface NightReport {
  date: string;
  /** Where the night's models came from; absent in the report of a night before it was recorded. */
  signIn?: string;
  signInRefusal?: string;
  /** How the night's sessions ran, over every job that started one; absent when none did or the night was recorded before it was. */
  sessions?: JobSandbox;
  /** Set when a skip file planned nothing. */
  skipped?: { reason?: string };
  /** What changed outside the night's own files, from the two snapshots; null when they were not both taken. */
  changes: RepositoryChange[] | null;
  /** Repositories whose files were not looked at, and those whose own settings were not all obeyed. */
  notLooked?: { repository: string; reason: string }[];
  switchedOff?: { repository: string; reason: string }[];
  /** Set on a key and a gateway, which have no usage windows. */
  money?: MoneyFigures;
  usage: { start: UsageFigures | null; end: UsageFigures | null; fiveHourChange?: number; sevenDayChange?: number };
  /** What the plan held, so a short night reads as one that had little to do. */
  planned: { jobs: number; freeOnly: boolean; leftOut: { source: string; reason: string }[] };
  jobs: JobFigures[];
  /** What each free job that ran found, read from its output. */
  findings: JobFindings[];
  totals: { tokens: number; notionalCostUsd: number };
  skips: SkipFigures[];
  queueLeft: { id: string; planId: string; note?: string }[];
  problems: string[];
}

/** How the sessions of all the jobs ran: the one way they all did, or mixed. */
function sessionsOf(jobs: JobFigures[]): JobSandbox | undefined {
  const modes = new Set(jobs.flatMap((job) => (job.sandbox === undefined ? [] : [job.sandbox])));
  if (modes.size === 0) return undefined;
  return modes.size === 1 ? [...modes][0] : "mixed";
}

const usageFigures = (reading: UsageReading): UsageFigures => ({
  status: reading.status,
  isUsingOverage: reading.isUsingOverage,
  fiveHour: reading.fiveHour,
  sevenDay: reading.sevenDay,
  takenAt: reading.takenAt,
});

function windowChange(before: UsageReading | undefined, after: UsageReading | undefined, window: "fiveHour" | "sevenDay"): number | undefined {
  if (before === undefined || after === undefined || before[window].resetsAt !== after[window].resetsAt) return undefined;
  return after[window].utilization - before[window].utilization;
}

async function readJson<Shape>(path: string): Promise<Shape | null> {
  const text = await readFile(path, "utf-8").catch(() => null);
  if (text === null) return null;
  try {
    return JSON.parse(text) as Shape;
  } catch {
    return null;
  }
}

function jobFigures(record: JobRecord): JobFigures {
  const fiveHourChange = windowChange(record.usageBefore, record.usageAfter, "fiveHour");
  const sevenDayChange = windowChange(record.usageBefore, record.usageAfter, "sevenDay");
  return {
    jobId: record.jobId,
    kind: record.kind,
    source: record.source,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    outcome: record.outcome,
    ...(record.tokens === undefined ? {} : { tokens: record.tokens }),
    ...(record.notionalCostUsd === undefined ? {} : { notionalCostUsd: record.notionalCostUsd }),
    ...(record.costBasis === undefined ? {} : { costBasis: record.costBasis }),
    ...(record.sandbox === undefined ? {} : { sandbox: record.sandbox }),
    ...(record.refusedHosts === undefined ? {} : { refusedHosts: record.refusedHosts }),
    ...(fiveHourChange === undefined ? {} : { fiveHourChange }),
    ...(sevenDayChange === undefined ? {} : { sevenDayChange }),
    ...(record.roundId === undefined ? {} : { roundId: record.roundId, roundPage: consoleAddress(`/benchmarks/${record.roundId}`) }),
    ...(record.runIds === undefined ? {} : { runCount: record.runIds.length }),
    ...(record.kind === "free" && record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
    ...(record.detail === undefined ? {} : { detail: record.detail }),
    ...(record.compaction === undefined ? {} : { compaction: record.compaction }),
  };
}

/** The night's one change outside its own files by design, said right after the check for any other. */
function compactionLines(jobs: JobFigures[]): string[] {
  const compacted = jobs.filter((job) => job.compaction !== undefined);
  if (compacted.length === 0) return [];
  const lines = ["## Memory compaction"];
  for (const job of compacted) {
    const figures = job.compaction;
    if (figures === undefined) continue;
    const said = figures.applied ? `${figures.absorbed} merged, ${figures.written} topic files written${figures.coreChanged ? ", core rules changed" : ""}` : "plan not applied";
    const asks = figures.majors > 0 ? `, ${figures.majors} for you to decide` : "";
    lines.push(`- ${figures.workspace}: ${said}${asks}, ${figures.flags} flagged${figures.report === undefined ? "" : ` (${figures.report} in the workspace)`}.`);
  }
  lines.push("");
  return lines;
}

function moneyFigures(night: NightMoney | null, jobs: JobFigures[]): MoneyFigures {
  const countedUsd = jobs.filter((job) => job.costBasis === "counted").reduce((total, job) => total + (job.notionalCostUsd ?? 0), 0);
  if (night === null) return { countedUsd, limit: "not-recorded" };
  const budget = night.budget === undefined ? {} : { budget: night.budget };
  if (night.limit.state !== "set") {
    return { countedUsd, limit: night.limit.state, ...(night.limit.state === "wrong" ? { problem: night.limit.reason } : {}), ...budget };
  }
  const { standing, warning } = night.limit;
  return {
    countedUsd,
    limit: "set",
    amounts: standing.amounts,
    day: { amountUsd: standing.day.amountUsd, spentUsd: standing.day.spentUsd, heldUsd: standing.day.heldUsd, leftUsd: standing.day.leftUsd },
    month: { amountUsd: standing.month.amountUsd, spentUsd: standing.month.spentUsd, heldUsd: standing.month.heldUsd, leftUsd: standing.month.leftUsd },
    running: standing.running,
    ...(warning === undefined ? {} : { warning }),
    ...budget,
  };
}

/** The night's report from its records. Read-only. */
export async function buildNightReport(paths: NightPaths, date: string): Promise<NightReport> {
  const directory = paths.nightDir(date);
  const plan = await readJson<NightPlan>(join(directory, "plan.json"));
  if (plan === null) throw new NightError(`No night is recorded for ${date}: ${join(directory, "plan.json")} does not exist.`);

  const records = await readNightRecords(paths, date);
  const [before, after] = await Promise.all([readJson<Snapshot>(join(directory, "snapshot-before.json")), readJson<Snapshot>(join(directory, "snapshot-after.json"))]);

  const readings = records
    .flatMap((record) => [record.usageBefore, record.usageAfter])
    .filter((reading): reading is UsageReading => reading !== undefined)
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const start = readings[0];
  const end = readings.at(-1);
  const fiveHourChange = windowChange(start, end, "fiveHour");
  const sevenDayChange = windowChange(start, end, "sevenDay");

  const jobs = records.map(jobFigures);
  const pending = await pendingEntries(paths);
  const signIn = plan.signIn ?? records.find((record) => record.signIn !== undefined)?.signIn;
  const money = signIn === undefined || signIn === "subscription" || plan.signInRefusal !== undefined ? undefined : moneyFigures(await readJson<NightMoney>(join(directory, MONEY_FILE)), jobs);
  const sessions = sessionsOf(jobs);

  const pictures = [before, after].filter((picture) => picture !== null);
  const notLooked = saidOfSnapshots("notLooked", ...pictures);
  const switchedOff = saidOfSnapshots("switchedOff", ...pictures);

  return {
    date,
    ...(notLooked.length === 0 ? {} : { notLooked }),
    ...(switchedOff.length === 0 ? {} : { switchedOff }),
    ...(signIn === undefined ? {} : { signIn }),
    ...(plan.signInRefusal === undefined ? {} : { signInRefusal: plan.signInRefusal }),
    ...(sessions === undefined ? {} : { sessions }),
    ...(plan.skipped === undefined ? {} : { skipped: plan.skipped }),
    changes: before === null || after === null ? null : compareSnapshots(before, after),
    ...(money === undefined ? {} : { money }),
    usage: {
      start: start === undefined ? null : usageFigures(start),
      end: end === undefined ? null : usageFigures(end),
      ...(fiveHourChange === undefined ? {} : { fiveHourChange }),
      ...(sevenDayChange === undefined ? {} : { sevenDayChange }),
    },
    planned: { jobs: plan.jobs.length, freeOnly: plan.jobs.every((job) => job.kind === "free"), leftOut: plan.excluded },
    jobs,
    findings: await nightFindings(directory, records),
    totals: {
      tokens: jobs.reduce((total, job) => total + (job.tokens ?? 0), 0),
      notionalCostUsd: jobs.reduce((total, job) => total + (job.notionalCostUsd ?? 0), 0),
    },
    skips: records
      .filter((record) => record.skipRule !== undefined)
      .map((record) => ({
        jobId: record.jobId,
        rule: record.skipRule ?? "",
        figures: record.skipFigures ?? {},
        ...(record.detail === undefined ? {} : { detail: record.detail }),
      })),
    queueLeft: pending.map((entry) => ({ id: entry.id, planId: entry.planId, ...(entry.note === undefined ? {} : { note: entry.note }) })),
    problems: plan.problems,
  };
}

const percent = (value: number): string => `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
const points = (value: number): string => `${value >= 0 ? "+" : "-"}${Math.abs(Math.round(value * 1000) / 10).toFixed(1)} points`;
const dollars = (value: number): string => `$${value.toFixed(4)}`;

const clock = (iso: string): string => {
  const time = new Date(iso);
  return [time.getHours(), time.getMinutes(), time.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
};

function usageLine(label: string, usage: UsageFigures | null): string {
  if (usage === null) return `${label}: unknown`;
  const resets = new Date(usage.fiveHour.resetsAt * 1000).toISOString();
  return (
    `${label}: five-hour ${percent(usage.fiveHour.utilization)} (resets ${clock(resets)}), weekly ${percent(usage.sevenDay.utilization)}, ` +
    `status ${usage.status}${usage.isUsingOverage ? ", USING OVERAGE" : ""}, read at ${clock(usage.takenAt)}`
  );
}

const show = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

function changeLines(change: RepositoryChange): string[] {
  return [
    `- ${change.repository === "." ? ". (the config root)" : change.repository}`,
    ...change.fields.map(({ field, before, after }) => {
      if (Array.isArray(before) && Array.isArray(after)) {
        const added = after.filter((entry) => !before.includes(entry));
        const removed = before.filter((entry) => !after.includes(entry));
        return `  - ${field}: ${[...added.map((entry) => `+ ${JSON.stringify(entry)}`), ...removed.map((entry) => `- ${JSON.stringify(entry)}`)].join("; ")}`;
      }
      return `  - ${field}: ${show(before)} -> ${show(after)}`;
    }),
  ];
}

const elapsedLabel = (milliseconds: number): string => {
  const seconds = Math.round(milliseconds / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
};

function planLines(report: NightReport): string[] {
  const lines: string[] = [];
  if (report.jobs.length > 0) {
    const ran = report.jobs.filter((job) => job.kind !== "probe" && job.outcome !== "skipped").length;
    const started = Math.min(...report.jobs.map((job) => Date.parse(job.startedAt)));
    const ended = Math.max(...report.jobs.map((job) => Date.parse(job.endedAt)));
    const planned = `${report.planned.jobs} ${report.planned.jobs === 1 ? "job" : "jobs"}`;
    lines.push(`Planned ${planned}, ${ran} ran, in ${elapsedLabel(ended - started)}.${report.planned.freeOnly ? " Only free checks were planned, so a short night is expected." : ""}`);
  }
  if (report.planned.leftOut.length > 0) {
    lines.push(`Left out of this night's plan: ${report.planned.leftOut.map((entry) => `${entry.source} (${entry.reason})`).join(", ")}.`);
  }
  return lines.length === 0 ? lines : [...lines, ""];
}

/** What a job's sandbox is called in the table. */
const RAN_WORDS: Record<JobSandbox, string> = { sandboxed: "inside the sandbox", open: "open, outside the sandbox", mixed: "some inside, some open" };

/** Said once at the top of a night whose sessions did not all run inside the sandbox. */
const OPEN_NIGHT_WORDS: Partial<Record<JobSandbox, string>> = {
  open: "This night's sessions ran open, so no model job of tonight was sandboxed.",
  mixed: "Some of this night's sessions ran open and some inside the sandbox.",
};

const SIGN_IN_NAMES: Record<SignIn, string> = { subscription: "the subscription", key: "an API key", gateway: "a gateway" };

const signInName = (written: string): string => (Object.hasOwn(SIGN_IN_NAMES, written) ? SIGN_IN_NAMES[written as SignIn] : `${JSON.stringify(written)}, which is no known sign-in`);

/** The usage section of a night on a key or a gateway: what was counted, what is spent and what is left. */
function moneyLines(report: NightReport, money: MoneyFigures): string[] {
  const lines = [`Sign-in: ${signInName(report.signIn ?? "key")}`, `Counted tonight: ${dollars(money.countedUsd)}, the cost the CLI reported for the night's model jobs, counted against the limit.`];
  if (money.limit === "set" && money.day !== undefined && money.month !== undefined) {
    const held = (period: { heldUsd: number }): string => (period.heldUsd > 0 ? `, ${dollars(period.heldUsd)} of it set aside by sessions with no end` : "");
    lines.push(
      `Today: ${dollars(money.day.spentUsd + money.day.heldUsd)} of ${dollars(money.day.amountUsd)} counted${held(money.day)}, ${dollars(money.day.leftUsd)} left.`,
      `This month: ${dollars(money.month.spentUsd + money.month.heldUsd)} of ${dollars(money.month.amountUsd)} counted${held(money.month)}, ${dollars(money.month.leftUsd)} left.`,
    );
    if (money.warning !== undefined) lines.push(`WARNING: ${money.warning}.`);
  } else if (money.limit === "none") lines.push("No amounts are set, so no limit applies here.");
  else if (money.limit === "wrong") lines.push(`The spending limit could not be read: ${money.problem ?? "its file is wrong"}.`);
  else lines.push("What is left was not recorded for this night.");
  if (money.budget !== undefined) {
    lines.push(
      money.budget.known
        ? `The key's budget at the gateway: ${dollars(money.budget.spentUsd)} spent of ${dollars(money.budget.maxUsd)}, ${dollars(money.budget.leftUsd)} left.`
        : `The key's budget at the gateway is not known: ${money.budget.reason}.`,
    );
  }
  return lines;
}

export function renderNightReportText(report: NightReport): string {
  const lines = [`# Night report ${report.date}`, ""];
  const openWords = report.sessions === undefined ? undefined : OPEN_NIGHT_WORDS[report.sessions];
  if (openWords !== undefined) lines.push(openWords, "");

  lines.push("## Changes outside the night's own files");
  if (report.changes === null) lines.push("Not checked: the night did not take both snapshots.");
  else if (report.changes.length === 0) lines.push(report.notLooked === undefined ? "Clean: nothing changed outside the night's own files." : "No change in what was looked at.");
  else lines.push(`CHANGED: ${report.changes.length === 1 ? "1 repository differs" : `${report.changes.length} repositories differ`} from before the night.`, ...report.changes.flatMap(changeLines));
  lines.push(...(report.notLooked ?? []).map(({ repository, reason }) => `Not looked at: ${repository}. ${reason}`));
  lines.push(...(report.switchedOff ?? []).map(({ repository, reason }) => `Settings not obeyed in ${repository}: ${reason}`));
  lines.push("");

  if (report.skipped !== undefined) {
    lines.push("## This night was skipped", `A skip file for ${report.date} planned no jobs.${report.skipped.reason === undefined ? "" : ` Reason: ${report.skipped.reason}`}`, "");
  }

  lines.push(...compactionLines(report.jobs));

  if (report.money !== undefined) lines.push("## Usage", ...moneyLines(report, report.money));
  else {
    const refused = report.signInRefusal === undefined ? [] : [`The model setting is refused, so no model session starts: ${report.signInRefusal}.`];
    lines.push("## Usage", ...(report.signIn === undefined ? [] : [`Sign-in: ${signInName(report.signIn)}`]), ...refused, usageLine("Start", report.usage.start), usageLine("End", report.usage.end));
  }
  if (report.money === undefined && report.usage.fiveHourChange !== undefined) {
    lines.push(`Change over the night: five-hour ${points(report.usage.fiveHourChange)}${report.usage.sevenDayChange === undefined ? "" : `, weekly ${points(report.usage.sevenDayChange)}`}`);
  }
  lines.push("");

  lines.push("## Jobs", ...planLines(report));
  if (report.jobs.length === 0) lines.push("No jobs ran.");
  else {
    const costHeading = report.money === undefined ? "cost (notional)" : "cost (counted)";
    // A night recorded before the sandbox existed says nothing of it, so it has no column.
    const hasRan = report.jobs.some((job) => job.sandbox !== undefined);
    lines.push(`| job | kind | start | end | outcome | ${hasRan ? "ran | " : ""}tokens | ${costHeading} | five-hour | weekly |`, `|---|---|---|---|---|${hasRan ? "---|" : ""}---|---|---|---|`);
    for (const job of report.jobs) {
      lines.push(
        `| [${job.jobId}](${recordPath(job.jobId)})${job.roundPage === undefined ? "" : ` ([round page](${job.roundPage}))`} | ${job.kind} | ${clock(job.startedAt)} | ${clock(job.endedAt)} | ${job.outcome} | ${hasRan ? `${job.sandbox === undefined ? "-" : RAN_WORDS[job.sandbox]} | ` : ""}` +
          `${job.tokens ?? "-"} | ${job.notionalCostUsd === undefined ? "-" : dollars(job.notionalCostUsd)} | ` +
          `${job.fiveHourChange === undefined ? "-" : points(job.fiveHourChange)} | ${job.sevenDayChange === undefined ? "-" : points(job.sevenDayChange)} |`,
      );
    }
    lines.push(
      "",
      report.money === undefined
        ? `Total: ${report.totals.tokens} tokens, ${dollars(report.totals.notionalCostUsd)} notional (what the same tokens would cost at API prices; nothing was billed).`
        : `Total: ${report.totals.tokens} tokens, ${dollars(report.money.countedUsd)} counted against the limit.`,
    );
    for (const job of report.jobs.filter((entry) => entry.detail !== undefined && entry.outcome !== "skipped")) lines.push(`- ${job.jobId}: ${job.detail}`);
    for (const job of report.jobs.filter((entry) => entry.refusedHosts !== undefined)) {
      const hosts = job.refusedHosts ?? [];
      lines.push(`- ${job.jobId}: the door of the sandbox refused ${hosts.length === 1 ? "this host" : "these hosts"}, which a session asked for: ${hosts.join(", ")}.`);
    }
    if (report.jobs.some((job) => job.roundPage !== undefined)) {
      lines.push(
        `Each round's page is in the console, \`serve\`, at ${consoleAddress("/benchmarks")}/<round id>; when nothing answers there, start it with \`node mcp-server/dist/cli.js serve '{}'\`.`,
      );
    }
  }
  lines.push("");

  if (report.findings.length > 0) lines.push(...renderFindings(report.findings));

  lines.push("## Skips");
  if (report.skips.length === 0) lines.push("Nothing was skipped.");
  for (const skip of report.skips) {
    const figures = Object.entries(skip.figures)
      .filter(([name]) => name !== "kind" && name !== "now")
      .map(([name, value]) => `${name} ${show(value)}`)
      .join(", ");
    lines.push(`- ${skip.jobId}: ${skip.rule}${figures === "" ? "" : ` (${figures})`}${skip.detail === undefined ? "" : ` — ${skip.detail}`}`);
  }
  lines.push("");

  lines.push("## Queue left for the next night");
  if (report.queueLeft.length === 0) lines.push("Nothing is queued.");
  for (const entry of report.queueLeft) lines.push(`- ${entry.id} (benchmark plan ${entry.planId})${entry.note === undefined ? "" : ` — ${entry.note}`}`);

  if (report.problems.length > 0) lines.push("", "## Problems", ...report.problems.map((problem) => `- ${problem}`));
  return `${lines.join("\n")}\n`;
}

/** The latest night that has a plan, or undefined when none has run. */
export async function latestNightDate(paths: NightPaths): Promise<string | undefined> {
  for (const date of (await nightDates(paths)).reverse()) {
    if ((await readFile(join(paths.nightDir(date), "plan.json"), "utf-8").catch(() => null)) !== null) return date;
  }
  return undefined;
}

/** Write report.md and report.json into the night's directory; the same content night-report prints. */
export async function writeNightReport(paths: NightPaths, date: string): Promise<string> {
  const report = await buildNightReport(paths, date);
  const markdown = join(paths.nightDir(date), "report.md");
  writePlain(markdown, renderNightReportText(report));
  writePlain(join(paths.nightDir(date), "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return markdown;
}
