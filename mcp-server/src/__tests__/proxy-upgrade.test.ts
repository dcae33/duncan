/**
 * Websocket upgrades through the proxy — the sharp edge of "the app works through the proxy".
 *
 * Hot reload is delivered over a websocket, so a proxy that answers only ordinary requests kills the
 * reload loop during exactly the work this tool exists to support. The failure is silent: the page
 * simply stops updating, and the operator reads that as the tool being broken.
 *
 * These tests do a real RFC 6455 handshake over a raw socket and exchange real frames, rather than
 * asserting that an "upgrade" handler was registered. A registered handler that writes the wrong
 * bytes passes the second kind of test and fails the browser. There is no websocket library here on
 * purpose — a parser between the test and the wire would hide precisely the byte-level alterations
 * the proxy is being checked for not making.
 */

import { connect, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { startProxy, type ProxyHandle } from "../annotate/proxy";
import {
  startFakeUpstream,
  websocketAccept,
  encodeTextFrame,
  decodeTextFrame,
  CLOSE_FRAME,
  type FakeUpstreamHandle,
} from "./helpers/fake-upstream";

let upstream: FakeUpstreamHandle;
let proxy: ProxyHandle;

beforeEach(async () => {
  upstream = await startFakeUpstream();
  proxy = await startProxy({ target: upstream.origin, port: 0 });
});

afterEach(async () => {
  await proxy.close();
  await upstream.close();
});

/** A socket plus a queue, so a test can await the next thing that arrives without racing the reads. */
class RawClient {
  private readonly pending: Buffer[] = [];
  private waiting: ((chunk: Buffer) => void) | null = null;
  ended = false;
  closed = false;

  constructor(readonly socket: Socket) {
    socket.on("data", (chunk: Buffer) => {
      if (this.waiting) {
        const resolve = this.waiting;
        this.waiting = null;
        resolve(chunk);
        return;
      }
      this.pending.push(chunk);
    });
    socket.on("end", () => {
      this.ended = true;
    });
    socket.on("close", () => {
      this.closed = true;
    });
  }

  next(): Promise<Buffer> {
    const queued = this.pending.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  destroy(): void {
    this.socket.destroy();
  }
}

function openSocket(port: number): Promise<RawClient> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => resolve(new RawClient(socket)));
    socket.once("error", reject);
  });
}

/** Do the handshake through the proxy and return the client plus the key it used. */
async function handshake(path = "/ws"): Promise<{ client: RawClient; key: string; response: string }> {
  const client = await openSocket(proxy.port);
  const key = randomBytes(16).toString("base64");
  client.socket.write(
    `GET ${path} HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${proxy.port}\r\n` +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Key: ${key}\r\n` +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );
  const response = (await client.next()).toString("utf-8");
  return { client, key, response };
}

/** Wait for a condition the other end of a socket produces, without a fixed sleep. */
async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("the upgrade handshake", () => {
  it("comes back as a 101 whose accept token is the upstream's own", async () => {
    const { key, response, client } = await handshake();

    expect(response).toContain("HTTP/1.1 101 Switching Protocols");
    // Derived from the client's key, so relaying the upstream's answer is what makes the browser's
    // own check pass. A proxy that computed this itself would have opinions about the protocol.
    expect(response.toLowerCase()).toContain(`sec-websocket-accept: ${websocketAccept(key)}`.toLowerCase());
    expect(response.toLowerCase()).toContain("upgrade: websocket");

    client.destroy();
  });

  it("reaches the upstream as an upgrade rather than as an ordinary request", async () => {
    const { client } = await handshake("/ws?token=abc");
    expect(upstream.seen.some((entry) => entry.method === "UPGRADE" && entry.url === "/ws?token=abc")).toBe(true);
    client.destroy();
  });
});

describe("traffic over an upgraded connection", () => {
  it("carries a client frame upstream and the reply back, byte for byte", async () => {
    const { client } = await handshake();

    // Masked, as the RFC requires of a client. The proxy must relay the masking untouched: it does
    // not know the key and has no business unmasking anything.
    client.socket.write(encodeTextFrame("hello", { mask: true }));

    const reply = await client.next();
    expect(reply.equals(encodeTextFrame("echo:hello"))).toBe(true);
    expect(decodeTextFrame(reply)).toBe("echo:hello");

    client.destroy();
  });

  it("carries an unsolicited server frame to the client unaltered", async () => {
    const { client } = await handshake();
    await until(() => upstream.upgraded.length > 0, "the upstream to record its upgraded socket");

    // Written straight onto the upstream's socket — this is the shape hot reload takes: the server
    // speaks first, unprompted, and the client is only listening.
    const pushed = encodeTextFrame("reload:app.css");
    upstream.upgraded[0].write(pushed);

    const received = await client.next();
    expect(received.equals(pushed)).toBe(true);

    client.destroy();
  });

  it("relays frames in both directions on the same connection", async () => {
    const { client } = await handshake();
    await until(() => upstream.upgraded.length > 0, "the upstream to record its upgraded socket");

    client.socket.write(encodeTextFrame("one", { mask: true }));
    expect(decodeTextFrame(await client.next())).toBe("echo:one");

    upstream.upgraded[0].write(encodeTextFrame("push"));
    expect(decodeTextFrame(await client.next())).toBe("push");

    client.socket.write(encodeTextFrame("two", { mask: true }));
    expect(decodeTextFrame(await client.next())).toBe("echo:two");

    client.destroy();
  });
});

describe("closing an upgraded connection", () => {
  it("closes cleanly when the client closes", async () => {
    const { client } = await handshake();
    await until(() => upstream.upgraded.length > 0, "the upstream to record its upgraded socket");
    const upstreamSocket = upstream.upgraded[0];

    client.socket.write(CLOSE_FRAME);

    const echoedClose = await client.next();
    expect(echoedClose[0] & 0x0f).toBe(0x8);
    await until(() => client.ended, "the client socket to see the upstream's FIN");
    await until(() => upstreamSocket.destroyed || upstreamSocket.readyState === "closed", "the upstream socket to close");
  });

  it("closes the client out when the upstream closes", async () => {
    const { client } = await handshake();
    await until(() => upstream.upgraded.length > 0, "the upstream to record its upgraded socket");

    upstream.upgraded[0].destroy();

    await until(() => client.closed, "the client socket to close after the upstream went away");
  });
});

describe("an upgrade the upstream will not perform", () => {
  it("is refused through the proxy rather than left hanging", async () => {
    const { response, client } = await handshake("/refuse-upgrade");

    expect(response).toContain("HTTP/1.1 400 Bad Request");
    // The body may arrive in a chunk of its own, after the head.
    let received = response;
    while (!received.includes("no socks")) received += (await client.next()).toString("utf-8");
    expect(received).toContain("no socks");

    client.destroy();
  });

  it("is refused rather than hanging when the dev server is not there at all", async () => {
    const orphan = await startProxy({ target: "http://127.0.0.1:1", port: 0 });
    try {
      const client = await openSocket(orphan.port);
      client.socket.write(
        "GET /ws HTTP/1.1\r\n" +
          `Host: 127.0.0.1:${orphan.port}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n",
      );
      expect((await client.next()).toString("utf-8")).toContain("502 Bad Gateway");
      client.destroy();
    } finally {
      await orphan.close();
    }
  });
});
