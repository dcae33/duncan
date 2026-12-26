import { config } from "../config.js";
import type { DrawnPage } from "../dashboard/server.js";
import { page, shown } from "../dashboard/templates.js";
import { type Block, LOOK_WORDS, oneLine, pageAddress, type PageContent, pageOf } from "./page.js";
import { waitingPages } from "./waiting.js";

/**
 * The page of a review in the console: the content of the text form in one column, in the console's
 * style. Every text is written through `shown`, so that nothing of a record becomes markup.
 */

const STYLE = `
.review { max-width: 42rem; margin: 0 auto; overflow-wrap: anywhere; }
.review * { min-width: 0; }
.review .lead { font-size: 1.3rem; line-height: 1.4; margin: 12px 0; }
.review ul { padding-left: 1.2rem; margin: 8px 0; }
.review li { margin: 4px 0; }
.review p { margin: 8px 0; }
.review summary { cursor: pointer; }
.review pre { white-space: pre-wrap; background: var(--code); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; margin: 6px 0; font-size: 0.82rem; }
`;

function htmlOfBlock(block: Block): string {
  if (block.kind === "text") return `<p>${shown(block.text)}</p>`;
  if (block.kind === "code") return `<pre>${block.lines.map(shown).join("\n")}</pre>`;
  const items = block.items.map((item) => {
    const under = (item.under ?? []).map(htmlOfBlock).join("");
    if (block.kind === "marks") return `<li><details><summary>${shown(item.text)}</summary>${under}</details></li>`;
    return `<li>${shown(item.text)}${under}</li>`;
  });
  return `<ul>${items.join("")}</ul>`;
}

export function pageHtml(content: PageContent): string {
  const body = `<main class="review">
<h1>${shown(content.title)}</h1>
${content.lead.map((line) => `<p class="lead">${shown(line)}</p>`).join("\n")}
${content.top.map(htmlOfBlock).join("\n")}
${content.sections.map((section) => `<h2>${shown(section.heading)}</h2>\n${section.blocks.map(htmlOfBlock).join("\n")}`).join("\n")}
</main>`;
  return page(content.title, body, STYLE);
}

async function listPage(rootDir: string): Promise<string> {
  const waiting = await waitingPages(rootDir);
  const items = waiting.map((entry) => `<li><a href="${pageAddress(entry.project, entry.name)}">${shown(oneLine(entry.title))}</a> (project ${shown(entry.project)}): ${shown(LOOK_WORDS[entry.next])}</li>`);
  return page("Reviews", `<main class="review"><h1>Reviews that wait for you</h1>${items.length === 0 ? "<p>None waits.</p>" : `<ul>${items.join("")}</ul>`}</main>`, STYLE);
}

// A name that begins with a dot would leave the records' folder.
const ADDRESS = /^\/reviews(?:\/([A-Za-z0-9_-][A-Za-z0-9._-]*)\/([A-Za-z0-9_-][A-Za-z0-9._-]*))?$/;

/** What the console asks for an address at or below /reviews. */
export async function drawReviewPage(pathname: string): Promise<DrawnPage | undefined> {
  const route = ADDRESS.exec(pathname);
  if (route === null) return undefined;
  const [, project, name] = route;
  if (project === undefined) return { html: await listPage(config.rootDir) };
  const found = await pageOf(config.rootDir, project, name);
  return found === null ? { missing: "Review not found" } : { html: pageHtml(found.content) };
}
