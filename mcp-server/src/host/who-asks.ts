import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { NOT_THE_PERSONS_BROWSER, type HostPass } from "./pass.js";

/**
 * The one place that says who asks. The server puts it between a request and everything it does, and
 * what lies behind is given the answer and never how it was reached: no page, read or write reads a
 * cookie, a header of a pass or a certificate. The link of today is one implementation, pairing is
 * another, and an organisation's sign-on can be a third.
 */

export interface Asker {
  id: string;
  name: string;
}

/** What a stranger is shown, whatever was asked. */
export interface StrangerAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** What a device holds open: ended the moment the device is taken off. */
export interface Hold {
  stillHeld: () => boolean;
  release: () => void;
}

export interface WhoAsks {
  /** False on a machine alone: reads stay open as they were, and only a write asks. */
  readonly everyAddress: boolean;
  /** Who reads, or nobody. */
  asks: (request: IncomingMessage) => Asker | undefined;
  /** Who changes something, or nobody; a write asks for more than a read. */
  mayChange: (request: IncomingMessage) => Asker | undefined;
  /** The one address of the way in that anybody may ask, the link's or the code's; true when it was answered. */
  ownAddress: (request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>;
  stranger: StrangerAnswer;
  /** What a write by nobody known is told. */
  refusal: string;
  hold: (asker: Asker, end: () => void) => Hold;
  /** A new second value for the device that asks, in place of the one its browser lost; absent where a way in has none to give. */
  newSecond?: (request: IncomingMessage) => string | undefined;
  /** Put on the answer what renews what the device holds. */
  renew?: (request: IncomingMessage, response: ServerResponse) => void;
}

export const sourceHash = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf-8").digest("base64")}'`;

/** A page that needs nothing from any other address, since every other address answers with it too. It names no product, person or thing. */
export function strangerAnswer(content: string, style: string, script: string): StrangerAnswer {
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair this device</title>
<style>${style}</style></head>
<body>${content}${script === "" ? "" : `<script>${script}</script>`}</body></html>
`;
  const policy = [
    "default-src 'none'",
    ...(script === "" ? [] : [`script-src ${sourceHash(script)}`, "connect-src 'self'"]),
    `style-src ${sourceHash(style)}`,
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(Buffer.byteLength(body)),
      "content-security-policy": policy,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      // A stranger's place is given up as soon as it has its page.
      connection: "close",
    },
    body,
  };
}

const THE_BROWSER: Asker = { id: "link", name: "this browser" };

/** The link of the host's terminal: reads are open to this machine, and a write asks for both values of the pass. */
export function linkWhoAsks(pass: HostPass): WhoAsks {
  const carried = (request: IncomingMessage): Asker | undefined => (pass.carries(request) ? THE_BROWSER : undefined);
  return {
    everyAddress: false,
    asks: carried,
    mayChange: carried,
    ownAddress: (request, response) => pass.answerLink(request, response),
    stranger: strangerAnswer("<p>This browser is not known to the host.</p>", "", ""),
    refusal: NOT_THE_PERSONS_BROWSER,
    hold: () => ({ stillHeld: () => true, release: () => {} }),
  };
}
