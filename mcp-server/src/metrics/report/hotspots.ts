import type { AttributedEvent } from "../attribution.js";
import type { ReportRow, SectionContext, SectionDraft } from "./index.js";

/**
 * Hotspots and rediscovery: what reading costs, and what gets read or run again.
 *
 * Both rank by estimated result tokens, the size of what a call put into context, because that is
 * the part of a call's cost that belongs to the call itself; the message tokens around it belong to
 * the whole turn. Both group by project unless the report is already filtered to one, so the
 * operator gets each project's top list rather than the busiest project's.
 */

/**
 * Tools whose target is a file the agent read. Tool names are host vocabulary, so this is the one
 * place a report knows them: Claude Code's Read, and the names other hosts give the same call.
 */
const FILE_READ_TOOLS = new Set(["Read", "NotebookRead", "read_file", "view"]);

/**
 * Files that tell an agent how to work rather than what it works on. Loaded by many sessions, so
 * worth seeing as their own group: trimming one of them pays back in every session that reads it.
 */
const RULE_FILES = [
  /\/domains\/[^/]+\/playbooks\//,
  /\/domains\/[^/]+\/(agent-rules|conventions)\.md$/,
  /(^|\/)(CLAUDE|AGENTS|GEMINI)(\.local)?\.md$/,
];

/** How many opening calls of a session count as its start. */
export const SESSION_START_CALLS = 10;

/** A file read at the start of at least this many sessions is something every session re-learns. */
export const SESSION_START_MIN_SESSIONS = 3;

const UNATTRIBUTED = "(unattributed)";

/**
 * The one row that stands for every file read outside the workspace. Scratchpads, temporary files
 * and the host's own spill files (large command output it saved and the agent then read) are each
 * read once under a unique name, so ranked one by one they crowd every project's list with entries
 * nobody can act on. Their cost still counts, in this row; the files themselves are not listed.
 */
export const OUTSIDE_WORKSPACE = "(outside the workspace)";

/** Absolute paths not under the workspace root collapse into OUTSIDE_WORKSPACE; relative paths stay. */
const fileKeyOf = (file: string, rootDir: string): string => {
  if (!file.startsWith("/")) return file;
  const root = rootDir.endsWith("/") ? rootDir : `${rootDir}/`;
  return file.startsWith(root) ? file : OUTSIDE_WORKSPACE;
};

const isFileRead = (event: AttributedEvent): boolean =>
  event.kind === "tool-call" && event.tool !== undefined && FILE_READ_TOOLS.has(event.tool) && event.target !== undefined;

export const isRuleFile = (path: string): boolean => RULE_FILES.some((pattern) => pattern.test(path));

const projectOf = (event: AttributedEvent): string => event.attribution.project ?? UNATTRIBUTED;

const byTime = (a: AttributedEvent, b: AttributedEvent): number => Date.parse(a.ts) - Date.parse(b.ts);

/** Group columns: per project and list when the report spans projects, per list otherwise. */
const groupingOf = (context: SectionContext): string[] =>
  context.filters.project === undefined ? ["project", "list"] : ["list"];

/** Rows ordered by project, each list's ranking kept, so a project's lists read together. */
const byProject = (a: ReportRow, b: ReportRow): number => String(a.project).localeCompare(String(b.project));

const withoutProject = (context: SectionContext, row: ReportRow): ReportRow => {
  if (context.filters.project === undefined) return row;
  const { project: _project, ...rest } = row;
  return rest;
};

interface FileTally {
  project: string;
  file: string;
  tokens: number;
  reads: number;
  /** Reads per session, to count sessions and the reads after the first in each. */
  perSession: Map<string, { reads: number; tokens: number }>;
  /**
   * Reads of a file its session had already read. Counted per real file, so the outside-workspace
   * row, which sums many files, does not count reading a second scratch file as a re-read.
   */
  rereads: number;
  rereadTokens: number;
}

function tallyFileReads(
  events: readonly AttributedEvent[],
  rootDir: string,
): { tallies: FileTally[]; unsized: number } {
  const tallies = new Map<string, FileTally>();
  const readBefore = new Set<string>();
  let unsized = 0;
  for (const event of [...events].filter(isFileRead).sort(byTime)) {
    const project = projectOf(event);
    const file = fileKeyOf(event.target as string, rootDir);
    const key = `${project}\u0000${file}`;
    const tally = tallies.get(key) ?? { project, file, tokens: 0, reads: 0, perSession: new Map(), rereads: 0, rereadTokens: 0 };
    tallies.set(key, tally);

    if (event.resultTokens === undefined) unsized++;
    const tokens = event.resultTokens ?? 0;
    tally.tokens += tokens;
    tally.reads++;
    const session = tally.perSession.get(event.sessionId) ?? { reads: 0, tokens: 0 };
    const seen = `${event.sessionId}\u0000${event.target}`;
    if (readBefore.has(seen)) {
      tally.rereads++;
      tally.rereadTokens += tokens;
    }
    readBefore.add(seen);
    session.reads++;
    session.tokens += tokens;
    tally.perSession.set(event.sessionId, session);
  }
  return { tallies: [...tallies.values()], unsized };
}

const rankedByTokens = (a: { tokens: number; project: string }, b: { tokens: number; project: string }): number =>
  a.project.localeCompare(b.project) || b.tokens - a.tokens;

function fileRow(list: string, tally: FileTally): ReportRow {
  return {
    project: tally.project,
    list,
    file: tally.file,
    tokens: tally.tokens,
    reads: tally.reads,
    sessions: tally.perSession.size,
    rereads: tally.rereads,
    rereadTokens: tally.rereadTokens,
  };
}

/**
 * Files read most, by total estimated result tokens, with how many sessions read each and how many
 * reads repeated a read earlier in the same session — the cheapest waste to remove, since the
 * content was already in context. Rule files and playbooks are listed again as their own group.
 */
export function hotspotsSection(context: SectionContext): SectionDraft {
  const { tallies, unsized } = tallyFileReads(context.events, context.rootDir);
  tallies.sort(rankedByTokens);
  const rows = [
    ...tallies.map((tally) => fileRow("files", tally)),
    ...tallies.filter((tally) => isRuleFile(tally.file)).map((tally) => fileRow("rules", tally)),
  ]
    .sort(byProject)
    .map((row) => withoutProject(context, row));

  const notes = [
    "tokens are each read's result size, about four characters a token; rereads are reads after a session's first of the same file",
    `files read outside the workspace (scratchpads, temporary and host files) are summed in one "${OUTSIDE_WORKSPACE}" row per project`,
  ];
  if (unsized > 0) notes.push(`${unsized} reads had no result recorded and count as zero tokens`);
  return { rows, basis: "estimated", notes, groupBy: groupingOf(context) };
}

interface CommandTally {
  project: string;
  hash: string;
  head: string;
  runs: number;
  tokens: number;
  sessions: Set<string>;
}

/**
 * What sessions find out again: shell commands repeated across sessions, and files read at the start
 * of many sessions.
 *
 * Commands are grouped by the hash of their full text, so only the same command counts as a repeat,
 * and shown by head alone. They rank by sessions times tokens per run: what re-learning the answer
 * costs, paid once in every session that asks again. Start-of-session files are those read within
 * the first calls of at least three sessions, which is what a session's opening context lacks.
 */
export function rediscoverySection(context: SectionContext): SectionDraft {
  const commands = new Map<string, CommandTally>();
  for (const event of context.events) {
    if (event.kind !== "tool-call" || event.commandHash === undefined) continue;
    const project = projectOf(event);
    const key = `${project}\u0000${event.commandHash}`;
    const tally = commands.get(key) ?? {
      project,
      hash: event.commandHash,
      head: event.target ?? "(no head)",
      runs: 0,
      tokens: 0,
      sessions: new Set<string>(),
    };
    tally.runs++;
    tally.tokens += event.resultTokens ?? 0;
    tally.sessions.add(event.sessionId);
    commands.set(key, tally);
  }
  const repeated = [...commands.values()]
    .filter((tally) => tally.sessions.size > 1)
    .map((tally) => ({ ...tally, score: Math.round(tally.sessions.size * (tally.tokens / tally.runs)) }))
    .sort((a, b) => a.project.localeCompare(b.project) || b.score - a.score);

  const rows: ReportRow[] = repeated.map((tally) => ({
    project: tally.project,
    list: "commands",
    head: tally.head,
    hash: tally.hash.slice(0, 8),
    sessions: tally.sessions.size,
    runs: tally.runs,
    tokens: tally.tokens,
    score: tally.score,
  }));

  // A session's start is read from the whole window, so a filter cannot move it later; only the
  // reads the filter keeps are counted.
  const kept = new Set(context.events);
  const openers = new Map<string, AttributedEvent[]>();
  for (const event of context.window) {
    if (event.kind !== "tool-call") continue;
    const calls = openers.get(event.sessionId) ?? [];
    calls.push(event);
    openers.set(event.sessionId, calls);
  }
  const startReads: AttributedEvent[] = [];
  for (const calls of openers.values()) {
    startReads.push(...calls.sort(byTime).slice(0, SESSION_START_CALLS).filter((e) => isFileRead(e) && kept.has(e)));
  }
  const starts = tallyFileReads(startReads, context.rootDir)
    .tallies.filter((tally) => tally.perSession.size >= SESSION_START_MIN_SESSIONS)
    .sort((a, b) => a.project.localeCompare(b.project) || b.perSession.size - a.perSession.size || b.tokens - a.tokens);
  for (const tally of starts) {
    rows.push({ project: tally.project, list: "session-start", file: tally.file, sessions: tally.perSession.size, tokens: tally.tokens });
  }

  return {
    rows: rows.sort(byProject).map((row) => withoutProject(context, row)),
    basis: "estimated",
    notes: [
      "commands: the same full text in more than one session, shown by head and hash; score is sessions times tokens per run",
      `session-start: files read in the first ${SESSION_START_CALLS} calls of ${SESSION_START_MIN_SESSIONS} or more sessions`,
    ],
    groupBy: groupingOf(context),
  };
}
