import { access } from "node:fs/promises";
import { join } from "node:path";
import { EVALS_HOME, describeEvalsDirs, findInEvalsDirs } from "../workspaces/evals-dirs.js";
import type { WorkspaceFolder } from "../workspaces/resolve.js";
import { checkRow, type EvalRow, type PropertyVerdict } from "./rows.js";
import { CLAIM_BEFORE_STATUS, evaluateTrace, readTrace, type TraceResult } from "./trace.js";

/**
 * Running a row set: put each row's question to its surface, check every property against what came
 * back, and record what it cost.
 *
 * Nothing here calls a model. Every property has a deterministic checker (see rows.ts), so a run is a
 * function of the surfaces' outputs and nothing else — which is what makes a baseline comparable to a
 * candidate at all. A judge would have to be measured for variance before its verdicts could be
 * differenced, and v1 has no property that needs one.
 *
 * Surfaces are injected rather than looked up. The real registry lives here too, but a test that had
 * to stand up a knowledge-graph index to check that a failing property is reported would be measuring
 * the index; injection lets each concern be tested against what it is actually about.
 */

/** One surface under test, named exactly as its CLI command is. */
export interface Surface {
  readonly name: string;
  /** Answer the row's input. Throwing is a supported outcome — see `runEvals`. */
  run(input: EvalRow["input"], context?: SurfaceContext): Promise<string>;
  /** What version of the surface answered, for the baseline stamp. */
  readonly version?: string;
}

/** What a surface knows of the row it answers. */
export interface SurfaceContext {
  /** The folders a recorded log or fixture of the row is looked up in, first to last. */
  readonly evalsDirs: readonly string[];
}

export type SurfaceRegistry = ReadonlyMap<string, Surface>;

/**
 * What a cost figure in this repo means, stated wherever one is reported.
 *
 * Bytes are a proxy for tokens, not tokens. The honest alternative would be a tokeniser, which is a
 * model artifact this path deliberately does not carry; the dishonest alternative is a bytes-over-four
 * estimate presented as a token count. So the number is the measurement that was actually taken, and
 * it says so — a run's cost is comparable to another run's cost, which is all a delta needs.
 */
export const COST_BASIS = "bytes in and out — measured, not tokenised; a proxy, comparable run to run";

export interface Cost {
  readonly inputBytes: number;
  readonly outputBytes: number;
}

export interface RowResult {
  readonly rowId: string;
  readonly surface: string;
  /** Per-property verdicts, in the order the row states them. */
  readonly verdicts: readonly PropertyVerdict[];
  readonly passed: boolean;
  readonly cost: Cost;
  /** Why the surface could not answer. Present only when it threw or was not registered. */
  readonly error?: string;
}

export interface RunTotals {
  readonly rows: number;
  readonly properties: number;
  readonly passed: number;
  readonly failed: number;
  /** Rows whose surface never answered. Counted apart, because that is a different kind of red. */
  readonly errored: number;
}

export interface RunRecord {
  readonly date: string;
  /** Surface name to version, as stamped at run time. */
  readonly surfaces: Record<string, string>;
  readonly totals: RunTotals;
  readonly cost: Cost & { readonly basis: string };
  readonly rows: readonly RowResult[];
}

export interface RunOptions {
  /** Stamped on the record. Passed in rather than read from a clock, so a run is reproducible. */
  readonly date: string;
  /** The folders a row's recorded log or fixture is looked up in; absent means the corpus home under the root. */
  readonly evalsDirsOf?: (rowId: string) => readonly string[];
}

/** The bytes a surface was given: its input as the CLI would carry it. */
function inputBytes(input: EvalRow["input"]): number {
  return Buffer.byteLength(JSON.stringify(input), "utf-8");
}

/**
 * Every property of a row failed for one reason — the surface never answered.
 *
 * The alternative, reporting the row with no verdicts at all, would make its properties vanish from
 * the delta, and a property that stops being measured looks exactly like a property that stopped
 * failing. So each one is recorded as failed, carrying the surface's own words for why.
 */
function unanswered(row: EvalRow, reason: string): PropertyVerdict[] {
  return checkRow(row, "").map((verdict) => ({
    id: verdict.id,
    kind: verdict.kind,
    passed: false,
    detail: `surface did not answer: ${reason}`,
  }));
}

/**
 * Run every row against its surface. Rows are evaluated in the order given — the corpus loader sorts
 * by filename — so two runs of the same corpus produce records that difference cleanly.
 */
export async function runEvals(
  rows: readonly EvalRow[],
  surfaces: SurfaceRegistry,
  options: RunOptions,
): Promise<RunRecord> {
  const results: RowResult[] = [];

  for (const row of rows) {
    const surface = surfaces.get(row.surface);
    const cost = { inputBytes: inputBytes(row.input), outputBytes: 0 };

    if (!surface) {
      const known = [...surfaces.keys()].sort().join(", ") || "none";
      const reason = `no surface named "${row.surface}" is registered (registered: ${known})`;
      results.push({
        rowId: row.id,
        surface: row.surface,
        verdicts: unanswered(row, reason),
        passed: false,
        cost,
        error: reason,
      });
      continue;
    }

    let output: string;
    try {
      output = await surface.run(row.input, options.evalsDirsOf ? { evalsDirs: options.evalsDirsOf(row.id) } : undefined);
    } catch (error) {
      const reason = (error as Error).message;
      results.push({
        rowId: row.id,
        surface: row.surface,
        verdicts: unanswered(row, reason),
        passed: false,
        cost,
        error: reason,
      });
      continue;
    }

    const verdicts = checkRow(row, output);
    results.push({
      rowId: row.id,
      surface: row.surface,
      verdicts,
      passed: verdicts.every((verdict) => verdict.passed),
      cost: { ...cost, outputBytes: Buffer.byteLength(output, "utf-8") },
    });
  }

  const properties = results.flatMap((result) => result.verdicts);
  const used = new Map<string, string>();
  for (const row of rows) {
    const surface = surfaces.get(row.surface);
    if (surface) used.set(surface.name, surface.version ?? "unversioned");
  }

  return {
    date: options.date,
    surfaces: Object.fromEntries([...used].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))),
    totals: {
      rows: results.length,
      properties: properties.length,
      passed: properties.filter((verdict) => verdict.passed).length,
      failed: properties.filter((verdict) => !verdict.passed).length,
      errored: results.filter((result) => result.error !== undefined).length,
    },
    cost: {
      inputBytes: results.reduce((total, result) => total + result.cost.inputBytes, 0),
      outputBytes: results.reduce((total, result) => total + result.cost.outputBytes, 0),
      basis: COST_BASIS,
    },
    rows: results,
  };
}

/**
 * Whether a path is there. Local rather than the shared `fileExists`, because that module reaches the
 * repo config and a surface registry should depend on the root it was handed, not on one detected
 * from wherever the process happens to be running.
 */
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export interface DefaultSurfaceOptions {
  /** Repo root, for the surfaces that read a repo-owned index. */
  readonly rootDir: string;
  /** The active domain's projects directory, for the read-only cores that need the project slugs. */
  readonly projectsDir?: string;
  /** The mounted workspaces in workspace mode, passed on to the read-only cores. */
  readonly workspaces?: readonly WorkspaceFolder[];
  /** The version stamped on every surface — the code that produced the answers. */
  readonly version?: string;
}

/**
 * The generic surface's name. A row targeting it names the command in its input rather than in its
 * `surface`, which is what makes it one surface instead of a bespoke one per command.
 */
export const CLI_COMMAND_SURFACE = "cli-command";

/**
 * One surface for every read-only command.
 *
 * The alternative — a hand-written surface per command — is how a corpus stops growing: each new row
 * needs a code change first, so the rows that get written are the ones whose surface already exists.
 * This one takes the command as an argument, so any allowlisted command's real output becomes
 * assertable from a YAML file alone.
 *
 * The allowlist is the whole safety story, and it is structural rather than advisory. Rows are repo
 * files: whatever a row can name, anyone who can write a file can run. So the surface does not build a
 * command line and check it against a list of forbidden verbs — it looks the name up in a map that
 * contains only read-only cores, and a name that is not in it resolves to nothing to execute. A row
 * saying `command: complete` fails to find a core before its arguments are so much as read, and the
 * refusal prints the allowlist so the author sees the whole set rather than guessing at the next name.
 */
function cliCommandSurface(options: DefaultSurfaceOptions): Surface {
  const version = options.version;
  return {
    name: CLI_COMMAND_SURFACE,
    ...(version ? { version } : {}),
    async run(input, context) {
      const { READ_ONLY_COMMAND_NAMES, runReadOnly } = await import("../commands/read-only.js");
      const command = input.command;
      if (typeof command !== "string") {
        throw new Error(
          `row input needs a "command" string naming a read-only command ` +
            `(allowlist: ${READ_ONLY_COMMAND_NAMES.join(", ")}); got ${JSON.stringify(input.command)}`,
        );
      }

      const args: Record<string, unknown> = { ...input };
      delete args.command;

      const answer = await runReadOnly(
        command,
        {
          rootDir: options.rootDir,
          ...(options.projectsDir ? { projectsDir: options.projectsDir } : {}),
          ...(options.workspaces ? { workspaces: options.workspaces } : {}),
          ...(context ? { evalsDirs: context.evalsDirs } : {}),
        },
        args,
      );
      // Rendered exactly as the CLI renders it — `succeed`'s two-space JSON, or the text a printing
      // command logs. A row asserts over what the operator sees, not over a shape only evals produce.
      return typeof answer === "string" ? answer : JSON.stringify(answer, null, 2);
    },
  };
}

/**
 * The trajectory surface's name. A row naming it asserts over what happened, not over what was said.
 */
export const TRACE_SURFACE = "trace";

/**
 * Where a trajectory row's recorded log may live: in the evals folders that count for the row (its
 * own layer's, then the engine's; the corpus home in a single root), and nowhere else.
 *
 * Structural rather than advisory, for the reason the command allowlist is. A row is a repo file, so
 * whatever path a row can name is a path anyone who can write a file can make this runner read. Fixed
 * to the eval folders, the worst a row can name is another row's fixture; unfixed, it is any file the
 * process can open, reported back as eval output.
 */
function traceLogPath(rootDir: string, evalsDirs: readonly string[], log: string): string {
  const path = findInEvalsDirs(evalsDirs, log);
  if (path === undefined) {
    throw new Error(`a trace row's log must sit under ${describeEvalsDirs(rootDir, evalsDirs)}; "${log}" resolves outside it`);
  }
  return path;
}

/**
 * The trajectory properties every trace row is checked against.
 *
 * Fixed rather than row-stated, and that is the design: the row schema has one property vocabulary,
 * about text, and giving rows a second one about event sequences would mean two kinds of assertion,
 * two checkers and two deltas keyed differently. So the surface renders the verdicts as text and the
 * existing `contains` and `order` do the asserting — a row says what the trace must show, in the
 * words the trace shows it in.
 *
 * One rule today: nothing moves a task's status that did not claim it first, taken from the evaluator
 * rather than restated, because a protocol written out twice is a protocol that will be written out
 * differently.
 */
const TRACE_RULES = [CLAIM_BEFORE_STATUS];

/**
 * A trace result as assertable text.
 *
 * Shaped like the graph renderer's answer for the same reason it is: what the row asserts over is
 * what a reader would be shown. The verdict lines lead with pass or fail and carry the evaluator's
 * own detail, so a failing property points at the event that failed it rather than at a count.
 */
export function renderTrace(result: TraceResult, log: string): string {
  const anchor = [
    result.anchor.project,
    result.anchor.milestone ? `/${result.anchor.milestone}` : "",
    result.anchor.task ? `#${result.anchor.task}` : "",
  ].join("");

  const held = result.verdicts.filter((verdict) => verdict.passed).length;
  const lines = [
    `Trace: ${anchor} — ${result.events} event(s) from ${log}`,
    "",
    ...result.verdicts.map(
      (verdict) =>
        `[${verdict.passed ? "pass" : "fail"}] ${verdict.id}` +
        (verdict.detail ? ` — ${verdict.detail}` : ""),
    ),
    "",
    `Trajectory: ${held} of ${result.verdicts.length} properties held`,
  ];
  return lines.join("\n");
}

/**
 * The trajectory surface: the shipped evaluator, over an anchor and a recorded log.
 *
 * Cold, and read-only over both. The log is a fixture committed beside the rows rather than the
 * operator's live `events.jsonl`, because a row that read the live log would go red the week the
 * operator's own work changed shape, and would measure nothing on a fresh clone. Nothing is re-run:
 * the events are what the work left behind, which is the whole premise of trajectory evaluation.
 */
function traceSurface(options: DefaultSurfaceOptions): Surface {
  const version = options.version;
  return {
    name: TRACE_SURFACE,
    ...(version ? { version } : {}),
    async run(input, context) {
      const log = input.log;
      if (typeof log !== "string") {
        throw new Error(`row input needs a "log" string naming a recorded fixture under ${EVALS_HOME}`);
      }
      const project = input.project;
      if (typeof project !== "string") {
        throw new Error(`row input needs a "project" string; got ${JSON.stringify(input.project)}`);
      }

      const anchor = {
        project,
        ...(input.milestone === undefined ? {} : { milestone: String(input.milestone) }),
        ...(input.task === undefined ? {} : { task: String(input.task) }),
        ...(input.plan === undefined ? {} : { plan: String(input.plan) }),
      };

      const path = traceLogPath(options.rootDir, context?.evalsDirs ?? [join(options.rootDir, EVALS_HOME)], log);
      // Read once, through the evaluator's own reader — the only file access this surface makes.
      // `evaluateTrace` re-applies the same anchor to what came back, which selects the same events
      // again and keeps the result's own account of what it matched.
      const trace = await readTrace(path, anchor);
      return renderTrace(evaluateTrace(trace, anchor, TRACE_RULES), log);
    },
  };
}

/**
 * The surfaces v1 covers.
 *
 * `query-graph` first, because the knowledge-graph baseline measured two ranking findings and a
 * revision aimed at them has to be measured rather than guessed at. The recall-shaped skills come
 * after, through their deterministic substrates; nothing is registered here that cannot be checked
 * without a model.
 *
 * `query-graph` keeps its own entry rather than folding into `cli-command`. Its rows predate the
 * generic surface and name it in their `surface` field, and a corpus whose existing rows have to be
 * rewritten to accommodate a new surface has made the surface's convenience the author's problem.
 *
 * `trace` is the third, and the only one that answers from a recorded log rather than from live
 * state: it exposes the shipped trajectory evaluator, so the half of behaviour an output check cannot
 * see — what the run actually did — is expressible as a corpus row.
 *
 * Each surface runs the command's own code path rather than a reimplementation of it — an eval that
 * exercises a copy of the surface measures the copy.
 */
export function defaultSurfaces(options: DefaultSurfaceOptions): SurfaceRegistry {
  const version = options.version;

  const queryGraph: Surface = {
    name: "query-graph",
    ...(version ? { version } : {}),
    async run(input) {
      const { GRAPH_DB_PATH, openGraphDb } = await import("../graph/store.js");
      const { queryGraph: query, renderFacts } = await import("../graph/query.js");

      const indexPath = join(options.rootDir, GRAPH_DB_PATH);
      // Checked before opening because the driver would create an empty database rather than refuse,
      // and an eval run against an index that does not exist would report every row as a content
      // failure — which reads as the surface having regressed.
      if (!(await exists(indexPath))) {
        throw new Error(`no knowledge-graph index at ${indexPath} (run refresh-graph)`);
      }
      const question = input.question;
      if (typeof question !== "string") {
        throw new Error(`row input needs a "question" string; got ${JSON.stringify(input.question)}`);
      }

      const db = openGraphDb(indexPath);
      try {
        return renderFacts(
          query(db, question, {
            ...(input.hops === undefined ? {} : { hops: Number(input.hops) }),
            ...(input.topK === undefined ? {} : { topK: Number(input.topK) }),
            ...(input.asOf === undefined ? {} : { asOf: String(input.asOf) }),
          }),
        );
      } finally {
        db.close();
      }
    },
  };

  const cliCommand = cliCommandSurface(options);
  const trace = traceSurface(options);

  return new Map([
    [queryGraph.name, queryGraph],
    [cliCommand.name, cliCommand],
    [trace.name, trace],
  ]);
}
