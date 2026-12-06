/**
 * A fake dev server for the annotation proxy's tests.
 *
 * The proxy exists to sit in front of someone else's already-running dev server, and the tempting way
 * to test it is to point it at a real one. That makes the awkward cases — a gzipped document, a
 * response that streams for a while before it ends, an upgrade the server refuses — unreproducible,
 * and it makes the suite depend on a dev server being up on the machine running it. So the tests own
 * their upstream: it is deliberately cooperative about the ordinary cases and deliberately awkward
 * about exactly the ones the proxy has to survive.
 *
 * It speaks websocket at the frame level rather than through a library. The handshake is a sha1 and a
 * base64 (RFC 6455 §4.2.2) and the frames the tests exchange are small, so a dependency would buy
 * nothing here and would put a third-party parser between the test and the bytes it means to assert
 * on — which is the one thing the upgrade tests must not have.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

/** RFC 6455's magic string, concatenated with the client key to derive the accept token. */
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-5AB0DC85B11D";

export interface FakeUpstreamHandle {
  readonly server: Server;
  readonly port: number;
  /** `http://127.0.0.1:{port}` — what a proxy is pointed at. */
  readonly origin: string;
  /** Every request line the upstream saw, so a test can assert what was forwarded. */
  readonly seen: SeenRequest[];
  /**
   * Release a gated streaming response. `/stream` writes its first chunk immediately and then waits
   * here, which is how a test proves the proxy relayed the first chunk before the upstream finished.
   */
  releaseStream(): void;
  /** Sockets the upstream upgraded, so a test can close one from the server end. */
  readonly upgraded: Socket[];
  close(): Promise<void>;
}

export interface SeenRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface FakeUpstreamOptions {
  /**
   * Extra routes, keyed by pathname, taking precedence over the built-ins. A test that needs a
   * response shape no other test needs adds it here rather than growing the shared route table.
   */
  readonly routes?: Record<string, (req: IncomingMessage, res: ServerResponse) => void>;
}

/** A minimal HTML document with a head, the shape injection is easiest against. */
export const HTML_WITH_HEAD =
  "<!DOCTYPE html><html lang=\"en\"><head><title>App</title></head><body><h1 id=\"title\">Hello</h1></body></html>";

/** Well-formed enough to render, but with no head element at all — a real thing servers emit. */
export const HTML_WITHOUT_HEAD = "<!DOCTYPE html><html><body><p>No head here</p></body></html>";

/** Legal HTML with uppercase tags; the injector must not be matching on lowercase literals. */
export const HTML_UPPERCASE = "<!DOCTYPE HTML><HTML><HEAD><TITLE>Shouty</TITLE></HEAD><BODY>Hi</BODY></HTML>";

/** A strict policy of the kind that stopped the rejected mechanism. */
export const STRICT_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'";

/** A 1x1 PNG, as a byte body that must survive the trip unchanged. */
export const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100" +
    "05fe02fea70000000049454e44ae426082",
  "hex",
);

/** Derive the RFC 6455 handshake response token from the client's key. */
export function websocketAccept(key: string): string {
  return createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
}

/**
 * Encode one text frame. `mask` is required of a client by the RFC and forbidden of a server, so the
 * tests pass it in both directions to prove the proxy relays whichever it is handed without opinion.
 */
export function encodeTextFrame(payload: string, options: { mask?: boolean } = {}): Buffer {
  const data = Buffer.from(payload, "utf-8");
  if (data.length > 125) throw new Error("fake upstream only frames short payloads");
  const masked = options.mask === true;
  const header = Buffer.from([0x81, (masked ? 0x80 : 0x00) | data.length]);
  if (!masked) return Buffer.concat([header, data]);
  const maskKey = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const body = Buffer.from(data);
  for (let index = 0; index < body.length; index += 1) body[index] ^= maskKey[index % 4];
  return Buffer.concat([header, maskKey, body]);
}

/** Decode one short text frame, unmasking if the frame says it is masked. */
export function decodeTextFrame(frame: Buffer): string {
  const masked = (frame[1] & 0x80) !== 0;
  const length = frame[1] & 0x7f;
  if (!masked) return frame.subarray(2, 2 + length).toString("utf-8");
  const maskKey = frame.subarray(2, 6);
  const body = Buffer.from(frame.subarray(6, 6 + length));
  for (let index = 0; index < body.length; index += 1) body[index] ^= maskKey[index % 4];
  return body.toString("utf-8");
}

/** The close frame, opcode 0x8 with an empty payload. */
export const CLOSE_FRAME = Buffer.from([0x88, 0x00]);

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

export async function startFakeUpstream(options: FakeUpstreamOptions = {}): Promise<FakeUpstreamHandle> {
  const seen: SeenRequest[] = [];
  const upgraded: Socket[] = [];
  const openSockets = new Set<Socket>();
  let releaseGate: (() => void) | null = null;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://upstream.invalid");
    const body = await readBody(req);
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body });

    const custom = options.routes?.[url.pathname];
    if (custom) {
      custom(req, res);
      return;
    }

    switch (url.pathname) {
      case "/":
      case "/index.html":
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-upstream": "yes" });
        res.end(HTML_WITH_HEAD);
        return;

      case "/no-head.html":
        res.writeHead(200, { "content-type": "text/html" });
        res.end(HTML_WITHOUT_HEAD);
        return;

      case "/uppercase.html":
        res.writeHead(200, { "content-type": "text/html" });
        res.end(HTML_UPPERCASE);
        return;

      case "/gzip.html": {
        const compressed = gzipSync(Buffer.from(HTML_WITH_HEAD, "utf-8"));
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-encoding": "gzip",
          "content-length": String(compressed.length),
        });
        res.end(compressed);
        return;
      }

      case "/gzip.json": {
        const compressed = gzipSync(Buffer.from(JSON.stringify({ compressed: true }), "utf-8"));
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
        res.end(compressed);
        return;
      }

      case "/strict-csp.html":
        res.writeHead(200, { "content-type": "text/html", "content-security-policy": STRICT_CSP });
        res.end(HTML_WITH_HEAD);
        return;

      case "/data.json":
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ items: [1, 2, 3], note: "</head> is data here" }));
        return;

      case "/style.css":
        res.writeHead(200, { "content-type": "text/css" });
        res.end("body { color: rebeccapurple; }");
        return;

      case "/app.js":
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end("export const answer = 42;\n");
        return;

      case "/pixel.png":
        res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG_BYTES.length) });
        res.end(PNG_BYTES);
        return;

      case "/redirect":
        res.writeHead(302, { location: "/index.html", "x-upstream": "yes" });
        res.end();
        return;

      case "/boom":
        res.writeHead(500, { "content-type": "text/plain", "x-upstream": "yes" });
        res.end("upstream exploded");
        return;

      case "/stream":
        // Chunked on purpose: no content-length, first chunk out immediately, the rest withheld until
        // the test releases the gate. A proxy that buffers whole responses cannot pass this.
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("first-chunk");
        releaseGate = () => {
          res.write("second-chunk");
          res.end();
        };
        return;

      case "/echo":
        // Reflects what arrived, so a test can assert method, query, headers and body were forwarded.
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
        return;

      default:
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("nope");
    }
  });

  server.on("connection", (socket) => {
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
  });

  server.on("upgrade", (req, socket: Socket, head: Buffer) => {
    seen.push({ method: "UPGRADE", url: req.url ?? "", headers: { ...req.headers }, body: "" });

    if ((req.url ?? "").startsWith("/refuse-upgrade")) {
      // A server that will not upgrade answers with an ordinary response and hangs up. The proxy has
      // to relay that refusal; a proxy that only knows how to relay a 101 leaves the browser waiting.
      socket.end("HTTP/1.1 400 Bad Request\r\ncontent-length: 8\r\nconnection: close\r\n\r\nno socks");
      return;
    }

    const key = String(req.headers["sec-websocket-key"] ?? "");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${websocketAccept(key)}\r\n\r\n`,
    );
    upgraded.push(socket);

    // Echo at the frame level: whatever payload arrives comes back unmasked, which is what a server
    // sends. The test asserts on the bytes, so any alteration in transit shows up as a mismatch.
    const onData = (chunk: Buffer): void => {
      if ((chunk[0] & 0x0f) === 0x8) {
        socket.end(CLOSE_FRAME);
        return;
      }
      socket.write(encodeTextFrame(`echo:${decodeTextFrame(chunk)}`));
    };
    if (head && head.length > 0) onData(head);
    socket.on("data", onData);
    socket.on("error", () => socket.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    server,
    port,
    origin: `http://127.0.0.1:${port}`,
    seen,
    upgraded,
    releaseStream: () => releaseGate?.(),
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of openSockets) socket.destroy();
        for (const socket of upgraded) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
