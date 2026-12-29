import type { DashboardModel, ProjectView, MilestoneView, TaskTally } from "./model.js";
import type { WaitingPlan } from "../tasks/waiting.js";
import { textLine } from "./session-text.js";
import { sharedLineHtml } from "./knowledge-view.js";

/**
 * Dashboard template layer — render model in, self-contained HTML out.
 *
 * No filesystem or CLI coupling: every function takes the plain render model and
 * returns an HTML string, so the tier-2 live server drives the same templates
 * from live reads. Pages are self-contained (inline CSS, no external requests,
 * file://-openable) and carry a neutral default token theme — no org branding.
 * The theme is a single :root token block a downstream override can restyle.
 */

/** Neutral default tokens + layout. Light and dark aware; no org branding. */
export const THEME = `
:root {
  --bg: #f7f7f8; --surface: #ffffff; --border: #e3e3e8; --text: #1a1a1f;
  --muted: #6b6b76; --accent: #3b5bdb; --done: #2f9e44; --progress: #1971c2;
  --pending: #868e96; --blocked: #e03131; --radius: 10px; --gap: 16px;
  --soft: #eef1fd; --code: #fbfbfc; --add: #e9f7ec; --addw: #b9e8c4; --addt: #1f7a35;
  --del: #fdeeee; --delw: #f9cccc; --delt: #b92c2c;
  --key: #7a3fb5; --str: #17706a; --com: #73737f; --num: #a1500a;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #16161a; --surface: #1e1e24; --border: #2c2c34; --text: #ececf0;
    --muted: #9a9aa6; --accent: #748ffc; --done: #51cf66; --progress: #4dabf7;
    --pending: #868e96; --blocked: #ff6b6b;
    --soft: #262b42; --code: #1a1a20; --add: #17301d; --addw: #245c33; --addt: #6fdc8a;
    --del: #371c1e; --delw: #6b2b2f; --delt: #ff9c9c;
    --key: #cda5ff; --str: #7bdcd2; --com: #8b8b98; --num: #ffb86b;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.wrap { max-width: 1000px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { font-size: 1.7rem; margin: 0 0 4px; }
h2 { font-size: 1.15rem; margin: 28px 0 12px; }
h3 { font-size: 1rem; margin: 0 0 6px; }
.muted { color: var(--muted); font-size: 0.85rem; }
.card { background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 18px 20px; margin-bottom: var(--gap); }
.grid { display: grid; gap: var(--gap); grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
.tally { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 6px; font-size: 0.82rem; }
.pill { padding: 1px 8px; border-radius: 999px; background: var(--bg); border: 1px solid var(--border); }
.pill.done { color: var(--done); } .pill.prog { color: var(--progress); }
.pill.pend { color: var(--pending); } .pill.block { color: var(--blocked); }
.bar { height: 6px; border-radius: 999px; background: var(--bg); overflow: hidden; display: flex; margin-top: 8px; }
.bar > span { display: block; height: 100%; }
.totals { display: flex; gap: 24px; flex-wrap: wrap; margin: 8px 0 4px; }
.totals b { font-size: 1.4rem; display: block; }
table { border-collapse: collapse; width: 100%; font-size: 0.88rem; }
td, th { text-align: left; padding: 5px 10px; border-bottom: 1px solid var(--border); }
pre.summary { white-space: pre-wrap; font: inherit; color: var(--text); margin: 0; }
ul.plain { margin: 6px 0; padding-left: 18px; }
`;

/** HTML-escape a value for safe interpolation into text/attributes. */
export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A text from a file or an agent as HTML to be read, every sign nobody can see shown by its number as on a session's page. Never for a value sent back or an address. */
export function shown(text: string): string {
  // The span is the session page's own, and a line end of Windows cut in two is no sign to show.
  return textLine(text.replace(/\r(?=\n|$)/g, "")).replace(/^<span class="text-line">|<\/span>$/g, "");
}

/** The same as plain characters, for what is taken apart before it is escaped. */
export const asShown = (text: string): string => shown(text).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** The page shell every console page shares. `style` adds rules for one view's own elements, on the same tokens; `head` adds elements to the head, such as a policy. */
export function page(title: string, body: string, style = "", head = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${head}
<style>${THEME}${style}</style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`;
}

/** The sessions that wait for the person, as the mark at a page's top tells them. */
export interface WaitingSessions {
  count: number;
  /** The one that has waited longest, which the mark leads to. */
  oldest: string;
  /** On the page of a session that waits itself: the step it waits with. The count and the oldest are then those of the others. */
  here?: string;
}

/** The mark a page of the host carries at its top while a session waits for the person; nothing when none does. Drawn with the classes every page has. */
export function waitingMark(waiting: WaitingSessions | undefined): string {
  if (waiting?.here !== undefined) {
    const others = waiting.count === 0 ? "" : ` <a href="/sessions/${esc(waiting.oldest)}">${waiting.count === 1 ? "Another one waits too" : `${waiting.count} others wait too`}</a>`;
    return `<p class="card" id="waiting-mark" role="status"><b>This session waits for you.</b> <a href="#step-${esc(waiting.here)}">Go to it</a>${others}</p>`;
  }
  if (waiting === undefined || waiting.count === 0) return "";
  const said = waiting.count === 1 ? "A session waits for you." : `${waiting.count} sessions wait for you.`;
  const link = waiting.count === 1 ? "Open it" : "Open the one that has waited longest";
  return `<p class="card" id="waiting-mark" role="status"><b>${said}</b> <a href="/sessions/${esc(waiting.oldest)}">${link}</a></p>`;
}

/** A page with what a caller hands in for its top, put first in its content; a page handed nothing is the page as drawn, to the character. */
export function withTop(html: string, top: string): string {
  if (top === "") return html;
  const wrap = '<div class="wrap">';
  const at = html.indexOf(wrap);
  if (at >= 0) return html.slice(0, at + wrap.length) + top + html.slice(at + wrap.length);
  const body = html.indexOf("<body>");
  return body < 0 ? html : html.slice(0, body + 6) + top + html.slice(body + 6);
}

/** The rules of the line that says whose host it is, on the colours every page has. The second keeps a back link under it as large as one at a page's top. */
export const PERSON_STYLE = `
.host-person { margin: 0 0 8px; color: var(--muted); font-size: 0.85rem; overflow-wrap: anywhere; }
.host-person + p.muted a { display: inline-flex; align-items: center; min-height: 44px; }
`;

/** The line at a page's top that says whose host it is. */
export const personLine = (name: string): string => `<p class="host-person">Host of ${esc(name)}</p>`;

/** A drawn page with the name at the end of its tab's title and the rules of its line; a host that names nobody leaves it as drawn. */
export function withPerson(html: string, name: string | undefined): string {
  if (name === undefined) return html;
  return html.replace("</title>", () => ` · ${esc(name)}</title>`).replace("</style>", () => `${PERSON_STYLE}</style>`);
}

function tallyBar(tally: TaskTally): string {
  if (tally.total === 0) return "";
  const pct = (n: number) => `${(n / tally.total) * 100}%`;
  const seg = (n: number, color: string) => (n > 0 ? `<span style="width:${pct(n)};background:${color}"></span>` : "");
  return `<div class="bar">${seg(tally.done, "var(--done)")}${seg(tally.inProgress, "var(--progress)")}${seg(tally.blocked, "var(--blocked)")}${seg(tally.superseded, "var(--muted)")}${seg(tally.pending, "var(--pending)")}</div>`;
}

/**
 * One milestone's card. The conditional pills share an interpolation point rather than
 * taking a line each: a line of its own emits its indentation whether or not the pill
 * renders, which would change every page that has nothing to show there.
 */
function milestoneCard(milestone: MilestoneView): string {
  const t = milestone.tally;
  return `<div class="card">
    <h3>${shown(milestone.name)} <span class="muted">${shown(milestone.status)}</span></h3>
    <div class="tally">
      <span class="pill done">${t.done} done</span>
      <span class="pill prog">${t.inProgress} in progress</span>
      <span class="pill pend">${t.pending} pending</span>
      ${t.blocked > 0 ? `<span class="pill block">${t.blocked} blocked</span>` : ""}${t.superseded > 0 ? `<span class="pill muted">${t.superseded} superseded</span>` : ""}
      <span class="muted">of ${t.total}</span>
    </div>
    ${tallyBar(t)}
  </div>`;
}

/** The plans whose looks wait for the person, each look with what to open and what to see there; nothing when none waits. */
function waitingLooksSection(plans: readonly WaitingPlan[]): string {
  if (plans.length === 0) return "";
  return `
    <h2>Waiting for your look</h2>${plans
      .map(
        (plan) => `<div class="card">
      <h3>${shown(plan.milestone)} <span class="muted">built ${shown(plan.builtAt.slice(0, 10))}</span></h3>
      <p class="muted">Every proof of this plan passed. Each part below is for your own eye; your yes makes the plan done.</p>
      <ul class="plain">${plan.looks.map((look) => `<li>${shown(look.outcome)}<br><span class="muted">Open</span> <code>${shown(look.open)}</code> <span class="muted">and see</span> ${shown(look.see)}</li>`).join("")}</ul>
    </div>`,
      )
      .join("")}`;
}

function sharedPagesHtml(shared: ProjectView["sharedPages"]): string {
  if (shared === undefined) return "";
  if ("fault" in shared) return `<p class="muted">${shown(shared.fault)}</p>`;
  return sharedLineHtml(shared, "Knowledge pages, and the decisions marked shared, lie");
}

/** The per-project page. Pure. */
export function renderProjectPage(project: ProjectView): string {
  const milestones = [...project.active, ...project.readyToComplete];
  const body = `
    <p class="muted"><a href="index.html">← portfolio</a></p>
    <h1>${shown(project.title)}</h1>${project.workspace !== undefined ? `
    <p class="muted">Workspace: ${shown(project.workspace)}</p>` : ""}
    <p>${shown(project.context)}</p>${project.hasKnowledge ? `
    <p><a href="/knowledge/${esc(project.slug)}">Knowledge base</a></p>` : ""}${sharedPagesHtml(project.sharedPages)}${(project.whatChanged ?? []).length > 0 ? `
    <h2>What changed</h2><table><tbody>${(project.whatChanged ?? [])
      .map((entry) => `<tr><td class="muted">${shown(entry.date)}</td><td><a href="/what-changed/${esc(project.slug)}/${esc(entry.name)}">${shown(entry.title)}</a></td><td class="muted">${entry.files} ${entry.files === 1 ? "file" : "files"}</td></tr>`)
      .join("")}</tbody></table>` : ""}${waitingLooksSection(project.waitingLooks ?? [])}

    <h2>Milestones${project.completedCount > 0 ? ` <span class="muted">(${project.completedCount} completed)</span>` : ""}</h2>
    ${milestones.length > 0 ? milestones.map(milestoneCard).join("") : '<p class="muted">No active milestones.</p>'}
    ${project.plannedNotStarted.length > 0 ? `<p class="muted">Planned, not started: ${project.plannedNotStarted.map(shown).join(", ")}</p>` : ""}

    ${project.decisions.length > 0 ? `<h2>Decisions</h2><table><tbody>${project.decisions
      .map((d) => `<tr><td class="muted">${shown(d.date)}</td><td>${shown(d.title)}${d.shared ? ' <span class="muted">shared</span>' : ""}</td></tr>`)
      .join("")}</tbody></table>` : ""}

    ${project.ledger.length > 0 ? `<h2>History ledger</h2><table>
      <thead><tr><th>Milestone</th><th>Completed</th><th>Tasks</th></tr></thead>
      <tbody>${project.ledger
        .map((l) => `<tr><td>${shown(l.name)}</td><td class="muted">${shown(l.completed)}</td><td>${l.taskCount}</td></tr>`)
        .join("")}</tbody></table>` : ""}

    ${project.summary ? `<h2>Summary</h2><div class="card"><pre class="summary">${shown(project.summary)}</pre></div>` : ""}
  `;
  return page(project.title, body);
}

/** The portfolio index page. Pure. */
export function renderPortfolioPage(model: DashboardModel): string {
  return page("Portfolio", portfolioBody(model));
}

/** The portfolio's body, which the host's first page draws below its sessions. Pure. */
export function portfolioBody(model: DashboardModel): string {
  const t = model.totals;
  return `
    <h1>Portfolio</h1>
    <p class="muted">Generated ${shown(model.generatedAt)} · read-only snapshot</p>
    <div class="card totals">
      <div><b>${t.projects}</b><span class="muted">projects</span></div>
      <div><b>${t.activeMilestones}</b><span class="muted">active milestones</span></div>
      <div><b>${t.completedMilestones}</b><span class="muted">completed</span></div>
      <div><b>${t.openTasks}</b><span class="muted">open tasks</span></div>
    </div>
    <h2>Projects</h2>
    <div class="grid">
      ${model.projects
        .map(
          (project) => `<a class="card" href="${esc(project.slug)}.html">
            <h3>${shown(project.title)}${project.workspace !== undefined ? ` <span class="muted">${shown(project.workspace)}</span>` : ""}</h3>
            <p class="muted">${shown(project.context || "—")}</p>
            <div class="tally">
              <span class="pill">${project.active.length} active</span>
              <span class="pill done">${project.completedCount} done</span>
            </div>
          </a>`,
        )
        .join("")}
    </div>`;
}

/** Render the whole model into a filename → HTML map. Pure. */
export function renderDashboard(model: DashboardModel): Record<string, string> {
  const pages: Record<string, string> = { "index.html": renderPortfolioPage(model) };
  // The static snapshot has no knowledge routes to link to; only the companion server serves them.
  for (const project of model.projects) {
    pages[`${project.slug}.html`] = renderProjectPage({ ...project, hasKnowledge: false, whatChanged: [] });
  }
  return pages;
}
