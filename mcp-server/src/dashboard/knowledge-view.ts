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
  if (/^(decisions|specs)\//.test(posix.relative(projectDir, resolved))) {
    return `${shown(text)} <span class="muted">(<code>${shown(resolved)}</code>)</span>`;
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

const verifiedText = (date: string | null): string => (date === null ? "Unverified" : shown(date));

function topicRow(row: TopicRow, context: KnowledgeContext): string {
  const title = row.hasPage ? `<a href="${topicHref(context, row.topic)}">${shown(row.title)}</a>` : shown(row.title);
  const flag = !row.indexed ? ` <span class="muted">Not in index</span>` : !row.hasPage ? ` <span class="muted">No page</span>` : "";
  return `<tr>
      <td>${title}${flag}</td>
      <td>${row.answer === "" ? '<span class="muted">—</span>' : renderInline(row.answer, context)}</td>
      <td class="muted">${verifiedText(row.verified)}</td>
      <td>${row.hasPage ? statusPill(row.status) : ""}</td>
    </tr>`;
}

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
  const body = `<div class="knowledge">${heading}
    ${view.intro === "" ? "" : `<p>${renderInline(view.intro, view)}</p>`}
    ${view.stack === null ? "" : `<p><strong>Stack:</strong> ${renderInline(view.stack, view)}</p>`}
    ${searchForm(view)}
    <h2>Topics</h2>
    ${view.topics.length === 0 ? '<p class="muted">The index lists no topics.</p>' : `<div class="card scroll"><table>
      <thead><tr><th>Topic</th><th>Answer</th><th>Verified</th><th>Status</th></tr></thead>
      <tbody>${view.topics.map((row) => topicRow(row, view)).join("")}</tbody>
    </table></div>`}
  </div>`;
  return page(`${view.projectTitle} knowledge base`, body, STYLE);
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
      return `${named ? `<p class="muted">${shown(repository.repository)}</p>` : ""}
      <ul class="plain">${repository.commits.map(staleCommit).join("")}</ul>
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
  const body = `<div class="knowledge">
    <p class="muted"><a href="${indexHref(view)}">← knowledge base</a></p>
    <h1>${shown(view.title)} ${statusPill(view.status)}</h1>
    ${view.aliases.length > 0 ? `<p class="muted">Also called: ${view.aliases.map(shown).join(", ")}</p>` : ""}
    ${stampsLine(view.stamps)}
    ${view.status === "stale" && view.stale.length > 0 ? staleCard(view.stale) : ""}
    ${sections}${connectionsSection(view.connects)}
  </div>`;
  return page(`${view.title} · ${view.projectTitle}`, body, STYLE);
}

const hitConnections = ({ connects = [] }: SearchHit): string =>
  connects.length === 0 ? "" : `<p class="muted">Connected projects: ${connects.map(({ project, how }) => `${shown(project)}: ${shown(how)}`).join(" · ")}</p>`;

function searchHit(hit: SearchHit, context: KnowledgeContext): string {
  const lines = hit.lines
    .map((line) => `<li><span class="muted">${shown(line.section)}:</span> ${renderInline(line.text, context)}</li>`)
    .join("");
  return `<div class="card">
    <h3><a href="${topicHref(context, hit.topic)}">${shown(hit.title)}</a></h3>
    <p class="muted">${hit.verified === "unverified" ? "Unverified" : `Verified ${shown(hit.verified)}`}</p>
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
    <h1>Search ${shown(view.projectTitle)} knowledge base</h1>
    ${searchForm(view, view.query)}
    ${results}
  </div>`;
  return page(`Search · ${view.projectTitle} knowledge base`, body, STYLE);
}
