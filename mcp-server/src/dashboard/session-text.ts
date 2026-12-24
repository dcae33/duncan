import { createHash } from "node:crypto";
import { hideCredential } from "../models/credential.js";
import { esc } from "./templates.js";

/**
 * The one place that draws what comes from a session. Everything is escaped first, and only this
 * module's own elements are put around it, so nothing a session wrote becomes an element, an attribute
 * or an address the browser acts on. What the agent says is read for the plain marks agents write
 * (headings, lists, tables, code, emphasis, links); what the reader does not know stays the text it was.
 * Everything else from a session, a step's input, a tool's answer, a file's content and a file's name,
 * is shown as plain text, whole, never read for marks. The credentials the host knows are hidden in all
 * of it, as the starter hides them in a session's output.
 */

/** The rules of what this module draws, on the theme's tokens. */
export const SESSION_TEXT_STYLE = `
.said { overflow-wrap: break-word; min-width: 0; }
.said > :first-child { margin-top: 0; }
.said > :last-child { margin-bottom: 0; }
.said p, .said ul, .said ol, .said blockquote { margin: 0 0 10px; }
.said h3, .said h4, .said h5, .said h6 { margin: 14px 0 6px; font-size: 1rem; }
.said h3 { font-size: 1.08rem; }
.said blockquote { padding-left: 12px; color: var(--muted); }
.said hr { border: 0; border-top: 1px solid var(--border); margin: 12px 0; }
.said code { font: 0.86rem/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--code); border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; }
.scroll { overflow-x: auto; max-width: 100%; margin: 0 0 10px; }
.scroll table { width: auto; min-width: 100%; }
pre.code, pre.text-box { margin: 0 0 10px; padding: 10px 12px; background: var(--code); border: 1px solid var(--border);
  border-radius: 8px; overflow-x: auto; max-width: 100%; font: 0.84rem/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
pre.code code { background: none; border: 0; padding: 0; }
pre.text-box { white-space: pre-wrap; overflow-wrap: anywhere; }
.leads-to { color: var(--muted); font-size: 0.85rem; overflow-wrap: anywhere; }
`;

/** Every credential the host knows replaced, before anything else is done with the text. */
export function hideKnown(text: string, hidden: readonly string[] = []): string {
  return hidden.filter((secret) => secret !== "").reduce(hideCredential, text);
}

/** Signs a page draws as nothing or that turn the order of the text around them, but for the joiner inside an emoji. */
const UNSEEN = /(?!(?<=\p{Extended_Pictographic}[\u{fe0f}\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic}))(?![\n\t])[\p{C}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/gu;

/** What a session wrote with every unseen sign shown by its number: taken out, the page would still say something other than what runs. */
function seen(text: string, hidden: readonly string[]): string {
  return hideKnown(text, hidden)
    .replace(/\r\n/g, "\n")
    .replace(UNSEEN, (sign) => `\u27e8U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}\u27e9`);
}

/** Text from a session on one line, such as a file's name or what a step was about. */
export function textLine(text: string, hidden: readonly string[] = []): string {
  return `<span class="text-line">${esc(seen(text, hidden))}</span>`;
}

/** Text from a session in its own box, whole, as the characters it is. */
export function textBox(text: string, hidden: readonly string[] = []): string {
  return `<pre class="text-box">${esc(seen(text, hidden))}</pre>`;
}

/** A plain web address and nothing else: any other kind stays text. */
function webAddress(address: string): string | undefined {
  if (!/^https?:\/\/[^\s<>"'`\\]+$/i.test(address)) return undefined;
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*/g;

/** One line of what the agent said: code, links and strong words read, everything else escaped. */
function inline(text: string): string {
  let drawn = "";
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    drawn += esc(text.slice(from, match.index));
    from = (match.index ?? 0) + match[0].length;
    const [whole, code, words, address, strong] = match;
    if (code !== undefined) drawn += `<code>${esc(code)}</code>`;
    else if (strong !== undefined) drawn += `<strong>${esc(strong)}</strong>`;
    else {
      const href = webAddress(String(address));
      // The address is said beside the words, so the two cannot differ unseen; the other site is told nothing of this one.
      drawn += href === undefined ? esc(whole) : `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(String(words))}</a> <span class="leads-to">(${esc(href)})</span>`;
    }
  }
  return drawn + esc(text.slice(from));
}

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,9}[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

const isBlockStart = (line: string, next: string | undefined): boolean =>
  FENCE.test(line) || HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line) || QUOTE.test(line) || RULE.test(line) || (TABLE_ROW.test(line) && next !== undefined && TABLE_RULE.test(next));

/** What the agent said, with its headings, lists, tables and code drawn, and nothing it wrote able to act. */
export function agentText(text: string, hidden: readonly string[] = []): string {
  const lines = seen(text, hidden).split("\n");
  const blocks: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    if (FENCE.test(line)) {
      const fence = String(FENCE.exec(line)?.[1]);
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith(fence)) code.push(lines[index++]);
      index += 1;
      blocks.push(`<pre class="code"><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const level = Math.min(6, heading[1].length + 2);
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push("<hr>");
      index += 1;
      continue;
    }
    if (TABLE_ROW.test(line) && index + 1 < lines.length && TABLE_RULE.test(lines[index + 1])) {
      const head = cellsOf(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && TABLE_ROW.test(lines[index])) rows.push(cellsOf(lines[index++]));
      blocks.push(
        `<div class="scroll"><table><thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    const list = BULLET.test(line) ? { tag: "ul", mark: BULLET } : NUMBERED.test(line) ? { tag: "ol", mark: NUMBERED } : undefined;
    if (list !== undefined) {
      const entries: string[] = [];
      while (index < lines.length && list.mark.test(lines[index])) entries.push(String(list.mark.exec(lines[index++])?.[1]));
      blocks.push(`<${list.tag}>${entries.map((entry) => `<li>${inline(entry)}</li>`).join("")}</${list.tag}>`);
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index])) quoted.push(String(QUOTE.exec(lines[index++])?.[1]));
      blocks.push(`<blockquote>${quoted.map(inline).join("<br>")}</blockquote>`);
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() !== "" && (paragraph.length === 0 || !isBlockStart(lines[index], lines[index + 1]))) paragraph.push(lines[index++]);
    blocks.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
  }
  return `<div class="said">${blocks.join("")}</div>`;
}

/**
 * The policy a page of sessions is sent with: it loads and runs only what the host serves, sends only
 * to the host, holds nothing from elsewhere and cannot be shown inside another page. Its one inline
 * style is allowed by its hash, so a style a session wrote, were one ever drawn, would not apply.
 */
export function sessionPagePolicy(style: string): string {
  const styleHash = createHash("sha256").update(style, "utf-8").digest("base64");
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'sha256-${styleHash}'`,
    "connect-src 'self'",
    "img-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A bar of a project's tally, the one inline style a page of the console has; nothing else is ever allowed by its hash. */
const BAR_STYLE = / style="(width:\d+(?:\.\d+)?%;background:var\(--[a-z]+\))"/g;

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf-8").digest("base64")}'`;

/**
 * The policy of every other page of the console, made for the page as drawn without a change to its
 * bytes: the style and scripts of its head, which the console wrote, and the bars. The body holds text
 * from files and sessions, so nothing there is allowed by being found.
 */
export function consolePagePolicy(html: string, options: { search?: boolean } = {}): string {
  const head = html.slice(0, Math.max(0, html.indexOf("</head>")));
  const styles = [...head.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => hashOf(match[1]));
  const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => hashOf(match[1]));
  const bars = [...new Set([...html.matchAll(BAR_STYLE)].map((match) => hashOf(match[1])))];
  return [
    "default-src 'none'",
    ["script-src 'self'", ...scripts].join(" "),
    ["style-src", ...styles, ...(bars.length === 0 ? [] : ["'unsafe-hashes'", ...bars])].join(" "),
    "connect-src 'self'",
    "img-src 'none'",
    `form-action ${options.search === true ? "'self'" : "'none'"}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The headers a page of sessions is sent with, its policy among them. */
export function sessionPageHeaders(style: string): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": sessionPagePolicy(style),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };
}
