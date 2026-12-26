import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { Server as SecureServer } from "node:https";
import { buildDashboardModel, whatChangedFolder, loadKnowledgeIndexView, loadKnowledgePageView, loadKnowledgeSearchView } from "./model.js";
import { renderKnowledgeIndexPage, renderKnowledgePage, renderKnowledgeSearchPage } from "./knowledge-view.js";
import { PERSON_STYLE, personLine, renderProjectPage, waitingMark, withPerson, withTop, type WaitingSessions } from "./templates.js";
import { config } from "../config.js";
import { projectsDirFor } from "../utils/files.js";
import { projectsDirs } from "../workspaces/resolve.js";
import { loadRulesView, renderRulesPage } from "./rules-view.js";
import { engineDirForReading } from "../workspaces/layers.js";
import { createBroadcaster, createProjectWatcher, type ProjectWatcher } from "./watch.js";
import { CommandError, claimTaskCore, updateStatusCore, completeCore, answerCardCore, type CoreDeps } from "../commands/core.js";
import { renderCardsPage } from "./cards-view.js";
import { DEFAULT_SERVE_PORT } from "./port.js";
import { isNamedLocally, writeRefusal, type OwnName } from "../utils/local-request.js";
import { createNetworkServer, ownNameOf, type NetworkHost, type NetworkServer } from "../host/network.js";
import { NOT_THE_PERSONS_BROWSER, PASS_LINK_PATH, PASS_SCRIPT, PASS_SCRIPT_PATH, type HostPass } from "../host/pass.js";
import { linkWhoAsks, type Asker, type Hold, type WhoAsks } from "../host/who-asks.js";
import { createProgramServer, type ProgramServerOptions } from "../host/program-server.js";
import type { HostRuns, NewSessionClass } from "../host/runs.js";
import { eventsAfter, followSession, placeOf } from "../host/follow.js";
import { formSentence, NO_REACH_HERE, NOT_A_REACH, reachSchema, READS, SURFACE_PARTS, SURFACE_VERSION, WRITES, type SurfaceRead, type WriteCommand } from "../host/surface.js";
import { isSessionId, isSessionName, listSessions, NOT_A_NAME, readEvents, readSession, type HostSessionRecord } from "../host/sessions.js";
import { readSessionItems } from "../host/reading.js";
import { reportedModelOf, workSignOf } from "../host/work-sign.js";
import { goOnMessage } from "../host/recovery.js";
import { renderSessionPage, renderSessionPart, SESSION_SCRIPT_PATH, sessionPageStyleElement } from "./session-view.js";
import { SESSION_SCRIPT } from "./session-script.js";
import { listDeskSessions, readDeskSession } from "../host/desk.js";
import { deskPageStyleElement, renderDeskPage } from "./desk-view.js";
import { partsOfAPerson, whoElseCanRead } from "../host/openness.js";
import { DEVICES_SCRIPT, DEVICES_SCRIPT_PATH, PASS_RENEWAL_PATH, PASS_RENEWAL_SCRIPT, PASS_RENEWAL_SCRIPT_PATH } from "./devices-script.js";
import { devicesStyleElement, noticesOf, renderDevicesPage } from "./devices-view.js";
import type { DevicePages } from "../host/pairing.js";
import { readCredential } from "../models/credential.js";
import { DEFAULT_MODEL_CLASS, MODEL_CLASSES } from "../utils/model-classes.js";
import { readModelSetting, type ModelNames } from "../workspaces/model-setting.js";
import { consolePagePolicy, sessionPageHeaders } from "./session-text.js";
import { FIRST_PAGE_SCRIPT, FIRST_PAGE_SCRIPT_PATH, FIRST_PAGE_STYLE, firstPageStyleElement, renderFirstPage, type ClassChoice } from "./sessions-view.js";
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
const WRITE_CORES: Record<string, (data: any, deps?: CoreDeps) => Promise<any>> = {
  "claim-task": claimTaskCore,
  "update-status": updateStatusCore,
  "complete": completeCore,
  "answer-card": answerCardCore,
};

/** What a write of a session answers: the host's function's answer, or its refusal in its own words. */
type SessionAnswer = { answer: unknown } | { refused: string };

type SessionWrite = (runs: HostRuns, body: unknown, device: Asker | undefined, isForProgram: boolean) => Promise<SessionAnswer>;

/** A write's body is read by the form the surface states for it, and handed to the host's own function. */
function sessionWrite<C extends WriteCommand>(
  command: C,
  act: (runs: HostRuns, body: z.output<(typeof WRITES)[C]["body"]> & { name?: string }, device: Asker | undefined) => Promise<SessionAnswer> | SessionAnswer,
): SessionWrite {
  return async (runs, body, device, isForProgram) => {
    // A reach has sentences of its own, so that one sent where none is taken is not merely a body of a wrong form.
    if (typeof body === "object" && body !== null && "reach" in body) {
      if (command !== "session-start") return { refused: NO_REACH_HERE };
      if (!reachSchema.safeParse(body.reach).success) return { refused: NOT_A_REACH };
    }
    const checked = WRITES[command].body.safeParse(body);
    if (!checked.success) return { refused: `The request is not of the form this address takes: send ${formSentence(command, isForProgram)}.` };
    const given = checked.data as { name?: unknown };
    // Before any session is looked for, so that the refusal tells nothing of one.
    if (given.name !== undefined && !isSessionName(given.name)) return { refused: NOT_A_NAME };
    return act(runs, checked.data as z.output<(typeof WRITES)[C]["body"]> & { name?: string }, device);
  };
}

/** Whatever a function answers that is not a refusal is its answer. */
const answered = (result: object): SessionAnswer => ("refused" in result && typeof result.refused === "string" ? { refused: result.refused } : { answer: result });

/** A start given a name is answered as a read of it is. */
const begun = (name: string | undefined, result: ReturnType<HostRuns["start"]>): SessionAnswer => answered("session" in result ? { ...result, session: shownTo(name, result.session) } : result);

/** The writes that act on the host's sessions, each calling the host's own function. */
const SESSION_WRITES: Record<WriteCommand, SessionWrite> = {
  "session-start": sessionWrite("session-start", (runs, { reach, ...body }, device) =>
    begun(body.name, runs.start({ ...body, ...(device === undefined ? {} : { device }), ...(reach === undefined ? {} : { reach: { read: reach.read ?? [], write: reach.write ?? [] } }) })),
  ),
  "session-ask": sessionWrite("session-ask", (runs, body, device) => begun(body.name, runs.ask(device === undefined ? body : { ...body, device }))),
  "session-send": sessionWrite("session-send", (runs, body) => answered(runs.send(body.session, body.text, body.name, body.capUsd))),
  "session-take-back": sessionWrite("session-take-back", (runs, body) => answered(runs.takeBack(body.session, body.message, body.name))),
  "session-stop": sessionWrite("session-stop", async (runs, body) => {
    const stopped = await runs.stop(body.session, body.name);
    return stopped.stopped ? { answer: stopped } : { refused: stopped.sentence };
  }),
  "session-go-on": sessionWrite("session-go-on", (runs, body) => answered(runs.goOn(body.session, body.name, body.capUsd))),
  "session-answer-step": sessionWrite("session-answer-step", (runs, body) =>
    answered(runs.approvals.answerStep(body.session, body.step, body.decision === "allow" ? { decision: "allow" } : { decision: "refuse", ...(body.words === undefined ? {} : { words: body.words }) }, body.name)),
  ),
  "session-answer-question": sessionWrite("session-answer-question", (runs, body) =>
    answered(runs.approvals.answerQuestion(body.session, body.step, body.decision === "answer" ? { decision: "answer", answers: body.answers } : { decision: "refuse", ...(body.words === undefined ? {} : { words: body.words }) }, body.name)),
  ),
};

/** The writes of the devices page. */
const DEVICE_WRITES: Record<string, (devices: DevicePages, body: unknown) => SessionAnswer> = {
  "device-code": (devices) => ({ answer: devices.openCode() }),
  "device-remove": (devices, body) => {
    const checked = z.strictObject({ device: z.string().min(1) }).safeParse(body);
    if (!checked.success) return { refused: 'The request is not of the form this address takes: send {"device": its identifier}.' };
    return devices.remove(checked.data.device) ? { answer: { removed: checked.data.device } } : { refused: "There is no such device any more: reload the page." };
  },
};

/** A page as its part drew it, or the words for one that is not there. */
export type DrawnPage = { html: string } | { missing: string };

/** A page a part above the console brings along: shown at its address and at those below it, under the console's own rules. */
export interface HandedPage {
  path: string;
  /** Nothing when the address, though below the page's own, is none of its. */
  draw: (pathname: string) => Promise<DrawnPage | undefined>;
}

export interface ServeContext {
  broadcaster?: Broadcaster;
  /** package version, injected by the caller (server stays import.meta-free) — for complete's decay. */
  currentVersion?: string;
  /** What the cores of the writes ask of a higher layer. */
  core?: CoreDeps;
  /** The pages of parts the console does not know. */
  pages?: readonly HandedPage[];
  /** The host's pass: every write asks for it, and a server without one takes no write. Its link is answered here. */
  pass?: HostPass;
  /** Who asks, when it is not the pass that says. */
  who?: WhoAsks;
  /** The name the server answers to once it is open to other devices. */
  ownName?: OwnName;
  /** Set on a host a program runs, which refuses what an address of a session does not know. */
  isForProgram?: boolean;
  /** The most a write's body may be; no bound on a server for this machine alone. */
  bodyBytes?: number;
  /** A known device sent the request, which was checked. */
  onKnown?: (request: IncomingMessage) => void;
  /** A request was refused to somebody unknown. */
  onRefused?: (request: IncomingMessage) => void;
  /** How often a session's stream says it is still there. */
  pingMs?: number;
  /** The person's devices, on a host that is open to them. */
  devices?: DevicePages;
  /** Whose install it is, which every drawn page says at its top and in its tab's title. */
  person?: string;
  /** When the certificate in use ends, and whether that is near. */
  certificate?: () => { at: string; isNear: boolean };
  closure?: NetworkHost["closure"];
  /** Who asks for this request, when the way in asks on every address. */
  asker?: Asker;
  /** The host's runs, with its approvals: the sessions the addresses of sessions act on. */
  runs?: HostRuns;
  /** The command line's own folder, where the desk sessions' transcripts are; its variable or the home's when absent. */
  vendorFolder?: string;
  /** The host's clock, which the sign of work counts from; the tests give the clock they give the host's runs. */
  now?: () => Date;
}

class BodyTooLarge extends Error {}

/** Collect a request body and parse it as JSON ({} for an empty body). */
function readJsonBody(req: IncomingMessage, atMost = Infinity): Promise<any> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers?.["content-length"] ?? 0) > atMost) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > atMost) reject(new BodyTooLarge());
      else chunks.push(chunk);
    });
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
 * `/knowledge/{slug}/{topic}` serve a project's knowledge base. `/rules` shows whether the rules
 * hold and are followed. An address that is none of the console's own is asked of the pages handed in.
 */

/** Default companion port; override via the serve command's `port`. */
export { DEFAULT_SERVE_PORT };

export interface ServeHandle {
  server: Server | SecureServer;
  /** Set on a server that is open to other devices. */
  network?: NetworkServer;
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
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": policy ?? "default-src 'none'; frame-ancestors 'none'",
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
  | { kind: "rules" }
  | { kind: "devices" }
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
  if (pathname === "/rules") return { kind: "rules" };
  if (pathname === "/devices") return { kind: "devices" };
  const cardsMatch = pathname.match(/^\/cards\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (cardsMatch) return { kind: "cards", slug: cardsMatch[1], milestone: cardsMatch[2] };
  const timelineMatch = pathname.match(/^\/timeline\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  if (timelineMatch) return { kind: "timeline", slug: timelineMatch[1], milestone: timelineMatch[2] };
  const match = pathname.match(/^\/([A-Za-z0-9._-]+)\.html$/);
  if (match) return { kind: "project", slug: match[1] };
  return { kind: "none" };
}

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
async function handleWrite(req: IncomingMessage, res: ServerResponse, command: string, ctx: ServeContext, stillKnown: () => boolean, refusal: string): Promise<void> {
  const core = Object.hasOwn(WRITE_CORES, command) ? WRITE_CORES[command] : undefined;
  if (!core) {
    send(res, 404, JSON.stringify({ error: `Unknown command: ${command}` }), "application/json");
    return;
  }
  let body: any;
  try {
    body = await readJsonBody(req, ctx.bodyBytes);
  } catch (error) {
    refuseBody(res, error);
    return;
  }
  // A device taken off while its body was still on the way changes nothing.
  if (!stillKnown()) {
    send(res, 403, JSON.stringify({ error: refusal }), "application/json");
    return;
  }
  // complete needs the version for its decay step; the server injects it.
  const data = command === "complete" ? { currentVersion: ctx.currentVersion, ...body } : body;
  try {
    const result = await core(data, ctx.core);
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

function refuseBody(res: ServerResponse, error: unknown): void {
  if (!(error instanceof BodyTooLarge)) {
    send(res, 400, JSON.stringify({ error: "Invalid JSON body" }), "application/json");
    return;
  }
  res.writeHead(413, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify({ error: "The request is larger than the host takes." }));
}

/** One write of a session: the body read and checked, the host's own function called, its refusal answered in its own words as the other writes' refusals are. */
async function handleSessionWrite(req: IncomingMessage, res: ServerResponse, write: SessionWrite, ctx: ServeContext, device: Asker | undefined, stillKnown: () => boolean, refusal: string, inAddress: string | undefined): Promise<void> {
  const { runs, bodyBytes, isForProgram } = ctx;
  if (runs === undefined) {
    send(res, 404, JSON.stringify({ error: "This console runs no sessions: they are started by the host that serve starts." }), "application/json");
    return;
  }
  let body: unknown;
  try {
    body = await readJsonBody(req, bodyBytes);
  } catch (error) {
    refuseBody(res, error);
    return;
  }
  if (!stillKnown()) {
    send(res, 403, JSON.stringify({ error: refusal }), "application/json");
    return;
  }
  let answer: SessionAnswer;
  try {
    answer = inAddress === undefined ? await write(runs, body, device, isForProgram === true) : { refused: inAddress };
  } catch (error) {
    send(res, 500, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), "application/json");
    return;
  }
  if ("refused" in answer) send(res, 400, JSON.stringify({ error: answer.refused }), "application/json");
  else send(res, 200, JSON.stringify(answer.answer), "application/json");
}

const STREAM_PING_MS = 15_000;

const NOT_A_PLACE = "The place named is not of the form: a whole number, the place of the last event read, 0 for none.";

/** Sent as data a page shows as text, never as a page a browser would read for markup. */
function sendData(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

/** A record as the host holds it, where what is written could not yet follow: the pages and the data they are compared with say the same. */
const asHeld = (runs: HostRuns | undefined, record: HostSessionRecord): HostSessionRecord => runs?.asItStands?.(record) ?? record;
const sessionsAsHeld = (runs: HostRuns | undefined): ReturnType<typeof listSessions> => {
  const list = listSessions(config.rootDir);
  return { ...list, sessions: list.sessions.map((record) => asHeld(runs, record)) };
};
const sessionAsHeld = (runs: HostRuns | undefined, id: string): HostSessionRecord | undefined => {
  const record = readSession(config.rootDir, id);
  return record === undefined ? undefined : asHeld(runs, record);
};

async function handleDeviceWrite(req: IncomingMessage, res: ServerResponse, name: string, ctx: ServeContext, stillKnown: () => boolean, refusal: string): Promise<void> {
  if (ctx.devices === undefined) {
    send(res, 404, JSON.stringify({ error: "This console has no devices: it is open to this machine alone." }), "application/json");
    return;
  }
  let body: unknown;
  try {
    body = await readJsonBody(req, ctx.bodyBytes);
  } catch (error) {
    refuseBody(res, error);
    return;
  }
  if (!stillKnown()) {
    send(res, 403, JSON.stringify({ error: refusal }), "application/json");
    return;
  }
  let answer: SessionAnswer;
  try {
    answer = DEVICE_WRITES[name](ctx.devices, body);
  } catch (error) {
    send(res, 500, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), "application/json");
    return;
  }
  if ("refused" in answer) sendData(res, 400, { error: answer.refused });
  else sendData(res, 200, answer.answer);
}

/** The credential of the install's model setting, which the pages hide wherever a session's words are shown; none when there is none to read. */
function knownCredentials(): string[] {
  const root = config.rootDir;
  const workspaces = config.workspaces ?? [];
  try {
    const reading = readModelSetting(root, workspaces);
    const file = reading.setting?.credentialFile ?? reading.credentialFile;
    if (file === undefined) return [];
    return [readCredential(file, [root, ...workspaces.map((workspace) => workspace.dir)]).value];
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

const isWaiting = (record: HostSessionRecord): boolean => record.state === "waiting-for-person";

function longestWaiting(waiting: readonly HostSessionRecord[]): HostSessionRecord | undefined {
  const since = (record: HostSessionRecord): string => record.held?.[0]?.at ?? record.changedAt;
  return waiting.reduce<HostSessionRecord | undefined>((first, record) => (first === undefined || since(record) < since(first) ? record : first), undefined);
}

/** The sessions that wait for the person, for the mark at the top of every page the host draws: how many, and the one that has waited longest. */
function waitingNow(page?: string): WaitingSessions | undefined {
  const all = listSessions(config.rootDir).sessions.filter(isWaiting);
  const here = all.find((record) => record.id === page)?.held?.[0]?.id;
  const waiting = here === undefined ? all : all.filter((record) => record.id !== page);
  const oldest = longestWaiting(waiting);
  if (oldest === undefined && here === undefined) return undefined;
  return { count: waiting.length, oldest: oldest?.id ?? "", ...(here === undefined ? {} : { here }) };
}

/** What the host puts at the top of a page it draws. */
function topOf(ctx: ServeContext, session?: string): string {
  const renewal = ctx.who?.newSecond === undefined ? "" : `<script src="${PASS_RENEWAL_SCRIPT_PATH}"></script>`;
  const certificate = ctx.certificate?.();
  const notices = noticesOf({
    newDevices: ctx.devices === undefined || ctx.asker === undefined ? [] : ctx.devices.newFor(ctx.asker.id),
    refused: ctx.devices?.refusals.unseen().count ?? 0,
    ...(certificate?.isNear === true ? { certificateEnds: certificate.at } : {}),
    closure: ctx.closure?.(),
  });
  const whose = ctx.person === undefined ? "" : personLine(ctx.person);
  return whose + renewal + waitingMark(waitingNow(session)) + notices;
}

/** A page the server draws, with what goes at its top and the policy made for it. */
function sendPage(res: ServerResponse, ctx: ServeContext, html: string, options: { search?: boolean } = {}): void {
  const whole = withPerson(withTop(html, topOf(ctx)), ctx.person);
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": consolePagePolicy(whole, options),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  });
  res.end(whole);
}

/** A page of sessions, with the policy it is sent with and what goes at its top. */
function sendSessionPage(res: ServerResponse, ctx: ServeContext, html: string, styleElement: string, session?: string): void {
  res.writeHead(200, sessionPageHeaders(ctx.person === undefined ? styleElement : styleElement + PERSON_STYLE));
  res.end(withPerson(withTop(html, topOf(ctx, session)), ctx.person));
}

/** The person's devices; what was refused is seen once this page shows it. */
function sendDevicesPage(res: ServerResponse, ctx: ServeContext, devices: DevicePages): void {
  const read = devices.list();
  const refused = devices.refusals.unseen();
  devices.refusals.seen();
  const html = renderDevicesPage(
    { devices: "devices" in read ? read.devices : [], ...("problem" in read ? { problem: read.problem } : {}), currentId: ctx.asker?.id ?? "", refused, open: whoElseCanRead(partsOfAPerson(config.rootDir, config.workspaces ?? [])) },
    FIRST_PAGE_STYLE,
  );
  sendSessionPage(res, ctx, html, devicesStyleElement(FIRST_PAGE_STYLE));
}

/** The scripts the pages of sessions and the link's page run, served by the host as their policies ask. */
const SCRIPTS: Record<string, string> = { [FIRST_PAGE_SCRIPT_PATH]: FIRST_PAGE_SCRIPT, [SESSION_SCRIPT_PATH]: SESSION_SCRIPT, [PASS_SCRIPT_PATH]: PASS_SCRIPT, [PASS_RENEWAL_SCRIPT_PATH]: PASS_RENEWAL_SCRIPT, [DEVICES_SCRIPT_PATH]: DEVICES_SCRIPT };

/** The host's first page: its sessions, the form that starts one (on a trial, why there is none) and the desk sessions, above the portfolio. */
async function sendFirstPage(res: ServerResponse, ctx: ServeContext): Promise<void> {
  const model = await buildDashboardModel();
  const standing = installStanding();
  const projects = model.projects.map((project) => project.slug);
  const notReady = ctx.runs?.notReady?.();
  const html = renderFirstPage({
    model,
    sessions: sessionsAsHeld(ctx.runs),
    desk: await listDeskSessions(config.rootDir, ctx.vendorFolder === undefined ? {} : { vendorFolder: ctx.vendorFolder }),
    projects,
    classes: classChoice(projects, ctx.runs),
    hidden: knownCredentials(),
    now: new Date(),
    ...(ctx.devices === undefined ? {} : { paired: true }),
    ...(standing.kind === "trial" ? { trial: standing } : {}),
    ...(notReady === undefined ? {} : { notReady }),
  });
  sendSessionPage(res, ctx, html, firstPageStyleElement());
}

/** One session's page, drawn whole from its files at the moment it is asked for. */
function sendHostSessionPage(res: ServerResponse, ctx: ServeContext, id: string): void {
  const now = ctx.now?.() ?? new Date();
  const root = config.rootDir;
  const record = sessionAsHeld(ctx.runs, id);
  const reading = record === undefined ? undefined : readSessionItems(root, id);
  if (record === undefined || reading === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  const goOnWords = record.state === "interrupted" ? goOnMessage(record, readEvents(root, id)) : undefined;
  const events = eventsAfter(root, id, 0);
  const model = reportedModelOf(events);
  const html = renderSessionPage({ record, reading, ...(goOnWords === undefined ? {} : { goOnWords }), work: workSignOf(record, events), ...(model === undefined ? {} : { model }), hidden: knownCredentials(), now });
  sendSessionPage(res, ctx, html, sessionPageStyleElement(), id);
}

/** A session's page from a place on, for the page that follows it: the same drawing as the whole page, as data, with the mark of a waiting session. */
function sendHostSessionPart(res: ServerResponse, ctx: ServeContext, id: string, url: URL, now: Date): void {
  const root = config.rootDir;
  const after = placeOf(url.searchParams.get("after") ?? "0");
  if (after === undefined) {
    sendData(res, 400, { error: NOT_A_PLACE });
    return;
  }
  const record = sessionAsHeld(ctx.runs, id);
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
  sendData(res, 200, { ...part, mark: waitingMark(waitingNow(id)) });
}

/** A desk session's page, to be read only; a name that is not one of the install's desk sessions of the last seven days is not there. */
async function sendDeskPage(res: ServerResponse, id: string, ctx: ServeContext): Promise<void> {
  const read = await readDeskSession(config.rootDir, id, ctx.vendorFolder === undefined ? {} : { vendorFolder: ctx.vendorFolder });
  if (read === undefined) {
    send(res, 404, "Session not found", "text/plain");
    return;
  }
  sendSessionPage(res, ctx, renderDeskPage({ ...read, hidden: knownCredentials(), now: new Date() }), deskPageStyleElement());
}

/**
 * The reads of the host's sessions, which change nothing and ask for no pass: the list, one session's
 * record, its events after a place, and the stream of its events as they are written. All of it comes
 * from the files under assistant/host, so it is right after the host started again too.
 */

/** A request for one of the reads, its name already of the right form. */
interface AskedRead {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  ctx: ServeContext;
  /** The context that knows who asks, for a page that tells them what is new. */
  forThis: ServeContext;
  held: (end: () => void) => Hold;
  /** The identifier in the address, empty where the read is of no one session. */
  id: string;
  name: string | undefined;
}

export interface SessionRead {
  /** The address, for the server's list of its own. */
  address: (session: string) => string;
  /** The identifier in a path of this read, empty for a read of no one session; undefined for another path. */
  of: (path: string) => string | undefined;
  takesName: boolean;
  /** Part of what a program is promised, which the console's own pages are not. */
  isSurface: boolean;
  /** The entries of the query it knows besides the name. */
  entries: readonly string[];
  answer: (asked: AskedRead) => void | Promise<void>;
}

/** A read given a name tells no place in the line, which would tell of others. */
function shownTo(name: string | undefined, record: HostSessionRecord): HostSessionRecord {
  if (name === undefined) return record;
  const { place: _place, ...alone } = record;
  return alone;
}

const isOfName = (name: string | undefined) => (record: HostSessionRecord): boolean => name === undefined || record.name === name;

/** The session a read is for; one of another name is as one that does not exist, and is looked for before anything else is judged. */
function sessionToRead({ res, ctx, id, name }: AskedRead): HostSessionRecord | undefined {
  const record = isSessionId(id) ? sessionAsHeld(ctx.runs, id) : undefined;
  if (record !== undefined && isOfName(name)(record)) return record;
  send(res, 404, "Session not found", "text/plain");
  return undefined;
}

function answerSessionList({ res, ctx, name }: AskedRead): void {
  const list = sessionsAsHeld(ctx.runs);
  // What could not be read has no name anyone can tell, so a list for one name leaves it out.
  sendData(res, 200, name === undefined ? list : { sessions: list.sessions.filter(isOfName(name)).map((record) => shownTo(name, record)) });
}

function answerSession(asked: AskedRead): void {
  const record = sessionToRead(asked);
  if (record !== undefined) sendData(asked.res, 200, shownTo(asked.name, record));
}

function answerSessionEvents(asked: AskedRead): void {
  if (sessionToRead(asked) === undefined) return;
  const after = placeOf(asked.url.searchParams.get("after") ?? "0");
  if (after === undefined) {
    sendData(asked.res, 400, { error: NOT_A_PLACE });
    return;
  }
  const events = eventsAfter(config.rootDir, asked.id, after);
  sendData(asked.res, 200, { events, last: events.at(-1)?.place ?? after });
}

function answerSessionStream(asked: AskedRead): void {
  const { req, res, url, ctx, id, name } = asked;
  if (sessionToRead(asked) === undefined) return;
  const last = req.headers["last-event-id"];
  const after = placeOf(last === undefined ? (url.searchParams.get("after") ?? "0") : String(last));
  if (after === undefined) {
    sendData(res, 400, { error: NOT_A_PLACE });
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-content-type-options": "nosniff" });
  res.write(": following\n\n");
  const hold = asked.held(() => res.destroy());
  const write = (text: string): void => {
    if (hold.stillHeld()) res.write(text);
    else res.destroy();
  };
  const stop = followSession(config.rootDir, id, after, {
    event: (placed) => write(`id: ${placed.place}\nevent: line\ndata: ${JSON.stringify(placed.event)}\n\n`),
    state: (now) => write(`event: state\ndata: ${JSON.stringify(shownTo(name, now))}\n\n`),
  });
  // A stream that was cut without a word is told apart from a quiet one only by this.
  const ping = setInterval(() => write("event: ping\ndata: {}\n\n"), ctx.pingMs ?? STREAM_PING_MS).unref();
  res.on("close", () => {
    clearInterval(ping);
    stop();
    hold.release();
  });
}

/** How many of a name's sessions, or of all, wait for their person, and which has waited longest. */
function answerWaiting({ res, name }: AskedRead): void {
  const waiting = listSessions(config.rootDir).sessions.filter(isOfName(name)).filter(isWaiting);
  sendData(res, 200, { count: waiting.length, oldest: longestWaiting(waiting)?.id ?? null });
}

const pathLike = (pattern: RegExp) => (path: string): string | undefined => {
  const found = pattern.exec(path);
  return found === null ? undefined : (found[1] ?? "");
};

function answerSurface({ res }: AskedRead): void {
  sendData(res, 200, { version: SURFACE_VERSION, parts: SURFACE_PARTS } satisfies z.output<(typeof READS)["surface"]["answers"]>);
}

/** A read the surface states: its address and what it takes come from there. */
const surfaceRead = ({ path, takesName, query }: SurfaceRead, answer: SessionRead["answer"]): SessionRead => ({
  address: (session) => path.replace("{id}", session),
  of: pathLike(new RegExp(`^${path.replace("{id}", "([^/]+)")}$`)),
  takesName,
  isSurface: true,
  entries: query,
  answer,
});

const pageOf = (kind: "portfolio" | "session" | "session-items" | "desk") => (path: string): string | undefined => {
  const route = routeForPath(path);
  return route.kind !== kind ? undefined : "id" in route ? route.id : "";
};

/** A page of the console's own: it takes no name and is no part of what a program is promised. */
const consolePage = (kind: Parameters<typeof pageOf>[0], address: SessionRead["address"], answer: SessionRead["answer"]): SessionRead => ({ address, of: pageOf(kind), takesName: false, isSurface: false, entries: [], answer });

/** Every read that shows sessions: the server answers them from here and lists their addresses from here. */
export const SESSION_READS: readonly SessionRead[] = [
  surfaceRead(READS.list, answerSessionList),
  surfaceRead(READS.session, answerSession),
  surfaceRead(READS.events, answerSessionEvents),
  surfaceRead(READS.stream, answerSessionStream),
  surfaceRead(READS.waiting, answerWaiting),
  surfaceRead(READS.surface, answerSurface),
  consolePage("portfolio", () => "/", ({ res, forThis }) => sendFirstPage(res, forThis)),
  consolePage("session", (session) => `/sessions/${session}`, ({ res, forThis, id }) => sendHostSessionPage(res, forThis, id)),
  consolePage("session-items", (session) => `/sessions/${session}/items`, ({ res, url, ctx, id }) => sendHostSessionPart(res, ctx, id, url, ctx.now?.() ?? new Date())),
  consolePage("desk", (session) => `/desk/${session}`, ({ res, forThis, id }) => sendDeskPage(res, id, forThis)),
];

const ONE_NAME = "An address takes one name: it was given more than once. Nothing was answered.";
const NO_NAME_HERE = "This page of the console takes no name. Nothing was answered.";
const UNKNOWN_ENTRY = "This address does not know an entry of the query it was given. Nothing was answered.";
const NAME_IN_BODY = "A write takes the name in the body alone, never in the address. Nothing was done.";
const NOTHING_IN_ADDRESS = "A write takes what it is given in the body alone: its address takes no query. Nothing was done.";

/** Why a write's address is refused; a person's host passes over what it does not know, as it did. */
function refusedInAddress(url: URL, ctx: ServeContext): string | undefined {
  if (url.searchParams.has("name")) return NAME_IN_BODY;
  return ctx.isForProgram === true && [...url.searchParams].length > 0 ? NOTHING_IN_ADDRESS : undefined;
}

/** Judge what the query of a read says before any session is looked for, then answer it. */
async function answerRead(read: SessionRead, asked: Omit<AskedRead, "name">): Promise<void> {
  const { res, url, ctx } = asked;
  const names = url.searchParams.getAll("name");
  const known = [...read.entries, ...(read.takesName ? ["name"] : [])];
  // A misspelt name passed over would answer for all to a program that thinks it asked for one.
  const isUnknown = ctx.isForProgram === true && read.isSurface && [...url.searchParams.keys()].some((entry) => !known.includes(entry));
  const refused = isUnknown
    ? UNKNOWN_ENTRY
    : !read.takesName
      ? ctx.isForProgram === true && names.length > 0 ? NO_NAME_HERE : undefined
      : names.length > 1
        ? ONE_NAME
        : names.length === 1 && !isSessionName(names[0])
          ? NOT_A_NAME
          : undefined;
  if (refused !== undefined) sendData(res, 400, { error: refused });
  else await read.answer({ ...asked, name: read.takesName ? names[0] : undefined });
}

/** An address for each kind of page the router knows that shows no sessions: a new kind without one, or without a read of sessions, does not compile. */
const EXAMPLE_ADDRESSES: Record<Exclude<ReturnType<typeof routeForPath>["kind"], "none" | Parameters<typeof pageOf>[0]>, (session: string) => string> = {
  project: () => "/alpha.html",
  cards: () => "/cards/alpha/m1",
  timeline: () => "/timeline/alpha/m1",
  "knowledge-index": () => "/knowledge/alpha",
  "knowledge-page": () => "/knowledge/alpha/topic",
  "what-changed": () => "/what-changed/alpha/page",
  rules: () => "/rules",
  devices: () => "/devices",
};

/** The addresses the host answers, for the test that walks them all. */
export function hostAddresses(session: string): { method: "GET" | "POST"; path: string }[] {
  const reads = [
    ...Object.values(EXAMPLE_ADDRESSES).map((address) => address(session)),
    "/index.html",
    "/events",
    ...SESSION_READS.map((read) => read.address(session)),
    ...Object.keys(SCRIPTS),
    PASS_LINK_PATH,
  ];
  const writes = [...[...Object.keys(WRITE_CORES), ...Object.keys(SESSION_WRITES), ...Object.keys(DEVICE_WRITES)].map((command) => `/api/${command}`), PASS_RENEWAL_PATH];
  return [...reads.map((path) => ({ method: "GET" as const, path })), ...writes.map((path) => ({ method: "POST" as const, path }))];
}

/** A browser that opens the host's address for the first time, or fetches the icon it asks every address for. */
const isFirstVisit = (req: IncomingMessage): boolean =>
  (req.method === "GET" || req.method === "HEAD") && req.headers.cookie === undefined && ["/", "/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"].includes(req.url ?? "");

function sendStranger(res: ServerResponse, who: WhoAsks): void {
  res.writeHead(who.stranger.status, who.stranger.headers);
  res.end(who.stranger.body);
}

/** The request handler — exported so tests can exercise routing without a socket. */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: ServeContext = {},
): Promise<void> {
  const who = ctx.who ?? (ctx.pass === undefined ? undefined : linkWhoAsks(ctx.pass));
  // Who asks is decided before the address is read, so a stranger is answered alike everywhere and in the same time.
  let asker: Asker | undefined;
  const isNamed = isNamedLocally(req, ctx.ownName);
  if (who?.everyAddress === true) {
    asker = isNamed ? who.asks(req) : undefined;
    if (asker === undefined) {
      if (isNamed && (await who.ownAddress(req, res))) {
        // A code that was taken makes the sender a device, so what it opens next does not wait in a stranger's place.
        if (res.statusCode === 200) ctx.onKnown?.(req);
        return;
      }
      if (who.askerIsNoDevice === true || !isNamed || !isFirstVisit(req)) ctx.onRefused?.(req);
      sendStranger(res, who);
      return;
    }
    ctx.onKnown?.(req);
    who.renew?.(req, res);
  } else if (!isNamed) {
    send(res, 403, "This server answers only to this machine's own name", "text/plain");
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://localhost");
  } catch {
    send(res, 400, "Bad request", "text/plain");
    return;
  }
  const known = asker;
  const stillKnown = (): boolean => who?.everyAddress !== true || who.asks(req)?.id === known?.id;
  const held = (end: () => void): Hold => (who?.everyAddress === true && known !== undefined ? who.hold(known, end) : { stillHeld: () => true, release: () => {} });

  // Validated-write endpoints: POST /api/{command} → the shared command core.
  const apiMatch = url.pathname.match(/^\/api\/([a-z-]+)$/);
  if (apiMatch) {
    if (req.method !== "POST") {
      send(res, 405, JSON.stringify({ error: "Use POST for write endpoints" }), "application/json");
      return;
    }
    // A server started without a way in takes no write: no caller can open the writes to every program on the machine.
    const unknown = who?.refusal ?? NOT_THE_PERSONS_BROWSER;
    // The one write that asks for the cookie alone, since it gives the other value back.
    if (url.pathname === PASS_RENEWAL_PATH && who?.newSecond !== undefined) {
      const foreign = writeRefusal(req, ctx.ownName);
      const second = foreign === null ? who.newSecond(req) : undefined;
      if (second === undefined) send(res, 403, JSON.stringify({ error: foreign ?? unknown }), "application/json");
      else sendData(res, 200, { second });
      return;
    }
    const changer = who?.mayChange(req);
    const refusal = writeRefusal(req, ctx.ownName) ?? (changer === undefined ? unknown : null);
    if (refusal !== null) {
      send(res, 403, JSON.stringify({ error: refusal }), "application/json");
      return;
    }
    // Only a name of its own: a name every object has, such as toString, is no address.
    const sessionWrite = Object.hasOwn(SESSION_WRITES, apiMatch[1]) ? SESSION_WRITES[apiMatch[1] as WriteCommand] : undefined;
    if (Object.hasOwn(DEVICE_WRITES, apiMatch[1])) await handleDeviceWrite(req, res, apiMatch[1], ctx, stillKnown, unknown);
    else if (sessionWrite !== undefined) await handleSessionWrite(req, res, sessionWrite, ctx, who?.everyAddress === true && who.askerIsNoDevice !== true ? changer : undefined, stillKnown, unknown, refusedInAddress(url, ctx));
    else await handleWrite(req, res, apiMatch[1], ctx, stillKnown, unknown);
    return;
  }

  if (who?.everyAddress === false && (await who.ownAddress(req, res))) return;

  // Live-read stream: browsers subscribe here for coarse per-view invalidations.
  if (url.pathname === "/events" && ctx.broadcaster) {
    const hold = held(() => res.destroy());
    res.on("close", hold.release);
    ctx.broadcaster.subscribe(res, hold.stillHeld);
    return;
  }

  const route = routeForPath(url.pathname);
  const forThis: ServeContext = asker === undefined ? ctx : { ...ctx, asker };

  if (req.method !== "GET") {
    send(res, 405, "Method Not Allowed", "text/plain");
    return;
  }

  try {
    for (const read of SESSION_READS) {
      const id = read.of(url.pathname);
      if (id === undefined) continue;
      await answerRead(read, { req, res, url, ctx, forThis, held, id });
      return;
    }
    if (Object.hasOwn(SCRIPTS, url.pathname)) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" });
      res.end(SCRIPTS[url.pathname]);
      return;
    }
    if (route.kind === "devices") {
      if (forThis.devices === undefined) send(res, 404, "Not found", "text/plain");
      else sendDevicesPage(res, forThis, forThis.devices);
      return;
    }
    if (route.kind === "project") {
      const model = await buildDashboardModel(route.slug);
      const project = model.projects.find((candidate) => candidate.slug === route.slug);
      if (!project) {
        send(res, 404, "Project not found", "text/plain");
        return;
      }
      sendPage(res, forThis, renderProjectPage(project));
      return;
    }
    if (route.kind === "what-changed") {
      await sendWhatChanged(res, route.slug, route.name);
      return;
    }
    if (route.kind === "cards") {
      sendPage(res, forThis, await renderCards(route.slug, route.milestone));
      return;
    }
    if (route.kind === "timeline") {
      sendPage(res, forThis, await renderTimeline(route.slug, route.milestone));
      return;
    }
    if (route.kind === "rules") {
      sendPage(res, forThis, renderRulesPage(loadRulesView({ rootDir: config.rootDir, engineDir: engineDirForReading(config) })));
      return;
    }
    if (route.kind === "knowledge-index" && url.searchParams.has("q")) {
      const view = await loadKnowledgeSearchView(route.slug, url.searchParams.get("q") ?? "");
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else sendPage(res, forThis, renderKnowledgeSearchPage(view), { search: true });
      return;
    }
    if (route.kind === "knowledge-index") {
      const view = await loadKnowledgeIndexView(route.slug);
      if (view === null) send(res, 404, "Project not found", "text/plain");
      else sendPage(res, forThis, renderKnowledgeIndexPage(view), { search: true });
      return;
    }
    if (route.kind === "knowledge-page") {
      const load = await loadKnowledgePageView(route.slug, route.topic);
      if (load.found) sendPage(res, forThis, renderKnowledgePage(load.view), { search: true });
      else send(res, 404, load.missing === "project" ? "Project not found" : "Topic not found", "text/plain");
      return;
    }
    const handed = ctx.pages?.find((page) => url.pathname === page.path || url.pathname.startsWith(`${page.path}/`));
    const drawn = await handed?.draw(url.pathname);
    if (drawn === undefined) send(res, 404, "Not found", "text/plain");
    else if ("missing" in drawn) send(res, 404, drawn.missing, "text/plain");
    else sendPage(res, forThis, drawn.html);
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
  options: { currentVersion?: string; core?: CoreDeps; pages?: readonly HandedPage[]; pass?: HostPass; who?: WhoAsks; runs?: HostRuns; vendorFolder?: string; now?: () => Date; network?: NetworkHost; devices?: DevicePages; pingMs?: number; person?: string; program?: ProgramServerOptions } = {},
): Promise<ServeHandle> {
  const broadcaster = createBroadcaster();
  const ctx: ServeContext = {
    broadcaster,
    currentVersion: options.currentVersion,
    ...(options.core === undefined ? {} : { core: options.core }),
    ...(options.pages === undefined ? {} : { pages: options.pages }),
    ...(options.pass === undefined ? {} : { pass: options.pass }),
    ...(options.who === undefined ? {} : { who: options.who }),
    ...(options.runs === undefined ? {} : { runs: options.runs }),
    ...(options.vendorFolder === undefined ? {} : { vendorFolder: options.vendorFolder }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.devices === undefined ? {} : { devices: options.devices }),
    ...(options.person === undefined ? {} : { person: options.person }),
    ...(options.pingMs === undefined ? {} : { pingMs: options.pingMs }),
  };
  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    res.setHeader("cache-control", "no-store");
    // Whatever a request holds, it ends its own connection and never the host.
    handleRequest(req, res, ctx).catch(() => res.destroy());
  };
  // Nothing listens beyond this machine without encryption and a way in that asks on every address.
  if (options.network !== undefined && options.who?.everyAddress !== true) return Promise.reject(new Error("The host is opened to other devices only with pairing, which asks who it is on every address."));
  const { who } = options;
  if (options.program !== undefined && (who?.everyAddress !== true || options.network !== undefined)) return Promise.reject(new Error("A host a program runs is for this machine alone, and asks for the pass on every address."));
  const network = options.network === undefined ? undefined : createNetworkServer(options.network, onRequest);
  const program = options.program === undefined ? undefined : createProgramServer(options.program, (request) => who?.asks(request) !== undefined, onRequest);
  const server = network?.server ?? program?.server ?? createServer(onRequest);
  if (program !== undefined && options.program !== undefined) {
    const { refused } = options.program;
    ctx.isForProgram = true;
    ctx.bodyBytes = program.limits.bodyBytes;
    ctx.onKnown = program.admit;
    ctx.onRefused = () => refused();
  }
  if (network !== undefined && options.network !== undefined) {
    const { refusals } = options.network;
    ctx.bodyBytes = network.limits.bodyBytes;
    ctx.certificate = network.ends;
    ctx.closure = options.network.closure;
    ctx.onKnown = network.admit;
    ctx.onRefused = (req) => refusals.note(req.socket.remoteAddress);
  }

  // Watch the projects tree (one folder per workspace in workspace mode); each change fans a coarse
  // invalidation to browsers.
  const watched = config.instance?.mode === "instance" ? projectsDirs(config.instance) : config.projectsDir;
  const watcher: ProjectWatcher = createProjectWatcher(watched, (slug) => {
    broadcaster.broadcast({ slug });
  });

  return new Promise((resolve, reject) => {
    const onFailedOpening = (error: Error): void => {
      // Nothing of a server that does not listen stays behind: the way tries again every few seconds.
      watcher.close();
      network?.close();
      program?.close();
      reject(error);
    };
    server.once("error", onFailedOpening);
    // Bind localhost only — never expose the substrate on the network (tier-3 adds auth).
    server.listen(port, options.network?.listen ?? "127.0.0.1", () => {
      server.removeListener("error", onFailedOpening);
      server.on("error", (error) => console.error(`The server had an error and goes on: ${error.message}`));
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      if (options.network !== undefined) ctx.ownName = ownNameOf(options.network.setting.name, boundPort);
      resolve({
        server,
        ...(network === undefined ? {} : { network }),
        port: boundPort,
        broadcaster,
        close: () =>
          new Promise<void>((res) => {
            watcher.close();
            network?.close();
            program?.close();
            server.close(() => res());
            // Keep-alive SSE connections would otherwise hold close() open forever.
            server.closeAllConnections();
          }),
      });
    });
  });
}
