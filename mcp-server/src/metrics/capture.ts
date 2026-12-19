import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  METRICS_PATH,
  METRICS_SCHEMA_VERSION,
  type MetricsSnapshot,
  type SnapshotTrigger,
  appendSnapshot,
  readSnapshots,
} from "./snapshots.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { ProjectConflictError, foldersToWalk, type ProjectFolder, type WorkspaceFolder } from "../workspaces/resolve.js";

/**
 * Assembling one metrics snapshot out of the repo's own sources.
 *
 * Beside the store rather than inside it, the way activity/derive.ts sits beside activity/store.ts:
 * the store is a leaf that knows how to append and read lines and nothing else, while everything
 * here reaches across the repo — the eval corpus, the graph index, the activity log, the validate
 * engine, the history ledgers.
 *
 * Capture reads nine sources, each in its own guard: a source that cannot be read becomes its name
 * in the record's `missing` list and costs no other section — a snapshot is a photograph of what
 * was measurable, never an all-or-nothing transaction. Cumulative figures (activity hours, ledger
 * milestones, routing counts, usage totals) are preferred over windowed ones so any two snapshots
 * difference cleanly at analysis time.
 */

export interface CaptureOptions {
  rootDir: string;
  /**
   * The engine folder, whose release record gives the suite's figures, or whose source test cases are
   * counted when it has none; the root when absent. Read inside that source's guard, so an engine that
   * cannot be found or ships neither costs that source alone.
   */
  engineDir?: string;
  /** The loaded instance, whose layers the eval corpus is read through; the root's own single layer when absent. */
  instance?: LoadedInstance;
  projectsDir: string;
  /**
   * Workspace mode: the mounted workspaces. Every one's projects are captured into the one snapshot,
   * which stays keyed by project name so a project moved between workspaces keeps its history.
   * Absent means legacy mode: the one projects folder above.
   */
  workspaces?: readonly WorkspaceFolder[];
  trigger: SnapshotTrigger;
  /** ISO timestamp of the capture — supplied by the caller, so capture itself owns no clock. */
  ts: string;
  /** The agent-event store; default the repo's own. */
  storeDir?: string;
  /** The host's transcript root, imported from before the usage block is read; no import when absent. */
  transcriptRoot?: string;
}

/** The usage block's window: the week ending at the capture. */
const USAGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The project directories a portfolio read walks: entries carrying a project.md. */
async function projectNames(projectsDir: string): Promise<string[]> {
  const entries = await readdir(projectsDir, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      await readFile(join(projectsDir, entry.name, "project.md"), "utf-8");
      names.push(entry.name);
    } catch {
      // A directory without a project.md is not a project.
    }
  }
  return names.sort();
}

/**
 * Every project of every folder to walk, sorted by name. A folder that cannot be read is an error in
 * legacy mode, as before, and no projects in workspace mode, where a workspace may not have its
 * projects folder yet. A name two workspaces hold is a conflict: the snapshot is keyed by name and
 * would merge the two, so it throws and the source is named missing.
 */
async function projectEntries(projectsDir: string, workspaces?: readonly WorkspaceFolder[]): Promise<ProjectFolder[]> {
  const entries: ProjectFolder[] = [];
  for (const folder of foldersToWalk(projectsDir, workspaces)) {
    const names = folder.workspace === undefined ? await projectNames(folder.projectsDir) : await projectNames(folder.projectsDir).catch(() => [] as string[]);
    for (const project of names) {
      entries.push({ project, projectsDir: folder.projectsDir, ...(folder.workspace === undefined ? {} : { workspace: folder.workspace }) });
    }
  }
  entries.sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
  for (let index = 1; index < entries.length; index++) {
    if (entries[index].project === entries[index - 1].project) {
      throw new ProjectConflictError(entries[index].project, [entries[index - 1].workspace ?? "main", entries[index].workspace ?? "main"]);
    }
  }
  return entries;
}

/**
 * Assemble one snapshot from the nine approved sources, each in its own guard.
 *
 * Never throws: a source that cannot be read is named in `missing` and the others stand. The
 * corpus really runs (the same rows and surfaces the eval commands use), because a recorded pass
 * rate that was not measured at capture time would be the exact kind of number this store exists
 * to replace.
 */
export async function captureSnapshot(options: CaptureOptions): Promise<MetricsSnapshot> {
  const { rootDir, projectsDir, trigger, ts } = options;
  const workspaceMode = options.workspaces !== undefined && options.workspaces.length > 0;
  const record: MetricsSnapshot = { v: METRICS_SCHEMA_VERSION, ts, trigger, missing: [] };

  try {
    const { loadLayeredRows } = await import("../evals/rows.js");
    const { defaultSurfaces, runEvals } = await import("../evals/run.js");
    const { legacyInstance } = await import("../workspaces/instance.js");
    const { engineDirForReading } = await import("../workspaces/layers.js");
    const loaded = await loadLayeredRows(options.instance ?? legacyInstance(rootDir, "it"), engineDirForReading(options));
    const run = await runEvals(loaded.rows, defaultSurfaces({ rootDir, projectsDir, ...(workspaceMode ? { workspaces: options.workspaces } : {}) }), {
      date: ts.slice(0, 10),
      evalsDirsOf: loaded.evalsDirsOf,
    });
    record.corpus = {
      rows: run.totals.rows,
      properties: run.totals.properties,
      passed: run.totals.passed,
      failed: run.totals.failed,
      outputBytes: run.cost.outputBytes,
    };
  } catch {
    record.missing.push("corpus");
  }

  try {
    const { QUESTIONS_PATH, readQuestions } = await import("../activity/questions.js");
    const { questions } = await readQuestions(join(rootDir, QUESTIONS_PATH));
    const asked = questions.filter(
      (question) => question.source === "query-graph" && typeof question.matched === "number",
    );
    record.questions = {
      count: questions.length,
      ...(asked.length > 0
        ? {
            matchedRate:
              Math.round((asked.filter((q) => (q.matched ?? 0) > 0).length / asked.length) * 1000) /
              1000,
          }
        : {}),
    };
  } catch {
    record.missing.push("questions");
  }

  try {
    const { GRAPH_DB_PATH, openGraphDb } = await import("../graph/store.js");
    const indexPath = join(rootDir, GRAPH_DB_PATH);
    await readFile(indexPath); // absent index = missing section, not an empty database created here
    const db = openGraphDb(indexPath);
    try {
      const countOf = (table: string): number =>
        (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
      record.graph = {
        entities: countOf("entities"),
        relations: countOf("relations"),
        aliases: countOf("aliases"),
      };
    } finally {
      db.close();
    }
  } catch {
    record.missing.push("graph");
  }

  try {
    const { readRecord } = await import("../release/record.js");
    const engineDir = options.engineDir ?? rootDir;
    const release = readRecord(engineDir);
    if (release !== null) {
      // A release carries no source to count, so the figures the build recorded stand.
      record.tests = { cases: release.suite.tests };
    } else {
      const { countTestCases } = await import("../utils/stats.js");
      const testsDir = join(engineDir, "mcp-server", "src", "__tests__");
      const files = (await readdir(testsDir)).filter((name) => name.endsWith(".ts"));
      const contents = await Promise.all(files.map((name) => readFile(join(testsDir, name), "utf-8")));
      record.tests = { cases: countTestCases(contents) };
    }
  } catch {
    record.missing.push("tests");
  }

  try {
    const { runDetect } = await import("../validation/invariants.js");
    const entries = await projectEntries(projectsDir, options.workspaces);
    let violations = 0;
    let exempted = 0;
    for (const entry of entries) {
      const result = await runDetect(entry.project, workspaceMode ? { projectsDir: entry.projectsDir, rootDir } : { projectsDir: entry.projectsDir });
      violations += result.violations.length;
      exempted += result.exemptedCount ?? 0;
    }
    record.validate = { projects: entries.length, violations, exempted };
  } catch {
    record.missing.push("validate");
  }

  let events: import("../activity/store.js").ActivityEvent[] | undefined;
  try {
    const { ACTIVITY_EVENTS_PATH, readActivityEvents } = await import("../activity/store.js");
    const { sessionize } = await import("../activity/derive.js");
    ({ events } = await readActivityEvents(join(rootDir, ACTIVITY_EVENTS_PATH)));
    const windows = sessionize(events);
    const byProject: Record<string, number> = {};
    let totalMs = 0;
    for (const window of windows) {
      totalMs += window.durationMs;
      byProject[window.project] = (byProject[window.project] ?? 0) + window.durationMs;
    }
    const hours = (ms: number): number => Math.round((ms / 3_600_000) * 100) / 100;
    record.activity = {
      windows: windows.length,
      totalHours: hours(totalMs),
      byProject: Object.fromEntries(
        Object.entries(byProject)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([project, ms]) => [project, hours(ms)]),
      ),
    };
  } catch {
    record.missing.push("activity");
  }

  try {
    const { ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS, readActivityEvents } = await import("../activity/store.js");
    if (events === undefined) {
      ({ events } = await readActivityEvents(join(rootDir, ACTIVITY_EVENTS_PATH)));
    }
    record.routing = {
      routedRuns: events.filter((event) => event.kind === ACTIVITY_KINDS.routedRun).length,
      escalations: events.filter((event) => event.kind === ACTIVITY_KINDS.escalation).length,
    };
  } catch {
    record.missing.push("routing");
  }

  try {
    const { readOrInitLedger } = await import("../utils/history.js");
    const entries = await projectEntries(projectsDir, options.workspaces);
    const byProject: Record<string, number> = {};
    let total = 0;
    for (const entry of entries) {
      const ledger = await readOrInitLedger(entry.project, entry.projectsDir);
      byProject[entry.project] = ledger.milestones.length;
      total += ledger.milestones.length;
    }
    record.milestones = { total, byProject };
  } catch {
    record.missing.push("milestones");
  }

  try {
    const { DATA_POINT_REVIEWS_PATH, readDroppedDataPoints } = await import("./data-point-reviews.js");
    const reviewsPath = join(rootDir, DATA_POINT_REVIEWS_PATH);
    const dropped = await readDroppedDataPoints(reviewsPath, ts.slice(0, 10));
    // A usage block the operator dropped is not captured, and is not missing either.
    if (!dropped.has("snapshot:usage")) record.usage = await captureUsage(options, reviewsPath, dropped);
  } catch {
    record.missing.push("usage");
  }

  return record;
}

/**
 * The usage block: import what the host wrote since the last import, then read the whole store,
 * the week ending at the capture for the figures and everything for the totals. Throws when the
 * transcript root or the store cannot be read.
 */
async function captureUsage(
  options: CaptureOptions,
  reviewsPath: string,
  dropped: ReadonlySet<string>,
): Promise<NonNullable<MetricsSnapshot["usage"]>> {
  const { rootDir, projectsDir, ts } = options;
  const { AGENT_EVENTS_DIR, readAgentEvents } = await import("./agent-event-store.js");
  const { attributeEvents, loadAttributionSources } = await import("./attribution.js");
  const { usageFiguresOf, usageTotalsOf } = await import("./report/usage-figures.js");
  const storeDir = options.storeDir ?? join(rootDir, AGENT_EVENTS_DIR);

  let imported: { eventsWritten: number; durationMs: number } | undefined;
  if (options.transcriptRoot !== undefined) {
    const { importTranscripts } = await import("./import.js");
    const started = Date.now();
    const result = await importTranscripts({ transcriptRoot: options.transcriptRoot, storeDir, reviewsPath });
    if (result.unreadable.some((entry) => entry.path === options.transcriptRoot)) {
      throw new Error(`transcript root unreadable: ${options.transcriptRoot}`);
    }
    imported = { eventsWritten: result.eventsWritten, durationMs: Date.now() - started };
  }

  await readdir(storeDir); // an absent store is a missing source, not a week without work
  const sources = await loadAttributionSources(rootDir, projectsDir, options.workspaces);
  const events = attributeEvents((await readAgentEvents(storeDir)).events, sources).events;
  const until = ts;
  const since = new Date(Date.parse(ts) - USAGE_WINDOW_MS).toISOString();
  const week = events.filter((event) => {
    const ms = Date.parse(event.ts);
    return ms >= Date.parse(since) && ms < Date.parse(until);
  });
  return {
    window: { since, until },
    figures: usageFiguresOf(week, { since, until }, dropped),
    totals: usageTotalsOf(events),
    ...(imported === undefined ? {} : { import: imported }),
  };
}

// ---------------------------------------------------------------------------
// Backfill
// ---------------------------------------------------------------------------

/** Where the recorded eval baselines live, relative to the repo root. */
const BASELINES_DIR = join("assistant", "evals", "baselines");

export interface BackfillResult {
  written: number;
  skipped: number;
}

/**
 * Derive history from what was actually recorded: one snapshot per eval baseline, carrying the
 * baseline's own corpus totals and the ledger's cumulative milestone count at that date — nothing
 * else, with the unmeasured six sources named missing on every record. Superseded baselines are
 * included: their runs were real measurements at their dates, and supersession is about which
 * baseline gates, not which was true.
 *
 * Idempotent by baseline id: a record already derived from a baseline is skipped, so re-running
 * adds nothing. Interpolation is a defect by the spec's own words — history that was never
 * recorded stays visibly unrecorded.
 */
export async function backfillFromRecorded(options: {
  rootDir: string;
  projectsDir: string;
  /** Workspace mode: the mounted workspaces, whose projects are all counted. Absent means legacy mode. */
  workspaces?: readonly WorkspaceFolder[];
}): Promise<BackfillResult> {
  const { rootDir, projectsDir } = options;
  const storePath = join(rootDir, METRICS_PATH);
  const existing = new Set(
    (await readSnapshots(storePath)).snapshots
      .filter((snapshot) => snapshot.baseline !== undefined)
      .map((snapshot) => snapshot.baseline as string),
  );

  let files: string[];
  try {
    files = (await readdir(join(rootDir, BASELINES_DIR))).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return { written: 0, skipped: 0 };
  }

  const { readOrInitLedger } = await import("../utils/history.js");
  const entries = await projectEntries(projectsDir, options.workspaces).catch(() => [] as ProjectFolder[]);

  let written = 0;
  let skipped = 0;
  for (const file of files) {
    let baseline: { id?: string; run?: { totals?: Record<string, number>; cost?: { outputBytes?: number } } };
    try {
      baseline = JSON.parse(await readFile(join(rootDir, BASELINES_DIR, file), "utf-8"));
    } catch {
      skipped++;
      continue;
    }
    const id = baseline.id;
    const totals = baseline.run?.totals;
    if (typeof id !== "string" || totals === undefined) {
      skipped++;
      continue;
    }
    if (existing.has(id)) {
      skipped++;
      continue;
    }

    const date = id.slice(0, 10);
    const byProject: Record<string, number> = {};
    let total = 0;
    for (const entry of entries) {
      try {
        const ledger = await readOrInitLedger(entry.project, entry.projectsDir);
        const count = ledger.milestones.filter(
          (milestone) => milestone.completed !== undefined && milestone.completed <= date,
        ).length;
        byProject[entry.project] = count;
        total += count;
      } catch {
        // A project whose ledger cannot be read simply contributes nothing to a backfilled count.
      }
    }

    const appended = await appendSnapshot(storePath, {
      ts: `${date}T00:00:00Z`,
      trigger: "backfill",
      baseline: id,
      corpus: {
        rows: totals.rows ?? 0,
        properties: totals.properties ?? 0,
        passed: totals.passed ?? 0,
        failed: totals.failed ?? 0,
        outputBytes: baseline.run?.cost?.outputBytes ?? 0,
      },
      milestones: { total, byProject },
      missing: ["questions", "graph", "tests", "validate", "activity", "routing"],
    });
    if (appended) written++;
    else skipped++;
  }

  return { written, skipped };
}

// ---------------------------------------------------------------------------
// The completion hook
// ---------------------------------------------------------------------------

/**
 * Capture with trigger `complete`, resolving the ambient config the way the CLI does. Never
 * throws and never matters to its caller's outcome — the same posture completion's event emit and
 * summary decay already hold: a milestone's record is not hostage to a metrics problem.
 *
 * It runs no transcript import: completion happens inside a session's workflow call, which should
 * not wait on one. Its usage block reads the store as the last import left it. Only a close given a
 * reader imports, for the comparison below.
 */
export async function snapshotOnComplete(): Promise<boolean> {
  try {
    const { config } = await import("../config.js");
    const { workspaceContext } = await import("../workspaces/commands.js");
    const record = await captureSnapshot({
      rootDir: config.rootDir,
      // A getter, so the engine folder is resolved inside the guard of the one source that reads it.
      get engineDir() {
        return config.engineDir;
      },
      instance: config.instance,
      projectsDir: config.projectsDir,
      ...workspaceContext(config.instance),
      trigger: "complete",
      ts: new Date().toISOString(),
    });
    return await appendSnapshot(join(config.rootDir, METRICS_PATH), record);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The reader of a plan's proofs against its builders
// ---------------------------------------------------------------------------

/** What the close found when it compared the session that names the reader with the sessions that built the plan. */
export interface ReaderComparison {
  /** builder: that session claimed tasks of the plan; other: it claimed none; not-compared: with the reason. */
  finding: "builder" | "other" | "not-compared";
  sentence: string;
  /** builder and other: how many of the plan's tasks that session claimed, and of how many. */
  claimed?: number;
  tasks?: number;
  reason?: string;
}

export interface ReaderComparisonOptions {
  /** The host's transcript root; without it there is no record to compare with. */
  transcriptRoot?: string;
  project: string;
  milestone: string;
  /** How many tasks the plan has. */
  tasks: number;
  /** The day the plan was started, so the events read begin there; all events without it. */
  started?: string;
}

const NO_RECORD = "there is no record of this host's sessions";

const notCompared = (reason: string): ReaderComparison => ({
  finding: "not-compared",
  reason,
  sentence: `The reader was not compared with the builders: ${reason}.`,
});

/**
 * Import what the host wrote since the last import, then compare the session whose running call is
 * this close with the sessions that claimed the plan's tasks. Never throws: what could not be read is
 * the reason it gives, and the close goes on.
 */
export async function compareReaderWithBuilders(options: ReaderComparisonOptions): Promise<ReaderComparison> {
  const { transcriptRoot, project, milestone, tasks } = options;
  if (transcriptRoot === undefined) return notCompared(NO_RECORD);
  try {
    const { config } = await import("../config.js");
    const { workspaceContext } = await import("../workspaces/commands.js");
    const { AGENT_EVENTS_DIR, readAgentEvents } = await import("./agent-event-store.js");
    const { loadAttributionSources } = await import("./attribution.js");
    const { importTranscripts } = await import("./import.js");
    const { buildersOfPlan, sessionOfRunningClose } = await import("./builders.js");
    const { DATA_POINT_REVIEWS_PATH } = await import("./data-point-reviews.js");
    const storeDir = join(config.rootDir, AGENT_EVENTS_DIR);

    const imported = await importTranscripts({ transcriptRoot, storeDir, reviewsPath: join(config.rootDir, DATA_POINT_REVIEWS_PATH) });
    const rootFault = imported.unreadable.find((entry) => entry.path === transcriptRoot);
    if (rootFault !== undefined) return notCompared(rootFault.reason === "ENOENT" ? NO_RECORD : `the records could not be read (${rootFault.reason})`);

    const caller = await sessionOfRunningClose(transcriptRoot, project, milestone);
    if (caller.found === "no-record") return notCompared(NO_RECORD);
    if (caller.found === "unreadable") return notCompared(`the records could not be read (${caller.reason})`);
    if (caller.found === "none") return notCompared("this close was not found running in the records");
    if (caller.found === "many") return notCompared(`this close was found running in more than one session (${caller.sessionIds.join(", ")})`);

    const events = (await readAgentEvents(storeDir, options.started === undefined ? {} : { since: options.started })).events;
    const sources = await loadAttributionSources(config.rootDir, config.projectsDir, workspaceContext(config.instance).workspaces);
    const builders = buildersOfPlan(events, sources, project, milestone);
    if (builders.length === 0) return notCompared("no claim of the plan's tasks was found in the records");
    const claimed = builders.find((builder) => builder.sessionId === caller.sessionId)?.tasks.length ?? 0;
    if (claimed === 0) {
      return { finding: "other", claimed, tasks, sentence: `The session that names the reader claimed none of the plan's ${tasks} tasks.` };
    }
    const who = builders.length === 1 ? "the builder" : "one of the builders";
    return { finding: "builder", claimed, tasks, sentence: `The session that names the reader claimed ${claimed} of the plan's ${tasks} tasks, so the reader is ${who}.` };
  } catch (error) {
    return notCompared(`the records could not be read (${(error as Error).message})`);
  }
}
