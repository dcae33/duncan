import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The pass that makes one browser the person's. At its start the host makes a secret and the two
 * values of the pass from the system's randomness and keeps them in its process alone: never in a
 * file, the environment, a record or a log. The secret is printed once, in the link of the host's
 * terminal, and the link opens once: a secret read later from a scrollback or a transcript opens
 * nothing. Opening it answers one small page that sets the first value in a cookie the page's scripts
 * cannot read and hands the second to the host's own script, which keeps it in the browser's storage
 * for the console's own address with its port and goes on to the first page. A write needs both: the
 * cookie goes to every server of the machine whatever its port, the second value to none but the
 * console, which only its own pages can read and send. Being on the same machine is not enough to act
 * for the person; having opened the link is. A host started again makes new values, so a browser
 * holding the old ones is refused until the host's new link is opened.
 */

export const PASS_LINK_PATH = "/open";
export const PASS_COOKIE = "duncan-host-pass";
/** The header a page's script sends the second value in, and the name the browser keeps it under for this address. */
export const PASS_HEADER = "x-duncan-host-pass";
export const PASS_STORAGE = "duncan-host-pass";
/** The script the link's page runs, served by the host beside the pages' own. */
export const PASS_SCRIPT_PATH = "/scripts/open.js";
const SECRET_PARAMETER = "secret";
const RANDOM_BYTES = 32;
/** Thirty days: long enough that a person seldom needs a new link, and a host started again ends it anyway. */
const COOKIE_SECONDS = 30 * 24 * 60 * 60;

/** What a refusal says to a browser without the pass. */
export const NOT_THE_PERSONS_BROWSER = "This browser is not the one the host was opened in: open the link the host printed in its terminal.";
/** What the link says when it is opened a second time. */
export const LINK_OPENED_ALREADY = "This link was opened already and opens nothing again: start the host again in your terminal for a new link.";

/** The script the link's page runs: it keeps the second value for this address, then goes to the first page in place of the link in the history. */
export const PASS_SCRIPT = `"use strict";
(function () {
  var element = document.currentScript;
  try {
    window.localStorage.setItem(${JSON.stringify(PASS_STORAGE)}, element.getAttribute("data-pass"));
  } finally {
    window.location.replace("/");
  }
})();
`;

/** The link's page runs the host's script and nothing else, loads nothing from elsewhere and cannot be shown inside another page. */
const LINK_PAGE_POLICY = ["default-src 'none'", "script-src 'self'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"].join("; ");

export interface HostPass {
  /** The link that carries the secret, for the host to print once. */
  link: (address: string) => string;
  /** Whether the request carries this host's pass: its cookie and its header, both. */
  carries: (request: IncomingMessage) => boolean;
  /** Answer a request for the link and say true, or say false for any other address. */
  answerLink: (request: IncomingMessage, response: ServerResponse) => boolean;
}

/** Compared through their digests, so the time taken says nothing of how much of a guess was right, nor of the length. */
export function isSame(given: string, kept: string): boolean {
  const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(kept));
}

function cookieOf(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

function linkPage(second: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Duncan</title></head>
<body><script src="${PASS_SCRIPT_PATH}" data-pass="${second}"></script>
<noscript><p>The console's buttons need scripts. Turn them on for this address, then start the host again in your terminal and open its new link.</p></noscript>
</body></html>
`;
}

export function makeHostPass(): HostPass {
  const secret = randomBytes(RANDOM_BYTES).toString("base64url");
  const pass = randomBytes(RANDOM_BYTES).toString("base64url");
  const second = randomBytes(RANDOM_BYTES).toString("base64url");
  let opened = false;

  const carries = (request: IncomingMessage): boolean => {
    const cookie = cookieOf(request, PASS_COOKIE);
    const header = request.headers[PASS_HEADER];
    // Both are compared whatever the first answers, so the time taken does not say which one was wrong.
    const cookieIsRight = isSame(cookie ?? "", pass);
    const headerIsRight = isSame(typeof header === "string" ? header : "", second);
    return cookie !== undefined && typeof header === "string" && cookieIsRight && headerIsRight;
  };

  const answerLink = (request: IncomingMessage, response: ServerResponse): boolean => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== PASS_LINK_PATH) return false;
    const given = url.searchParams.get(SECRET_PARAMETER);
    const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
    if (request.method !== "GET" || given === null || !isSame(given, secret)) {
      response.writeHead(403, { ...headers, "content-type": "text/plain; charset=utf-8" });
      response.end(NOT_THE_PERSONS_BROWSER);
      return true;
    }
    if (opened) {
      response.writeHead(403, { ...headers, "content-type": "text/plain; charset=utf-8" });
      response.end(LINK_OPENED_ALREADY);
      return true;
    }
    opened = true;
    // A cookie with no domain is sent back only to the host that set it; Strict keeps it off every request another site starts.
    response.writeHead(200, {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": LINK_PAGE_POLICY,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "set-cookie": `${PASS_COOKIE}=${pass}; Path=/; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Strict`,
    });
    response.end(linkPage(second));
    return true;
  };

  return { link: (address) => `${address}${PASS_LINK_PATH}?${SECRET_PARAMETER}=${secret}`, carries, answerLink };
}
