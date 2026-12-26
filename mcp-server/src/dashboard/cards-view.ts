import { unreadOf, type Card } from "../posture/cards.js";
import { PASS_HEADER, PASS_STORAGE } from "../host/pass.js";
import { esc, shown } from "./templates.js";

/**
 * Card inbox view for the companion server. Renders a milestone's decision
 * cards — open cards as answerable prompts, answered/superseded as read state —
 * honoring the v2/audit/staleness fields (origin, premises, staleness warning).
 * The answer form POSTs to /api/answer-card; the terminal agent picks up the
 * written answer by watching the inbox file. Pure — HTML string in, no IO.
 */

export interface StalenessNote {
  stale: boolean;
  changed: string[];
}

function optionRow(cardId: string, option: { label: string; tradeoff: string }, isRecommended: boolean, isDefault: boolean): string {
  const tags = [isRecommended ? "recommended" : "", isDefault ? "default" : ""].filter(Boolean).join(" · ");
  return `<label class="option">
    <input type="radio" name="answer-${esc(cardId)}" value="${esc(option.label)}">
    <span><b>${shown(option.label)}</b>${tags ? ` <span class="muted">(${esc(tags)})</span>` : ""}<br>
    <span class="muted">${shown(option.tradeoff)}</span></span>
  </label>`;
}

function openCard(card: Card, staleness?: StalenessNote): string {
  const stale = staleness?.stale
    ? `<p class="stale">⚠ Premises changed since this card was filed: ${staleness.changed.map(shown).join(", ")}. Answer knowingly, or supersede and refile.</p>`
    : "";
  const origin = card.origin === "audit" ? ` <span class="pill">audit</span>` : "";
  return `<div class="card" data-card="${esc(card.id)}">
    <h3>${shown(card.id)} <span class="muted">${shown(card.class)}</span>${origin}</h3>
    <p>${shown(card.context)}</p>
    ${stale}
    <form data-card-answer="${esc(card.id)}">
      ${card.options.map((option) => optionRow(card.id, option, option.label === card.recommendation.option, option.label === card.default)).join("")}
      <button type="submit">Answer</button>
    </form>
  </div>`;
}

function settledCard(card: Card): string {
  return `<div class="card settled" data-card="${esc(card.id)}">
    <h3>${shown(card.id)} <span class="muted">${shown(card.status)}</span></h3>
    <p>${shown(card.context)}</p>
    ${card.answer ? `<p><b>Answer:</b> ${shown(card.answer)}${card.answeredBy ? ` <span class="muted">— ${shown(card.answeredBy)}</span>` : ""}</p>` : ""}
  </div>`;
}

const CARD_STYLE = `
:root { --bg:#f7f7f8; --surface:#fff; --border:#e3e3e8; --text:#1a1a1f; --muted:#6b6b76; --accent:#3b5bdb; --warn:#e8590c; --radius:10px; }
@media (prefers-color-scheme: dark){ :root{ --bg:#16161a; --surface:#1e1e24; --border:#2c2c34; --text:#ececf0; --muted:#9a9aa6; --accent:#748ffc; --warn:#ffa94d; } }
*{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:28px 20px}
h1{font-size:1.4rem} h3{font-size:1rem;margin:0 0 6px}
.muted{color:var(--muted);font-size:.85rem} .pill{font-size:.72rem;padding:1px 8px;border-radius:999px;border:1px solid var(--border)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:16px 18px;margin-bottom:14px}
.card.settled{opacity:.75}
.option{display:flex;gap:10px;align-items:flex-start;padding:8px;border:1px solid var(--border);border-radius:8px;margin:6px 0;cursor:pointer}
.stale{color:var(--warn);font-size:.85rem}
button{margin-top:8px;min-height:44px;padding:6px 14px;border:1px solid var(--accent);background:var(--accent);color:#fff;border-radius:8px;cursor:pointer}
`;

const CARD_SCRIPT = `
async function answerCard(event, cardId) {
  event.preventDefault();
  const picked = document.querySelector('input[name="answer-' + cardId + '"]:checked');
  if (!picked) { alert('Pick an option first.'); return false; }
  const headers = { 'content-type': 'application/json' };
  try { const kept = localStorage.getItem(${JSON.stringify(PASS_STORAGE)}); if (kept) headers[${JSON.stringify(PASS_HEADER)}] = kept; } catch (error) {}
  const res = await fetch('/api/answer-card', {
    method: 'POST', headers: headers,
    body: JSON.stringify({ project: PROJECT, milestone: MILESTONE, cardId: cardId, answer: picked.value }),
  });
  if (res.ok) { location.reload(); } else { const e = await res.json(); alert('Error: ' + e.error); }
  return false;
}
document.addEventListener('submit', (event) => {
  const form = event.target.closest('form[data-card-answer]');
  if (form) answerCard(event, form.getAttribute('data-card-answer'));
});
`;

/** Render the milestone's card inbox as a self-contained page. Pure. */
export function renderCardsPage(
  cards: Card[],
  context: { project: string; milestone: string; staleness?: Record<string, StalenessNote> },
): string {
  const open = cards.filter((card) => card.status === "open");
  const settled = cards.filter((card) => card.status !== "open");
  const unread = unreadOf(cards);
  const leftOut = unread === 0 ? "" : `<p class="stale">${unread === 1 ? "1 card of this file could not be read and is" : `${unread} cards of this file could not be read and are`} not shown.</p>`;
  const body = `<div class="wrap">
    <p class="muted"><a href="/${esc(context.project)}.html">← ${shown(context.project)}</a></p>
    <h1>Cards · ${shown(context.milestone)}</h1>
    ${leftOut}
    ${open.length > 0 ? `<h2 class="muted">Open</h2>${open.map((card) => openCard(card, context.staleness?.[card.id])).join("")}` : '<p class="muted">No open cards.</p>'}
    ${settled.length > 0 ? `<h2 class="muted">Answered / superseded</h2>${settled.map(settledCard).join("")}` : ""}
  </div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cards · ${esc(context.milestone)}</title>
<style>${CARD_STYLE}</style>
<script>const PROJECT=${JSON.stringify(context.project)},MILESTONE=${JSON.stringify(context.milestone)};${CARD_SCRIPT}</script>
</head><body>${body}</body></html>`;
}
