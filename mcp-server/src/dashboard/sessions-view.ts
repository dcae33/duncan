import type { DeskSession } from "../host/desk.js";
import type { NotReady } from "../models/readiness.js";
import { PASS_HEADER, PASS_STORAGE } from "../host/pass.js";
import { whatOf } from "../host/recovery.js";
import type { HostSessionRecord, SessionList } from "../host/sessions.js";
import { MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";
import { becomingFull, type TrialStanding } from "../sandbox/setting.js";
import type { DashboardModel } from "./model.js";
import { INLINE, SESSION_TEXT_STYLE, textLine } from "./session-text.js";
import { esc, page, portfolioBody, THEME } from "./templates.js";

/**
 * The host's first page: its sessions, those waiting for the person first, the form that starts one (on a
 * trial, the card that says why there is none), and the desk sessions apart, above the portfolio the
 * console shows today. Drawn whole by the server; its script only sends the form. Pure: a view in, HTML out.
 */

export const FIRST_PAGE_SCRIPT_PATH = "/scripts/first-page.js";

export interface FirstPageView {
  model: DashboardModel;
  sessions: SessionList;
  desk: DeskSession[];
  /** The projects a session can be started in. */
  projects: string[];
  classes: ClassChoice;
  /** The credentials the host knows, hidden wherever a session's words are shown. */
  hidden: readonly string[];
  now: Date;
  /** Set for a paired device, whose page leads to the devices and says nothing of a terminal's link. */
  paired?: boolean;
  /** Set on a trial, which shows why no session starts in place of the form. */
  trial?: TrialStanding;
  /** Set where no session could start for want of something, which stands in place of the form. */
  notReady?: NotReady;
}

/** What the form selects for a project, or for no project, when nobody picks, and whether the class is fixed there. */
export interface ClassOfProject {
  modelClass: ModelClass;
  fixed: boolean;
}

/** The choice of the class the form draws: the install's name for each class, and what each project of the form selects. */
export interface ClassChoice {
  names?: Record<ModelClass, string>;
  noProject: ClassOfProject;
  projects: Record<string, ClassOfProject>;
}

/** What a question does, said wherever one is asked or read. */
export const ASK_SENTENCE = "Ask answers from your files and from what the model knows. It changes nothing and looks nothing up on the web.";

/** A state as a word and a pill of the theme's colours, so it never rests on colour alone. */
export function stateOf(record: HostSessionRecord): { word: string; tone: string } {
  if (record.state === "waiting-for-person") return { word: "Waits for you", tone: "ask" };
  if (record.state === "running") return { word: "Running", tone: "prog" };
  if (record.state === "waiting-turn") return { word: "Waits its turn", tone: "pend" };
  if (record.state === "interrupted") return { word: "Interrupted", tone: "block" };
  const how = record.lastEnd?.how;
  if (how === "refused") return { word: "Not started", tone: "block" };
  if (how === "failed") return { word: "Failed", tone: "block" };
  if (how === "cut") return { word: "Cut off", tone: "block" };
  if (how === "stopped") return { word: "Stopped", tone: "pend" };
  return { word: "Done", tone: "done" };
}

export const statePill = (record: HostSessionRecord): string => {
  const state = stateOf(record);
  return `<span class="pill ${state.tone}">${state.word}</span>${record.kind === "question" ? '<span class="pill">Question</span>' : ""}`;
};

/** How long ago, in words. */
export function agoOf(at: string, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 1000));
  if (Number.isNaN(seconds)) return "at an unknown time";
  const unit = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"} ago`;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return unit(Math.floor(seconds / 60), "minute");
  if (seconds < 86_400) return unit(Math.floor(seconds / 3600), "hour");
  return unit(Math.floor(seconds / 86_400), "day");
}

/** The tokens used, all kinds together, and the cost the command line counted, as the record has them. */
export function figuresOf(record: Pick<HostSessionRecord, "tokens" | "costUsd">): string {
  const { input, output, cacheRead, cacheCreation } = record.tokens;
  const tokens = input + output + cacheRead + cacheCreation;
  return `${tokens.toLocaleString("en-US")} ${tokens === 1 ? "token" : "tokens"}, $${costOf(record.costUsd)} counted`;
}

/** Cents when there are cents, more places when the cost is less than one. */
export const costOf = (usd: number): string => (usd === 0 || usd >= 0.01 ? usd.toFixed(2) : usd.toFixed(4));

/** A line the agent said as its words: a link as its words, strong words and code without their marks. Still text, never an element. */
export function wordsOf(line: string): string {
  return line.replace(INLINE, (_whole, code?: string, words?: string, _address?: string, strong?: string) => code ?? strong ?? String(words));
}

/** A last line as text, its marks taken off before the credentials are hidden so no mark can split one. */
const lastWords = (line: string, hidden: readonly string[]): string => textLine(wordsOf(line), hidden);

/** What the line under a session says: why it waits or stopped, or the last line the agent said. */
function lineOf(record: HostSessionRecord, hidden: readonly string[]): string {
  const [step] = record.held ?? [];
  if (record.state === "waiting-for-person" && step !== undefined) {
    const asks = step.questions === undefined ? `Asks to use ${step.tool}: ${whatOf(step.input)}` : `Asks: ${step.questions.map((question) => question.question).join(" ")}`;
    return textLine(asks, hidden);
  }
  if (record.state === "waiting-turn" && record.behindName === true) return "Waits its turn: another session of its name is before it.";
  if (record.state === "waiting-turn") return `Waits for a free place: number ${record.place ?? "?"} in the line.`;
  if (record.state === "interrupted") return record.lostConnection === true ? "Its connection to the model was lost. Open it to go on." : "The host stopped while it ran. Open it to go on.";
  if (record.lastEnd !== undefined && record.lastEnd.how !== "answered" && record.lastEnd.reason !== undefined) return textLine(record.lastEnd.reason, hidden);
  return record.lastLine === undefined ? textLine(record.firstWords, hidden) : lastWords(record.lastLine, hidden);
}

function sessionLine(record: HostSessionRecord, view: FirstPageView): string {
  return `<a class="card session-line" href="/sessions/${esc(record.id)}">
      <span class="line-head">${statePill(record)}<span class="project">${record.project === null ? '<span class="muted">No project</span>' : esc(record.project)}</span><span class="muted">${esc(agoOf(record.changedAt, view.now))}</span></span>
      <span class="line-text">${lineOf(record, view.hidden)}</span>
      <span class="muted">${figuresOf(record)}</span>
    </a>`;
}

function hiddenLine(sessions: SessionList): string {
  if (sessions.hidden.length === 0) return "";
  const named = sessions.hidden.map((entry) => `${textLine(entry.folder)} (${esc(entry.reason)})`).join(", ");
  return `<p class="muted">${sessions.hidden.length === 1 ? "One entry of the index is not shown, since" : `${sessions.hidden.length} entries of the index are not shown, since`} it cannot be read: ${named}.</p>`;
}

/** An entry of the project's field, carrying for the script what the form selects when it is picked. */
function projectOption(value: string, words: string, choice: ClassOfProject | undefined): string {
  const carried = choice === undefined ? "" : ` data-class="${choice.modelClass}"${choice.fixed ? " data-fixed" : ""}`;
  return `<option value="${esc(value)}"${carried}>${esc(words)}</option>`;
}

const classWords = (modelClass: ModelClass, names: ClassChoice["names"]): string => {
  const word = modelClass.charAt(0).toUpperCase() + modelClass.slice(1);
  return names === undefined ? word : `${word} (${esc(names[modelClass])})`;
};

function startForm(projects: string[], classes: ClassChoice, isPaired: boolean): string {
  const first = classes.noProject;
  return `<form id="start-form" class="card start-form">
      <h2>Ask, or start a session</h2>
      <p class="muted for-session">For a session</p>
      <label for="start-project">Project</label>
      <select id="start-project" name="project">
        ${projectOption("", "No project", first)}${projects.map((project) => projectOption(project, project, Object.hasOwn(classes.projects, project) ? classes.projects[project] : undefined)).join("")}
      </select>
      <div class="class-choice" id="start-class-choice"${first.fixed ? " hidden" : ""}>
        <label for="start-class">Model</label>
        <select id="start-class" name="modelClass">${MODEL_CLASSES.map((modelClass) => `<option value="${modelClass}"${modelClass === first.modelClass ? " selected" : ""}>${classWords(modelClass, classes.names)}</option>`).join("")}</select>
      </div>
      <label for="start-words">What do you want to know, or have done?</label>
      <textarea id="start-words" name="words" rows="4" required></textarea>
      <div class="ask"><button type="button" id="ask-button" disabled>Ask</button><span class="muted">${ASK_SENTENCE}</span></div>
      <p class="needs-script muted" id="start-needs-script">Starting a session needs the page's script, which has not loaded. Reload the page.</p>
      <p class="muted" id="start-no-pass" hidden>${isPaired ? "This device cannot change things yet. Reload the page. If this stays, pair it again with a code." : "This browser cannot change things here yet. Open the link the host printed in its terminal to make it able."}</p>
      <p class="refusal" id="start-refusal" role="alert"></p>
      <div class="actions"><button type="submit" id="start-button" disabled>Start</button></div>
    </form>`;
}

function trialCard(trial: TrialStanding): string {
  return `<div class="card">
      <h2>This install is a trial</h2>
      <p>It cannot start sessions, since this machine cannot build the sandbox: ${esc(trial.reason)}.</p>
      <p class="muted">${esc(becomingFull(trial))}</p>
    </div>`;
}

function notReadyCard(lacking: NotReady): string {
  return `<div class="card not-ready">
      <h2>No session can start yet</h2>
      <p>${esc(lacking.missing)}</p>
      <p class="muted">${esc(lacking.todo)}</p>
    </div>`;
}

function deskLine(session: DeskSession, view: FirstPageView): string {
  return `<a class="card session-line" href="/desk/${esc(session.id)}">
      <span class="line-head"><span class="pill">Read only</span><span class="muted">${esc(agoOf(session.changedAt, view.now))}</span></span>
      <span class="line-text">${textLine(session.firstWords, view.hidden)}</span>${session.lastLine === undefined ? "" : `
      <span class="muted">${lastWords(session.lastLine, view.hidden)}</span>`}
    </a>`;
}

/** Has a phone's keyboard make the page smaller instead of covering its box, where the browser knows how. */
export const KEYBOARD_VIEWPORT = '\n<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">';

/** The rules of the pages of sessions, on the theme's tokens. */
export const SESSIONS_STYLE = `
.pill.ask { color: var(--accent); font-weight: 600; }
.sessions { display: grid; gap: 10px; margin-bottom: var(--gap); }
.sessions .card { margin-bottom: 0; }
.session-line { display: flex; flex-direction: column; gap: 4px; min-width: 0; color: var(--text); }
.session-line:hover { text-decoration: none; border-color: var(--accent); }
.session-line:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.line-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.line-text { min-width: 0; overflow-wrap: break-word; }
.start-form { display: flex; flex-direction: column; gap: 6px; }
.start-form h2 { margin: 0 0 4px; }
.not-ready { overflow-wrap: anywhere; }
.for-session { margin: 0; }
.ask { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 2px 0 8px; }
.ask > span { flex: 1 1 220px; min-width: 0; }
.class-choice { display: flex; flex-direction: column; gap: 6px; }
.class-choice[hidden] { display: none; }
select, textarea { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border);
  border-radius: 8px; padding: 6px 10px; width: 100%; min-width: 0; }
textarea { resize: vertical; }
button { font: inherit; min-height: 44px; min-width: 44px; padding: 6px 14px; color: var(--text); background: var(--surface); border: 1px solid var(--border);
  border-radius: 8px; cursor: pointer; }
button.primary, .actions button[type="submit"] { color: var(--surface); background: var(--accent); border-color: var(--accent); }
button:disabled { opacity: 0.6; cursor: not-allowed; }
select:focus-visible, textarea:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.refusal { color: var(--blocked); margin: 0; }
.refusal:empty, .needs-script[hidden] { display: none; }
.needs-script { margin: 0; }
.tap, #waiting-mark a, .notice a, .wrap > p.muted:first-child a { display: inline-flex; align-items: center; min-height: 44px; }
/* Under 16 pixels a phone zooms into a field as it is touched. */
select, textarea, input { font-size: max(1rem, 16px); }
select { min-height: 44px; }
.card > h2:first-child { margin-top: 0; }
#waiting-mark, .notice { padding: 8px 16px; }
@media (max-width: 640px) {
  .wrap { padding: 16px 12px 24px; }
  /* On a phone the box comes first, so it is in view under what waits, and asking stands above the choices that are a session's alone. */
  .start-form h2 { order: -4; }
  .start-form label[for="start-words"], #start-words { order: -3; }
  .start-form .ask { order: -2; }
  .start-form .needs-script, #start-no-pass, #start-refusal { order: -1; }
  #start-words { height: 76px; }
  .session-line { gap: 2px; padding: 12px 14px; }
}
`;

/** The style element of a page of sessions, whole, which the page's policy allows by its hash. */
export const FIRST_PAGE_STYLE = SESSIONS_STYLE + SESSION_TEXT_STYLE;

/** The host's first page. Pure. */
export function renderFirstPage(view: FirstPageView): string {
  const { sessions } = view;
  const lines = (records: HostSessionRecord[]): string => `<div class="sessions">${records.map((record) => sessionLine(record, view)).join("")}</div>`;
  // What waits for the person comes first, then the box, then the rest.
  const waiting = sessions.sessions.filter((record) => record.state === "waiting-for-person");
  const others = sessions.sessions.filter((record) => record.state !== "waiting-for-person");
  const body = `
    <h1>Sessions</h1>
    ${sessions.sessions.length === 0 ? `<p class="muted">No session yet.${view.trial === undefined && view.notReady === undefined ? " Start one below." : ""}</p>` : ""}${waiting.length === 0 ? "" : `<h2>Waits for you</h2>${lines(waiting)}`}
    ${view.trial !== undefined ? trialCard(view.trial) : view.notReady !== undefined ? notReadyCard(view.notReady) : startForm(view.projects, view.classes, view.paired === true)}
    ${others.length === 0 ? "" : `<h2>${waiting.length === 0 ? "Your sessions" : "Other sessions"}</h2>${lines(others)}`}
    ${hiddenLine(sessions)}
    <h2>Opened elsewhere</h2>
    <p class="muted">Sessions of this install opened in a terminal, an editor or the vendor's own app in the last seven days. They can only be read here.</p>
    ${view.desk.length === 0 ? '<p class="muted">None in the last seven days.</p>' : `<div class="sessions">${view.desk.map((session) => deskLine(session, view)).join("")}</div>`}
    ${view.paired === true ? '<h2>Devices</h2>\n    <p><a class="tap" href="/devices">Your devices</a></p>\n    ' : ""}<h2>Rules</h2>
    <p><a href="/rules">Whether the rules hold and are followed</a></p>
    ${portfolioBody(view.model)}
    <script src="${FIRST_PAGE_SCRIPT_PATH}"></script>`;
  return page("Console", body, FIRST_PAGE_STYLE, KEYBOARD_VIEWPORT);
}

/** The full text of the first page's style element, for its policy. */
export const firstPageStyleElement = (): string => THEME + FIRST_PAGE_STYLE;

/** What the list says that the page shows: which sessions there are and the state of each, one string; none when the answer is not a list. */
export function listSignature(list: unknown): string | undefined {
  const sessions = (list as { sessions?: unknown } | null | undefined)?.sessions;
  if (!Array.isArray(sessions)) return undefined;
  return (sessions as { id: string; state: string }[]).map((entry) => entry.id + ":" + entry.state).sort().join(",");
}

/** Whether the page loads again: the list says something else than what was drawn, and the person is not typing, no write is under way and the tab is shown. */
export function mayReload(drawn: string | undefined, now: string | undefined, busy: { typed: boolean; writing: boolean; hidden: boolean }): boolean {
  return drawn !== undefined && now !== undefined && drawn !== now && !busy.typed && !busy.writing && !busy.hidden;
}

/** Whether this browser holds no second value of the pass, so the page says so before any button is pressed. */
export function lacksPass(kept: string | null | undefined): boolean {
  return typeof kept !== "string" || kept === "";
}

/** What the choice of the class shows once a project is picked: none where its class is fixed, else the class the person picked themself or the project's own. */
export function classOnProject(project: { modelClass: string; fixed: boolean }, ownPick: string | undefined): { shown: boolean; selected: string } {
  if (project.fixed) return { shown: false, selected: project.modelClass };
  return { shown: true, selected: ownPick === undefined ? project.modelClass : ownPick };
}

/** What the form sends: the class only while the choice is shown. */
export function startBody(project: string, words: string, modelClass: string | undefined): { project: string | null; words: string; modelClass?: string } {
  const body: { project: string | null; words: string; modelClass?: string } = { project: project === "" ? null : project, words: words };
  if (modelClass !== undefined) body.modelClass = modelClass;
  return body;
}

/** What a question sends: the words and nothing else. */
export function askBody(words: string): { words: string } {
  return { words: words };
}

/** How often the first page asks the console for the list, in milliseconds. */
export const LIST_POLL_MS = 5000;

/** The first page's own part: sending the form, saying what the pass lacks and following the list. */
const FIRST_PAGE_THIN = `
(function () {
  var form = document.getElementById("start-form");
  if (!form) return;
  var button = document.getElementById("start-button");
  var askButton = document.getElementById("ask-button");
  var refusal = document.getElementById("start-refusal");
  var noPass = document.getElementById("start-no-pass");
  var classChoice = document.getElementById("start-class-choice");
  var classField = document.getElementById("start-class");
  var ownPick;
  var writing = false;
  var drawn;
  function kept() {
    try { return window.localStorage.getItem(WRITE_PASS.storage); } catch (error) { return null; }
  }
  function sayPass() { noPass.hidden = !lacksPass(kept()); }
  function showClass() {
    var picked = form.elements.project.selectedOptions[0];
    if (!picked || !picked.hasAttribute("data-class")) return;
    var decided = classOnProject({ modelClass: picked.getAttribute("data-class"), fixed: picked.hasAttribute("data-fixed") }, ownPick);
    classChoice.hidden = !decided.shown;
    classField.value = decided.selected;
  }
  function follow() {
    sayPass();
    if (document.hidden) return;
    fetch("/host/sessions", { headers: { accept: "application/json" } })
      .then(function (answer) {
        if (answer.status === 401) location.replace("/");
        return answer.ok ? answer.json() : null;
      })
      .then(function (list) {
        var now = listSignature(list);
        if (drawn === undefined) drawn = now;
        if (mayReload(drawn, now, { typed: form.elements.words.value !== "", writing: writing, hidden: document.hidden })) location.reload();
      })
      .catch(function () {});
  }
  document.getElementById("start-needs-script").hidden = true;
  button.disabled = false;
  askButton.disabled = false;
  sayPass();
  showClass();
  form.elements.project.addEventListener("change", showClass);
  classField.addEventListener("change", function () { ownPick = classField.value; });
  function setSending(isSending) {
    button.disabled = isSending;
    askButton.disabled = isSending;
    writing = isSending;
  }
  /** One write of the form, for either button: both are off while it is sent, and a refusal stands in the one place. */
  function send(address, bodyFor) {
    var words = form.elements.words.value;
    if (words.trim() === "") { refusal.textContent = "Say what is wanted first."; return; }
    setSending(true);
    refusal.textContent = "";
    var headers = { "content-type": "application/json" };
    var held = kept();
    if (held) headers[WRITE_PASS.header] = held;
    fetch(address, { method: "POST", headers: headers, body: JSON.stringify(bodyFor(words)) })
      .then(function (answer) {
        return answer.json().catch(function () { return {}; }).then(function (body) {
          if (answer.ok && body.session) { location.assign("/sessions/" + encodeURIComponent(body.session.id)); return; }
          refusal.textContent = body.error || "The host answered " + answer.status + " and started nothing.";
          setSending(false);
        });
      })
      .catch(function () {
        refusal.textContent = "The host could not be reached: it may have stopped. What you sent may have started all the same: look at the list before you send it again.";
        setSending(false);
      });
  }
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    send("/api/session-start", function (words) { return startBody(form.elements.project.value, words, classChoice.hidden ? undefined : classField.value); });
  });
  askButton.addEventListener("click", function () { send("/api/session-ask", askBody); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) follow(); });
  window.addEventListener("online", follow);
  follow();
  setInterval(follow, ${LIST_POLL_MS});
})();
`;

/** The first page's script, served by the host: the functions above as they are, then the page's own part; it sends the form with the second value of the pass this browser keeps and shows a refusal where it happened, in the address's own words. */
export const FIRST_PAGE_SCRIPT = `"use strict";
var WRITE_PASS = ${JSON.stringify({ header: PASS_HEADER, storage: PASS_STORAGE })};
${[listSignature, mayReload, lacksPass, classOnProject, startBody, askBody].map((decide) => decide.toString()).join("\n")}
${FIRST_PAGE_THIN}`;
