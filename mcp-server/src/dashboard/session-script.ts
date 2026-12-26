/**
 * The script of a session's page, one file the host serves. What can be decided without a browser,
 * what each button sends, the place it follows from and what it replaces, is in the functions below,
 * which the tests call and which are written into the served file as they are; the rest is thin. It
 * makes nothing of a session's words itself: it puts in the drawing the host hands it.
 */

import { PASS_HEADER, PASS_STORAGE } from "../host/pass.js";
import type { WorkDoing } from "../host/work-sign.js";

/** The names the pass's module gives, written into the served file under the same name, since the functions below are served as they are. */
const WRITE_PASS = { header: PASS_HEADER, storage: PASS_STORAGE };

/** A write of the page: the address, the headers and the body it sends, and nothing else. */
export interface PageWrite {
  address: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** One question of a held request as the person answered it on the page. */
export interface PickedAnswer {
  question: string;
  choices: string[];
  words: string;
}

/** The headers of every write: its kind, and the second value of the pass this browser keeps, when it keeps one, so a browser without it is refused with the host's own words. */
export function headersOf(kept: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (typeof kept === "string" && kept !== "") headers[WRITE_PASS.header] = kept;
  return headers;
}

/** What a button sends: each takes the session, what the button names and the value this browser keeps, and sends no field its address does not take. */
export function writeOf(action: string, session: string, values: { step?: string; decision?: string; words?: string; picked?: PickedAnswer[]; text?: string; message?: string }, kept?: string | null): PageWrite | undefined {
  const sent = bodyOf(action, session, values);
  return sent === undefined ? undefined : { address: sent.address, headers: headersOf(kept), body: sent.body };
}

/** The address and the body of what a button sends. */
export function bodyOf(action: string, session: string, values: { step?: string; decision?: string; words?: string; picked?: PickedAnswer[]; text?: string; message?: string }): Omit<PageWrite, "headers"> | undefined {
  const words = typeof values.words === "string" && values.words.trim() !== "" ? values.words : undefined;
  if (action === "step") {
    if (values.decision === "allow") return { address: "/api/session-answer-step", body: { session, step: values.step, decision: "allow" } };
    return { address: "/api/session-answer-step", body: words === undefined ? { session, step: values.step, decision: "refuse" } : { session, step: values.step, decision: "refuse", words } };
  }
  if (action === "question") {
    if (values.decision !== "answer") return { address: "/api/session-answer-question", body: words === undefined ? { session, step: values.step, decision: "refuse" } : { session, step: values.step, decision: "refuse", words } };
    const answers: Record<string, unknown> = {};
    for (const picked of values.picked ?? []) answers[picked.question] = picked.words.trim() !== "" ? { words: picked.words } : { choices: picked.choices };
    return { address: "/api/session-answer-question", body: { session, step: values.step, decision: "answer", answers } };
  }
  if (action === "send") return { address: "/api/session-send", body: { session, text: values.text } };
  if (action === "take-back") return { address: "/api/session-take-back", body: { session, message: values.message } };
  if (action === "stop") return { address: "/api/session-stop", body: { session } };
  if (action === "go-on") return { address: "/api/session-go-on", body: { session } };
  return undefined;
}

/** The place the page was drawn up to, which it follows from: a whole number, 0 when it says none. */
export function placeDrawn(said: string | null | undefined): number {
  return typeof said === "string" && /^\d{1,15}$/.test(said) ? Number(said) : 0;
}

/** Where the page asks for its drawing from a place on, and where it follows the session's events from. */
export function addressesOf(session: string, after: number): { items: string; stream: string } {
  const id = encodeURIComponent(session);
  return { items: `/sessions/${id}/items?after=${after}`, stream: `/host/sessions/${id}/stream?after=${after}` };
}

/** For each item handed: replace the one shown under the same key, or add it at the end. */
export function placesOf(shown: readonly string[], handed: readonly { key: string }[]): { key: string; put: "replace" | "append" }[] {
  const present = new Set(shown);
  return handed.map((item) => {
    const put: "replace" | "append" = present.has(item.key) ? "replace" : "append";
    present.add(item.key);
    return { key: item.key, put };
  });
}

/** Whether a newly waiting session is to be told: only when it was not waiting before. */
export function isNewlyWaiting(before: string | undefined, now: string): boolean {
  return now === "waiting-for-person" && before !== "waiting-for-person";
}

/** What the sign says: the host's answer of what the run does, or what only the page knows, a message being sent or the host lost. */
export type SignDoing = WorkDoing | { kind: "sending" } | { kind: "lost"; since: string };

/** The sign as it is drawn: what it says, the moment its time counts from, and the host's own clock at the drawing. */
export interface SignView {
  doing: SignDoing;
  since?: string;
  hostNow?: string;
}

/** A length of time in words: seconds up to a minute, then minutes and seconds, also over an hour. */
export function durationWords(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** The words of the sign for what is going on. */
export function signWords(doing: SignDoing): string {
  if (doing.kind === "starting") return "Starting the agent";
  if (doing.kind === "thinking") return "Thinking";
  if (doing.kind === "step") return doing.open > 1 ? `Running ${doing.open} steps, the latest ${doing.tool}: ${doing.what}` : `Running a step: ${doing.tool}: ${doing.what}`;
  if (doing.kind === "retrying") return `A call to the service failed. Trying again, attempt ${doing.attempt} of ${doing.most}${doing.status === undefined ? "" : ` (status ${doing.status})`}`;
  if (doing.kind === "waiting-for-person") return "Waits for your answer";
  if (doing.kind === "waiting-turn" && doing.behindName === true) return "Waits its turn: another session of its name is before it.";
  if (doing.kind === "waiting-turn") return doing.place === undefined ? "Waits for a free place in the line." : `Waits for a free place: number ${doing.place} in the line.`;
  if (doing.kind === "sending") return "Sending your message";
  if (doing.kind === "lost") return `This page no longer hears from the host, since ${doing.since}`;
  return "";
}

/** The time beside the words: since the last sign of life while something is at work, how long while the session waits for the person, and none otherwise. */
export function signTimeWords(doing: SignDoing, seconds: number): string {
  if (doing.kind === "starting" || doing.kind === "thinking" || doing.kind === "step" || doing.kind === "retrying") return `last sign of life ${durationWords(seconds)} ago`;
  if (doing.kind === "waiting-for-person") return `for ${durationWords(seconds)}`;
  return "";
}

/** Whether the sign moves: only while the agent or the service is at work. */
export function isMoving(doing: SignDoing): boolean {
  return doing.kind === "starting" || doing.kind === "thinking" || doing.kind === "step" || doing.kind === "retrying" || doing.kind === "sending";
}

/** Text made safe to put into the page's markup. */
export function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The sign in markup, nothing when no run is going: the mark, the words and the time, with what the script needs to count on. */
export function drawSign(view: SignView): string {
  const words = signWords(view.doing);
  if (words === "") return "";
  const seconds = view.since === undefined || view.hostNow === undefined ? 0 : (Date.parse(view.hostNow) - Date.parse(view.since)) / 1000;
  const time = signTimeWords(view.doing, seconds);
  const counts = time !== "" && view.since !== undefined && view.hostNow !== undefined ? ` data-since="${escapeText(view.since)}" data-host-now="${escapeText(view.hostNow)}"` : "";
  return `<p class="work-sign" data-kind="${escapeText(view.doing.kind)}"${isMoving(view.doing) ? " data-moving" : ""}${counts}><span class="work-mark" aria-hidden="true"></span><span class="work-words">${escapeText(words)}</span>${time === "" ? "" : ` <span class="work-time muted">${escapeText(time)}</span>`}</p>`;
}

/** The sign at the click on Send: sending, unless the sign of a run is shown, which goes on describing the run the message waits for. */
export function signAtSend(shownKind: string | null): string | undefined {
  return shownKind === null ? drawSign({ doing: { kind: "sending" } }) : undefined;
}

/** After the host answered a message: a refusal takes away the sign the click put there; the host's part decides the rest. */
export function signAfterAnswer(shownKind: string | null, isRefused: boolean): "remove" | "keep" {
  return isRefused && shownKind === "sending" ? "remove" : "keep";
}

/** The time beside the words now: the host's count at the drawing, carried on by the browser's own clock since the drawing came, so a clock that differs counts rightly. */
export function countedTime(kind: string, since: string, hostNow: string, receivedAt: number, browserNow: number): string {
  return signTimeWords({ kind } as SignDoing, (Date.parse(hostNow) - Date.parse(since) + browserNow - receivedAt) / 1000);
}

/** The sign once the stream to the host broke: still, saying since when, by the browser's clock. */
export function lostSign(at: Date): string {
  return drawSign({ doing: { kind: "lost", since: at.toTimeString().slice(0, 8) } });
}

/** What the page does when its stream to the host breaks or comes back. */
export function onStream(event: "error" | "open", isLost: boolean): "lose" | "ask-anew" | "nothing" {
  if (event === "error") return isLost ? "nothing" : "lose";
  return isLost ? "ask-anew" : "nothing";
}

/** The sentence for the status line when what is going on changed: the sign's new words once, and nothing when they stayed or went. */
export function signNews(before: string, after: string): string | undefined {
  return after !== "" && after !== before ? after : undefined;
}

/** Whether a step came on the open page so lately that a tap could still be meant for what stood in its place. */
export function isJustShown(shownAt: number, now: number): boolean {
  return now - shownAt < 1200;
}

/** How far the page moves to show a step that waits: to the step's start, and where the box would then cut through its buttons, on until they are whole. */
export function answerScroll(stepTop: number, buttons: { top: number; bottom: number }, free: number): number {
  const over = buttons.bottom - stepTop - free;
  return stepTop + (over > 0 && over < buttons.bottom - buttons.top ? over + 8 : 0);
}

/** The host speaks every 15 seconds, so this long a silence means the stream is gone. */
export function isSilent(lastHeard: number, now: number): boolean {
  return now - lastHeard > 40000;
}

/** The page's own part: following the session, putting in what the host draws, and sending the buttons. */
const THIN = `
(function () {
  var conversation = document.getElementById("conversation");
  if (!conversation) return;
  var session = conversation.getAttribute("data-session");
  var drawn = placeDrawn(conversation.getAttribute("data-last"));
  var state = document.getElementById("session-top") ? document.getElementById("session-top").getAttribute("data-state") : undefined;
  var baseTitle = document.title;
  var asking = false;
  var again = false;
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var signAt = Date.now();
  var lost = false;

  // When each step's buttons came; those the page was opened with came long ago.
  var shownAt = {};
  var isOpened = false;
  function enable(root) {
    var isHeld = false;
    root.querySelectorAll("button[disabled]").forEach(function (button) {
      if (button.hasAttribute("data-sent")) return;
      var form = button.hasAttribute("data-decision") ? button.closest("form.answer") : null;
      if (form) {
        var step = form.getAttribute("data-step");
        if (shownAt[step] === undefined) shownAt[step] = isOpened ? performance.now() : -Infinity;
        // The steady clock, which no setting of the device moves.
        if (isJustShown(shownAt[step], performance.now())) { isHeld = true; return; }
      }
      button.disabled = false;
    });
    if (isHeld) setTimeout(function () { enable(document); }, 300);
  }
  function atEnd() { return window.innerHeight + window.scrollY >= document.body.scrollHeight - 40; }
  function showAnswer(behavior) {
    var form = document.querySelector("form.answer");
    if (!form) return false;
    var box = document.getElementById("message-form");
    var covers = box && window.getComputedStyle(box).position === "sticky" ? box.offsetHeight : 0;
    var step = form.closest("details, .held") || form;
    window.scrollBy({ top: answerScroll(step.getBoundingClientRect().top, form.querySelector(".actions").getBoundingClientRect(), window.innerHeight - covers), behavior: behavior });
    return true;
  }
  function fromHtml(html) { var holder = document.createElement("template"); holder.innerHTML = html; return holder.content; }
  var handed = {};
  // A part is put in again only when the host draws it otherwise, so what the person is typing stays.
  function replaceById(id, html) {
    if (handed[id] === html) return null;
    handed[id] = html;
    var typed = document.getElementById("message-text") ? document.getElementById("message-text").value : "";
    var present = document.getElementById(id);
    if (present) present.replaceWith(fromHtml(html));
    if (document.getElementById("message-text") && typed !== "") document.getElementById("message-text").value = typed;
    return document.getElementById(id);
  }

  function signElement() { return document.querySelector("#work-sign .work-sign"); }
  function shownKind() { var sign = signElement(); return sign ? sign.getAttribute("data-kind") : null; }
  function wordsShown() { var words = document.querySelector("#work-sign .work-words"); return words ? words.textContent : ""; }
  function tell(before) { var news = signNews(before, wordsShown()); if (news) document.getElementById("work-news").textContent = news; }
  // A sign the page drew itself is replaced by the host's next part whatever it holds.
  function putSign(html) {
    var before = wordsShown();
    document.getElementById("work-sign").innerHTML = html;
    handed["work-sign"] = undefined;
    tell(before);
  }
  function count() {
    var sign = signElement();
    var time = sign && sign.querySelector(".work-time");
    if (lost || !time || !sign.hasAttribute("data-since")) return;
    time.textContent = countedTime(sign.getAttribute("data-kind"), sign.getAttribute("data-since"), sign.getAttribute("data-host-now"), signAt, Date.now());
  }

  function apply(answer) {
    var wasAtEnd = atEnd();
    var before = wordsShown();
    var shown = Array.prototype.map.call(conversation.querySelectorAll("[data-key]"), function (element) { return element.getAttribute("data-key"); });
    var places = placesOf(shown, answer.items);
    answer.items.forEach(function (item, index) {
      var made = fromHtml(item.html);
      if (places[index].put === "replace") {
        var present = conversation.querySelector('[data-key="' + CSS.escape(item.key) + '"]');
        present.replaceWith(made);
      } else conversation.appendChild(made);
    });
    drawn = answer.last;
    conversation.setAttribute("data-last", String(drawn));
    ["session-top", "work-sign", "held-apart", "controls"].forEach(function (id) { var made = replaceById(id, answer[id]); if (made) enable(made); });
    signAt = Date.now();
    lost = false;
    tell(before);
    var mark = document.getElementById("waiting-mark");
    if (mark) mark.remove();
    if (answer.mark) {
      // Under the line that says whose host it is, where there is one.
      var whose = document.querySelector(".host-person");
      if (whose) whose.after(fromHtml(answer.mark));
      else document.querySelector(".wrap").prepend(fromHtml(answer.mark));
    }
    enable(conversation);
    var isNew = isNewlyWaiting(state, answer.state);
    if (isNew) {
      document.getElementById("session-news").textContent = "The session waits for you.";
    }
    document.title = answer.state === "waiting-for-person" ? "Waits for you: " + baseTitle : baseTitle;
    state = answer.state;
    if (wasAtEnd && isNew && showAnswer(still ? "auto" : "smooth")) return;
    if (wasAtEnd && answer.items.some(function (item, index) { return places[index].put === "append"; })) {
      var last = conversation.lastElementChild;
      if (last) last.scrollIntoView({ block: "end", behavior: still ? "auto" : "smooth" });
    }
  }

  function refresh() {
    if (asking) { again = true; return; }
    asking = true;
    var limit = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
    fetch(addressesOf(session, drawn).items, { headers: { accept: "application/json" }, signal: limit })
      .then(function (answer) {
        if (answer.status === 401) window.location.replace("/");
        return answer.ok ? answer.json() : null;
      })
      .then(function (answer) { if (answer) apply(answer); })
      .catch(function () {})
      .then(function () { asking = false; if (again) { again = false; refresh(); } });
  }

  function kept() {
    try { return window.localStorage.getItem(WRITE_PASS.storage); } catch (error) { return null; }
  }

  function say(where, text) {
    var line = where && where.querySelector(".refusal");
    (line || document.getElementById("session-refusal")).textContent = text;
  }

  function send(write, button, where) {
    if (!write || (button && button.hasAttribute("data-sent"))) return;
    if (button) { button.setAttribute("data-sent", ""); button.disabled = true; }
    say(where, "");
    var isMessage = write.address === "/api/session-send";
    var sending = isMessage ? signAtSend(shownKind()) : undefined;
    if (sending !== undefined) putSign(sending);
    function refused() { if (isMessage && signAfterAnswer(shownKind(), true) === "remove") putSign(""); }
    fetch(write.address, { method: "POST", headers: write.headers, body: JSON.stringify(write.body) })
      .then(function (answer) {
        return answer.json().catch(function () { return {}; }).then(function (body) {
          if (!answer.ok) { refused(); say(where, body.error || "The host answered " + answer.status + ": nothing was done."); }
          else if (write.address === "/api/session-send") { document.getElementById("message-text").value = ""; handed.controls = undefined; }
        });
      })
      .catch(function () { refused(); say(where, "The host could not be reached: it may have stopped. Nothing was sent."); })
      .then(function () { if (button) { button.removeAttribute("data-sent"); button.disabled = false; } refresh(); });
  }

  function pickedOf(form) {
    return Array.prototype.map.call(form.querySelectorAll("fieldset.question"), function (fieldset) {
      return {
        question: fieldset.getAttribute("data-question"),
        choices: Array.prototype.map.call(fieldset.querySelectorAll("input:checked"), function (input) { return input.value; }),
        words: fieldset.querySelector('input[type="text"]').value,
      };
    });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("button");
    if (!button) return;
    var form = button.closest("form.answer");
    if (form && button.hasAttribute("data-decision")) {
      send(writeOf(form.getAttribute("data-answer"), session, { step: form.getAttribute("data-step"), decision: button.getAttribute("data-decision"), words: form.querySelector('textarea[name="words"]').value, picked: pickedOf(form) }, kept()), button, form);
    } else if (button.hasAttribute("data-take-back")) {
      send(writeOf("take-back", session, { message: button.getAttribute("data-take-back") }, kept()), button);
    } else if (button.hasAttribute("data-stop")) {
      send(writeOf("stop", session, {}, kept()), button);
    } else if (button.hasAttribute("data-go-on")) {
      send(writeOf("go-on", session, {}, kept()), button);
    }
  });
  document.addEventListener("submit", function (event) {
    if (event.target.id !== "message-form") return;
    event.preventDefault();
    var text = document.getElementById("message-text").value;
    if (text.trim() === "") { say(null, "Write the message first."); return; }
    send(writeOf("send", session, { text: text }, kept()), event.target.querySelector('button[type="submit"]'));
  });

  document.getElementById("needs-script").hidden = true;
  enable(document);
  isOpened = true;
  if (state === "waiting-for-person") document.title = "Waits for you: " + baseTitle;
  var current;
  var heard = Date.now();
  var removed = false;
  // A phone that slept or changed network keeps a stream that looks open and says nothing, so a new one is opened from the place reached.
  function follow() {
    if (removed) return;
    if (current) current.close();
    heard = Date.now();
    var stream = new EventSource(addressesOf(session, drawn).stream);
    current = stream;
    ["line", "state"].forEach(function (kind) { stream.addEventListener(kind, function () { heard = Date.now(); refresh(); }); });
    stream.addEventListener("ping", function () { heard = Date.now(); });
    stream.addEventListener("open", function () { heard = Date.now(); refresh(); });
    stream.addEventListener("error", function () {
      if (onStream("error", lost) === "lose") { putSign(lostSign(new Date())); lost = true; }
      // Closed for good: the host answered and did not give the stream. A device taken off goes to the page for a code.
      if (stream.readyState !== 2 || stream !== current) return;
      fetch(addressesOf(session, drawn).items, { headers: { accept: "application/json" } })
        .then(function (answer) {
          if (answer.status !== 401) return;
          removed = true;
          window.location.replace("/");
        })
        .catch(function () {});
    });
  }
  follow();
  document.addEventListener("visibilitychange", function () { if (!document.hidden) follow(); });
  window.addEventListener("online", follow);
  window.addEventListener("pageshow", function (event) { if (event.persisted) follow(); });
  setInterval(function () { if (!document.hidden && isSilent(heard, Date.now())) follow(); }, 5000);
  if (state === "waiting-for-person") showAnswer("auto");
  // On a phone an answered question opens on its answer: the figures above it would fill the view.
  if (conversation.getAttribute("data-answered") !== null && window.matchMedia && window.matchMedia("(max-width: 640px)").matches) {
    var said = conversation.querySelectorAll(".item.agent");
    if (said.length > 0) said[said.length - 1].scrollIntoView({ block: "start" });
  }
  setInterval(count, 1000);
})();
`;

/** The served file: the pass's names, the functions above as they are, then the page's own part. */
export const SESSION_SCRIPT = `"use strict";
var WRITE_PASS = ${JSON.stringify(WRITE_PASS)};
${[headersOf, writeOf, bodyOf, placeDrawn, addressesOf, placesOf, isNewlyWaiting, durationWords, signWords, signTimeWords, isMoving, escapeText, drawSign, signAtSend, signAfterAnswer, countedTime, lostSign, onStream, signNews, isSilent, isJustShown, answerScroll].map((decide) => decide.toString()).join("\n")}
${THIN}`;
