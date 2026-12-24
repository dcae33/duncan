import { config } from "../config.js";
import type { DrawnPage } from "../dashboard/server.js";
import { esc, page } from "../dashboard/templates.js";
import { sumTokens } from "../utils/token-counts.js";
import { benchmarkPlaces, type BenchmarkLocation, type BenchmarkPlaces } from "../workspaces/benchmark-places.js";
import { legacyInstance } from "../workspaces/instance.js";
import { engineDirForReading } from "../workspaces/layers.js";
import { readRecords } from "./records.js";
import { buildRoundReport, helperAgentsLine, listRounds, measuredWith, summarizeRounds, type ConfigurationFigures, type DeltaFigure, type RoundReport, type RoundSummary } from "./report.js";
import { VERDICT_BASIS, repeatsText, sideText } from "./verdict.js";

/**
 * The benchmark's page in the console, handed to it when it starts: the list of rounds and one
 * round's page. The views are pure, in the manner of the knowledge view: a plain view model in,
 * HTML out, on the console's page shell and token theme with no new colours and no external requests. Every figure comes from the report
 * module, so the page cannot disagree with the CLI's report, and every string read from a record
 * is escaped before it is marked up.
 */

export interface RunRow {
  runId: string;
  task: string;
  repeat: number;
  outcome: string;
  /** Null when the run was not graded. */
  pass: boolean | null;
  tokens: number;
  transcriptPath: string | null;
  runDir: string;
}

export interface BenchmarkIndexView {
  rounds: RoundSummary[];
}

export interface BenchmarkRoundView {
  report: RoundReport;
  /** Each configuration's runs, in the order the report lists the configurations. */
  runs: Record<string, RunRow[]>;
}

/** The rounds, newest first. Reads the records only. */
export async function loadBenchmarkIndexView(benchmarksDir: BenchmarkLocation): Promise<BenchmarkIndexView> {
  return { rounds: await summarizeRounds(benchmarksDir) };
}

/** One round's report and runs, or null when there is no such round. */
export async function loadBenchmarkRoundView(benchmarksDir: BenchmarkLocation, budgetTokens: number | null, round: string): Promise<BenchmarkRoundView | null> {
  const records = await readRecords(benchmarksDir);
  if (!(await listRounds(benchmarksDir, records)).includes(round)) return null;

  const report = await buildRoundReport({ round }, { benchmarksDir, budgetTokens });
  const runs: Record<string, RunRow[]> = {};
  for (const record of records.filter((entry) => entry.roundId === round)) {
    (runs[record.configuration] ??= []).push({
      runId: record.runId,
      task: record.task,
      repeat: record.repeat,
      outcome: record.outcome,
      pass: record.grade === undefined ? null : record.grade.pass,
      tokens: sumTokens(record.tokens),
      transcriptPath: record.transcriptPath ?? null,
      runDir: record.runDir,
    });
  }
  for (const rows of Object.values(runs)) rows.sort((a, b) => a.task.localeCompare(b.task) || a.repeat - b.repeat);
  return { report, runs };
}

const STYLE = `
.benchmarks { overflow-wrap: anywhere; }
.benchmarks .card > :first-child { margin-top: 0; }
.benchmarks .card > :last-child { margin-bottom: 0; }
.benchmarks .scroll { overflow-x: auto; }
.benchmarks .scroll table { min-width: 560px; }
.benchmarks th, .benchmarks td.num, .benchmarks .pill { white-space: nowrap; overflow-wrap: normal; }
.benchmarks td.num, .benchmarks th.num { text-align: right; }
.benchmarks code { font-size: 0.88em; }
.plot { display: block; width: 100%; height: auto; }
.plot text { fill: var(--text); font-size: 12px; }
.plot text.tick { fill: var(--muted); }
.plot .frame { fill: var(--surface); stroke: var(--border); }
.plot .gridline { stroke: var(--border); stroke-dasharray: 3 3; }
.plot .frontier { fill: none; stroke: var(--done); stroke-width: 2; }
.plot .point { fill: var(--accent); stroke: var(--surface); stroke-width: 2; }
.plot .point.frontier-point { fill: var(--done); }
@media (max-width: 480px) {
  .plot text { font-size: 20px; }
}
`;

const percent = (value: number | null): string => (value === null ? "n/a" : `${Math.round(value * 100)}%`);
const tokens = (value: number | null): string => (value === null ? "n/a" : Math.round(value).toLocaleString("en-US"));
const seconds = (value: number | null): string => (value === null ? "n/a" : `${(value / 1000).toFixed(1)}s`);
const plain = (value: number | null): string => (value === null ? "n/a" : String(Math.round(value * 100) / 100));
const signed = (value: number, format: (number: number) => string): string => `${value > 0 ? "+" : ""}${format(value)}`;
const points = (value: number): string => `${Math.round(value * 100)} pts`;

const roundHref = (round: string): string => `/benchmarks/${encodeURIComponent(round)}`;
const anchor = (configuration: string): string => `runs-${configuration.replace(/[^A-Za-z0-9_-]/g, "-")}`;

/** The rounds, newest first, each with its date, configurations, tasks, repeats and a link. */
export function renderBenchmarkIndexPage(view: BenchmarkIndexView): string {
  const rows = view.rounds
    .map(
      (round) => `<tr>
      <td><a href="${esc(roundHref(round.round))}">${esc(round.round)}</a></td>
      <td class="muted">${round.date === null ? "n/a" : esc(round.date.slice(0, 10))}</td>
      <td>${round.configurations.length === 0 ? '<span class="muted">none run</span>' : round.configurations.map(esc).join(", ")}</td>
      <td>${round.tasks.length === 0 ? '<span class="muted">none run</span>' : round.tasks.map(esc).join(", ")}</td>
      <td class="num">${round.repeats}</td>
    </tr>`,
    )
    .join("");
  const body = `<div class="benchmarks">
    <p class="muted"><a href="/">← portfolio</a></p>
    <h1>Benchmarks</h1>
    <p class="muted">Rounds of the harness benchmark, newest first. Read from the run records only.</p>
    ${
      view.rounds.length === 0
        ? '<p>No rounds yet. A round is planned and run with the benchmark skill, and only on your request.</p>'
        : `<div class="card scroll"><table>
      <thead><tr><th>Round</th><th>Date</th><th>Configurations</th><th>Tasks</th><th class="num">Repeats</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
    }
  </div>`;
  return page("Benchmarks", body, STYLE);
}

interface PlotPoint {
  configuration: string;
  rate: number;
  tokens: number;
}

/** The points no other point beats on both: at least as high on success and at most as costly, and better on one. */
export function frontierOf(candidates: readonly PlotPoint[]): PlotPoint[] {
  return candidates
    .filter(
      (point) =>
        !candidates.some(
          (other) =>
            other !== point &&
            other.rate >= point.rate &&
            other.tokens <= point.tokens &&
            (other.rate > point.rate || other.tokens < point.tokens),
        ),
    )
    .sort((a, b) => a.tokens - b.tokens || b.rate - a.rate);
}

const WIDTH = 640;
const HEIGHT = 360;
const MARGIN = { left: 60, right: 28, top: 16, bottom: 48 };

/** Success rate against median tokens per success, one labelled point per configuration, the frontier drawn through those nothing beats. */
export function renderPlot(configurations: ConfigurationFigures[]): string {
  const plotted: PlotPoint[] = configurations.flatMap((entry) =>
    entry.successRate !== null && entry.medianTokensPerSuccess !== null
      ? [{ configuration: entry.configuration, rate: entry.successRate, tokens: entry.medianTokensPerSuccess }]
      : [],
  );
  const unplotted = configurations.filter((entry) => !plotted.some((point) => point.configuration === entry.configuration));
  const frontier = frontierOf(plotted);

  const innerWidth = WIDTH - MARGIN.left - MARGIN.right;
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const maxTokens = Math.max(1, ...plotted.map((point) => point.tokens)) * 1.15;
  const x = (value: number): number => Math.round((MARGIN.left + (value / maxTokens) * innerWidth) * 10) / 10;
  const y = (rate: number): number => Math.round((MARGIN.top + (1 - rate) * innerHeight) * 10) / 10;

  const yTicks = [0, 0.25, 0.5, 0.75, 1]
    .map(
      (rate) =>
        `<line class="gridline" x1="${MARGIN.left}" x2="${WIDTH - MARGIN.right}" y1="${y(rate)}" y2="${y(rate)}"/><text class="tick" x="${MARGIN.left - 8}" y="${y(rate) + 4}" text-anchor="end">${percent(rate)}</text>`,
    )
    .join("");
  const xTicks = [0, 0.5, 1]
    .map(
      (share) =>
        `<text class="tick" x="${x(share * maxTokens)}" y="${HEIGHT - MARGIN.bottom + 18}" text-anchor="middle">${tokens(share * maxTokens)}</text>`,
    )
    .join("");
  const line =
    frontier.length > 1
      ? `<polyline class="frontier" points="${frontier.map((point) => `${x(point.tokens)},${y(point.rate)}`).join(" ")}"/>`
      : "";
  // A label that would land on an earlier one moves down a line, so configurations at nearly the same point stay readable.
  const placed: { x: number; y: number }[] = [];
  const labelY = (point: PlotPoint): number => {
    let top = y(point.rate) - 10;
    while (placed.some((other) => Math.abs(other.x - x(point.tokens)) < 110 && Math.abs(other.y - top) < 24)) top += 22;
    placed.push({ x: x(point.tokens), y: top });
    return top;
  };
  const dots = plotted
    .map((point) => {
      const onFrontier = frontier.includes(point);
      const nearRight = x(point.tokens) > WIDTH * 0.7;
      return `<g><circle class="point${onFrontier ? " frontier-point" : ""}" data-configuration="${esc(point.configuration)}" data-on-frontier="${onFrontier}" cx="${x(point.tokens)}" cy="${y(point.rate)}" r="6"><title>${esc(point.configuration)}: ${percent(point.rate)} success, ${tokens(point.tokens)} median tokens per success</title></circle><text x="${x(point.tokens) + (nearRight ? -10 : 10)}" y="${labelY(point)}" text-anchor="${nearRight ? "end" : "start"}"><a href="#${esc(anchor(point.configuration))}">${esc(point.configuration)}</a></text></g>`;
    })
    .join("");

  const description = plotted.length === 0 ? "No configuration has a passing run, so there is nothing to plot." : `${plotted.length} configuration${plotted.length === 1 ? "" : "s"}; the frontier is ${frontier.map((point) => point.configuration).join(", ")}.`;
  return `<svg class="plot" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-labelledby="plot-title plot-desc">
      <title id="plot-title">Success rate against median tokens per success</title>
      <desc id="plot-desc">${esc(description)}</desc>
      <rect class="frame" x="${MARGIN.left}" y="${MARGIN.top}" width="${innerWidth}" height="${innerHeight}"/>
      ${yTicks}${xTicks}
      <text x="${MARGIN.left + innerWidth / 2}" y="${HEIGHT - 6}" text-anchor="middle">Median tokens per success (cost, lower is better)</text>
      <text x="14" y="${MARGIN.top + innerHeight / 2}" text-anchor="middle" transform="rotate(-90 14 ${MARGIN.top + innerHeight / 2})">Success rate</text>
      ${line}${dots}
    </svg>${unplotted.length > 0 ? `<p class="muted">Not plotted, with no passing run: ${unplotted.map((entry) => esc(entry.configuration)).join(", ")}.</p>` : ""}`;
}

function deltaCell(figure: DeltaFigure, format: (value: number) => string): string {
  if (figure.delta === null) return '<span class="muted">n/a</span>';
  const { min, median, max } = figure.delta;
  return `${signed(min, format)} / ${signed(median, format)} / ${signed(max, format)}`;
}

function pillarRows(report: RoundReport): string {
  return report.pillars
    .map((pillar) => {
      const separable = !pillar.successRate.notSeparable && !pillar.tokensPerSuccess.notSeparable;
      const marks = [
        pillar.successRate.notSeparable ? "success rate" : null,
        pillar.tokensPerSuccess.notSeparable ? "tokens per success" : null,
      ].filter((mark): mark is string => mark !== null);
      const source = pillar.reused ? ` <span class="muted">reused from <a href="${esc(roundHref(pillar.fromRound))}">${esc(pillar.fromRound)}</a></span>` : "";
      return `<tr>
      <td>${esc(pillar.pillar)}${source}</td>
      <td class="num">${deltaCell(pillar.successRate, points)}</td>
      <td class="num">${deltaCell(pillar.tokensPerSuccess, tokens)}</td>
      <td class="num">${pillar.successRate.pairs.length}</td>
      <td>${separable ? '<span class="pill done">Separable</span>' : `<span class="pill pend">Not separable</span> <span class="muted">${esc(marks.join(", "))}</span>`}</td>
    </tr>`;
    })
    .join("");
}

function configurationRows(report: RoundReport): string {
  return report.configurations
    .map((entry) => {
      const others = Object.entries(entry.otherOutcomes).map(([outcome, count]) => `${count} ${outcome}`).join(", ");
      return `<tr>
      <td><a href="#${esc(anchor(entry.configuration))}">${esc(entry.configuration)}</a></td>
      <td class="num">${entry.runs}</td>
      <td class="num">${percent(entry.successRate)}</td>
      <td class="num">${tokens(entry.medianTokensPerSuccess)}</td>
      <td class="num">${seconds(entry.medianWallMs)}</td>
      <td class="num">${plain(entry.medianTurns)}</td>
      <td class="num">${percent(entry.medianErrorRatio)}</td>
      <td>${others === "" ? '<span class="muted">none</span>' : esc(others)}</td>
    </tr>`;
    })
    .join("");
}

function runList(configuration: string, rows: RunRow[]): string {
  const body = rows
    .map(
      (row) => `<tr>
      <td>${esc(row.task)}</td>
      <td class="num">${row.repeat}</td>
      <td>${esc(row.outcome)}</td>
      <td>${row.pass === null ? '<span class="muted">not graded</span>' : row.pass ? '<span class="pill done">Pass</span>' : '<span class="pill block">Fail</span>'}</td>
      <td class="num">${tokens(row.tokens)}</td>
      <td>${row.transcriptPath === null ? '<span class="muted">no transcript</span>' : `<code>${esc(row.transcriptPath)}</code>`}</td>
      <td><code>${esc(row.runDir)}</code></td>
    </tr>`,
    )
    .join("");
  return `<h3 id="${esc(anchor(configuration))}">${esc(configuration)}</h3>
    <div class="card scroll"><table>
      <thead><tr><th>Task</th><th class="num">Repeat</th><th>Outcome</th><th>Result</th><th class="num">Tokens</th><th>Transcript</th><th>Run directory</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

/** Which side did better, for a round whose plan compares two. */
function verdictSection({ verdict }: RoundReport): string {
  if (verdict === undefined) return "";
  const pill = verdict.passed === null ? '<span class="pill pend">No verdict</span>' : verdict.passed ? '<span class="pill done">Passed</span>' : '<span class="pill block">Not passed</span>';
  const rows = verdict.tasks.map((task) => `<tr><td>${esc(task.task)}</td><td>${esc(task.winner ?? "neither")}</td><td>${esc(repeatsText(task))}</td></tr>`).join("");
  return `<h2>Which side did better</h2>
    <div class="card"><p>${pill} ${esc(verdict.sentence)}</p>
    ${verdict.tokensNote === undefined ? "" : `<p>${esc(verdict.tokensNote)}</p>`}
    ${verdict.sides.length === 0 ? "" : `<ul class="plain">${verdict.sides.map((side) => `<li>${esc(sideText(side))}</li>`).join("")}</ul>`}</div>
    ${rows === "" ? "" : `<div class="card scroll"><table><thead><tr><th>Task</th><th>Won by</th><th>Repeats</th></tr></thead><tbody>${rows}</tbody></table></div>`}
    <p class="muted">Basis: ${esc(VERDICT_BASIS)}.</p>

    `;
}

/** One round: the plot, the pillar deltas with their spread, the configurations and every run. Pure. */
export function renderBenchmarkRoundPage(view: BenchmarkRoundView): string {
  const { report } = view;
  const claims =
    report.claimedSuccessOnFail.length === 0
      ? '<p class="muted">None.</p>'
      : `<ul class="plain">${report.claimedSuccessOnFail
          .map((claim) => `<li>${esc(claim.runId)} <span class="muted">${esc(claim.task)}, ${esc(claim.configuration)}, repeat ${claim.repeat}</span></li>`)
          .join("")}</ul>`;
  const body = `<div class="benchmarks">
    <p class="muted"><a href="/benchmarks">← benchmarks</a></p>
    <h1>${esc(report.round)}</h1>
    <p class="muted">${report.tasks.length} task${report.tasks.length === 1 ? "" : "s"} (${report.tasks.map(esc).join(", ") || "none"}), ${report.repeats} repeat${report.repeats === 1 ? "" : "s"}, ${measuredWith(report, (name) => `<code>${esc(name)}</code>`)}</p>
    <p>${esc(report.budget.line)}${report.helperAgentsUnread === 0 ? "" : ` ${helperAgentsLine(report.helperAgentsUnread)}`}${report.notionalUsd === null ? "" : ` <span class="muted">Reported dollars ${report.notionalUsd.toFixed(2)}, notional.</span>`}</p>

    ${verdictSection(report)}<h2>Success against cost</h2>
    <div class="card">${renderPlot(report.configurations)}
      <p class="muted">The green line joins the configurations no other one beats on both success rate and tokens.</p></div>

    <h2>What each pillar does <span class="muted">(off minus full)</span></h2>
    ${
      report.pillars.length === 0
        ? '<p class="muted">This round has no pillar configurations.</p>'
        : `<div class="card scroll"><table>
      <thead><tr><th>Pillar</th><th class="num">Success rate: min / median / max</th><th class="num">Tokens per success: min / median / max</th><th class="num">Repeats</th><th>Spread</th></tr></thead>
      <tbody>${pillarRows(report)}</tbody>
    </table></div>
    <p class="muted">${esc(report.basis.delta)}. Not separable: ${esc(report.basis.notSeparable)}.</p>`
    }

    <h2>Configurations</h2>
    <div class="card scroll"><table>
      <thead><tr><th>Configuration</th><th class="num">Runs</th><th class="num">Success</th><th class="num">Median tokens per success</th><th class="num">Median time</th><th class="num">Median turns</th><th class="num">Median error ratio</th><th>Not graded</th></tr></thead>
      <tbody>${configurationRows(report)}</tbody>
    </table></div>
    <p class="muted">Success: ${esc(report.basis.successRate)}. Error ratio: ${esc(report.basis.errorRatio)}. Cost: ${esc(report.basis.cost)}.</p>

    <h2>Claimed success on a fail</h2>
    ${claims}

    <h2>Runs</h2>
    ${report.configurations.map((entry) => runList(entry.configuration, view.runs[entry.configuration] ?? [])).join("")}
  </div>`;
  return page(`${report.round} · Benchmarks`, body, STYLE);
}

/** Which of the benchmark's pages an address names, if any. */
export function benchmarkRoute(pathname: string): { kind: "benchmarks" } | { kind: "benchmark-round"; round: string } | undefined {
  const match = pathname.match(/^\/benchmarks(?:\/([A-Za-z0-9._-]+))?$/);
  if (match === null) return undefined;
  return match[1] === undefined ? { kind: "benchmarks" } : { kind: "benchmark-round", round: match[1] };
}

/** A mocked configuration of the older tests carries no instance, which is legacy mode. */
const benchmarksDirectory = (): BenchmarkPlaces =>
  benchmarkPlaces(config.instance ?? legacyInstance(config.rootDir, config.domain), engineDirForReading(config), config.domain);

/** What the console asks for an address at or below /benchmarks. */
export async function drawBenchmarkPage(pathname: string): Promise<DrawnPage | undefined> {
  const route = benchmarkRoute(pathname);
  if (route === undefined) return undefined;
  if (route.kind === "benchmarks") return { html: renderBenchmarkIndexPage(await loadBenchmarkIndexView(benchmarksDirectory())) };
  const view = await loadBenchmarkRoundView(benchmarksDirectory(), config.benchmarkRoundBudgetTokens ?? null, route.round);
  return view === null ? { missing: "Round not found" } : { html: renderBenchmarkRoundPage(view) };
}
