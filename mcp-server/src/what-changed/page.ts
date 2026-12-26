import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { asShown, esc, page, shown, THEME } from "../dashboard/templates.js";
import type { Change, ChangedFile, ChangeLine } from "../utils/repository-change.js";
import type { Given, GivenPiece } from "./input.js";
import { pieceView } from "./input.js";
import { pageScript } from "./page-script.js";
import { PAGE_STYLE } from "./page-style.js";
import { colourLines, type Piece } from "./syntax.js";
import { markWords, type Stretch } from "./words.js";

export const MOST_CHANGED_LINES_DRAWN = 2000;
const CONTEXT_LINES = 6;

export interface EditorTarget {
  folder: string;
  path: string;
  line: number | null;
  removed: boolean;
}

export interface PageOptions {
  /** The address that opens a file in the editor, or null for none. */
  editorLink?: (target: EditorTarget) => string | null;
  /** The page's own script, which the policy allows by hash; the empty text leaves the page without one. */
  script?: string;
}

const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock|Pipfile\.lock|go\.sum)$|\.lock$/;
const GENERATED_FILE = /\.min\.(js|css)$|\.map$|\.generated\.|(^|\/)(dist|build|coverage|node_modules|generated)\//;
const ENVIRONMENT_FILE = /(^|\/)\.env(\.[^/]*)?$|\.env$/;
const KEY_FILE = /(^|\/)(id_rsa|id_dsa|id_ecdsa|id_ed25519)$|\.(pem|key|p12|pfx|ppk|keystore|jks)$/;

/** Why a file is listed and not drawn, or null when it is drawn. */
export function notDrawnReason(file: ChangedFile): string | null {
  if (ENVIRONMENT_FILE.test(file.path)) return "environment file, never shown";
  const opening = file.lines[0]?.text ?? "";
  if (KEY_FILE.test(file.path) || (opening.startsWith("-----BEGIN ") && opening.includes("PRIVATE KEY"))) return "private key, never shown";
  if (file.binary) return "binary file";
  if (LOCK_FILE.test(file.path)) return "lock file";
  if (GENERATED_FILE.test(file.path)) return "generated or minified file";
  if (file.added + file.removed > MOST_CHANGED_LINES_DRAWN) return `more than ${MOST_CHANGED_LINES_DRAWN} changed lines`;
  return null;
}

const TESTS = /(^|\/)(__tests__|__mocks__|tests?|spec)\/|\.(test|spec)\.[a-z]+$/;
const DOCS = /\.(md|mdx|rst|txt)$|(^|\/)docs\//;
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|sh|bash|zsh|css|scss|html|htm|vue|svelte|go|rs|java|kt|rb|php|c|h|cpp|cs|swift|sql)$/;

const GROUPS: Array<{ name: string; test: (path: string) => boolean; open: boolean }> = [
  { name: "Code", test: (path) => !TESTS.test(path) && !DOCS.test(path) && CODE.test(path), open: true },
  { name: "Tests", test: (path) => TESTS.test(path), open: true },
  { name: "Docs", test: (path) => !TESTS.test(path) && DOCS.test(path), open: false },
  { name: "The rest", test: () => true, open: false },
];

export function totalsOf(changes: Change[]): { files: number; added: number; removed: number } {
  const files = changes.flatMap((change) => change.files);
  return { files: files.length, added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) };
}

const count = (number: number, word: string): string => `${number} ${word}${number === 1 ? "" : "s"}`;

function prose(text: string): string {
  return shown(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

const CLASS_OF_KIND: Record<string, string> = { comment: "com", string: "str", keyword: "key", number: "num" };

function spans(pieces: Piece[], marks: Stretch[]): string {
  let html = "";
  let offset = 0;
  let next = 0;
  for (const piece of pieces) {
    const end = offset + piece.text.length;
    for (let cursor = offset; cursor < end; ) {
      while (next < marks.length && marks[next][1] <= cursor) next++;
      const marked = next < marks.length && marks[next][0] <= cursor;
      const limit = Math.min(end, marked ? marks[next][1] : next < marks.length ? marks[next][0] : end);
      const text = esc(piece.text.slice(cursor - offset, limit - offset));
      const classes = [CLASS_OF_KIND[piece.kind], marked ? "w" : ""].filter(Boolean).join(" ");
      html += classes === "" ? text : `<span class="${classes}">${text}</span>`;
      cursor = limit;
    }
    offset = end;
  }
  return html;
}

interface Painted {
  pieces: Piece[][];
  marks: Stretch[][];
}

const SIGN: Record<ChangeLine["kind"], string> = { added: "+", removed: "−", unchanged: "" };
const ROW_CLASS: Record<ChangeLine["kind"], string> = { added: "add", removed: "del", unchanged: "ctx" };

function row(painted: Painted, index: number, line: ChangeLine, number: number | null, note?: string): string {
  const text = spans(painted.pieces[index], painted.marks[index]);
  return `<div class="ln ${ROW_CLASS[line.kind]}"><span class="no">${number ?? ""}</span><span class="sg">${SIGN[line.kind]}</span><span class="tx">${text}</span></div>${note === undefined ? "" : `<div class="note"><i>${prose(note)}</i></div>`}`;
}

function sizeOf(file: ChangedFile): number {
  return file.added + file.removed;
}

const figures = (file: ChangedFile): string => `<ins>+${file.added}</ins> <del>−${file.removed}</del>`;

interface Entry {
  repository: number;
  folder: string;
  file: ChangedFile;
  anchor: string;
  reason: string | null;
}

function nameOf(file: ChangedFile): string {
  return file.earlierPath === null ? file.path : `${file.earlierPath} → ${file.path}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("base64");
}

/** The whole page: the outcome, the map of the files, the stops, and every file in full. */
export function renderChangePage(given: Given, changes: Change[], options: PageOptions = {}): string {
  const entries: Entry[] = changes.flatMap((change, repository) =>
    change.files.map((file, at) => ({ repository, folder: change.folder, file, anchor: `f${repository}-${at}`, reason: notDrawnReason(file) })),
  );
  const entryOf = (piece: GivenPiece): Entry => {
    const repository = piece.repository === undefined ? 0 : changes.findIndex((change) => resolve(change.folder) === resolve(piece.repository!));
    return entries.find((entry) => entry.repository === Math.max(0, repository) && entry.file.path === piece.file)!;
  };
  const painting = new Map<ChangedFile, Painted>();
  const paint = (file: ChangedFile): Painted => {
    let painted = painting.get(file);
    if (painted === undefined) {
      // Each line is read whole, before colours and marks cut it into pieces.
      const lines = file.lines.map((line) => ({ ...line, text: asShown(line.text) }));
      painted = { pieces: colourLines(file.path, lines), marks: markWords(lines) };
      painting.set(file, painted);
    }
    return painted;
  };
  const link = (entry: Entry, line: number | null): string | null =>
    options.editorLink?.({ folder: entry.folder, path: entry.file.path, line, removed: entry.file.status === "deleted" }) ?? null;
  const several = changes.length > 1;
  const stopsOf = (entry: Entry): number[] =>
    given.stops.map((stop, at) => (stop.code.some((piece) => entryOf(piece) === entry) ? at + 1 : 0)).filter((number) => number > 0);
  const largest = Math.max(1, ...entries.map((entry) => sizeOf(entry.file)));
  const widths = new Set<number>();
  const width = (size: number): string => {
    const percent = Math.round((100 * size) / largest);
    widths.add(percent);
    return `u${percent}`;
  };

  const taken = new Set<Entry>();
  const map = GROUPS.map((group) => {
    const members = entries.filter((entry) => !taken.has(entry) && group.test(entry.file.path)).sort((left, right) => sizeOf(right.file) - sizeOf(left.file));
    members.forEach((entry) => taken.add(entry));
    if (members.length === 0) return "";
    const rows = members
      .map((entry) => {
        const path = entry.file.path;
        const slash = path.lastIndexOf("/") + 1;
        const folderName = path.slice(0, slash).replace(/\/$/, "") || "top folder";
        const where = `${several ? `${entry.folder.slice(entry.folder.lastIndexOf("/") + 1)}: ` : ""}${folderName}`;
        const reason = entry.reason === null ? "" : ` · ${entry.reason}, not drawn`;
        const stops = stopsOf(entry).map((number) => `<em>${number}</em>`).join("");
        return `<a class="mf" href="#${entry.anchor}"><span class="mn"><b>${shown(path.slice(slash))}</b><small>${shown(where)}${shown(reason)}</small></span><span class="ms">${stops}</span><span class="mb"><u class="${width(entry.file.added)}"></u><s class="${width(entry.file.removed)}"></s></span><span class="mc">${figures(entry.file)}</span></a>`;
      })
      .join("");
    return `<details class="mg"${group.open ? " open" : ""}><summary>${group.name}<span>${count(members.length, "file")}</span></summary>${rows}</details>`;
  }).join("");

  const pieceFigure = (piece: GivenPiece): string => {
    const entry = entryOf(piece);
    const caption = (line: number | null): string => {
      const label = `${shown(entry.file.path.split("/").pop() ?? entry.file.path)}${line === null ? "" : `<span>line ${line}</span>`}`;
      const href = link(entry, line);
      return href === null
        ? `<span class="open" title="${shown(entry.file.path)}">${label}</span>`
        : `<a href="${esc(href)}" title="Open in VS Code: ${shown(entry.file.path)}">${label}</a>`;
    };
    const whole = `<a class="all" href="#${entry.anchor}">Whole file</a>`;
    if (entry.reason !== null) {
      return `<figure><figcaption>${caption(null)}${whole}</figcaption><p class="more"><b>Not shown.</b> This is a ${esc(entry.reason)}.</p></figure>`;
    }
    const view = pieceView(entry.file, piece.from, piece.to);
    const painted = paint(entry.file);
    const notes = new Map((piece.notes ?? []).map((note) => [note.line, note.say]));
    const rows = view.lines
      .map((line, at) => {
        const number = view.numberOf(line);
        return row(painted, view.indices[at], line, number, line.kind === "removed" || number === null ? undefined : notes.get(number));
      })
      .join("");
    const first = view.lines.map(view.numberOf).find((number) => number !== null) ?? piece.from;
    const hidden = sizeOf(entry.file) - view.changedShown;
    const left = hidden > 0
      ? `<p class="more"><b>${count(hidden, "changed line")} not shown.</b>${piece.leftOut === undefined ? "" : ` ${prose(piece.leftOut)}`}</p>`
      : `<p class="more">Every changed line of this file is shown.</p>`;
    return `<figure><figcaption>${caption(first)}${whole}</figcaption><div class="code">${rows}</div>${left}</figure>`;
  };

  const stops = given.stops
    .map(
      (stop, at) =>
        `<section class="stop" id="s${at + 1}"><h2><span>${at + 1}</span>${prose(stop.title)}</h2><dl><div><dt>Before</dt><dd>${prose(stop.before)}</dd></div><div><dt>Now</dt><dd>${prose(stop.now)}</dd></div></dl>${stop.code.map(pieceFigure).join("")}</section>`,
    )
    .join("");

  const fullFile = (entry: Entry): string => {
    const { file } = entry;
    const href = file.status === "deleted" ? null : link(entry, null);
    const head = `<b>${shown(nameOf(file))}</b><span class="mc">${figures(file)}</span>`;
    if (entry.reason !== null) {
      return `<div class="full" id="${entry.anchor}"><div class="sum">${head}</div><p class="more">Not drawn: ${esc(entry.reason)}.</p></div>`;
    }
    const painted = paint(file);
    const near = new Set<number>();
    file.lines.forEach((line, at) => {
      if (line.kind === "unchanged") return;
      for (let spot = Math.max(0, at - CONTEXT_LINES); spot <= Math.min(file.lines.length - 1, at + CONTEXT_LINES); spot++) near.add(spot);
    });
    let rows = "";
    let skipped = 0;
    file.lines.forEach((line, at) => {
      if (!near.has(at)) {
        skipped++;
        return;
      }
      if (skipped > 0) rows += `<div class="gap">${count(skipped, "unchanged line")}</div>`;
      skipped = 0;
      rows += row(painted, at, line, line.kind === "removed" ? null : (file.status === "deleted" ? line.before : line.after));
    });
    if (skipped > 0) rows += `<div class="gap">${count(skipped, "unchanged line")}</div>`;
    const open = href === null ? "" : `<p><a href="${esc(href)}">Open in VS Code</a></p>`;
    return `<details class="full" id="${entry.anchor}"><summary>${head}</summary>${open}<div class="code">${rows}</div></details>`;
  };

  const totals = totalsOf(changes);
  const tag = `What changed in ${shown(given.project)} · ${count(totals.files, "file")} changed · +${totals.added} −${totals.removed}`;
  const dots = given.stops.map((stop, at) => `<a href="#s${at + 1}" title="${shown(stop.title)}">${at + 1}</a>`).join("");
  const script = options.script ?? pageScript(`what-changed:${given.project}:${given.name}`);
  const body = `<p class="tag">${tag}</p><h1>${prose(given.title)}</h1><p class="lead">${prose(given.lead)}</p>
<nav aria-label="Stops">${dots}<p aria-live="polite"></p></nav>
<h3>Where the change is</h3>${map}
${stops}
<h3>Every file, in full</h3>${entries.map(fullFile).join("")}${script === "" ? "" : `<script>${script}</script>`}`;

  const style = PAGE_STYLE + [...widths].sort((left, right) => left - right).map((percent) => `.u${percent}{width:${percent}%}`).join("");
  const policy = `default-src 'none'; style-src 'sha256-${sha256(THEME + style)}'; script-src ${script === "" ? "'none'" : `'sha256-${sha256(script)}'`}; base-uri 'none'; form-action 'none'`;
  const head = `\n<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  return page(`What changed in ${given.project}`, body, style, head);
}
