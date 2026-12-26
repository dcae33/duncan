import type { Reading, ReadingItem, RetryItem, StepItem } from "../host/reading.js";
import type { HeldStep, HostSessionRecord } from "../host/sessions.js";
import type { WorkSign } from "../host/work-sign.js";
import { drawSign, type SignDoing } from "./session-script.js";
import { agentText, hideKnown, SESSION_TEXT_STYLE, textBox, textLine } from "./session-text.js";
import { agoOf, ASK_SENTENCE, costOf, figuresOf, KEYBOARD_VIEWPORT, SESSIONS_STYLE, statePill } from "./sessions-view.js";
import { esc, page, THEME } from "./templates.js";

/**
 * One session of the host, drawn whole by the server from its files: its state and figures, the
 * conversation in order, what it waits for with the buttons that answer it, and the box, the stop and
 * the going on. Every word that came from a session goes through session-text. The buttons are sent by
 * the page's script, a file the host serves; without it the page reads whole and says the buttons need it.
 */

export const SESSION_SCRIPT_PATH = "/scripts/session.js";

export interface SessionPageView {
  record: HostSessionRecord;
  reading: Reading;
  /** The words the host will send when an interrupted session goes on. */
  goOnWords?: string;
  /** What the run is doing and when it last gave a sign of life; no sign without it. */
  work?: WorkSign;
  /** The model the command line reported in the ready line of the latest run that has one. */
  model?: string;
  hidden: readonly string[];
  now: Date;
}

/** What drawing an item needs besides the item. */
export interface DrawContext {
  hidden: readonly string[];
  /** The steps that wait for the person, by identifier; none on a page that only reads. */
  held: ReadonlyMap<string, HeldStep>;
}

const ENDS: Record<string, string> = {
  success: "answered",
  error_max_budget_usd: "reached the most a run may spend",
  error_max_turns: "reached the most turns a run may take",
  error_during_execution: "failed while it worked",
};

const tokensIn = (tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }): number => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation;

/** A labelled box of text from a session. */
const labelled = (label: string, box: string, kind = ""): string => `<div class="part${kind === "" ? "" : ` ${kind}`}"><p class="muted part-label">${label}</p>${box}</div>`;

/** A step's input as the person must see it to answer: a command as the command, a change to a file as what is taken out and what is put in, and the rest whole. */
export function inputOf(step: Pick<StepItem, "tool" | "input">, hidden: readonly string[]): string {
  const { input } = step;
  const used = new Set<string>();
  const take = (key: string): string | undefined => {
    if (typeof input[key] !== "string") return undefined;
    used.add(key);
    return String(input[key]);
  };
  const parts: string[] = [];
  const file = take("file_path") ?? take("notebook_path");
  if (file !== undefined) parts.push(labelled("File", textBox(file, hidden)));
  const command = take("command");
  if (command !== undefined) parts.push(labelled("Command", textBox(command, hidden)));
  const takenOut = step.tool === "Edit" ? take("old_string") : undefined;
  if (takenOut !== undefined) {
    parts.push(labelled("Taken out", textBox(takenOut, hidden), "taken-out"));
    parts.push(labelled("Put in", textBox(take("new_string") ?? "", hidden), "put-in"));
  }
  if (step.tool === "MultiEdit" && Array.isArray(input.edits)) {
    used.add("edits");
    (input.edits as Record<string, unknown>[]).forEach((edit, index) => {
      parts.push(labelled(`Change ${index + 1}: taken out`, textBox(String(edit.old_string ?? ""), hidden), "taken-out"));
      parts.push(labelled(`Change ${index + 1}: put in`, textBox(String(edit.new_string ?? ""), hidden), "put-in"));
    });
  }
  const content = step.tool === "Write" ? take("content") : undefined;
  if (content !== undefined) parts.push(labelled("Put in, the whole file", textBox(content, hidden), "put-in"));
  const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !used.has(key)));
  if (Object.keys(rest).length > 0 || parts.length === 0) parts.push(labelled(parts.length === 0 ? "Input" : "The rest of the input", textBox(JSON.stringify(rest, null, 2), hidden)));
  return parts.join("");
}

/** What a step was about, in words: a question's own words rather than its input. */
function aboutOf(step: StepItem): string {
  const questions = step.input.questions;
  if (step.tool !== "AskUserQuestion" || !Array.isArray(questions)) return step.what;
  return questions.map((question: { question?: unknown }) => (typeof question.question === "string" ? question.question : "")).join(" ");
}

/** The line of a step, which opens: the tool, what it was about, and how it stands. */
function stepLine(step: StepItem, isHeld: boolean, hidden: readonly string[]): string {
  const marks: string[] = [];
  if (isHeld) marks.push('<span class="pill ask">Waits for you</span>');
  else if (step.result === undefined) marks.push('<span class="pill pend">Open</span>');
  if (step.result?.failed === true) marks.push('<span class="pill block">Failed</span>');
  if (step.asked !== undefined && !isHeld) marks.push(step.asked.answer === undefined ? '<span class="pill">Asked</span>' : '<span class="pill">Asked, answered</span>');
  return `<summary><span class="tool">${esc(step.tool)}</span> ${textLine(aboutOf(step), hidden)}${marks.length === 0 ? "" : ` ${marks.join(" ")}`}</summary>`;
}

/** The buttons that answer a held step: allow, or refuse with words for the agent. There is no allowing always. */
function stepAnswer(session: string, held: HeldStep): string {
  return `<form class="answer" data-answer="step" data-session="${esc(session)}" data-step="${esc(held.id)}">
        <p class="muted">Allow this as it is shown, or refuse it.</p>
        <label for="words-${esc(held.id)}">Words for the agent, with a refusal</label>
        <textarea id="words-${esc(held.id)}" name="words" rows="2"></textarea>
        <p class="refusal" role="alert"></p>
        <div class="actions"><button type="button" data-decision="refuse" disabled>Refuse</button><button type="button" class="primary" data-decision="allow" disabled>Allow</button></div>
      </form>`;
}

/** The answer to a held question: each choice a button with its description, several where it takes several, and words of one's own; all its questions answered together. */
function questionAnswer(session: string, held: HeldStep, hidden: readonly string[]): string {
  const questions = (held.questions ?? [])
    .map((question, index) => {
      const name = `q${index}-${held.id}`;
      const kind = question.multiSelect === true ? "checkbox" : "radio";
      return `<fieldset class="question" data-question="${esc(question.question)}">
          <legend>${question.header === undefined ? "" : `<span class="pill">${textLine(question.header, hidden)}</span> `}${textLine(question.question, hidden)}</legend>
          <p class="muted">${question.multiSelect === true ? "Pick one or more." : "Pick one."}</p>
          ${question.options
            .map(
              (option) => `<label class="option"><input type="${kind}" name="${esc(name)}" value="${esc(option.label)}"><span><b>${textLine(option.label, hidden)}</b>${option.description === undefined ? "" : `<br><span class="muted">${textLine(option.description, hidden)}</span>`}</span></label>`,
            )
            .join("")}
          <label for="${esc(name)}-own">Or in your own words</label>
          <input type="text" id="${esc(name)}-own" name="${esc(name)}-own">
        </fieldset>`;
    })
    .join("");
  return `<form class="answer" data-answer="question" data-session="${esc(session)}" data-step="${esc(held.id)}">
        ${(held.questions ?? []).length > 1 ? '<p class="muted">The questions are answered together.</p>' : ""}
        ${questions}
        <label for="words-${esc(held.id)}">Words for the agent, with a refusal</label>
        <textarea id="words-${esc(held.id)}" name="words" rows="2"></textarea>
        <p class="refusal" role="alert"></p>
        <div class="actions"><button type="button" data-decision="refuse" disabled>Refuse to answer</button><button type="button" class="primary" data-decision="answer" disabled>Answer</button></div>
      </form>`;
}

/** The tools whose one field says what they do, with the words for it. */
const WANTS: Record<string, { says: string; field: string }> = {
  Bash: { says: "Wants to run a command", field: "command" },
  Write: { says: "Wants to write a file", field: "file_path" },
  Edit: { says: "Wants to change a file", field: "file_path" },
  MultiEdit: { says: "Wants to change a file", field: "file_path" },
  NotebookEdit: { says: "Wants to change a file", field: "notebook_path" },
  Read: { says: "Wants to read a file", field: "file_path" },
};

/** What a held step wants to do, in words: a command or a file whole, so nothing is approved that was cut off. */
function wantsOf(held: HeldStep, hidden: readonly string[]): string {
  const input = held.input as Record<string, unknown>;
  const known = Object.hasOwn(WANTS, held.tool) ? WANTS[held.tool] : undefined;
  const named = known !== undefined && typeof input[known.field] === "string" ? String(input[known.field]) : undefined;
  // Of any other tool no field is picked: the one left out could be the one that matters.
  const shown = named ?? JSON.stringify(input);
  const more = held.tool === "Bash" && Object.keys(input).some((key) => !["command", "description", "timeout"].includes(key));
  return `<p class="wants">${named === undefined ? `Wants to use ${textLine(held.tool, hidden)}` : known?.says}:</p>${textBox(shown, hidden)}${more ? '<p class="wants">It asks for more than to run this: see the whole request.</p>' : ""}`;
}

/** What a held step wants, the whole request behind a tap, and the buttons that answer it. */
function heldBody(session: string, held: HeldStep, hidden: readonly string[]): string {
  return held.questions === undefined ? `${wantsOf(held, hidden)}<details class="request"><summary>Show the whole request</summary>${inputOf(held, hidden)}</details>${stepAnswer(session, held)}` : questionAnswer(session, held, hidden);
}

/** A row of retries in words: how often the call was tried again, and the status when the command line gave one. */
export function retriesSentence(row: Pick<RetryItem, "attempts" | "status">): string {
  const often = row.attempts === 1 ? "once" : `${row.attempts} times`;
  return `A call to the service failed and was tried again ${often}${row.status === undefined ? ". The command line gave no cause." : ` (status ${row.status}).`}`;
}

/** One item of the conversation, the same drawing on the page drawn whole and for the page followed live. */
export function drawItem(item: ReadingItem, context: DrawContext, session = ""): string {
  const key = `data-key="${esc(item.key)}" data-last="${item.last}"`;
  if (item.kind === "sent") return `<div class="item sent" ${key}><p class="who muted">${item.by === "host" ? "Sent by the host" : "Sent"}</p><p class="sent-text">${textLine(item.text, context.hidden)}</p></div>`;
  if (item.kind === "said") return `<div class="item agent" ${key}><p class="who muted">Agent</p>${agentText(item.text, context.hidden)}</div>`;
  if (item.kind === "host") return `<p class="item host muted" ${key}>${textLine(item.text, context.hidden)}</p>`;
  if (item.kind === "retry") return `<p class="item host muted" ${key}>${textLine(retriesSentence(item), context.hidden)}</p>`;
  if (item.kind === "end") {
    const how = ENDS[item.how] ?? item.how;
    const failed = item.failed && item.how === "success" ? ", with an error" : "";
    return `<p class="item end muted" ${key}>Run ${item.run} ended: ${esc(how)}${failed}. ${tokensIn(item.tokens).toLocaleString("en-US")} tokens${item.costUsd === undefined ? "" : `, $${costOf(item.costUsd)} reported so far`}.</p>`;
  }
  const held = context.held.get(item.id);
  const inside = held === undefined ? inputOf(item, context.hidden) : heldBody(session, held, context.hidden);
  const result = item.result === undefined ? "" : labelled(item.result.failed ? "Result, failed" : "Result", textBox(item.result.text, context.hidden));
  const asked = item.asked?.answer === undefined ? "" : `<p class="muted">${textLine(item.asked.answer, context.hidden)}</p>`;
  return `<details class="item step" id="step-${esc(item.id)}" ${key}${held === undefined ? "" : " open"}>${stepLine(item, held !== undefined, context.hidden)}<div class="step-body">${inside}${asked}${result}</div></details>`;
}

/** The held steps no step of the conversation made, shown whole all the same: nothing is approved that is not shown. */
function unmatchedHeld(record: HostSessionRecord, reading: Reading, hidden: readonly string[]): string {
  const steps = new Set(reading.items.filter((item) => item.kind === "step").map((item) => (item.kind === "step" ? item.id : "")));
  return `<div id="held-apart">${(record.held ?? [])
    .filter((held) => !steps.has(held.id))
    .map((held) => `<div class="card held" id="step-${esc(held.id)}"><p><span class="pill ask">Waits for you</span> <span class="tool">${esc(held.tool)}</span></p>${heldBody(record.id, held, hidden)}</div>`)
    .join("")}</div>`;
}

/** The class asked for and the model that ran, both, so that a difference between them can be seen. */
function classAndModel(record: HostSessionRecord, model: string | undefined, hidden: readonly string[]): string {
  const asked = record.modelClass === undefined ? "No class was chosen." : `Class: ${record.modelClass}.`;
  const ran = model === undefined ? "No model reported yet." : `Model reported: ${textLine(model, hidden)}.`;
  return `<span class="muted">${asked} ${ran}</span>`;
}

/** The session's top: project, state, the class and the model, figures as the record has them, and when. */
function sessionTop(view: Pick<SessionPageView, "record" | "model" | "hidden" | "now">): string {
  const { record, now } = view;
  const { tokens } = record;
  return `<div class="card session-top" id="session-top" data-state="${esc(record.state)}">
      <p class="line-head">${statePill(record)}<span class="project">${record.project === null ? '<span class="muted">No project</span>' : esc(record.project)}</span>${classAndModel(record, view.model, view.hidden)}</p>
      <p>${figuresOf(record)}<span class="muted">: ${tokens.input.toLocaleString("en-US")} in, ${tokens.output.toLocaleString("en-US")} out, ${tokens.cacheRead.toLocaleString("en-US")} read from the cache, ${tokens.cacheCreation.toLocaleString("en-US")} written to it. The cost is as the command line counted it, also on a subscription.</span></p>
      <p class="muted">Started ${esc(agoOf(record.startedAt, now))}, changed ${esc(agoOf(record.changedAt, now))}. ${record.runs} ${record.runs === 1 ? "run" : "runs"}.${record.state === "waiting-turn" && record.place !== undefined ? ` Waits for a free place: number ${record.place} in the line.` : ""}${record.state === "waiting-turn" && record.behindName === true ? " Waits its turn: another session of its name is before it." : ""}</p>
    </div>`;
}

/** The place of the sign at the end of the conversation, there also when empty so the page's script can fill it; the host's clock goes with it. */
function workSignPlace(view: Pick<SessionPageView, "work" | "hidden" | "now">): string {
  const { work } = view;
  if (work === undefined) return '<div id="work-sign"></div>';
  const doing: SignDoing = work.doing.kind === "step" ? { ...work.doing, tool: hideKnown(work.doing.tool, view.hidden), what: hideKnown(work.doing.what, view.hidden) } : work.doing;
  const since = work.doing.kind === "waiting-for-person" ? work.doing.since : work.lastSignOfLife;
  return `<div id="work-sign">${drawSign({ doing, ...(since === undefined ? {} : { since }), hostNow: view.now.toISOString() })}</div>`;
}

/** Below the conversation: the messages that wait, the box, the stop and the going on. */
function sessionControls(view: SessionPageView): string {
  const { record } = view;
  const id = esc(record.id);
  const isQuestion = record.kind === "question";
  const sent = isQuestion ? "question" : "message";
  const waiting =
    record.waiting.length === 0
      ? ""
      : `<h2>Waiting to be sent</h2><div class="waiting">${record.waiting
          .map((message) => `<div class="card waiting-message"><p class="sent-text">${textLine(message.text, view.hidden)}</p><div class="actions"><button type="button" data-take-back="${esc(message.id)}" disabled>Take back</button></div></div>`)
          .join("")}</div>`;
  const canStop = record.state === "running" || record.state === "waiting-for-person" || record.state === "waiting-turn";
  const goOn =
    record.state === "interrupted"
      ? `<div class="card go-on"><p>${record.lostConnection === true ? "The connection to the model was lost while" : "The host stopped while"} this ${isQuestion ? "question" : "session"} ran. Going on sends the agent these words:</p>${textBox(view.goOnWords ?? "", view.hidden)}<div class="actions"><button type="button" class="primary" data-go-on disabled>Go on</button></div></div>`
      : "";
  return `<div id="controls">${waiting}${goOn}
    <form class="card message" id="message-form">
      <label for="message-text">${isQuestion ? "Ask on" : 'Message to the agent<span class="not-the-answer">, not the answer above</span>'}</label>
      <textarea id="message-text" name="text" rows="3"></textarea>
      <p class="muted">${record.state === "running" || record.state === "waiting-for-person" ? `A ${sent} sent while a run goes waits for it to end.` : record.state === "interrupted" ? `A ${sent} goes on first with the words above, then sends yours.` : `A ${sent} starts the next run.`}</p>
      <div class="actions">${canStop ? `<button type="button" data-stop disabled>${record.state === "waiting-turn" ? "Leave the line" : "Stop"}</button>` : ""}<button type="submit" class="primary" disabled>Send</button></div>
    </form>
    <p class="refusal" id="session-refusal" role="alert" data-session="${id}"></p></div>`;
}

/** The rules of a session's page, on the theme's tokens. */
export const SESSION_STYLE = `
.conversation { display: flex; flex-direction: column; gap: 10px; margin-bottom: var(--gap); min-width: 0; }
.item { margin: 0; min-width: 0; }
.who { margin: 0 0 2px; }
.sent, .agent { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 16px; }
.sent { background: var(--soft); }
.sent-text { margin: 0; white-space: pre-wrap; overflow-wrap: break-word; }
.step { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 14px; }
.step > summary { cursor: pointer; overflow-wrap: anywhere; }
.step > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.step[open] > summary { margin-bottom: 8px; }
.tool { font-weight: 600; }
.step-body, .held { min-width: 0; }
.part-label { margin: 6px 0 2px; }
.taken-out pre.text-box { background: var(--del); color: var(--delt); }
.put-in pre.text-box { background: var(--add); color: var(--addt); }
.session-top p { margin: 0 0 4px; }
.answer { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.answer p { margin: 0; }
.question { border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; margin: 0; min-width: 0; }
.question legend { padding: 0 4px; }
.option { display: flex; gap: 10px; align-items: flex-start; padding: 8px; border: 1px solid var(--border); border-radius: 8px; margin: 6px 0; cursor: pointer; }
.option:has(input:checked) { border-color: var(--accent); background: var(--soft); }
input[type="text"] { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; width: 100%; min-width: 0; }
input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.message { display: flex; flex-direction: column; gap: 6px; }
/* A finger's size without moving the lines of the sentence apart. */
.asks a { padding: 14px 0; }
.message p, .go-on p { margin: 0 0 6px; }
.not-the-answer { display: none; }
.waiting { display: grid; gap: 10px; margin-bottom: var(--gap); }
.waiting .card { margin: 0; }
.heard-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.work-sign { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0 0 var(--gap); min-width: 0; overflow-wrap: anywhere; }
.work-mark { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
.work-sign[data-moving] .work-mark { animation: work-mark 1.6s ease-in-out infinite; }
@keyframes work-mark { 50% { opacity: 0.3; } }
.wants { margin: 0 0 4px; font-weight: 600; }
.request > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; color: var(--accent); }
.step > summary { min-height: 44px; padding-top: 10px; }
input[type="text"] { min-height: 44px; }
@media (max-width: 640px) {
  .wrap { padding: 16px 12px 24px; }
  /* Without a box of its own the form can stick to the page's bottom edge, above the keyboard. */
  #controls { display: contents; }
  .message { position: sticky; bottom: 0; z-index: 1; margin: 0; padding: 10px 12px; box-shadow: 0 -4px 12px rgb(0 0 0 / 0.12); }
  .message textarea { height: 64px; }
  .message p { font-size: 0.8rem; margin: 0; }
  html { scroll-padding-bottom: 220px; }
  /* While something waits for an answer the box is small, so that it leaves the step and its buttons their room. It keeps this size while it is written in: one that changed on a tap would move its own buttons away. */
  .wrap:has(form.answer) .message { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 2px 8px; padding: 6px 12px 8px; }
  .wrap:has(form.answer) .message label { grid-column: 1 / -1; font-size: 0.8rem; }
  .wrap:has(form.answer) .message p { display: none; }
  .wrap:has(form.answer) .message .not-the-answer { display: inline; }
  .wrap:has(form.answer) .message textarea { height: auto; min-height: 44px; max-height: 96px; field-sizing: content; }
  .wrap:has(form.answer) .message .actions { flex-wrap: nowrap; margin: 0; }
  html:has(form.answer) { scroll-padding-bottom: 110px; }
}
@media (prefers-reduced-motion: reduce) {
  .work-sign[data-moving] .work-mark { animation-duration: 6s; }
}
`;

export const SESSION_PAGE_STYLE = SESSIONS_STYLE + SESSION_TEXT_STYLE + SESSION_STYLE;

/** The full text of a session's page's style element, for its policy. */
export const sessionPageStyleElement = (): string => THEME + SESSION_PAGE_STYLE;

const contextOf = (view: Pick<SessionPageView, "record" | "hidden">): DrawContext => ({ hidden: view.hidden, held: new Map((view.record.held ?? []).map((held) => [held.id, held])) });

/** What the page followed live is handed from a place on: the items that came or changed, each drawn as the whole page draws it, and the parts that follow the state. */
export function renderSessionPart(view: SessionPageView, everything: Reading): { last: number; state: string; items: { key: string; html: string }[]; "session-top": string; "work-sign": string; "held-apart": string; controls: string } {
  const { record, reading } = view;
  const context = contextOf(view);
  // A step that comes to wait is given again by the host's sentence that says so, and drawn then with its buttons.
  return {
    last: reading.last,
    state: record.state,
    items: reading.items.map((entry) => ({ key: entry.key, html: drawItem(entry, context, record.id) })),
    "session-top": sessionTop(view),
    "work-sign": workSignPlace(view),
    "held-apart": unmatchedHeld(record, everything, view.hidden),
    controls: sessionControls(view),
  };
}

/** A session's page, whole. Pure. */
export function renderSessionPage(view: SessionPageView): string {
  const { record, reading } = view;
  const context = contextOf(view);
  const isQuestion = record.kind === "question";
  const body = `
    <p class="muted"><a href="/">&larr; Console</a></p>
    <h1>${isQuestion ? "Question" : "Session"}</h1>${isQuestion ? `
    <p class="muted asks">${ASK_SENTENCE} To have something done, <a href="/">start a session</a>.</p>` : ""}
    ${sessionTop(view)}
    <p class="needs-script muted" id="needs-script">The buttons on this page need its script, which has not loaded. Reload the page.</p>
    <h2>Conversation</h2>
    <p class="muted" id="session-news" role="status"></p>
    <div class="conversation" id="conversation" data-session="${esc(record.id)}"${isQuestion && record.state === "done" && record.lastEnd?.how === "answered" ? " data-answered " : " "}data-last="${reading.last}">${reading.items.map((item) => drawItem(item, context, record.id)).join("")}</div>
    <p class="heard-only" id="work-news" role="status"></p>
    ${workSignPlace(view)}
    ${unmatchedHeld(record, reading, view.hidden)}
    ${sessionControls(view)}
    <script src="${SESSION_SCRIPT_PATH}"></script>`;
  return page(isQuestion ? "Question" : "Session", body, SESSION_PAGE_STYLE, KEYBOARD_VIEWPORT);
}
