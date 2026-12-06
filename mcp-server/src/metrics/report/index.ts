import { join } from "node:path";
import { toKebabCase } from "../../utils/naming.js";
import type { WorkspaceFolder } from "../../workspaces/resolve.js";
import { readAgentEvents } from "../agent-event-store.js";
import {
  type AttributedEvent,
  type AttributionResult,
  type AttributionSources,
  attributeEvents,
  loadAttributionSources,
} from "../attribution.js";
import { DATA_POINT_REVIEWS_PATH, type DataPointStatus, dataPointStates, readDataPointReviews } from "../data-point-reviews.js";
import { type ImportResult, importTranscripts, readImportCursor } from "../import.js";
import { costSection, imagesSection, subagentsSection } from "./cost.js";
import { hoursSection } from "./hours.js";
import { hotspotsSection, rediscoverySection } from "./hotspots.js";
import { qualitySection, stepsSection } from "./steps.js";
import { reviewSection } from "./review.js";
import { contextSection } from "./usage-figures.js";

/**
 * The usage report: a read-only reading of the agent-event store, in sections, each capped.
 *
 * A report is run on demand and is the only point where measuring agent work costs anything, so
 * it pays for its own freshness: it imports whatever the host has written since the last import,
 * times that, and says how long it took. Then it reads only the month files its window reaches,
 * attributes the events, filters them, and hands them to the section builders.
 *
 * Every figure says what it rests on. `measured` is what the host reported (tokens per message,
 * context size), `estimated` is derived here (result sizes, image tokens), `unmeasured` is what
 * nothing recorded — reported as such rather than as zero. Every section is capped by `limit`
 * and states how many rows the cap cut, so a report costs a bounded number of tokens to read.
 *
 * The operator's data-point decisions are read first. A dropped section is not computed and says
 * it was dropped; a section resting on a dropped field is computed from what the store holds but
 * reports itself unmeasured, since new events no longer carry the field.
 */

export const REPORT_SECTIONS = [
  "hotspots",
  "rediscovery",
  "cost",
  "images",
  "subagents",
  "steps",
  "quality",
  "context",
  "hours",
  "review",
] as const;

export type ReportSectionName = (typeof REPORT_SECTIONS)[number];

export type Basis = "measured" | "estimated" | "unmeasured";

export const DEFAULT_LIMIT = 10;

export type ReportCell = string | number | null;
export type ReportRow = Record<string, ReportCell>;

export interface ReportFilters {
  project?: string;
  milestone?: string;
  task?: string;
  /** Inclusive lower bound, ISO date or timestamp. */
  since?: string;
  /** Exclusive upper bound, ISO date or timestamp. */
  until?: string;
}

/** What a section builder is given. */
export interface SectionContext {
  /** The attributed events the filters keep. */
  events: AttributedEvent[];
  /** Every attributed event in the time window, before the project, milestone and task filters. */
  window: AttributedEvent[];
  /** Attribution shares over the window. */
  shares: AttributionResult["shares"];
  filters: ReportFilters;
  rootDir: string;
  projectsDir: string;
  /** Workspace mode: the mounted workspaces; a project's files are read from the one that holds it. */
  workspaces?: readonly WorkspaceFolder[];
  /** Data points the operator has dropped, by registry name; none when absent. */
  dropped?: ReadonlySet<string>;
  /** Every registered data point as it stands today. */
  dataPoints?: readonly DataPointStatus[];
  /** YYYY-MM-DD the data points stand as of. */
  today?: string;
}

/** What a builder returns: every row, ranked, for the frame to cap. */
export interface SectionDraft {
  rows: ReportRow[];
  basis: Basis;
  notes: string[];
  /**
   * Columns whose values divide the rows into lists capped separately, e.g. per project, so a
   * report over all projects names the top files of each rather than of the busiest one only.
   */
  groupBy?: string[];
}

export type SectionBuilder = (context: SectionContext) => SectionDraft | Promise<SectionDraft>;

export interface ReportSection {
  rows: ReportRow[];
  /** Rows the cap dropped. */
  cut: number;
  basis: Basis;
  notes: string[];
  /** The grouping columns, when the section is capped per group. */
  groupBy?: string[];
}

export interface UsageReport {
  coverage: {
    /** Earliest and latest timestamp of the events reported on. */
    window: { from?: string; to?: string };
    /** Transcript files the store was imported from whose records reach into the window. */
    files: number;
    /** Store month files read. */
    monthFiles: string[];
    /** Events reported on, after the filters; and lines of the store that did not validate. */
    events: number;
    skipped: number;
  };
  import: {
    ran: boolean;
    eventsWritten: number;
    durationMs: number;
    /** Transcript files the host has pruned since an earlier import: history the report cannot reach. */
    pruned?: ImportResult["pruned"];
    unreadable?: number;
  };
  filters: ReportFilters & { sections: ReportSectionName[]; limit: number };
  sections: Partial<Record<ReportSectionName, ReportSection>>;
}

export interface UsageReportOptions {
  rootDir: string;
  projectsDir: string;
  /** Workspace mode: the mounted workspaces, whose plans and ledgers attribution reads. Absent means legacy mode. */
  workspaces?: readonly WorkspaceFolder[];
  storeDir: string;
  /** The host's transcript root; the import is skipped when absent. */
  transcriptRoot?: string;
  filters?: ReportFilters;
  sections?: readonly ReportSectionName[];
  limit?: number;
  noImport?: boolean;
  /** Attribution sources; read from the repo when absent. */
  sources?: AttributionSources;
  /** Section builders by name; a section with none reports itself unavailable. */
  builders?: Partial<Record<ReportSectionName, SectionBuilder>>;
  /** YYYY-MM-DD the data-point decisions are read as of; default the clock's date. */
  today?: string;
}

/** A report as asked for on the command line, checked. */
export interface UsageReportRequest {
  filters: ReportFilters;
  /** One section, or every section when absent. */
  sections?: ReportSectionName[];
  limit?: number;
  format: "json" | "text";
  noImport: boolean;
}

const REQUEST_OPTIONS = ["project", "milestone", "task", "since", "sinceDays", "until", "section", "limit", "format", "noImport"];

/**
 * Check the command's options, naming the first one that is wrong. An unknown option is refused
 * too: a misspelt filter silently ignored would report on more than was asked for. `sinceDays` is
 * read against `now`, so a standing job can ask for a rolling window a fixed date could not give.
 */
export function parseUsageReportRequest(
  data: Record<string, unknown>,
  now: Date = new Date(),
): { request: UsageReportRequest } | { field: string; reason: string } {
  const unknown = Object.keys(data).find((key) => !REQUEST_OPTIONS.includes(key));
  if (unknown !== undefined) return { field: unknown, reason: `is not an option (${REQUEST_OPTIONS.join(", ")})` };

  const filters: ReportFilters = {};
  for (const field of ["project", "milestone", "task"] as const) {
    const value = data[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value === "") return { field, reason: "must be a non-empty string" };
    filters[field] = value;
  }
  for (const field of ["since", "until"] as const) {
    const value = data[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
      return { field, reason: "must be an ISO date or timestamp" };
    }
    filters[field] = value;
  }

  const { sinceDays, section, limit, format, noImport } = data;
  if (sinceDays !== undefined) {
    if (data.since !== undefined) return { field: "sinceDays", reason: "cannot be used with since" };
    if (!(Number.isInteger(sinceDays) && (sinceDays as number) > 0)) {
      return { field: "sinceDays", reason: "must be a positive integer" };
    }
    filters.since = new Date(now.getTime() - (sinceDays as number) * 24 * 60 * 60 * 1000).toISOString();
  }
  if (section !== undefined && !REPORT_SECTIONS.includes(section as ReportSectionName)) {
    return { field: "section", reason: `must be one of ${REPORT_SECTIONS.join(", ")}` };
  }
  if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) > 0)) {
    return { field: "limit", reason: "must be a positive integer" };
  }
  if (format !== undefined && format !== "json" && format !== "text") {
    return { field: "format", reason: 'must be "json" or "text"' };
  }
  if (noImport !== undefined && typeof noImport !== "boolean") {
    return { field: "noImport", reason: "must be true or false" };
  }
  return {
    request: {
      filters,
      ...(section === undefined ? {} : { sections: [section as ReportSectionName] }),
      ...(limit === undefined ? {} : { limit: limit as number }),
      format: format === "text" ? "text" : "json",
      noImport: noImport === true,
    },
  };
}

/**
 * Attribution follows each session's claims from its start, so events read from a window that
 * opens mid-session would lose the claim made before it. The read reaches this far back for
 * attribution, and the time filter is applied after.
 */
const ATTRIBUTION_LEAD_MS = 24 * 60 * 60 * 1000;

/**
 * The section builders that exist; the rest report themselves unavailable. Each is called through
 * a wrapper because the section modules import this one, and a wrapper resolves its builder only
 * when called, whichever module loads first.
 */
export const SECTION_BUILDERS: Partial<Record<ReportSectionName, SectionBuilder>> = {
  hotspots: (context) => hotspotsSection(context),
  rediscovery: (context) => rediscoverySection(context),
  cost: (context) => costSection(context),
  images: (context) => imagesSection(context),
  subagents: (context) => subagentsSection(context),
  steps: (context) => stepsSection(context),
  quality: (context) => qualitySection(context),
  context: (context) => contextSection(context),
  hours: (context) => hoursSection(context),
  review: (context) => reviewSection(context),
};

/**
 * The record fields each section's figures rest on. A section is unmeasured once one is dropped:
 * the events written since lack it. The context section is absent because it marks each figure
 * itself.
 */
export const SECTION_FIELDS: Partial<Record<ReportSectionName, readonly string[]>> = {
  hotspots: ["target", "resultTokens"],
  rediscovery: ["target", "commandHash", "resultTokens"],
  cost: ["tokens", "workflow"],
  images: ["images", "tokens"],
  subagents: ["parentSessionId", "tokens"],
  steps: ["contextSize", "workflow"],
  quality: ["workflow", "status", "target"],
};

const inWindow = (ts: string, filters: ReportFilters): boolean => {
  const ms = Date.parse(ts);
  return (
    (filters.since === undefined || ms >= Date.parse(filters.since)) &&
    (filters.until === undefined || ms < Date.parse(filters.until))
  );
};

function matchesFilters(event: AttributedEvent, filters: ReportFilters): boolean {
  const { project, milestone, task } = event.attribution;
  if (filters.project !== undefined && project !== filters.project) return false;
  if (filters.milestone !== undefined && milestone !== toKebabCase(filters.milestone)) return false;
  if (filters.task !== undefined && task !== filters.task) return false;
  return true;
}

/** Keep the first `limit` rows of each group, in the builder's order, counting what is cut. */
function capRows(draft: SectionDraft, limit: number): { rows: ReportRow[]; cut: number } {
  const taken = new Map<string, number>();
  const rows: ReportRow[] = [];
  let cut = 0;
  for (const row of draft.rows) {
    const key = (draft.groupBy ?? []).map((column) => String(row[column])).join("\u0000");
    const count = taken.get(key) ?? 0;
    if (count < limit) {
      rows.push(row);
      taken.set(key, count + 1);
    } else cut++;
  }
  return { rows, cut };
}

/** Build the report. Read-only over the store except for the import it runs first. */
export async function buildUsageReport(options: UsageReportOptions): Promise<UsageReport> {
  const filters = options.filters ?? {};
  const limit = options.limit ?? DEFAULT_LIMIT;
  const names = options.sections ?? REPORT_SECTIONS;
  const builders = options.builders ?? SECTION_BUILDERS;

  const report: UsageReport = {
    coverage: { window: {}, files: 0, monthFiles: [], events: 0, skipped: 0 },
    import: { ran: false, eventsWritten: 0, durationMs: 0 },
    filters: { ...filters, sections: [...names], limit },
    sections: {},
  };

  const reviewsPath = join(options.rootDir, DATA_POINT_REVIEWS_PATH);
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const { reviews } = await readDataPointReviews(reviewsPath);
  const states = new Map<string, DataPointStatus>(dataPointStates(reviews, today).map((point) => [point.name, point]));
  const dropped = new Set([...states.values()].filter((point) => point.state === "dropped").map((point) => point.name));

  if (!options.noImport && options.transcriptRoot !== undefined) {
    const started = Date.now();
    const imported = await importTranscripts({ transcriptRoot: options.transcriptRoot, storeDir: options.storeDir, reviewsPath });
    report.import = {
      ran: true,
      eventsWritten: imported.eventsWritten,
      durationMs: Date.now() - started,
      ...(imported.pruned.length > 0 ? { pruned: imported.pruned } : {}),
      ...(imported.unreadable.length > 0 ? { unreadable: imported.unreadable.length } : {}),
    };
  }

  const readSince =
    filters.since === undefined ? undefined : new Date(Date.parse(filters.since) - ATTRIBUTION_LEAD_MS).toISOString();
  const read = await readAgentEvents(options.storeDir, { since: readSince, until: filters.until });
  const sources = options.sources ?? (await loadAttributionSources(options.rootDir, options.projectsDir, options.workspaces));
  // Attributed over the lead-in so claims made before the window still hold inside it.
  const attributed = attributeEvents(read.events, sources).events;
  const window = attributed.filter((event) => inWindow(event.ts, filters));
  const events = window.filter((event) => matchesFilters(event, filters));

  report.coverage = {
    window: windowOf(events),
    files: await transcriptFilesIn(options.storeDir, windowOf(events)),
    monthFiles: read.monthsRead,
    events: events.length,
    skipped: read.skipped,
  };

  const context: SectionContext = {
    events,
    window,
    shares: sharesOf(window),
    filters,
    rootDir: options.rootDir,
    projectsDir: options.projectsDir,
    ...(options.workspaces === undefined ? {} : { workspaces: options.workspaces }),
    dropped,
    dataPoints: [...states.values()],
    today,
  };
  for (const name of names) {
    const decision = states.get(`section:${name}`)?.decision;
    if (decision?.decision === "drop") {
      const note = `dropped on ${decision.date}${decision.reason === undefined ? "" : `: ${decision.reason}`}`;
      report.sections[name] = { rows: [], cut: 0, basis: "unmeasured", notes: [note] };
      continue;
    }
    const builder = builders[name];
    if (builder === undefined) {
      report.sections[name] = { rows: [], cut: 0, basis: "unmeasured", notes: ["unavailable: not built yet"] };
      continue;
    }
    const draft = await builder(context);
    const { rows, cut } = capRows(draft, limit);
    const lost = (SECTION_FIELDS[name] ?? []).filter((field) => dropped.has(field));
    report.sections[name] = {
      rows,
      cut,
      basis: lost.length > 0 ? "unmeasured" : draft.basis,
      notes: lost.length > 0 ? [...draft.notes, `needs dropped ${lost.join(", ")}: its figures are unmeasured`] : draft.notes,
      ...(draft.groupBy ? { groupBy: draft.groupBy } : {}),
    };
  }
  return report;
}

function windowOf(events: readonly AttributedEvent[]): { from?: string; to?: string } {
  let from: string | undefined;
  let to: string | undefined;
  for (const event of events) {
    if (from === undefined || event.ts < from) from = event.ts;
    if (to === undefined || event.ts > to) to = event.ts;
  }
  return from === undefined ? {} : { from, to };
}

/** Transcript files, per the import cursor, whose records overlap the window. */
async function transcriptFilesIn(storeDir: string, window: { from?: string; to?: string }): Promise<number> {
  if (window.from === undefined || window.to === undefined) return 0;
  const cursor = await readImportCursor(storeDir);
  return Object.values(cursor.files).filter(
    (entry) =>
      entry.firstTs !== undefined &&
      entry.lastTs !== undefined &&
      entry.firstTs <= (window.to as string) &&
      entry.lastTs >= (window.from as string),
  ).length;
}

/** Message tokens an event carries; each message's tokens sit on one event only. */
export const tokensOf = (event: AttributedEvent): number =>
  event.tokens === undefined
    ? 0
    : event.tokens.input + event.tokens.cacheRead + event.tokens.cacheCreation + event.tokens.output;

/** The shares attribution states, over the window rather than the lead-in read with it. */
function sharesOf(events: readonly AttributedEvent[]): AttributionResult["shares"] {
  const share = (attributed: number, total: number) =>
    total === 0 ? { attributed: 0, unattributed: 0 } : { attributed: attributed / total, unattributed: 1 - attributed / total };
  const withProject = events.filter((event) => event.attribution.project !== undefined);
  const sum = (list: readonly AttributedEvent[]): number => list.reduce((total, event) => total + tokensOf(event), 0);
  return { events: share(withProject.length, events.length), tokens: share(sum(withProject), sum(events)) };
}

const formatCell = (value: ReportCell): string => {
  if (value === null) return "-";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(3);
  return value;
};

function table(rows: readonly ReportRow[], columns: readonly string[]): string[] {
  const cells = rows.map((row) => columns.map((column) => formatCell(row[column] ?? null)));
  const widths = columns.map((column, i) => Math.max(column.length, ...cells.map((line) => line[i].length)));
  const line = (values: readonly string[]): string =>
    values.map((value, i) => value.padEnd(widths[i])).join("  ").trimEnd();
  return [line(columns), line(widths.map((width) => "-".repeat(width))), ...cells.map(line)];
}

/** The same content as the JSON, as short tables: one per section, or per group within one. */
export function renderUsageReportText(report: UsageReport): string {
  const { coverage, filters } = report;
  const scope = Object.entries(filters)
    .filter(([key, value]) => key !== "sections" && key !== "limit" && value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
  const lines = [
    `usage report${scope ? ` (${scope})` : ""}, limit ${filters.limit}`,
    `coverage: ${coverage.window.from ?? "-"} to ${coverage.window.to ?? "-"}, ${coverage.events} events, ` +
      `${coverage.files} transcript files, months ${coverage.monthFiles.join(" ") || "-"}`,
    report.import.ran
      ? `import: ${report.import.eventsWritten} new events in ${report.import.durationMs} ms`
      : "import: skipped",
  ];
  for (const window of report.import.pruned ?? []) {
    lines.push(`pruned by the host: ${window.files} files in ${window.dir}, ${window.earliest ?? "-"} to ${window.latest ?? "-"}`);
  }

  for (const [name, section] of Object.entries(report.sections) as [ReportSectionName, ReportSection][]) {
    lines.push("", `## ${name}`, `basis: ${section.basis}${section.cut > 0 ? `, ${section.cut} rows cut` : ""}`);
    for (const note of section.notes) lines.push(`note: ${note}`);
    if (section.rows.length === 0) continue;

    const groupBy = section.groupBy ?? [];
    const groups = new Map<string, ReportRow[]>();
    for (const row of section.rows) {
      const key = groupBy.map((column) => `${column}=${formatCell(row[column] ?? null)}`).join(" ");
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const [key, rows] of groups) {
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((c) => !groupBy.includes(c));
      if (key !== "") lines.push("", `### ${key}`);
      lines.push(...table(rows, columns));
    }
  }
  return `${lines.join("\n")}\n`;
}
