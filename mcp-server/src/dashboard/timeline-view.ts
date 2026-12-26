import type { TimelineView, TimelineEntry } from "../activity/timeline.js";
import { esc, shown } from "./templates.js";

/**
 * Timeline page render for the companion server — a milestone's derived
 * decision timeline plus the three clocks, self-contained and neutral-themed.
 * Pure: the view model in, HTML out. Fills the timeline placeholder the
 * milestone page reserved; it renders the same view the `timeline` CLI command
 * prints, so terminal and browser agree.
 */

function minutes(ms: number): string {
  if (ms <= 0) return "0m";
  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h ${totalMinutes % 60}m`;
}

function entryRow(entry: TimelineEntry): string {
  const time = entry.ts.slice(11, 16); // HH:MM
  const detail = entry.detail ? ` <span class="muted">${shown(entry.detail)}</span>` : "";
  const ref = entry.ref ? ` <span class="ref">${shown(entry.ref)}</span>` : "";
  return `<li>
    <span class="time">${shown(time)}</span>
    <span class="label">${shown(entry.label)}${ref}${detail}</span>
  </li>`;
}

const STYLE = `
:root{--bg:#f7f7f8;--surface:#fff;--border:#e3e3e8;--text:#1a1a1f;--muted:#6b6b76;--accent:#3b5bdb;--radius:10px}
@media (prefers-color-scheme:dark){:root{--bg:#16161a;--surface:#1e1e24;--border:#2c2c34;--text:#ececf0;--muted:#9a9aa6;--accent:#748ffc}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:28px 20px}
h1{font-size:1.4rem;margin:0 0 4px}h2{font-size:1.05rem;margin:24px 0 10px}
.muted{color:var(--muted);font-size:.85rem}
.clocks{display:flex;gap:24px;flex-wrap:wrap;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:16px 18px}
.clocks b{font-size:1.3rem;display:block}
ul.timeline{list-style:none;margin:0;padding:0}
ul.timeline li{display:flex;gap:14px;padding:7px 0;border-bottom:1px solid var(--border)}
.time{color:var(--muted);font-variant-numeric:tabular-nums;min-width:44px}
.ref{color:var(--accent);font-size:.85rem}
`;

/** Render the timeline page for a project + milestone. Pure. */
export function renderTimelinePage(
  view: TimelineView,
  context: { project: string; milestone: string },
): string {
  const { active, attention, elapsed } = view.clocks;
  const landed = elapsed.filter((entry) => entry.elapsedMs !== undefined).length;
  const body = `<div class="wrap">
    <p class="muted"><a href="/${esc(context.project)}.html">← ${shown(context.project)}</a></p>
    <h1>Timeline · ${shown(context.milestone)}</h1>
    <p class="muted">${view.basis.events} events · ${view.basis.windows} windows · ${view.basis.idleGapMinutes}m idle threshold${view.basis.corrections > 0 ? ` · ${view.basis.corrections} correction(s) applied` : ""}</p>

    <div class="clocks">
      <div><b>${minutes(active.totalMs)}</b><span class="muted">active (effort)</span></div>
      <div><b>${landed}</b><span class="muted">tasks landed (elapsed)</span></div>
      <div><b>${attention.humanSignals}/${attention.agentTurns}</b><span class="muted">human signals / agent turns</span></div>
    </div>

    <h2>Decision timeline</h2>
    ${view.entries.length > 0 ? `<ul class="timeline">${view.entries.map(entryRow).join("")}</ul>` : '<p class="muted">No events yet for this milestone.</p>'}
  </div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Timeline · ${esc(context.milestone)}</title>
<style>${STYLE}</style>
</head><body>${body}</body></html>`;
}
