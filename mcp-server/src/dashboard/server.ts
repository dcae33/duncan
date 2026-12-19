import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { buildDashboardModel, whatChangedFolder, loadKnowledgeIndexView, loadKnowledgePageView, loadKnowledgeSearchView } from "./model.js";
import { loadBenchmarkIndexView, loadBenchmarkRoundView, renderBenchmarkIndexPage, renderBenchmarkRoundPage } from "./benchmark-view.js";
import { renderKnowledgeIndexPage, renderKnowledgePage, renderKnowledgeSearchPage } from "./knowledge-view.js";
import { renderProjectPage, waitingMark, withTop, type WaitingSessions } from "./templates.js";
import { config } from "../config.js";
import { projectsDirFor } from "../utils/files.js";
import { projectsDirs } from "../workspaces/resolve.js";
import { loadRulesView, renderRulesPage } from "./rules-view.js";
import { benchmarkPlaces, type BenchmarkPlaces } from "../benchmark/places.js";
import { legacyInstance } from "../workspaces/instance.js";
import { engineDirForReading } from "../workspaces/layers.js";
import { createBroadcaster, createProjectWatcher, type ProjectWatcher } from "./watch.js";
import { CommandError, claimTaskCore, updateStatusCore, completeCore, answerCardCore } from "../commands/core.js";
import { renderCardsPage } from "./cards-view.js";
import { DEFAULT_SERVE_PORT } from "./port.js";
import { isNamedLocally, writeRefusal } from "../utils/local-request.js";
import { NOT_THE_PERSONS_BROWSER, PASS_SCRIPT, PASS_SCRIPT_PATH, type HostPass } from "../host/pass.js";
import type { HostRuns, NewSessionClass } from "../host/runs.js";
import { eventsAfter, followSession, placeOf } from "../host/follow.js";
import { isSessionId, listSessions, readEvents, readSession, type HostSessionRecord } from "../host/sessions.js";
import { readSessionItems } from "../host/reading.js";
import { reportedModelOf, workSignOf } from "../host/work-sign.js";
import { goOnMessage } from "../host/recovery.js";
import { renderSessionPage, renderSessionPart, SESSION_SCRIPT_PATH, sessionPageStyleElement } from "./session-view.js";
import { SESSION_SCRIPT } from "./session-script.js";
import { listDeskSessions, readDeskSession } from "../host/desk.js";
import { deskPageStyleElement, renderDeskPage } from "./desk-view.js";
import { readCredential } from "../models/credential.js";
import { DEFAULT_MODEL_CLASS, MODEL_CLASSES } from "../models/classes.js";
import { readModelSetting, type ModelNames } from "../models/setting.js";
import { sessionPageHeaders } from "./session-text.js";
import { FIRST_PAGE_SCRIPT, FIRST_PAGE_SCRIPT_PATH, firstPageStyleElement, renderFirstPage, type ClassChoice } from "./sessions-view.js";
import { installStanding } from "../sandbox/setting.js";
import { z } from "zod";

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

/** What a write of a session answers: the host's function's answer, or its refusal in its own words. */
type SessionAnswer = { answer: unknown } | { refused: string };

const sessionId = z.string().min(1);
const words = z.string().optional();
const questionAnswer = z.union([z.strictObject({ choices: z.array(z.string()) }), z.strictObject({ words: z.string() })]);

/** A body of one of the session's writes: its form, the sentence that says the form when a body is not of it, and the host's function it calls. */
function sessionWrite<T>(form: z.ZodType<T>, says: string, act: (runs: HostRuns, body: T) => Promise<SessionAnswer> | SessionAnswer): (runs: HostRuns, body: unknown) => Promise<SessionAnswer> {
  return async (runs, body) => {
    const checked = form.safeParse(body);
    return checked.success ? act(runs, checked.data) : { refused: `The request is not of the form this address takes: send ${says}.` };
  };
}

/** Whatever a function answers that is not a refusal is its answer. */
const answered = (result: object): SessionAnswer => ("refused" in result && typeof result.refused === "string" ? { refused: result.refused } : { answer: result });

/** The writes that act on the host's sessions, each calling the host's own function. */
const SESSION_WRITES: Record<string, (runs: HostRuns, body: unknown) => Promise<SessionAnswer>> = {
  "session-start": sessionWrite(
    z.strictObject({ project: z.string().nullable(), words: z.string().min(1), modelClass: z.string().optional() }),
    `{"project": the name of a project or null, "words": what is wanted, "modelClass": one of ${MODEL_CLASSES.join(", ")}, which may be left out}`,
    (runs, body) => answered(runs.start(body)),
  ),
  "session-send": sessionWrite(z.strictObject({ session: sessionId, text: z.string().min(1) }), '{"session": its identifier, "text": the message}', (runs, body) => answered(runs.send(body.session, body.text))),
  "session-take-back": sessionWrite(z.strictObject({ session: sessionId, message: z.string().min(1) }), '{"session": its identifier, "message": the identifier of the waiting message}', (runs, body) => answered(runs.takeBack(body.session, body.message))),
  "session-stop": sessionWrite(z.strictObject({ session: sessionId }), '{"session": its identifier}', async (runs, body) => {
    const stopped = await runs.stop(body.session);
    return stopped.stopped ? { answer: stopped } : { refused: stopped.sentence };
  }),
  "session-go-on": sessionWrite(z.strictObject({ session: sessionId }), '{"session": its identifier}', (runs, body) => answered(runs.goOn(body.session))),
  "session-answer-step": sessionWrite(
    z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.enum(["allow", "refuse"]), words }),
    '{"session": its identifier, "step": the identifier of the step, "decision": "allow" or "refuse", "words": for the agent, with a refusal only}',
    (runs, body) => answered(runs.approvals.answerStep(body.session, body.step, body.decision === "allow" ? { decision: "allow" } : { decision: "refuse", ...(body.words === undefined ? {} : { words: body.words }) })),
  ),
  "session-answer-question": sessionWrite(
    z.union([
      z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.literal("answer"), answers: z.record(z.string(), questionAnswer) }),
      z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.literal("refuse"), words }),
    ]),
    '{"session": its identifier, "step": the identifier of the question, "decision": "answer" with "answers" (for each question, {"choices": [labels]} or {"words": your own}), or "refuse" with "words" for the agent}',
    (runs, body) => answered(runs.approvals.answerQuestion(body.session, body.step, body.decision === "answer" ? { decision: "answer", answers: body.answers } : { decision: "refuse", ...(body.words === undefined ? {} : { words: body.words }) })),
  ),
};

export interface ServeContext {
  broadcaster?: Broadcaster;
  /** package version, injected by the caller (server stays import.meta-free) — for complete's decay. */
  currentVersion?: string;
  /** The host's pass: every write asks for it, and a server without one takes no write. Its link is answered here. */
  pass?: HostPass;
  /** The host's runs, with its approvals: the sessions the addresses of sessions act on. */
  runs?: HostRuns;
  /** The command line's own folder, where the desk sessions' transcripts are; its variable or the home's when absent. */
  vendorFolder?: string;
  /** The host's clock, which the sign of work counts from; the tests give the clock they give the host's runs. */
  now?: () => Date;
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
 * rounds and `/benchmarks/{round}` shows one, from the run records only. `/rules` shows whether the
 * rules hold and are followed.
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
  | { kind: "rules" }
  | { kind: "benchmark-round"; round: string }
  | { kind: "session"; id: string }
  | { kind: "session-items"; id: string }
  | { kind: "desk"; id: string }
  | { kind: "none" } {
  if (pathname === "/" || pathname === "/index.html") return { kind: "portfolio" };
  const sessionMatch = pathname.match(/^\/sessions\/([^/]+)(\/items)?$/);
  if (sessionMatch) return sessionMatch[2] === undefined ? { kind: "session", id: sessionMatch[1] } : { kind: "session-items", id: sessionMatch[1] };
  const deskMatch = pathname.match(/^\/desk\/([^/]+)$/);
  if (deskMatch) return { kind: "desk", id: deskMatch[1] };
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
  if (pathname === "/rules") return { kind: "rules" };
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
  const core = Object.hasOwn(WRITE_CORES, command) ? WRITE_CORES[command] : undefined;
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

/** One write of a session: the body read and checked, the host's own function called, its refusal answered in its own words as the other writes' refusals are. */
async function handleSessionWrite(req: IncomingMessage, res: ServerResponse, write: (runs: HostRuns, body: unknown) => Promise<SessionAnswer>, runs: HostRuns | undefined): Promise<void> {
  if (runs === undefined) {
    send(res, 404, JSON.stringify({ error: "This console runs no sessions: they are started by the host that serve starts." }), "application/json");
    return;
  }
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch {
    send(res, 400, JSON.stringify({ error: "Invalid JSON body" }), "application/json");
    return;
  }
  let answer: SessionAnswer;
  try {
    answer = await write(runs, body);
  } catch (error) {
    send(res, 500, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), "application/json");
    return;
  }
  if ("refused" in answer) send(res, 400, JSON.stringify({ error: answer.refused }), "application/json");
  else send(res, 200, JSON.stringify(answer.answer), "application/json");
}

const NOT_A_PLACE = "The place named is not of the form: a whole number, the place of the last event read, 0 for none.";

/** Sent as data a page shows as text, never as a page a browser would read for markup. */
function sendData(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

/**
 * The reads of the host's sessions, which change nothing and ask for no pass: the list, one session's
 * record, its events after a place, and the stream of its events as they are written. All of it comes
 * from the files under assistant/host, so it is right after the host started again too.
 */
function handleSessionRead(req: IncomingMessage, res: ServerResponse, url: URL, id: string | undefined, part: string | undefined): void {
  const root = config.rootDir;
  if (id === undefined) {
    sendData(res, 200, listSessions(root));
    return;
  }
  const record = isSessionId(id) ? readSession(root, id) : undefined;
  if (record === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  if (part === undefined) {
    sendData(res, 200, record);
    return;
  }
  const named = part === "stream" && req.headers["last-event-id"] !== undefined ? String(req.headers["last-event-id"]) : (url.searchParams.get("after") ?? "0");
  const after = placeOf(named);
  if (after === undefined) {
    sendData(res, 400, { error: NOT_A_PLACE });
    return;
  }
  if (part === "events") {
    const events = eventsAfter(root, id, after);
    sendData(res, 200, { events, last: events.at(-1)?.place ?? after });
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-content-type-options": "nosniff" });
  res.write(": following\n\n");
  const stop = followSession(root, id, after, {
    event: (placed) => res.write(`id: ${placed.place}\nevent: line\ndata: ${JSON.stringify(placed.event)}\n\n`),
    state: (now) => res.write(`event: state\ndata: ${JSON.stringify(now)}\n\n`),
  });
  res.on("close", stop);
}

/** The credential of the install's model setting, which the pages hide wherever a session's words are shown; none when there is none to read. */
function knownCredentials(): string[] {
  const root = config.rootDir;
  const workspaces = config.workspaces ?? [];
  try {
    const { setting } = readModelSetting(root, workspaces);
    if (setting?.credentialFile === undefined) return [];
    return [readCredential(setting.credentialFile, [root, ...workspaces.map((workspace) => workspace.dir)]).value];
  } catch {
    return [];
  }
}

/** The install's name for each class, which the form shows beside it; none when the setting cannot be read. */
function modelNames(): ModelNames | undefined {
  try {
    return readModelSetting(config.rootDir, config.workspaces ?? []).setting?.names;
  } catch {
    return undefined;
  }
}

/** What the form selects for each project and for no project, and whether the class is fixed there; standard and free in a console that runs no sessions. */
function classChoice(projects: readonly string[], runs: HostRuns | undefined): ClassChoice {
  const classOf = (project: string | null): NewSessionClass => runs?.newSessionClass(project) ?? { modelClass: DEFAULT_MODEL_CLASS, fixed: false };
  const names = modelNames();
  return { ...(names === undefined ? {} : { names }), noProject: classOf(null), projects: Object.fromEntries(projects.map((project) => [project, classOf(project)])) };
}

/** The sessions that wait for the person, for the mark at the top of every page the host draws: how many, and the one that has waited longest. */
function waitingNow(): WaitingSessions | undefined {
  const waiting = listSessions(config.rootDir).sessions.filter((record) => record.state === "waiting-for-person");
  const since = (record: HostSessionRecord): string => record.held?.[0]?.at ?? record.changedAt;
  const oldest = waiting.reduce<HostSessionRecord | undefined>((first, record) => (first === undefined || since(record) < since(first) ? record : first), undefined);
  return oldest === undefined ? undefined : { count: waiting.length, oldest: oldest.id };
}

/** A page the server draws, with the mark at its top while a session waits for the person. */
function sendPage(res: ServerResponse, html: string): void {
  send(res, 200, withTop(html, waitingMark(waitingNow())));
}

/** A page of sessions, with the policy it is sent with and the mark at its top. */
function sendSessionPage(res: ServerResponse, status: number, html: string, styleElement: string): void {
  res.writeHead(status, sessionPageHeaders(styleElement));
  res.end(withTop(html, waitingMark(waitingNow())));
}

/** The scripts the pages of sessions and the link's page run, served by the host as their policies ask. */
const SCRIPTS: Record<string, string> = { [FIRST_PAGE_SCRIPT_PATH]: FIRST_PAGE_SCRIPT, [SESSION_SCRIPT_PATH]: SESSION_SCRIPT, [PASS_SCRIPT_PATH]: PASS_SCRIPT };

/** The host's first page: its sessions, the form that starts one (on a trial, why there is none) and the desk sessions, above the portfolio. */
async function sendFirstPage(res: ServerResponse, ctx: ServeContext): Promise<void> {
  const model = await buildDashboardModel();
  const standing = installStanding();
  const projects = model.projects.map((project) => project.slug);
  const html = renderFirstPage({
    model,
    sessions: listSessions(config.rootDir),
    desk: await listDeskSessions(config.rootDir, ctx.vendorFolder === undefined ? {} : { vendorFolder: ctx.vendorFolder }),
    projects,
    classes: classChoice(projects, ctx.runs),
    hidden: knownCredentials(),
    now: new Date(),
    ...(standing.kind === "trial" ? { trial: standing } : {}),
  });
  sendSessionPage(res, 200, html, firstPageStyleElement());
}

/** One session's page, drawn whole from its files at the moment it is asked for. */
function sendHostSessionPage(res: ServerResponse, id: string, now: Date): void {
  const root = config.rootDir;
  const record = readSession(root, id);
  const reading = record === undefined ? undefined : readSessionItems(root, id);
  if (record === undefined || reading === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  const goOnWords = record.state === "interrupted" ? goOnMessage(record, readEvents(root, id)) : undefined;
  const events = eventsAfter(root, id, 0);
  const model = reportedModelOf(events);
  const html = renderSessionPage({ record, reading, ...(goOnWords === undefined ? {} : { goOnWords }), work: workSignOf(record, events), ...(model === undefined ? {} : { model }), hidden: knownCredentials(), now });
  sendSessionPage(res, 200, html, sessionPageStyleElement());
}

/** A session's page from a place on, for the page that follows it: the same drawing as the whole page, as data, with the mark of a waiting session. */
function sendHostSessionPart(res: ServerResponse, id: string, url: URL, now: Date): void {
  const root = config.rootDir;
  const after = placeOf(url.searchParams.get("after") ?? "0");
  if (after === undefined) {
    sendData(res, 400, { error: NOT_A_PLACE });
    return;
  }
  const record = readSession(root, id);
  const reading = record === undefined ? undefined : readSessionItems(root, id, after);
  const everything = record === undefined ? undefined : readSessionItems(root, id);
  if (record === undefined || reading === undefined || everything === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  const goOnWords = record.state === "interrupted" ? goOnMessage(record, readEvents(root, id)) : undefined;
  const events = eventsAfter(root, id, 0);
  const model = reportedModelOf(events);
  const part = renderSessionPart({ record, reading, ...(goOnWords === undefined ? {} : { goOnWords }), work: workSignOf(record, events), ...(model === undefined ? {} : { model }), hidden: knownCredentials(), now }, everything);
  sendData(res, 200, { ...part, mark: waitingMark(waitingNow()) });
}

/** A desk session's page, to be read only; a name that is not one of the install's desk sessions of the last seven days is not there. */
async function sendDeskPage(res: ServerResponse, id: string, ctx: ServeContext): Promise<void> {
  const read = await readDeskSession(config.rootDir, id, ctx.vendorFolder === undefined ? {} : { vendorFolder: ctx.vendorFolder });
  if (read === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  sendSessionPage(res, 200, renderDeskPage({ ...read, hidden: knownCredentials(), now: new Date() }), deskPageStyleElement());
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
    // A server started without a pass takes no write: no caller can open the writes to every program on the machine.
    const refusal = writeRefusal(req) ?? (ctx.pass?.carries(req) === true ? null : NOT_THE_PERSONS_BROWSER);
    if (refusal !== null) {
      send(res, 403, JSON.stringify({ error: refusal }), "application/json");
      return;
    }
    // Only a name of its own: a name every object has, such as toString, is no address.
    const sessionWrite = Object.hasOwn(SESSION_WRITES, apiMatch[1]) ? SESSION_WRITES[apiMatch[1]] : undefined;
    if (sessionWrite !== undefined) await handleSessionWrite(req, res, sessionWrite, ctx.runs);
    else await handleWrite(req, res, apiMatch[1], ctx);
    return;
  }

  if (ctx.pass?.answerLink(req, res) === true) return;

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

  const sessionMatch = url.pathname.match(/^\/host\/sessions(?:\/([^/]+)(?:\/(events|stream))?)?$/);
  try {
    if (sessionMatch) {
      handleSessionRead(req, res, url, sessionMatch[1], sessionMatch[2]);
      return;
    }
    if (Object.hasOwn(SCRIPTS, url.pathname)) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" });
      res.end(SCRIPTS[url.pathname]);
      return;
    }
    if (route.kind === "portfolio") {
      await sendFirstPage(res, ctx);
      return;
    }
    if (route.kind === "session") {
      sendHostSessionPage(res, route.id, ctx.now?.() ?? new Date());
      return;
    }
    if (route.kind === "session-items") {
      sendHostSessionPart(res, route.id, url, ctx.now?.() ?? new Date());
      return;
    }
    if (route.kind === "desk") {
      await sendDeskPage(res, route.id, ctx);
      return;
    }
    if (route.kind === "project") {
      const model = await buildDashboardModel(route.slug);
      const project = model.projects.find((candidate) => candidate.slug === route.slug);
      if (!project) {
        send(res, 404, "Project not found", "text/plain");
        return;
      }
      sendPage(res, renderProjectPage(project));
      return;
    }
    if (route.kind === "what-changed") {
      await sendWhatChanged(res, route.slug, route.name);
      return;
    }
    if (route.kind === "cards") {
      sendPage(res, await renderCards(route.slug, route.milestone));
      return;
    }
    if (route.kind === "timeline") {
      sendPage(res, await renderTimeline(route.slug, route.milestone));
      return;
    }
    if (route.kind === "rules") {
      sendPage(res, renderRulesPage(loadRulesView({ rootDir: config.rootDir, engineDir: engineDirForReading(config) })));
      return;
    }
    if (route.kind === "benchmarks") {
      sendPage(res, renderBenchmarkIndexPage(await loadBenchmarkIndexView(benchmarksDirectory())));
      return;
    }
    if (route.kind === "benchmark-round") {
      const view = await loadBenchmarkRoundView(benchmarksDirectory(), config.benchmarkRoundBudgetTokens ?? null, route.round);
      if (view === null) send(res, 404, "Round not found", "text/plain");
      else sendPage(res, renderBenchmarkRoundPage(view));
      return;
    }
    if (route.kind === "knowledge-index" && url.searchParams.has("q")) {
      const view = await loadKnowledgeSearchView(route.slug, url.searchParams.get("q") ?? "");
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else sendPage(res, renderKnowledgeSearchPage(view));
      return;
    }
    if (route.kind === "knowledge-index") {
      const view = await loadKnowledgeIndexView(route.slug);
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else sendPage(res, renderKnowledgeIndexPage(view));
      return;
    }
    if (route.kind === "knowledge-page") {
      const load = await loadKnowledgePageView(route.slug, route.topic);
      if (load.found) sendPage(res, renderKnowledgePage(load.view));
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
  options: { currentVersion?: string; pass?: HostPass; runs?: HostRuns; vendorFolder?: string; now?: () => Date } = {},
): Promise<ServeHandle> {
  const broadcaster = createBroadcaster();
  const ctx: ServeContext = {
    broadcaster,
    currentVersion: options.currentVersion,
    ...(options.pass === undefined ? {} : { pass: options.pass }),
    ...(options.runs === undefined ? {} : { runs: options.runs }),
    ...(options.vendorFolder === undefined ? {} : { vendorFolder: options.vendorFolder }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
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
