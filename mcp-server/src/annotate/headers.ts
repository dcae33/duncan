/**
 * Response headers on the way back through the proxy.
 *
 * This is the security-relevant part of the proxy and it is kept in its own module for that reason:
 * it should be short enough to read in one sitting and obvious enough to audit without tracing a
 * request through a socket. Everything it does is a pure transformation of one header bag into
 * another, so what it permits is a matter of reading it rather than of running it.
 *
 * It has two jobs. The smaller one is arithmetic: injection changes the body, so an encoding claim
 * and a length claim that described the upstream's body now contradict the one being sent, and a
 * contradiction between headers and body is the kind of bug that surfaces three layers away as a
 * truncated page.
 *
 * The larger one is the content policy. A strict `Content-Security-Policy` is what stopped the
 * rejected mechanism — an extension cannot argue with the page's policy — and owning the response is
 * exactly what lets this one proceed: the policy is rewritten in transit so the overlay's own script
 * and its own fetch are permitted.
 *
 * WHY THIS IS DEFENSIBLE, AND WHERE IT STOPS BEING SO. Both ends here are local development
 * processes on one machine: a dev server the operator started and a proxy the operator started, bound
 * to 127.0.0.1, talking to a browser the operator is sitting in front of. Weakening a policy between
 * those two is a debugging affordance. It is NOT a pattern, and nothing resembling it may go anywhere
 * near a deployed environment, a shared host, or a build that ships. If this file is ever read while
 * looking for "how do we get past CSP in production", the answer is that you do not.
 *
 * It relaxes rather than deletes wherever the difference is expressible. An app whose policy is
 * removed entirely is an app being debugged under conditions less like production than they need to
 * be — the operator would stop seeing the violations that matter while looking at the ones that do
 * not. So the additions are the narrowest set the overlay actually needs, and directives the overlay
 * does not touch (`img-src`, `font-src`, `frame-ancestors`, `sandbox`) are left exactly as they were.
 */

import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";

/**
 * Headers that describe a single hop rather than the message (RFC 7230 §6.1). Relayed onward they
 * make the proxy claim a transfer encoding or an upgrade it is not performing.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * What the overlay needs, per directive, and nothing beyond it.
 *
 * `'self'` because the script and the mark POST are both served by the proxy that served the page, so
 * they are same-origin by construction. `'unsafe-inline'` for styles because the overlay's stylesheet
 * lives in its shadow root and its geometry is set through inline style properties, both of which a
 * strict `style-src` blocks; for scripts because a page whose policy is nonce-based will not
 * recognise a tag the proxy inserted, and the alternative is reading the app's nonce out of its own
 * policy and reusing it, which is a worse thing to teach this file to do.
 */
const OVERLAY_SOURCES: Record<string, string[]> = {
  "script-src": ["'self'", "'unsafe-inline'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "connect-src": ["'self'"],
};

interface Directive {
  name: string;
  sources: string[];
}

function parsePolicy(policy: string): Directive[] {
  return policy
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const tokens = part.split(/\s+/);
      return { name: tokens[0].toLowerCase(), sources: tokens.slice(1) };
    });
}

function serialisePolicy(directives: Directive[]): string {
  return directives.map((directive) => [directive.name, ...directive.sources].join(" ")).join("; ");
}

/**
 * Add what the overlay needs to one directive's source list.
 *
 * `'none'` is handled separately because it is not a source among others: the grammar says it must
 * stand alone, so "add 'self' to 'none'" produces a policy the browser discards rather than a
 * loosened one. `'strict-dynamic'` is removed from `script-src` for the mirror-image reason — where
 * it appears, host and keyword sources are ignored entirely, so leaving it in would make the whole
 * relaxation silently inert. Removing it is the one deletion here, and it is narrow and named.
 */
function relaxDirective(sources: string[], needed: string[]): string[] {
  const kept = sources.filter((source) => source !== "'none'" && source !== "'strict-dynamic'");
  const merged = [...kept];
  for (const source of needed) {
    if (!merged.includes(source)) merged.push(source);
  }
  return merged;
}

/**
 * Rewrite one policy so the overlay can run under it.
 *
 * A directive the policy does not name is governed by `default-src`, so the relaxation materialises
 * it from `default-src` plus what the overlay needs rather than loosening `default-src` itself —
 * broadening the fallback would quietly relax every directive that inherits from it, including the
 * ones about images, frames and form targets that have nothing to do with an overlay.
 *
 * A directive that is neither named nor covered by a `default-src` is unrestricted already, and
 * inventing one for it would be tightening the app's policy in the name of relaxing it.
 */
export function relaxContentSecurityPolicy(policy: string): string {
  const directives = parsePolicy(policy);
  const defaultSrc = directives.find((directive) => directive.name === "default-src");

  for (const [name, needed] of Object.entries(OVERLAY_SOURCES)) {
    const existing = directives.find((directive) => directive.name === name);
    if (existing) {
      existing.sources = relaxDirective(existing.sources, needed);
    } else if (defaultSrc) {
      directives.push({ name, sources: relaxDirective(defaultSrc.sources, needed) });
    }
  }

  return serialisePolicy(directives);
}

export interface HeaderRewrite {
  /**
   * Byte length of the body actually being sent, when injection replaced the upstream's.
   *
   * Absent means the body is going out as it arrived and its claims still describe it.
   */
  readonly injectedByteLength?: number;
}

/**
 * The headers to send to the browser.
 *
 * When a body was injected into, it goes out decoded: the proxy decompressed the document to find its
 * insertion point, and re-compressing it would buy a few kilobytes on a loopback connection at the
 * cost of a second place for the encoding claim to go wrong. So `content-encoding` is dropped rather
 * than recomputed, and `content-length` is set from the bytes actually written — including when the
 * upstream sent none because it was streaming, since the proxy has the whole body by then and a
 * declared length is better than an implied one.
 */
export function rewriteHeaders(headers: IncomingHttpHeaders, rewrite: HeaderRewrite = {}): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }

  if (rewrite.injectedByteLength !== undefined) {
    delete out["content-encoding"];
    out["content-length"] = String(rewrite.injectedByteLength);
  }

  // Only an existing policy is rewritten. An app that sends none gets none invented for it: a proxy
  // that added a policy would be tightening someone else's app while claiming to be transparent, and
  // the first symptom would be a resource that loaded fine until the proxy was switched on.
  //
  // The report-only variant is left exactly as it is. It blocks nothing — it reports — so relaxing it
  // would remove signal the operator may be reading, and refusing to touch it costs the overlay
  // nothing but some console noise about itself.
  for (const name of Object.keys(out)) {
    if (name.toLowerCase() !== "content-security-policy") continue;
    const value = out[name];
    // Multiple policies are enforced as an intersection, so every one of them has to be relaxed or
    // the strictest surviving copy still blocks the overlay.
    out[name] = Array.isArray(value)
      ? value.map((policy) => relaxContentSecurityPolicy(String(policy)))
      : relaxContentSecurityPolicy(String(value));
  }

  return out;
}
