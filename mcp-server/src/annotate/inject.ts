/**
 * Putting the overlay into the page, and into nothing else.
 *
 * Two decisions carry this module. The first is that "is this a document?" is answered from the
 * response's own declared content type and never from the path: a route with no extension is still a
 * document, and a JSON response with a script tag spliced into it is a corrupted API response whose
 * failure looks like the app's bug rather than the proxy's. The second is that the insertion is a
 * pure function over a string, so the awkward cases — no head element, uppercase tags, a fragment
 * with no html element at all — are testable without a socket, which is where they would otherwise
 * only be discovered.
 *
 * Compression is handled here rather than assumed absent, because a dev server that gzips its HTML
 * defeats naive injection silently: the proxy would search compressed bytes for `</head>`, find
 * nothing, and hand the page back looking untouched. Decoding is deliberately all-or-nothing — an
 * encoding this module cannot decode means the response passes through byte-identical rather than
 * being guessed at.
 *
 * What it does not do is parse HTML. Insertion is by position against a handful of tag patterns, so a
 * `</head>` inside a comment or a JavaScript string would be treated as the real one. A parser would
 * fix that and would cost a dependency, a full re-serialisation of someone else's document, and the
 * chance of handing back subtly different markup than the app sent — which is the failure this whole
 * design is shaped to avoid. The limitation is real and stated rather than hidden.
 */

import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/** Content types that are documents. Anything else passes through untouched. */
const HTML_TYPES = ["text/html", "application/xhtml+xml"];

/**
 * Is this response a document the overlay belongs in?
 *
 * Read from the declared type, parameters and all — `text/html; charset=utf-8` is a document and
 * `text/html-ish-thing` is not, so the match is on the media type alone rather than a substring.
 */
export function isHtmlDocument(contentType: string | string[] | undefined): boolean {
  if (contentType === undefined) return false;
  const declared = Array.isArray(contentType) ? contentType[0] : contentType;
  const mediaType = declared.split(";")[0].trim().toLowerCase();
  return HTML_TYPES.includes(mediaType);
}

/**
 * Decode a body far enough to inject into it, or refuse.
 *
 * `null` means "this response cannot be injected into safely" and is the caller's cue to forward the
 * original bytes unchanged. Refusing is the right failure: an unknown encoding passed through is an
 * app that works without an overlay, while an unknown encoding guessed at is an app that is broken.
 */
export function decodeForInjection(body: Buffer, contentEncoding: string | string[] | undefined): string | null {
  const declared = Array.isArray(contentEncoding) ? contentEncoding.join(",") : contentEncoding ?? "";
  const encoding = declared.trim().toLowerCase();

  try {
    if (encoding === "" || encoding === "identity") return body.toString("utf-8");
    if (encoding === "gzip" || encoding === "x-gzip") return gunzipSync(body).toString("utf-8");
    if (encoding === "deflate") return inflateSync(body).toString("utf-8");
    if (encoding === "br") return brotliDecompressSync(body).toString("utf-8");
  } catch {
    // A body that claims an encoding and is not in it is the upstream's problem, not ours to repair.
    return null;
  }
  return null;
}

/** Insertion points, in the order they are tried. Each entry says where the snippet goes relative to its match. */
const INSERTION_POINTS: { pattern: RegExp; placement: "before" | "after" }[] = [
  // The conventional home: last thing in the head, so the app's own head content is untouched and the
  // overlay's script tag is exactly where a reader of view-source would expect to find it.
  { pattern: /<\/head\s*>/i, placement: "before" },
  // A head that was opened and never closed still gives a legal place to be.
  { pattern: /<head(\s[^>]*)?>/i, placement: "after" },
  // No head at all. Servers really do emit this, and browsers really do render it.
  { pattern: /<body(\s[^>]*)?>/i, placement: "after" },
  { pattern: /<\/body\s*>/i, placement: "before" },
  { pattern: /<html(\s[^>]*)?>/i, placement: "after" },
];

/**
 * Insert the overlay snippet into an HTML document.
 *
 * Idempotent by exact match: a snippet already present is not added twice. That matters because a
 * dev server can serve the same document to a page that then fetches itself, and two overlays in one
 * document is two competing selection layers.
 *
 * A string with no recognisable structure — a fragment a framework will graft into a live page — gets
 * the snippet prepended. Prepending is a guess, but it is a guess that runs, and the alternative is
 * silently declining to inject into exactly the app that most needs looking at.
 */
export function injectInto(html: string, snippet: string): string {
  if (snippet === "") return html;
  if (html.includes(snippet)) return html;

  for (const { pattern, placement } of INSERTION_POINTS) {
    const match = pattern.exec(html);
    if (!match) continue;
    const at = placement === "before" ? match.index : match.index + match[0].length;
    return html.slice(0, at) + snippet + html.slice(at);
  }

  return snippet + html;
}
