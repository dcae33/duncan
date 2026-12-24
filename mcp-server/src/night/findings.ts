import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseTestOutput } from "../heavy/results.js";
import { type MissedTests, readMissedLines } from "../tests-for/missed.js";
import { readNightLines } from "../tests-for/night-run.js";
import { JOBS_DIR } from "./paths.js";
import type { JobRecord } from "./records.js";

/**
 * What each free job found, read from its output: validate's violations, a test run's counts and
 * failing tests, a usage report's headline figures, and the last lines of the error output of a job that failed. The output is the job's
 * full output file when the runner kept one beside the record, else the record's tail, so a record
 * written before the full output was kept is still read as far as its tail goes.
 */

export const STDERR_MARKER = "\n--- stderr ---\n";
export const MAX_LISTED_VIOLATIONS = 10;
export const MAX_LISTED_PROJECTS = 3;
const ERROR_LINES = 10;
const UNATTRIBUTED_PROJECT = "(unattributed)";

export interface ViolationLine {
  rule: string;
  artifact: string;
  identifier: string;
}

export interface UsageHeadline {
  /** Present when the report was asked for a window. */
  since?: string;
  totalTokens: number;
  /** Of the window's tokens, the share with no project. */
  unattributedShare: number;
  /** At most MAX_LISTED_PROJECTS, largest first. */
  topProjects: { project: string; tokens: number; share: number }[];
}

export interface JobFindings {
  jobId: string;
  /** The job record, relative to the night's directory. */
  record: string;
  validate?: {
    count: number;
    exempted: number;
    /** At most MAX_LISTED_VIOLATIONS; the rest are counted in notListed. */
    violations: ViolationLine[];
    notListed: number;
    /** Set when the output kept was cut and only part of the violations could be read from it. */
    partial?: boolean;
  };
  tests?: { passed: number; failed: number; total: number; failingTests: string[] };
  /** The folders the night's whole runs tested and left, each with how it went or why. */
  places?: string[];
  /** Failing test files of a whole run that the picks had left out, as the tests-for command reports them. */
  missed?: MissedTests[];
  /** The headline figures of a usage report in JSON. */
  usage?: UsageHeadline;
  /** What a memory fold counted. */
  fold?: { usesCounted: number; files: number; usesDropped: number };
  /** The last lines of the error output, for a job that exited non-zero. */
  errorLines?: string[];
  /** Set when nothing could be read from a job's output. */
  unparsed?: true;
}

export const recordPath = (jobId: string): string => `${JOBS_DIR}/${jobId}.json`;

function splitOutput(output: string): { stdout: string; stderr: string } {
  const at = output.indexOf(STDERR_MARKER);
  return at === -1 ? { stdout: output, stderr: "" } : { stdout: output.slice(0, at), stderr: output.slice(at + STDERR_MARKER.length) };
}

interface ValidateOutput {
  violations: ViolationLine[];
  exempted?: unknown[];
  summary?: { count?: number; exempted?: number };
}

const violationLine = (value: ViolationLine): ViolationLine => ({
  rule: String(value.rule),
  artifact: String(value.artifact),
  identifier: String(value.identifier),
});

function listed(violations: ViolationLine[], count: number, exempted: number, partial: boolean): NonNullable<JobFindings["validate"]> {
  const shown = violations.slice(0, MAX_LISTED_VIOLATIONS);
  return { count, exempted, violations: shown, notListed: count - shown.length, ...(partial ? { partial: true } : {}) };
}

/** validate's JSON, whole; or, from a tail that cut it, every violation still in it and the summary's counts. */
function parseValidate(stdout: string): JobFindings["validate"] | undefined {
  try {
    const parsed = JSON.parse(stdout.trim()) as ValidateOutput;
    if (Array.isArray(parsed.violations)) {
      const violations = parsed.violations.map(violationLine);
      const exempted = parsed.summary?.exempted ?? (Array.isArray(parsed.exempted) ? parsed.exempted.length : 0);
      return listed(violations, parsed.summary?.count ?? violations.length, exempted, false);
    }
    return undefined;
  } catch {
    // A cut tail: read what is left of it.
  }
  const summary = /"summary":\s*\{\s*"count":\s*(\d+),\s*"exempted":\s*(\d+)/.exec(stdout);
  if (summary === null) return undefined;
  const before = stdout.indexOf('"exempted": [');
  const region = before === -1 ? stdout : stdout.slice(0, before);
  const violations = [...region.matchAll(/"rule":\s*"([^"]*)",\s*"artifact":\s*"([^"]*)",\s*"identifier":\s*"((?:[^"\\]|\\.)*)"/g)].map((match) => ({
    rule: match[1],
    artifact: match[2],
    identifier: match[3],
  }));
  const count = Number(summary[1]);
  return listed(violations, count, Number(summary[2]), violations.length < count);
}

interface UsageOutput {
  filters?: { since?: unknown };
  sections?: { cost?: { rows?: Record<string, unknown>[] } };
}

/** The headline of a usage report in JSON; undefined for any other output, or one without a cost section. */
function parseUsageHeadline(stdout: string): UsageHeadline | undefined {
  let parsed: UsageOutput;
  try {
    parsed = JSON.parse(stdout.trim()) as UsageOutput;
  } catch {
    return undefined;
  }
  const rows = parsed.sections?.cost?.rows;
  if (!Array.isArray(rows)) return undefined;
  const total = rows.find((row) => row.by === "total");
  if (total === undefined) return undefined;
  const since = parsed.filters?.since;
  return {
    ...(typeof since === "string" ? { since } : {}),
    totalTokens: Number(total.total),
    unattributedShare: Number(total.windowUnattributedShare),
    topProjects: rows
      .filter((row) => row.by === "project" && row.project !== UNATTRIBUTED_PROJECT)
      .slice(0, MAX_LISTED_PROJECTS)
      .map((row) => ({ project: String(row.project), tokens: Number(row.total), share: Number(row.share) })),
  };
}

/** The result of a memory fold, which the night keeps as the job's output. */
function parseFold(stdout: string): JobFindings["fold"] | undefined {
  try {
    const parsed = JSON.parse(stdout.trim()) as { usesCounted?: unknown; filesTouched?: unknown; usesDropped?: unknown };
    if (typeof parsed.usesCounted !== "number" || !Array.isArray(parsed.filesTouched)) return undefined;
    return { usesCounted: parsed.usesCounted, files: parsed.filesTouched.length, usesDropped: typeof parsed.usesDropped === "number" ? parsed.usesDropped : 0 };
  } catch {
    return undefined;
  }
}

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

export async function readJobOutput(nightDir: string, record: JobRecord): Promise<string> {
  if (record.outputFile !== undefined) {
    const full = await readFile(join(nightDir, JOBS_DIR, record.outputFile), "utf-8").catch(() => null);
    if (full !== null) return full;
  }
  return record.outputTail ?? "";
}

export function findingsOf(record: JobRecord, output: string): JobFindings {
  const findings: JobFindings = { jobId: record.jobId, record: recordPath(record.jobId) };
  const { stdout, stderr } = splitOutput(output);
  const validate = parseValidate(stdout);
  if (validate !== undefined) findings.validate = validate;
  const usage = parseUsageHeadline(stdout);
  if (usage !== undefined) findings.usage = usage;
  const fold = parseFold(stdout);
  if (fold !== undefined) findings.fold = fold;
  // A usage report lists shell commands, which must not read as a test run.
  const tests = usage === undefined ? parseTestOutput(output) : { counts: null, failingTests: [] };
  if (tests.counts !== null) findings.tests = { ...tests.counts, failingTests: tests.failingTests };
  const places = readNightLines(output);
  if (places.length > 0) findings.places = places;
  const missed = readMissedLines(output);
  if (missed.length > 0) findings.missed = missed;
  if ((typeof record.exitCode === "number" && record.exitCode !== 0) || record.outcome === "failed") {
    const source = stderr.trim() === "" ? stdout : stderr;
    findings.errorLines = source.trimEnd().split(/\r?\n/).slice(-ERROR_LINES);
  }
  if (findings.validate === undefined && findings.tests === undefined && findings.usage === undefined && findings.fold === undefined && findings.errorLines === undefined && findings.missed === undefined && findings.places === undefined) {
    findings.unparsed = true;
  }
  return findings;
}

/** The findings of every free job that ran. */
export async function nightFindings(nightDir: string, records: readonly JobRecord[]): Promise<JobFindings[]> {
  const ran = records.filter((record) => record.kind === "free" && record.outcome !== "skipped");
  return Promise.all(ran.map(async (record) => findingsOf(record, await readJobOutput(nightDir, record))));
}

export function renderFindings(findings: readonly JobFindings[]): string[] {
  const lines = ["## Findings"];
  if (findings.length === 0) return [...lines, "No free job ran."];
  for (const job of findings) {
    lines.push(`### ${job.jobId} ([record](${job.record}))`);
    if (job.validate !== undefined) {
      const { count, exempted, violations, notListed, partial } = job.validate;
      lines.push(`validate: ${count === 1 ? "1 violation" : `${count} violations`}, ${exempted} exempted.`);
      for (const violation of violations) lines.push(`- ${violation.rule}: ${violation.artifact}, ${violation.identifier}`);
      if (notListed > 0) {
        lines.push(partial === true ? `- ${notListed} more not in the output kept; see the record.` : `- and ${notListed} more; see the record.`);
      }
    }
    if (job.tests !== undefined) {
      lines.push(`tests: ${job.tests.passed} passed, ${job.tests.failed} failed, ${job.tests.total} total.`);
      for (const name of job.tests.failingTests) lines.push(`- failing: ${name}`);
    }
    for (const place of job.places ?? []) lines.push(`- ${place}`);
    for (const missed of job.missed ?? []) {
      lines.push(`missed by the picks, in ${missed.package}: ${missed.tests.length === 1 ? "1 test file" : `${missed.tests.length} test files`} failed that no pick since the last whole run that passed had chosen.`);
      for (const test of missed.tests.slice(0, MAX_LISTED_VIOLATIONS)) lines.push(`- missed: ${test}`);
      if (missed.tests.length > MAX_LISTED_VIOLATIONS) lines.push(`- and ${missed.tests.length - MAX_LISTED_VIOLATIONS} more; see the record.`);
      const shown = missed.changed.slice(0, MAX_LISTED_VIOLATIONS);
      lines.push(`- changed since that run: ${shown.join(", ")}${missed.changed.length > shown.length ? `, and ${missed.changed.length - shown.length} more` : ""}`);
    }
    if (job.usage !== undefined) {
      const { since, totalTokens, unattributedShare, topProjects } = job.usage;
      const window = since === undefined ? "" : ` since ${since.slice(0, 10)}`;
      lines.push(`usage: ${totalTokens.toLocaleString("en-US")} tokens${window}, ${percent(unattributedShare)} with no project.`);
      for (const { project, tokens, share } of topProjects) lines.push(`- ${project}: ${tokens.toLocaleString("en-US")} (${percent(share)})`);
    }
    if (job.fold !== undefined) {
      const { usesCounted, files, usesDropped } = job.fold;
      lines.push(`memory fold: ${usesCounted} ${usesCounted === 1 ? "use" : "uses"} counted into ${files} ${files === 1 ? "file" : "files"}${usesDropped === 0 ? "" : `, ${usesDropped} dropped for files that no longer exist`}.`);
    }
    if (job.errorLines !== undefined) lines.push("Last lines of the error output:", "```", ...job.errorLines, "```");
    if (job.unparsed === true) lines.push("Its output was not read: see the record for it.");
    lines.push("");
  }
  return lines;
}
