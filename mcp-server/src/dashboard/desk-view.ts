import type { DeskSession } from "../host/desk.js";
import type { Reading } from "../host/reading.js";
import { SESSION_TEXT_STYLE } from "./session-text.js";
import { drawItem, SESSION_STYLE } from "./session-view.js";
import { agoOf, SESSIONS_STYLE } from "./sessions-view.js";
import { esc, page, THEME } from "./templates.js";

/**
 * One desk session, a session of this install opened outside the console, drawn by the server through
 * the same reading and drawing as a session of the host, and only to be read: it has no button, no box
 * and no script, and nothing it shows sends anything. Pure: a view in, HTML out.
 */

export interface DeskPageView {
  session: DeskSession;
  reading: Reading;
  hidden: readonly string[];
  now: Date;
}

export const DESK_PAGE_STYLE = SESSIONS_STYLE + SESSION_TEXT_STYLE + SESSION_STYLE;

/** The full text of a desk session's page's style element, for its policy. */
export const deskPageStyleElement = (): string => THEME + DESK_PAGE_STYLE;

/** A desk session's page. Pure. */
export function renderDeskPage(view: DeskPageView): string {
  const context = { hidden: view.hidden, held: new Map() };
  const body = `
    <p class="muted"><a href="/">&larr; Console</a></p>
    <h1>Opened elsewhere</h1>
    <div class="card session-top">
      <p class="line-head"><span class="pill">Read only</span></p>
      <p>This session was opened outside the console, in a terminal, an editor or the vendor's own app. It can only be read here.</p>
      <p class="muted">Started ${esc(agoOf(view.session.startedAt, view.now))}, last changed ${esc(agoOf(view.session.changedAt, view.now))}. It is shown as far as it was written when this page was drawn.</p>
    </div>
    <h2>Conversation</h2>
    <div class="conversation">${view.reading.items.map((item) => drawItem(item, context)).join("")}</div>`;
  return page("Opened elsewhere", body, DESK_PAGE_STYLE);
}
