import { posix } from "node:path";
import type { PageDriftStatus } from "../knowledge/drift.js";
import type { SearchHit } from "../knowledge/search.js";
import { esc, page, shown } from "./templates.js";

/**
 * Knowledge views for the companion server: a project's knowledge index, one page, and search
 * results. Pure, in the manner of the cards and timeline views: a plain view model in, HTML out, on
 * the console's page shell and token theme, with no new colours and no external requests.
 *
 * Everything read from a page is escaped before it is marked up. Page markdown renders through a
 * deliberately small subset (level-two and level-three headings, paragraphs, bullet lists, links,
 * inline code and emphasis); anything else shows as the escaped text it is.
 */

/** A page's drift status, or unknown when drift could not run at all. */
export type KnowledgeStatus = PageDriftStatus | "unknown";

/** Where a project's knowledge lives, which is what page links resolve against. */
export interface KnowledgeContext {
  /** The project slug, as the routes name it. */
  project: string;
  /** The project's title, as its own page shows it. */
  projectTitle: string;
  /** The knowledge directory, repo-relative (domains/it/projects/{slug}/knowledge). */
  knowledgeDir: string;
  /** For a project with shared pages: where each decision lies, repo-relative, by file name. */
  decisions?: ReadonlyMap<string, string>;
}

/** The repository a project's shared pages lie in, and why they are not here when they are not. */
export interface SharedNote {
  repository: string;
  note?: string;
}

export interface TopicRow {
  topic: string;
  title: string;
  answer: string;
  /** The oldest verified date, or null when the page carries no stamp. */
  verified: string | null;
  status: KnowledgeStatus;
  /** False for a page the index does not list. */
  indexed: boolean;
  /** False for an index bullet whose page does not exist. */
  hasPage: boolean;
}

export interface KnowledgeIndexView extends KnowledgeContext {
  /** False when the project has no knowledge base, which renders the empty state. */
  exists: boolean;
  /** The index's paragraph, as markdown. */
  intro: string;
  /** The text after the index's Stack label, as markdown, or null when it has none. */
  stack: string | null;
  topics: TopicRow[];
  /** With shared pages alone: `topics` are the shared ones and `own` the person's. */
  shared?: SharedNote;
  own?: TopicRow[];
  ownKnowledgeDir?: string;
}

export interface StampView {
  repository: string;
  date: string;
  commit: string;
}

export interface StaleCommit {
  sha: string;
  date: string;
  subject: string;
  files: string[];
}

export interface StaleRepository {
  repository: string;
  commits: StaleCommit[];
  /** Every commit that touched the page's paths, of which `commits` lists the newest. */
  commitCount: number;
  /** A shared page in its own repository alone: the sources that are not as the page has them. */
  sources?: string[];
}

export interface PageSectionView {
  heading: string;
  /** The section's markdown lines. */
  lines: string[];
}

export interface KnowledgePageView extends KnowledgeContext {
  topic: string;
  title: string;
  aliases: string[];
  stamps: StampView[];
  status: KnowledgeStatus;
  /** The repositories drift found stale, empty unless the status is stale. */
  stale: StaleRepository[];
  /** The five sections, in order. */
  sections: PageSectionView[];
  /** The connected projects that may be told; absent when there is none. */
  connects?: ConnectionView[];
  /** For a project with shared pages alone: where the pages lie, and this one among them. */
  shared?: SharedNote;
  place?: "shared" | "own";
}

export interface ConnectionView {
  project: string;
  how: string;
  /** Whether the install holds the project, which then has a page of its own. */
  isHeld: boolean;
}

export interface KnowledgeSearchView extends KnowledgeContext {
  query: string;
  hits: SearchHit[];
  shared?: SharedNote;
}

const STATUS_PILLS: Record<KnowledgeStatus, { label: string; tone: string }> = {
  fresh: { label: "Fresh", tone: "done" },
  stale: { label: "Stale", tone: "block" },
  untracked: { label: "Untracked", tone: "pend" },
  unverifiable: { label: "Unverifiable", tone: "pend" },
  unknown: { label: "Freshness unknown", tone: "pend" },
};

/** The status as a pill whose word always carries it, so it never rests on colour alone. */
export function statusPill(status: KnowledgeStatus): string {
  const pill = STATUS_PILLS[status];
  return `<span class="pill ${pill.tone}">${pill.label}</span>`;
}

const STYLE = `
.knowledge { overflow-wrap: anywhere; }
.knowledge code { font-size: 0.88em; }
.knowledge .card > :first-child { margin-top: 0; }
.knowledge .card > :last-child { margin-bottom: 0; }
.knowledge h1 .pill { font-size: 0.8rem; font-weight: normal; vertical-align: middle; }
.scroll { overflow-x: auto; }
.scroll table { min-width: 560px; }
.knowledge th, .knowledge td:nth-child(n+3), .knowledge .pill { white-space: nowrap; overflow-wrap: normal; }
form.search { margin: 16px 0 var(--gap); }
form.search label { display: block; margin-bottom: 6px; }
.search-row { display: flex; gap: 8px; flex-wrap: wrap; }
.search-row input { flex: 1 1 240px; min-width: 0; font: inherit; padding: 6px 10px; color: var(--text);
  background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
.search-row button { font: inherit; padding: 6px 14px; color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
.search-row input:focus-visible, .search-row button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.stale-card { border-color: var(--blocked); }
@media (max-width: 480px) {
  .search-row input, .search-row button { flex-basis: 100%; }
}
`;

/** For a project with shared pages alone: on a phone a row becomes a block, so its state is seen without pushing the table. */
const SHARED_STYLE = `
@media (max-width: 480px) {
  .scroll table { min-width: 0; }
  .scroll thead { display: none; }
  .scroll tr { display: grid; grid-template-columns: 1fr auto; column-gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .scroll td { border-bottom: 0; padding: 2px 0; }
  .scroll td:nth-child(1) { grid-column: 1; grid-row: 1; }
  .scroll td:nth-child(4) { grid-column: 2; grid-row: 1; }
  .scroll td:nth-child(2), .scroll td:nth-child(3) { grid-column: 1 / -1; }
  .scroll .day::before { content: "Verified "; }
}
`;

const styleFor = (shared: SharedNote | undefined): string => (shared === undefined ? STYLE : `${STYLE}${SHARED_STYLE}`);

/** A few words on the states that do not explain themselves, where one of them stands. */
function explained(shared: SharedNote | undefined, isUntracked: boolean, isUnverified: boolean): string {
  if (shared === undefined) return "";
  const words = [...(isUntracked ? ["Untracked: the page names no code, so nothing says when it is outdated."] : []), ...(isUnverified ? ["Unverified: the page carries no date of a check."] : [])];
  return words.length === 0 ? "" : `<p class="muted">${words.join(" ")}</p>`;
}

const ROUTABLE = /^[A-Za-z0-9._-]+$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const SAFE_SCHEME = /^(https?|mailto):/i;
/** `//host`, and `/\host`, which a browser reads the same way: off the box, though no scheme says so. */
const PROTOCOL_RELATIVE = /^\/[/\\]/;

const indexHref = (context: KnowledgeContext): string => `/knowledge/${esc(context.project)}`;
const topicHref = (context: KnowledgeContext, topic: string): string => `/knowledge/${esc(context.project)}/${esc(topic)}`;

/**
 * A link as the console shows it. A page in the same knowledge directory becomes a console link to
 * that topic; a decision or spec shows its repo-relative path, since the console does not serve
 * them; a web or mail link stays as given; a link with any other scheme, or a protocol-relative one
 * that looks local but is not, is text, never an href.
 */
function renderLink(text: string, target: string, context: KnowledgeContext): string {
  if (PROTOCOL_RELATIVE.test(target)) return shown(text);
  if (SCHEME.test(target)) {
    return SAFE_SCHEME.test(target) ? `<a href="${esc(target)}">${shown(text)}</a>` : shown(text);
  }
  const [path] = target.split("#");
  if (path === "" || target.startsWith("/")) return `<a href="${esc(target)}">${shown(text)}</a>`;

  const resolved = posix.normalize(posix.join(context.knowledgeDir, path));
  const projectDir = posix.dirname(context.knowledgeDir);
  if (posix.dirname(resolved) === context.knowledgeDir && resolved.endsWith(".md")) {
    const stem = posix.basename(resolved, ".md");
    if (stem === "INDEX") return `<a href="${indexHref(context)}">${shown(text)}</a>`;
    if (ROUTABLE.test(stem) && !stem.startsWith("_")) return `<a href="${topicHref(context, stem)}">${shown(text)}</a>`;
  }
  const under = posix.relative(projectDir, resolved);
  if (/^(decisions|specs)\//.test(under)) {
    // A decision may lie in the other place than the page that links it.
    const lies = under.startsWith("decisions/") ? context.decisions?.get(under.slice("decisions/".length)) : undefined;
    return `${shown(text)} <span class="muted">(<code>${shown(lies ?? resolved)}</code>)</span>`;
  }
  return `<a href="${esc(target)}">${shown(text)}</a>`;
}

const INLINE = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![A-Za-z0-9])_([^_\s][^_]*)_(?![A-Za-z0-9])/g;

/** One line of markdown, inline only: code, links and emphasis marked up, everything else escaped. */
export function renderInline(text: string, context: KnowledgeContext): string {
  let html = "";
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    html += shown(text.slice(at, match.index));
    const [, code, linkText, linkTarget, strong, strongUnderscore, emphasis, emphasisUnderscore] = match;
    if (code !== undefined) html += `<code>${shown(code)}</code>`;
    else if (linkText !== undefined) html += renderLink(linkText, linkTarget, context);
    else if (strong !== undefined || strongUnderscore !== undefined) html += `<strong>${shown(strong ?? strongUnderscore)}</strong>`;
    else html += `<em>${shown(emphasis ?? emphasisUnderscore)}</em>`;
    at = match.index + match[0].length;
  }
  return html + shown(text.slice(at));
}

const BULLET = /^\s*[-*+]\s+(.*)$/;
const HEADING = /^(##|###)\s+(.+?)\s*#*\s*$/;

/**
 * A block of markdown in the console's subset. Bullets (nested ones flattened) make a list, an
 * indented line continues the bullet above it, a blank line ends a paragraph, and a level-two or
 * level-three heading is a heading. Every other line is paragraph text, escaped as written.
 */
export function renderMarkdown(lines: string[], context: KnowledgeContext): string {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let items: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length > 0) blocks.push(`<p>${renderInline(paragraph.join(" "), context)}</p>`);
    paragraph = [];
  };
  const flushList = (): void => {
    if (items.length > 0) blocks.push(`<ul class="plain">${items.map((item) => `<li>${renderInline(item, context)}</li>`).join("")}</ul>`);
    items = [];
  };

  for (const line of lines) {
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    if (line.trim() === "") {
      flushParagraph();
      flushList();
    } else if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1] === "##" ? "h2" : "h3";
      blocks.push(`<${level}>${renderInline(heading[2], context)}</${level}>`);
    } else if (bullet) {
      flushParagraph();
      items.push(bullet[1].trim());
    } else if (items.length > 0 && /^\s+\S/.test(line)) {
      items[items.length - 1] = `${items[items.length - 1]} ${line.trim()}`;
    } else {
      flushList();
      paragraph.push(line.trim());
    }
  }
  flushParagraph();
  flushList();
  return blocks.join("");
}

function searchForm(context: KnowledgeContext, query = ""): string {
  return `<form class="search" method="get" action="${indexHref(context)}" role="search">
    <label for="knowledge-q">Search the knowledge base</label>
    <div class="search-row">
      <input type="search" id="knowledge-q" name="q" value="${esc(query)}">
      <button type="submit">Search</button>
    </div>
  </form>`;
}

function topicRow(row: TopicRow, context: KnowledgeContext, isShared: boolean): string {
  const verified = row.verified === null ? "Unverified" : isShared ? `<span class="day">${shown(row.verified)}</span>` : shown(row.verified);
  const title = row.hasPage ? `<a href="${topicHref(context, row.topic)}">${shown(row.title)}</a>` : shown(row.title);
  const flag = !row.indexed ? ` <span class="muted">Not in index</span>` : !row.hasPage ? ` <span class="muted">No page</span>` : "";
  return `<tr>
      <td>${title}${flag}</td>
      <td>${row.answer === "" ? '<span class="muted">—</span>' : renderInline(row.answer, context)}</td>
      <td class="muted">${verified}</td>
      <td>${row.hasPage ? statusPill(row.status) : ""}</td>
    </tr>`;
}

const noteLine = ({ note }: SharedNote): string => (note === undefined ? "" : `<p class="muted">${shown(note)}</p>`);

/** The line above the pages of a project that keeps them in the repository of its code. */
export function sharedLineHtml(shared: SharedNote | undefined, what = "These pages lie", them = "them"): string {
  if (shared === undefined) return "";
  return `<p class="muted">${what} in the repository <code>codebases/${shown(shared.repository)}</code>, in docs/project/. Everybody who can read the repository reads ${them}, and so do colleagues who read a copy of ${them}.</p>${noteLine(shared)}`;
}

const topicsTable = (rows: TopicRow[], context: KnowledgeContext, shared?: SharedNote): string => `<div class="card scroll"><table>
      <thead><tr><th>Topic</th><th>Answer</th><th>Verified</th><th>Status</th></tr></thead>
      <tbody>${rows.map((row) => topicRow(row, context, shared !== undefined)).join("")}</tbody>
    </table></div>${explained(shared, rows.some((row) => row.hasPage && row.status === "untracked"), rows.some((row) => row.verified === null))}`;

/** A project's knowledge index: its paragraph, Stack line, search box and every topic. Pure. */
export function renderKnowledgeIndexPage(view: KnowledgeIndexView): string {
  const heading = `<p class="muted"><a href="/${esc(view.project)}.html">← ${shown(view.projectTitle)}</a></p>
    <h1>${shown(view.projectTitle)} knowledge base</h1>`;
  if (!view.exists) {
    return page(
      `${view.projectTitle} knowledge base`,
      `<div class="knowledge">${heading}
    <p>This project has no knowledge base yet. The steward's maintain mode builds one.</p></div>`,
      STYLE,
    );
  }
  const own = view.own ?? [];
  const body = `<div class="knowledge">${heading}${sharedLineHtml(view.shared)}
    ${view.intro === "" ? "" : `<p>${renderInline(view.intro, view)}</p>`}
    ${view.stack === null ? "" : `<p><strong>Stack:</strong> ${renderInline(view.stack, view)}</p>`}
    ${searchForm(view)}
    <h2>Topics</h2>
    ${view.topics.length === 0 ? '<p class="muted">The index lists no topics.</p>' : topicsTable(view.topics, view, view.shared)}${own.length === 0 ? "" : `
    <h2>Your own pages</h2>
    ${topicsTable(own, { ...view, knowledgeDir: view.ownKnowledgeDir ?? view.knowledgeDir }, view.shared)}`}
  </div>`;
  return page(`${view.projectTitle} knowledge base`, body, styleFor(view.shared));
}

function staleCommit(commit: StaleCommit): string {
  const files = commit.files.length > 0 ? ` <span class="muted">${commit.files.map((file) => `<code>${shown(file)}</code>`).join(", ")}</span>` : "";
  return `<li><code>${shown(commit.sha.slice(0, 7))}</code> <span class="muted">${shown(commit.date)}</span> ${shown(commit.subject)}${files}</li>`;
}

/** The stale card: what changed in the described code since the page was verified. */
function staleCard(stale: StaleRepository[]): string {
  const named = stale.length > 1;
  const groups = stale
    .map((repository) => {
      const more = repository.commitCount - repository.commits.length;
      const sources = repository.sources ?? [];
      const hasSteps = repository.commits.length > 0;
      const differing = sources.length === 0 ? "" : `<p class="muted">These sources are not as the page has them:</p>
      <ul class="plain">${sources.map((source) => `<li><code>${shown(source)}</code></li>`).join("")}</ul>${hasSteps ? '<p class="muted">Steps that changed them:</p>' : ""}`;
      const steps = sources.length > 0 && !hasSteps ? "" : `<ul class="plain">${repository.commits.map(staleCommit).join("")}</ul>`;
      return `${named ? `<p class="muted">${shown(repository.repository)}</p>` : ""}
      ${differing}${steps}
      ${more > 0 ? `<p class="muted">${more} more ${more === 1 ? "commit" : "commits"} not listed.</p>` : ""}`;
    })
    .join("");
  return `<div class="card stale-card">
    <p>${statusPill("stale")} Changed since verification:</p>
    ${groups}
  </div>`;
}

function stampsLine(stamps: StampView[]): string {
  if (stamps.length === 0) return '<p class="muted">Unverified</p>';
  return `<p class="muted">Verified ${stamps
    .map((stamp) => `${shown(stamp.repository)} ${shown(stamp.date)} at <code>${shown(stamp.commit.slice(0, 7))}</code>`)
    .join(" · ")}</p>`;
}

/** The words are what the page says of another project, so they show as text, never as markdown. */
function connectionsSection(connects: ConnectionView[] = []): string {
  if (connects.length === 0) return "";
  const items = connects.map(({ project, how, isHeld }) => {
    const name = isHeld && ROUTABLE.test(project) ? `<a href="/${esc(project)}.html">${shown(project)}</a>` : shown(project);
    return `<li>${name}: ${shown(how)}</li>`;
  });
  return `<h2>Connected projects</h2>
    <div class="card"><ul class="plain">${items.join("")}</ul></div>`;
}

/** One knowledge page: heading, aliases, stamps, the stale card when drift says so, the five sections, the connected projects. Pure. */
export function renderKnowledgePage(view: KnowledgePageView): string {
  const sections = view.sections
    .map((section) => {
      const content = renderMarkdown(section.lines, view);
      return `<h2>${shown(section.heading)}</h2>
    <div class="card">${content === "" ? '<p class="muted">Nothing recorded yet.</p>' : content}</div>`;
    })
    .join("");
  const placed = view.place === "own" ? '<p class="muted">This page is your own: it lies in your workspace, not in the repository.</p>' : sharedLineHtml(view.shared, "This page lies", "it");
  const body = `<div class="knowledge">
    <p class="muted"><a href="${indexHref(view)}">← knowledge base</a></p>
    <h1>${shown(view.title)} ${statusPill(view.status)}</h1>${placed}
    ${view.aliases.length > 0 ? `<p class="muted">Also called: ${view.aliases.map(shown).join(", ")}</p>` : ""}
    ${stampsLine(view.stamps)}${explained(view.shared, view.status === "untracked", view.stamps.length === 0)}
    ${view.status === "stale" && view.stale.length > 0 ? staleCard(view.stale) : ""}
    ${sections}${connectionsSection(view.connects)}
  </div>`;
  return page(`${view.title} · ${view.projectTitle}`, body, styleFor(view.shared));
}

const hitConnections = ({ connects = [] }: SearchHit): string =>
  connects.length === 0 ? "" : `<p class="muted">Connected projects: ${connects.map(({ project, how }) => `${shown(project)}: ${shown(how)}`).join(" · ")}</p>`;

function searchHit(hit: SearchHit, context: KnowledgeContext): string {
  const lines = hit.lines
    .map((line) => `<li><span class="muted">${shown(line.section)}:</span> ${renderInline(line.text, context)}</li>`)
    .join("");
  const placed = `${hit.own ? '<p class="muted">Your own page</p>' : ""}${hit.moved === undefined ? "" : `<p class="muted">${shown(hit.moved)}</p>`}`;
  return `<div class="card">
    <h3><a href="${topicHref(context, hit.topic)}">${shown(hit.title)}</a></h3>
    <p class="muted">${hit.verified === "unverified" ? "Unverified" : `Verified ${shown(hit.verified)}`}</p>${placed}
    ${lines === "" ? "" : `<ul class="plain">${lines}</ul>`}${hitConnections(hit)}
  </div>`;
}

/** Search results: the form prefilled, then one card per hit, or the ask-the-steward empty state. Pure. */
export function renderKnowledgeSearchPage(view: KnowledgeSearchView): string {
  const asked = view.query.trim() !== "";
  const results = !asked
    ? ""
    : view.hits.length > 0
      ? view.hits.map((hit) => searchHit(hit, view)).join("")
      : `<p>No page answers "${shown(view.query)}". Ask the steward: it will answer from code and record a gap.</p>`;
  const body = `<div class="knowledge">
    <p class="muted"><a href="${indexHref(view)}">← knowledge base</a></p>
    <h1>Search ${shown(view.projectTitle)} knowledge base</h1>${sharedLineHtml(view.shared)}
    ${searchForm(view, view.query)}
    ${results}${explained(view.shared, false, view.hits.some((hit) => hit.verified === "unverified"))}
  </div>`;
  return page(`Search · ${view.projectTitle} knowledge base`, body, styleFor(view.shared));
}
