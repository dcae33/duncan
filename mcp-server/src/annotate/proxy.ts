/**
 * A local reverse proxy that fronts a project's already-running dev server.
 *
 * The whole design rests on one property: the app must behave through the proxy exactly as it does
 * without it. A proxy that degrades the app is worse than no proxy, because the operator stops using
 * it and goes back to relaying screenshots by hand — so transparency is the feature and everything
 * else is an addition to it. That is why this file starts as pass-through and stays mostly
 * pass-through: method, path, query, headers and body go upstream, and the response comes back with
 * its status and headers intact.
 *
 * It is framework-blind by construction. Nothing here parses a bundle, recognises a dev-server
 * banner, or branches on what produced the HTML; Angular, React and Vue are indistinguishable to it.
 * Code that learns what framework it is in front of is code that breaks on the next framework.
 *
 * Two things are deliberately not streamed straight through, and both are named rather than left to
 * be discovered: HTML responses are buffered because injection cannot happen on a stream, and
 * websocket upgrades are handed to a socket-level relay because they are not requests at all.
 * Everything else — assets, API calls, redirects, errors, long-lived chunked responses — is piped, so
 * a response that trickles out of the dev server trickles out of the proxy rather than materialising
 * whole at the end.
 *
 * Local development only. It binds 127.0.0.1 and it rewrites a security header on the way through
 * (see headers.ts); both are defensible between two local processes on one machine and nowhere else.
 */

import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import { decodeForInjection } from "../utils/decode-body.js";
import { injectInto, isHtmlDocument } from "./inject.js";
import { rewriteHeaders } from "./headers.js";
import { MARK_ROUTE, OVERLAY_ROUTE, OVERLAY_SNIPPET, RESERVED_PREFIX, overlayScript } from "./overlay.js";
import { MARK_CAPTURE_SOURCE, MarkError, parseMark } from "./mark.js";
import { writeMark } from "./store.js";
import { writeRefusal } from "../utils/local-request.js";

/**
 * Where the dev server is and where the proxy listens.
 *
 * Nothing about frameworks, build tools or how the app was started: the dev server is assumed to be
 * already running, because knowing when an arbitrary project is serving is a separate problem worth
 * solving separately.
 */
export interface ProxyTarget {
  /** The dev server's origin, e.g. `http://127.0.0.1:4200`. */
  readonly target: string;
  /** Port the proxy listens on. 0 asks the OS for an ephemeral one, which is what tests want. */
  readonly port?: number;
}

export interface ProxyOptions extends ProxyTarget {
  /**
   * Absolute directory the proxy writes marks into. Passed in rather than read from the repo config:
   * the config module is unloadable under the test transform, and a proxy whose write location can
   * only be discovered by running it is a proxy whose write location is untested.
   */
  readonly marksDir?: string;
  /**
   * The project every mark from this proxy is stamped with, already validated by whoever started it.
   * Taken from here rather than from the posted body for the same reason identity and time are: the
   * body comes from a page, and a mark filed under the wrong project is a mark nobody finds.
   */
  readonly project?: string;
  /**
   * The stamped project's todos file, so a saved mark says so where the project is already read.
   * An absolute path like `marksDir`, for the same reason: the proxy has no business knowing how a
   * project's context directory is laid out.
   */
  readonly todosPath?: string;
  /** Clock seam, for tests that need a mark's timestamp to be predictable. */
  readonly now?: () => Date;
}

export interface ProxyHandle {
  readonly server: Server;
  /** The actual bound port — meaningful when 0 was requested. */
  readonly port: number;
  /** The upstream origin, echoed back for the benefit of whoever printed the startup line. */
  readonly target: string;
  close(): Promise<void>;
}

/** Default listen port. One above the companion's 7317, so running both needs no thought. */
export const DEFAULT_PROXY_PORT = 7318;

/**
 * Headers that describe a single hop rather than the message, per RFC 7230 §6.1. Forwarding them is
 * how a proxy ends up claiming a transfer encoding it is not using or an upgrade it did not perform;
 * Node sets the ones it needs for its own connection.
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
 * The request headers to send upstream: everything the browser sent, minus the per-hop ones, with
 * `host` pointed at the dev server.
 *
 * Rewriting `host` rather than preserving it is the deliberate choice. Several dev servers reject
 * requests whose Host header names something other than where they are listening, so preserving the
 * browser's view of the world produces an "Invalid Host header" page and looks like the app is
 * broken. The cost is that an app reading `Host` sees the upstream's authority; for local
 * development that is the better trade, and it is the conventional reverse-proxy behaviour.
 */
export function forwardRequestHeaders(headers: IncomingHttpHeaders, upstreamAuthority: string): OutgoingHttpHeaders {
  const forwarded: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    forwarded[name] = value;
  }
  forwarded.host = upstreamAuthority;
  return forwarded;
}

/** Response headers as the upstream sent them, minus the per-hop ones Node manages itself. */
export function passThroughResponseHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const relayed: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    relayed[name] = value;
  }
  return relayed;
}

/** Parse the target into the pieces `http.request` wants, refusing anything that is not an origin. */
function parseTarget(target: string): { hostname: string; port: number; authority: string } {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Error(`Not a URL: "${target}". The proxy target is a dev server origin, e.g. http://127.0.0.1:4200`);
  }
  if (url.protocol !== "http:") {
    throw new Error(`Unsupported target protocol "${url.protocol}". The proxy fronts a local http dev server.`);
  }
  const port = url.port === "" ? 80 : Number(url.port);
  return { hostname: url.hostname, port, authority: url.host };
}

/**
 * The upstream is down or refused the connection. Answered as 502 with a plain body naming the
 * target, because the alternative — a hung request — is indistinguishable to the operator from the
 * proxy itself being broken.
 */
function badGateway(res: ServerResponse, target: string, detail: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
  res.end(`annotation proxy: upstream ${target} did not answer (${detail})`);
}

/**
 * Is this a response with a document in it to inject into?
 *
 * Declaring `text/html` is necessary and not sufficient. A 304 keeps the content type of the document
 * it is declining to resend, and a HEAD response describes a body it does not include — inject into
 * either and the proxy sends a body where the protocol says there is none, with a length claim to
 * match. The 304 case is not theoretical: it is what a dev server sends for an unchanged document on
 * every reload, and the browser's cached copy already carries the overlay because it came through
 * here in the first place.
 */
function carriesADocument(req: IncomingMessage, upstreamRes: IncomingMessage): boolean {
  if (!isHtmlDocument(upstreamRes.headers["content-type"])) return false;
  if (req.method === "HEAD") return false;
  const status = upstreamRes.statusCode ?? 0;
  return status !== 204 && status !== 304;
}

/**
 * Buffer a document, inject the overlay, and send it.
 *
 * Buffering is the exception the streaming rule earns: injection cannot happen on a stream, because
 * the insertion point can straddle two chunks. It applies only to responses that declared themselves
 * documents, which are small and finite by nature — an asset pipeline's long chunked responses are
 * never in this path.
 *
 * Every failure here falls back to the original bytes. A body whose encoding this proxy cannot decode
 * is forwarded exactly as it arrived: an app that renders without an overlay is a nuisance, an app
 * handed a mangled document is a bug the operator will spend an afternoon blaming on their own code.
 */
function injectAndSend(res: ServerResponse, upstreamRes: IncomingMessage): void {
  const chunks: Buffer[] = [];
  upstreamRes.on("data", (chunk: Buffer) => chunks.push(chunk));
  upstreamRes.on("end", () => {
    const original = Buffer.concat(chunks);
    const decoded = decodeForInjection(original, upstreamRes.headers["content-encoding"]);
    const status = upstreamRes.statusCode ?? 502;

    if (decoded === null) {
      res.writeHead(status, passThroughResponseHeaders(upstreamRes.headers));
      res.end(original);
      return;
    }

    const injected = Buffer.from(injectInto(decoded, OVERLAY_SNIPPET), "utf-8");
    res.writeHead(status, rewriteHeaders(upstreamRes.headers, { injectedByteLength: injected.length }));
    res.end(injected);

  });
}

/** The overlay, assembled once: the isolation shell around the element capture. */
const OVERLAY_BUNDLE = overlayScript(MARK_CAPTURE_SOURCE);

/**
 * A mark's body, capped.
 *
 * The cap is not about a well-behaved overlay — it is about a page in a loop, or one being unhelpful
 * on purpose. A megabyte is orders of magnitude more than any mark, and past it the request is
 * refused rather than streamed to disk.
 */
const MAX_MARK_BODY = 1_000_000;

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`body larger than ${limit} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body, "utf-8")),
    "cache-control": "no-store",
  });
  res.end(body);
}

/**
 * The paths the proxy answers itself.
 *
 * Reserved under one improbable prefix and never forwarded: an app that happens to have a route here
 * would be shadowed by the proxy, and the operator would spend an afternoon on it. The prefix is
 * chosen to make that collision negligible rather than impossible, which is the honest guarantee.
 *
 * Returns true when the request was answered here.
 */
async function handleReserved(req: IncomingMessage, res: ServerResponse, options: ProxyOptions): Promise<boolean> {
  const pathname = new URL(req.url ?? "/", "http://proxy.invalid").pathname;
  if (!pathname.startsWith(RESERVED_PREFIX)) return false;

  if (pathname === OVERLAY_ROUTE && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "content-length": String(Buffer.byteLength(OVERLAY_BUNDLE, "utf-8")),
      // Never cached: the operator restarting the proxy after a change should get the change.
      "cache-control": "no-store",
    });
    res.end(OVERLAY_BUNDLE);
    return true;
  }

  if (pathname === MARK_ROUTE && req.method === "POST") {
    // A mark is read by an agent as the operator's wish, so a page of another site must not leave one.
    const refusal = writeRefusal(req);
    if (refusal !== null) {
      sendJson(res, 403, { error: refusal });
      return true;
    }
    if (!options.marksDir) {
      sendJson(res, 500, { error: "the proxy was started without a marks directory, so it has nowhere to write" });
      return true;
    }
    try {
      const payload = parseMark(JSON.parse(await readBody(req, MAX_MARK_BODY)));
      const written = await writeMark(
        options.marksDir,
        { ...payload, project: options.project },
        { now: options.now, todosPath: options.todosPath },
      );
      sendJson(res, 200, { ok: true, id: written.mark.id, path: written.path, routedTo: written.routedTo });
    } catch (error) {
      // Said back to the overlay rather than swallowed: a mark the operator believes was taken and
      // was not is the silent failure this whole channel is shaped to avoid.
      const detail = error instanceof MarkError || error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: detail });
    }
    return true;
  }

  sendJson(res, 404, { error: `no such annotation-proxy route: ${req.method} ${pathname}` });
  return true;
}

/** Relay one ordinary request to the upstream and its response back, streaming the body both ways. */
function proxyRequest(req: IncomingMessage, res: ServerResponse, options: ProxyOptions): void {
  const { hostname, port, authority } = parseTarget(options.target);

  const upstream = httpRequest(
    {
      hostname,
      port,
      method: req.method,
      path: req.url,
      headers: forwardRequestHeaders(req.headers, authority),
    },
    (upstreamRes) => {
      if (carriesADocument(req, upstreamRes)) {
        injectAndSend(res, upstreamRes);
        return;
      }
      res.writeHead(upstreamRes.statusCode ?? 502, passThroughResponseHeaders(upstreamRes.headers));
      upstreamRes.pipe(res);
    },
  );

  upstream.on("error", (error) => badGateway(res, options.target, error.message));
  // Piped, not buffered: a chunked response that trickles out of the dev server has to trickle out of
  // the proxy, or a long-polling endpoint and a progressive render both stop working.
  req.pipe(upstream);
}

/**
 * Relay a websocket upgrade.
 *
 * Dev servers deliver hot reload over a websocket, so a proxy that answers only ordinary requests
 * silently kills the reload loop during exactly the work this tool exists to support — and the
 * operator experiences that as the tool being broken rather than as a missing feature. Once the
 * handshake is relayed the two sockets are simply joined: the proxy has no business understanding the
 * reload protocol, and any code that tries to is code the next framework breaks.
 */
function proxyUpgrade(req: IncomingMessage, clientSocket: Socket, head: Buffer, options: ProxyOptions): void {
  const { hostname, port, authority } = parseTarget(options.target);

  const upstream = httpRequest({
    hostname,
    port,
    method: req.method,
    path: req.url,
    headers: { ...forwardRequestHeaders(req.headers, authority), connection: "Upgrade", upgrade: "websocket" },
  });

  upstream.on("upgrade", (upstreamRes, upstreamSocket: Socket, upstreamHead: Buffer) => {
    // Rebuild the 101 verbatim from what the upstream sent. Sec-WebSocket-Accept is derived from the
    // client's key, so relaying the upstream's own answer is what lets the browser's handshake check
    // pass — computing our own would mean the proxy had opinions about the protocol.
    const statusLine = `HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`;
    const headerLines = Object.entries(upstreamRes.headers)
      .flatMap(([name, value]) => (Array.isArray(value) ? value.map((item) => `${name}: ${item}`) : [`${name}: ${value}`]))
      .join("\r\n");
    clientSocket.write(`${statusLine}${headerLines}\r\n\r\n`);
    if (upstreamHead && upstreamHead.length > 0) clientSocket.write(upstreamHead);
    if (head && head.length > 0) upstreamSocket.write(head);

    // From here the proxy is a pipe. It never decodes a frame, so masking, fragmentation,
    // continuation and extensions are all somebody else's business — which is the point.
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);

    const drop = (): void => {
      upstreamSocket.destroy();
      clientSocket.destroy();
    };
    upstreamSocket.on("error", drop);
    clientSocket.on("error", drop);
    upstreamSocket.on("close", () => clientSocket.destroy());
    clientSocket.on("close", () => upstreamSocket.destroy());
  });

  // The upstream declined to upgrade and answered normally. Relay the refusal rather than leaving the
  // browser holding a socket nobody will ever speak on.
  upstream.on("response", (upstreamRes) => {
    const statusLine = `HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`;
    const headerLines = Object.entries(passThroughResponseHeaders(upstreamRes.headers))
      .map(([name, value]) => `${name}: ${value}`)
      .join("\r\n");
    clientSocket.write(`${statusLine}${headerLines}\r\n\r\n`);
    upstreamRes.on("data", (chunk: Buffer) => clientSocket.write(chunk));
    upstreamRes.on("end", () => clientSocket.end());
  });

  upstream.on("error", () => {
    clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
  });

  clientSocket.on("error", () => upstream.destroy());
  upstream.end();
}

/**
 * Start the proxy, bound to localhost only. Resolves once it is listening.
 *
 * Binding 127.0.0.1 is not a default to be overridden: this process rewrites a content policy and
 * writes files from request bodies, and neither is defensible on an interface anyone else can reach.
 */
export async function startProxy(options: ProxyOptions): Promise<ProxyHandle> {
  // Fail at start rather than on the first request. `async` so a bad target arrives as a rejection,
  // which is what every caller here is already handling.
  parseTarget(options.target);
  const requestedPort = options.port ?? DEFAULT_PROXY_PORT;
  const sockets = new Set<Socket>();

  const server = createServer((req, res) => {
    void handleReserved(req, res, options)
      .then((answered) => {
        if (!answered) proxyRequest(req, res, options);
      })
      // A malformed request line reaching `new URL` must not take the process down: the proxy is in
      // front of the operator's app, so its own crash reads as the app having died.
      .catch((error) => badGateway(res, options.target, error instanceof Error ? error.message : String(error)));
  });
  server.on("upgrade", (req, socket: Socket, head: Buffer) => proxyUpgrade(req, socket, head, options));
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, "127.0.0.1", () => {
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : requestedPort;
      resolve({
        server,
        port: boundPort,
        target: options.target,
        close: () =>
          new Promise<void>((done) => {
            // Upgraded sockets are long-lived by design and would hold close() open forever.
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}
