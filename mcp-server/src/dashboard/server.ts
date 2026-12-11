import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { buildDashboardModel, whatChangedFolder, loadKnowledgeIndexView, loadKnowledgePageView, loadKnowledgeSearchView } from "./model.js";
import { loadBenchmarkIndexView, loadBenchmarkRoundView, renderBenchmarkIndexPage, renderBenchmarkRoundPage } from "./benchmark-view.js";
import { renderKnowledgeIndexPage, renderKnowledgePage, renderKnowledgeSearchPage } from "./knowledge-view.js";
import { renderPortfolioPage, renderProjectPage } from "./templates.js";
import { config } from "../config.js";
import { projectsDirFor } from "../utils/files.js";
import { projectsDirs } from "../workspaces/resolve.js";
import { benchmarkPlaces, type BenchmarkPlaces } from "../benchmark/places.js";
import { legacyInstance } from "../workspaces/instance.js";
import { engineDirForReading } from "../workspaces/layers.js";
import { createBroadcaster, createProjectWatcher, type ProjectWatcher } from "./watch.js";
import { CommandError, claimTaskCore, updateStatusCore, completeCore, answerCardCore } from "../commands/core.js";
import { renderCardsPage } from "./cards-view.js";
import { DEFAULT_SERVE_PORT } from "./port.js";
import { isNamedLocally, writeRefusal } from "../utils/local-request.js";

/** Best-effort card-answered emission — never lets a broken store break the response. */
async function emitCardAnswered(result: any): Promise<void> {
  try {
    const { logActivityEvent } = await import("../activity/emit.js");
    await logActivityEvent(config.rootDir, {
      kind: "card-answered",
      project: result.project,
      milestone: result.milestone,
      ref: result.cardId,
      meta: {
        matchedRecommendation: result.matchedRecommendation,
        matchedDefault: result.matchedDefault,
        class: result.class,
        answeredBy: result.answeredBy,
      },
    });
  } catch {
    // best-effort: a broken store never breaks the served answer
  }
}

/** The write commands the browser can POST — the same cores the CLI calls. */
const WRITE_CORES: Record<string, (data: any) => Promise<any>> = {
  "claim-task": claimTaskCore,
  "update-status": updateStatusCore,
  "complete": completeCore,
  "answer-card": answerCardCore,
};

export interface ServeContext {
  broadcaster?: Broadcaster;
  /** package version, injected by the caller (server stays import.meta-free) — for complete's decay. */
  currentVersion?: string;
}

/** Collect a request body and parse it as JSON ({} for an empty body). */
function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("error", reject);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (raw === "") {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
  });
}

/**
 * Local companion server (web companion, tier 2). A localhost-only HTTP
 * server that live-renders the file-canonical substrate by driving the
 * data-shaping and template layers from live reads on each request — no
 * web-owned state, no second render path. Distinct from the MCP stdio mode:
 * this is the `serve` CLI command, which starts the server and stays alive.
 *
 * Routing is keyed by project slug (tier-3 non-preclusion): `/` and
 * `/index.html` serve the portfolio, `/{slug}.html` serves a project page —
 * the same URL shape the static M3 links already use, so the templates are
 * reused unchanged. `/knowledge/{slug}`, `/knowledge/{slug}?q=` (search) and
 * `/knowledge/{slug}/{topic}` serve a project's knowledge base. `/benchmarks` lists the benchmark
 * rounds and `/benchmarks/{round}` shows one, from the run records only.
 */

/** Default companion port; override via the serve command's `port`. */
export { DEFAULT_SERVE_PORT };

export interface ServeHandle {
  server: Server;
  /** The actual bound port (useful when 0 was requested for an ephemeral test port). */
  port: number;
  /** The live-read broadcaster (browsers subscribe at /events). */
  broadcaster: Broadcaster;
  close: () => Promise<void>;
}

function send(res: ServerResponse, status: number, body: string, contentType = "text/html; charset=utf-8"): void {
  res.writeHead(status, { "content-type": contentType });
  res.end(body);
}

/** One page of what changed, as written, with the policy it carries sent as a header too. */
async function sendWhatChanged(res: ServerResponse, slug: string, name: string): Promise<void> {
  let html: string;
  try {
    html = await readFile(join(whatChangedFolder(slug), name, "index.html"), "utf-8");
  } catch {
    send(res, 404, "Page not found", "text/plain");
    return;
  }
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...(policy === undefined ? {} : { "content-security-policy": policy }),
  });
  res.end(html);
}

/** Resolve a project slug from a `/{slug}.html` path, or null for the portfolio / non-page paths. */
export function routeForPath(pathname: string):
  | { kind: "portfolio" }
  | { kind: "project"; slug: string }
  | { kind: "cards"; slug: string; milestone: string }
  | { kind: "timeline"; slug: string; milestone: string }
  | { kind: "knowledge-index"; slug: string }
  | { kind: "knowledge-page"; slug: string; topic: string }
  | { kind: "what-changed"; slug: string; name: string }
  | { kind: "benchmarks" }
  | { kind: "benchmark-round"; round: string }
  | { kind: "none" } {
  if (pathname === "/" || pathname === "/index.html") return { kind: "portfolio" };
  // Search is the index route with a query (decided by the handler), so every topic name is routable.
  const knowledgeMatch = pathname.match(/^\/knowledge\/([A-Za-z0-9._-]+)(?:\/([A-Za-z0-9._-]+))?$/);
  if (knowledgeMatch) {
    const [, slug, topic] = knowledgeMatch;
    return topic === undefined ? { kind: "knowledge-index", slug } : { kind: "knowledge-page", slug, topic };
  }
  const whatChangedMatch = pathname.match(/^\/what-changed\/([A-Za-z0-9][A-Za-z0-9._-]*)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/);
  if (whatChangedMatch) return { kind: "what-changed", slug: whatChangedMatch[1], name: whatChangedMatch[2] };
  const benchmarksMatch = pathname.match(/^\/benchmarks(?:\/([A-Za-z0-9._-]+))?$/);
  if (benchmarksMatch) {
    return benchmarksMatch[1] === undefined ? { kind: "benchmarks" } : { kind: "benchmark-round", round: benchmarksMatch[1] };
  }
  const cardsMatch = pathname.match(/^\/cards\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (cardsMatch) return { kind: "cards", slug: cardsMatch[1], milestone: cardsMatch[2] };
  const timelineMatch = pathname.match(/^\/timeline\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (timelineMatch) return { kind: "timeline", slug: timelineMatch[1], milestone: timelineMatch[2] };
  const match = pathname.match(/^\/([A-Za-z0-9._-]+)\.html$/);
  if (match) return { kind: "project", slug: match[1] };
  return { kind: "none" };
}

/** A mocked configuration of the older tests carries no instance, which is legacy mode. */
const benchmarksDirectory = (): BenchmarkPlaces =>
  benchmarkPlaces(config.instance ?? legacyInstance(config.rootDir, config.domain), engineDirForReading(config), config.domain);

/** Render a milestone's decision-timeline page from the event log. */
async function renderTimeline(slug: string, milestone: string): Promise<string> {
  const { join } = await import("node:path");
  const { readActivityEvents, ACTIVITY_EVENTS_PATH } = await import("../activity/store.js");
  const { buildTimelineView, scopeTimelineEvents } = await import("../activity/timeline.js");
  const { renderTimelinePage } = await import("./timeline-view.js");
  const { events } = await readActivityEvents(join(config.rootDir, ACTIVITY_EVENTS_PATH));
  const view = buildTimelineView(scopeTimelineEvents(events, slug, { milestone }));
  return renderTimelinePage(view, { project: slug, milestone });
}

/** Render a milestone's card inbox page from the file-canonical inbox + staleness. */
async function renderCards(slug: string, milestone: string): Promise<string> {
  const { loadCards, cardFilePath } = await import("../posture/cards.js");
  const { checkCardStaleness } = await import("../posture/staleness.js");
  const cardPath = cardFilePath(projectsDirFor(slug), slug, milestone);
  const { cards } = await loadCards(cardPath);
  const staleness: Record<string, { stale: boolean; changed: string[] }> = {};
  for (const card of cards) {
    if (card.status === "open" && card.premises && card.premises.length > 0) {
      const report = await checkCardStaleness(card, config.rootDir);
      staleness[card.id] = { stale: report.stale, changed: report.changed };
    }
  }
  return renderCardsPage(cards, { project: slug, milestone, staleness });
}

/** The live-read broadcaster, set when the server starts its watcher. */
type Broadcaster = ReturnType<typeof createBroadcaster>;

/**
 * Handle one validated-write POST at /api/{command}: read the JSON body, call
 * the same command core the CLI calls (never a raw web write), and respond with
 * the result or the command-layer error. The file-watcher, not this handler,
 * emits the SSE invalidation — the write changes a file, the watcher sees it.
 */
async function handleWrite(req: IncomingMessage, res: ServerResponse, command: string, ctx: ServeContext): Promise<void> {
  const core = WRITE_CORES[command];
  if (!core) {
    send(res, 404, JSON.stringify({ error: `Unknown command: ${command}` }), "application/json");
    return;
  }
  let body: any;
  try {
    body = await readJsonBody(req);
  } catch {
    send(res, 400, JSON.stringify({ error: "Invalid JSON body" }), "application/json");
    return;
  }
  // complete needs the version for its decay step; the server injects it.
  const data = command === "complete" ? { currentVersion: ctx.currentVersion, ...body } : body;
  try {
    const result = await core(data);
    // A served card answer emits card-answered with the v2 meta conventions, so
    // the timeline and posture metrics see browser activity like terminal
    // activity. Best-effort and non-fatal — an emission failure never breaks the
    // response. (card-opened stays a filing-time event, not a per-view emission,
    // so the blind-spot denominator isn't inflated by browsing; file-activity is
    // handled by the live-read watcher, not a new event kind.)
    if (command === "answer-card") await emitCardAnswered(result);
    send(res, 200, JSON.stringify(result), "application/json");
  } catch (error) {
    if (error instanceof CommandError) {
      send(res, 400, JSON.stringify({ error: error.message, details: error.details }), "application/json");
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    send(res, 500, JSON.stringify({ error: detail }), "application/json");
  }
}

/** The request handler — exported so tests can exercise routing without a socket. */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ServeContext = {},
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!isNamedLocally(req)) {
    send(res, 403, "This server answers only to this machine's own name", "text/plain");
    return;
  }

  // Validated-write endpoints: POST /api/{command} → the shared command core.
  const apiMatch = url.pathname.match(/^\/api\/([a-z-]+)$/);
  if (apiMatch) {
    if (req.method !== "POST") {
      send(res, 405, JSON.stringify({ error: "Use POST for write endpoints" }), "application/json");
      return;
    }
    const refusal = writeRefusal(req);
    if (refusal !== null) {
      send(res, 403, JSON.stringify({ error: refusal }), "application/json");
      return;
    }
    await handleWrite(req, res, apiMatch[1], ctx);
    return;
  }

  // Live-read stream: browsers subscribe here for coarse per-view invalidations.
  if (url.pathname === "/events" && ctx.broadcaster) {
    ctx.broadcaster.subscribe(res);
    return;
  }

  const route = routeForPath(url.pathname);

  if (req.method !== "GET") {
    send(res, 405, "Method Not Allowed", "text/plain");
    return;
  }

  try {
    if (route.kind === "portfolio") {
      send(res, 200, renderPortfolioPage(await buildDashboardModel()));
      return;
    }
    if (route.kind === "project") {
      const model = await buildDashboardModel(route.slug);
      const project = model.projects.find((candidate) => candidate.slug === route.slug);
      if (!project) {
        send(res, 404, "Project not found", "text/plain");
        return;
      }
      send(res, 200, renderProjectPage(project));
      return;
    }
    if (route.kind === "what-changed") {
      await sendWhatChanged(res, route.slug, route.name);
      return;
    }
    if (route.kind === "cards") {
      send(res, 200, await renderCards(route.slug, route.milestone));
      return;
    }
    if (route.kind === "timeline") {
      send(res, 200, await renderTimeline(route.slug, route.milestone));
      return;
    }
    if (route.kind === "benchmarks") {
      send(res, 200, renderBenchmarkIndexPage(await loadBenchmarkIndexView(benchmarksDirectory())));
      return;
    }
    if (route.kind === "benchmark-round") {
      const view = await loadBenchmarkRoundView(benchmarksDirectory(), config.benchmarkRoundBudgetTokens ?? null, route.round);
      if (view === null) send(res, 404, "Round not found", "text/plain");
      else send(res, 200, renderBenchmarkRoundPage(view));
      return;
    }
    if (route.kind === "knowledge-index" && url.searchParams.has("q")) {
      const view = await loadKnowledgeSearchView(route.slug, url.searchParams.get("q") ?? "");
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else send(res, 200, renderKnowledgeSearchPage(view));
      return;
    }
    if (route.kind === "knowledge-index") {
      const view = await loadKnowledgeIndexView(route.slug);
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else send(res, 200, renderKnowledgeIndexPage(view));
      return;
    }
    if (route.kind === "knowledge-page") {
      const load = await loadKnowledgePageView(route.slug, route.topic);
      if (load.found) send(res, 200, renderKnowledgePage(load.view));
      else send(res, 404, load.missing === "project" ? "Project not found" : "Topic not found", "text/plain");
      return;
    }
    send(res, 404, "Not found", "text/plain");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    send(res, 500, `Render error: ${detail}`, "text/plain");
  }
}

/**
 * Start the companion server, bound to localhost only. Pass port 0 for an
 * ephemeral test port. Resolves once listening.
 */
export function startServer(
  port: number = DEFAULT_SERVE_PORT,
  options: { currentVersion?: string } = {},
): Promise<ServeHandle> {
  const broadcaster = createBroadcaster();
  const ctx: ServeContext = { broadcaster, currentVersion: options.currentVersion };
  const server = createServer((req, res) => {
    void handleRequest(req, res, ctx);
  });

  // Watch the projects tree (one folder per workspace in workspace mode); each change fans a coarse
  // invalidation to browsers.
  const watched = config.instance?.mode === "instance" ? projectsDirs(config.instance) : config.projectsDir;
  const watcher: ProjectWatcher = createProjectWatcher(watched, (slug) => {
    broadcaster.broadcast({ slug });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // Bind localhost only — never expose the substrate on the network (tier-3 adds auth).
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        port: boundPort,
        broadcaster,
        close: () =>
          new Promise<void>((res) => {
            watcher.close();
            server.close(() => res());
            // Keep-alive SSE connections would otherwise hold close() open forever.
            server.closeAllConnections();
          }),
      });
    });
  });
}
