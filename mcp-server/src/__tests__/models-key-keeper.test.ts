import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { createServer, request as httpRequest, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer, text } from "node:stream/consumers";
import { setTimeout as wait } from "node:timers/promises";
import zlib, { brotliCompressSync, gunzipSync, gzipSync } from "node:zlib";
import { startKeyKeeper, type KeptService, type KeyKeeper } from "../models/key-keeper";
import { startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";

const SECRET = "invented-credential";
const MESSAGES = "/v1/messages";
const ONE_OF_EACH_KIND: [string, Record<string, string>][] = [
  ["an API key", { "x-api-key": SECRET }],
  ["a bearer token", { authorization: `Bearer ${SECRET}` }],
];

let toClose: (() => Promise<void> | void)[];
let refusals: number;

beforeEach(() => {
  toClose = [];
  refusals = 0;
});
afterEach(async () => {
  for (const close of toClose.reverse()) await close();
});

async function keeperOf(address: string, extra: Partial<KeptService> = {}): Promise<KeyKeeper> {
  const keeper = await startKeyKeeper({
    address,
    credential: SECRET,
    credentialHeader: { "x-api-key": SECRET },
    passedOn: ["POST /v1/messages", "GET /v1/models"],
    errorBody: (status, message) => ({ type: "error", error: { type: `status_${status}`, message } }),
    onCredentialRefused: () => void (refusals += 1),
    ...extra,
  });
  toClose.push(() => keeper.close());
  return keeper;
}

async function standInWith(options: StandInOptions = {}): Promise<ModelStandIn> {
  const standIn = await startModelStandIn(options);
  toClose.push(() => standIn.close());
  return standIn;
}

/** A service of the test's own, and its server. */
async function serve(listener: RequestListener): Promise<{ address: string; server: Server }> {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  toClose.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

interface Asking {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

/** A request whose answer is left to the test to read, as it came and not decompressed. */
async function ask(keeper: KeyKeeper, { method = "POST", path = MESSAGES, headers = { "x-api-key": keeper.pass }, body }: Asking = {}): Promise<IncomingMessage> {
  // The path is given on its own, so that it is sent as it is written.
  const request = httpRequest({ host: "127.0.0.1", port: new URL(keeper.address).port, method, path, headers });
  // One that is answered before it is all sent may fail after.
  request.on("error", () => undefined);
  request.end(body ?? (method === "POST" ? "{}" : undefined));
  const [answer] = (await once(request, "response")) as [IncomingMessage];
  answer.on("end", () => request.destroy());
  return answer;
}

const errorOf = async (answer: IncomingMessage): Promise<{ status?: number; type: string; message: string }> => {
  const { error } = JSON.parse(await text(answer)) as { error: { type: string; message: string } };
  return { status: answer.statusCode, ...error };
};

describe("a request with the pass", () => {
  it.each(ONE_OF_EACH_KIND)("goes on with the credential as %s, whichever way the pass came", async (_kind, credentialHeader) => {
    const standIn = await standInWith({ credential: SECRET, models: ["small"] });
    const keeper = await keeperOf(standIn.address, { credentialHeader });
    expect(keeper.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(keeper.pass.length).toBeGreaterThan(40);

    const ways: Record<string, string>[] = [{ "x-api-key": keeper.pass }, { authorization: `Bearer ${keeper.pass}` }, { "x-api-key": keeper.pass, authorization: "Bearer another", cookie: "another" }];
    for (const headers of ways) {
      const answer = await ask(keeper, { headers, body: JSON.stringify({ model: "small" }) });
      expect(answer.statusCode).toBe(200);
      expect(JSON.parse(await text(answer))).toMatchObject({ content: [{ text: "ok" }] });
    }
    expect(JSON.parse(await text(await ask(keeper, { method: "GET", path: "/v1/models?limit=1000" })))).toMatchObject({ data: [{ id: "small" }] });

    expect(standIn.received.map((request) => request.path)).toEqual([MESSAGES, MESSAGES, MESSAGES, "/v1/models?limit=1000"]);
    for (const { headers } of standIn.received) {
      const carried = Object.fromEntries(["x-api-key", "authorization", "cookie"].flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]])));
      expect(carried).toEqual(credentialHeader);
    }
    expect(JSON.stringify(standIn.received)).not.toContain(keeper.pass);
    expect(refusals).toBe(0);
  });

  it("goes on with its method, query, body and headers, but not those of its connection", async () => {
    let received: { method?: string; url?: string; headers: IncomingMessage["headers"]; body: string } | undefined;
    const { address } = await serve((request, response) => {
      void text(request).then((body) => {
        received = { method: request.method, url: request.url, headers: request.headers, body };
        response.writeHead(201, { "x-own": "kept", "x-hop": "dropped", connection: "x-hop" });
        response.end("done");
      });
    });
    const keeper = await keeperOf(`${address}/with/a/path`);
    const answer = await ask(keeper, {
      path: `${MESSAGES}?beta=true`,
      headers: { "x-api-key": keeper.pass, "anthropic-version": "2023-06-01", "x-hop": "dropped", "proxy-authorization": "dropped", connection: "x-hop" },
      body: "a question",
    });
    expect([answer.statusCode, answer.headers["x-own"], answer.headers["x-hop"], await text(answer)]).toEqual([201, "kept", undefined, "done"]);
    expect(received).toMatchObject({ method: "POST", url: "/with/a/path/v1/messages?beta=true", body: "a question", headers: { "anthropic-version": "2023-06-01", host: new URL(address).host } });
    expect(received?.headers).not.toHaveProperty("x-hop");
    expect(received?.headers).not.toHaveProperty("proxy-authorization");
  });

  it.each([
    ["of a known length", (body: Buffer) => ({ "content-length": String(body.length) })],
    ["in pieces", () => ({ "transfer-encoding": "chunked" })],
  ])("brings a body larger than one piece whole, sent %s", async (_name, headersFor) => {
    const body = Buffer.alloc(5 * 1024 * 1024, "0123456789");
    let received: Buffer | undefined;
    const { address } = await serve((request, response) => void buffer(request).then((whole) => ((received = whole), response.end("ok"))));
    const keeper = await keeperOf(address);
    expect(await text(await ask(keeper, { headers: { "x-api-key": keeper.pass, ...headersFor(body) }, body }))).toBe("ok");
    expect(received?.equals(body)).toBe(true);
  });

  it("cannot carry a second request in a body its method should not have", async () => {
    const paths: (string | undefined)[] = [];
    const { address } = await serve((request, response) => {
      paths.push(request.url);
      request.resume().on("end", () => response.end("{}"));
    });
    const keeper = await keeperOf(address);
    const body = "GET /another HTTP/1.1\r\nhost: a\r\n\r\n";
    await text(await ask(keeper, { method: "GET", path: "/v1/models", headers: { "x-api-key": keeper.pass, "transfer-encoding": "chunked" }, body }));
    await wait(50);
    expect(paths).toEqual(["/v1/models"]);
  });
});

describe("the answer", () => {
  it("arrives piece by piece, before its end", async () => {
    let finish: () => void = () => undefined;
    const { address } = await serve((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      finish = () => {
        response.write("first");
        finish = () => response.end("second");
      };
    });
    const answer = await ask(await keeperOf(address));
    expect(answer.headers["content-type"]).toBe("text/event-stream");
    for (const piece of ["first", "second"]) {
      const arrives = once(answer, "data");
      finish();
      expect(String((await arrives)[0])).toBe(piece);
    }
  });

  it("of a stream is the stand-in's own", async () => {
    const standIn = await standInWith({ replies: [{ text: "a reply" }] });
    const keeper = await keeperOf(standIn.address);
    const answer = await ask(keeper, { body: JSON.stringify({ model: "small", stream: true }) });
    expect((await text(answer)).match(/^event: .*/gm)).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"].map((type) => `event: ${type}`));
  });

  it("stays compressed", async () => {
    const compressed = gzipSync("an answer");
    const { address } = await serve((_request, response) => response.writeHead(200, { "content-encoding": "gzip", "content-length": compressed.length }).end(compressed));
    const answer = await ask(await keeperOf(address));
    expect(answer.headers["content-encoding"]).toBe("gzip");
    const body = await buffer(answer);
    expect(body.equals(compressed)).toBe(true);
    expect(String(gunzipSync(body))).toBe("an answer");
  });

  it("waits at the source for a slow reader", async () => {
    const total = 200;
    const piece = Buffer.alloc(1024 * 1024);
    let written = 0;
    const { address } = await serve((_request, response) => {
      const more = (): void => {
        while (written < total) {
          written += 1;
          if (!response.write(piece)) return void response.once("drain", more);
        }
        response.end();
      };
      more();
    });
    const answer = await ask(await keeperOf(address));
    await wait(300);
    expect(written).toBeLessThan(total);
    let read = 0;
    for await (const chunk of answer) read += (chunk as Buffer).length;
    expect(read).toBe(total * piece.length);
  });

  it.each([
    ["before the answer", false],
    ["in the middle of it", true],
  ])("is given up at the source when the session goes away %s", async (_name, hasBegun) => {
    let source: { gone: Promise<unknown> } | undefined;
    let begin: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => (begin = resolve));
    const { address } = await serve((_request, response) => {
      source = { gone: once(response, "close") };
      if (hasBegun) response.write("first");
      begin();
    });
    const keeper = await keeperOf(address);
    const request = httpRequest(`${keeper.address}${MESSAGES}`, { method: "POST", headers: { "x-api-key": keeper.pass } });
    request.on("error", () => undefined);
    request.end("{}");
    await (hasBegun ? once(request, "response") : begun);
    request.destroy();
    await source?.gone;
  });
});

describe("what is refused", () => {
  it.each<[string, (pass: string) => Asking, number]>([
    ["no pass", () => ({ headers: {} }), 401],
    ["another pass", (pass) => ({ headers: { "x-api-key": `${pass.slice(1)}0` } }), 401],
    ["a part of the pass", (pass) => ({ headers: { authorization: `Bearer ${pass.slice(0, -1)}` } }), 401],
    ["the credential itself", () => ({ headers: { "x-api-key": SECRET } }), 401],
    ["another path", (pass) => ({ path: "/v1/files", headers: { "x-api-key": pass } }), 404],
    ["a path that goes round", (pass) => ({ path: "/v1/messages/../files", headers: { "x-api-key": pass } }), 404],
    ["another address", (pass) => ({ path: "http://elsewhere.example.com/v1/messages", headers: { "x-api-key": pass } }), 404],
    ["another method", (pass) => ({ method: "GET", headers: { "x-api-key": pass } }), 404],
    ["no pass and a large body", () => ({ headers: {}, body: Buffer.alloc(5 * 1024 * 1024) }), 401],
  ])("%s, in the service's own shape and with nothing sent on", async (_name, askingWith, status) => {
    const standIn = await standInWith();
    const keeper = await keeperOf(standIn.address);
    expect(await errorOf(await ask(keeper, askingWith(keeper.pass)))).toMatchObject({ status, type: `status_${status}` });
    expect(standIn.received).toEqual([]);
    expect(refusals).toBe(0);
  });

  it("the pass of another keeper", async () => {
    const standIn = await standInWith();
    const [one, other] = [await keeperOf(standIn.address), await keeperOf(standIn.address)];
    expect(one.address).not.toBe(other.address);
    expect((await ask(one, { headers: { "x-api-key": other.pass } })).statusCode).toBe(401);
    expect((await ask(other, { headers: { "x-api-key": one.pass } })).statusCode).toBe(401);
    expect(standIn.received).toEqual([]);
    expect((await ask(one, { body: JSON.stringify({ model: "small" }) })).statusCode).toBe(200);
  });

  it("everything, after closing, and what was open ends", async () => {
    const { address, server } = await serve((_request, response) => void response.write("first"));
    const keeper = await keeperOf(address);
    const answer = await ask(keeper);
    const broken = once(answer, "error");
    await keeper.close();
    await broken;
    await expect(ask(keeper)).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await wait(50);
    expect(await new Promise((resolve) => server.getConnections((_error, count) => resolve(count)))).toBe(0);
    await keeper.close();
  });
});

describe("a service that fails", () => {
  it("by a redirect has it passed back as an error and not followed", async () => {
    const elsewhere = await standInWith();
    const { address } = await serve((_request, response) => response.writeHead(307, { location: `${elsewhere.address}${MESSAGES}` }).end());
    const answer = await ask(await keeperOf(address));
    expect(answer.headers).not.toHaveProperty("location");
    expect(await errorOf(answer)).toMatchObject({ status: 502, message: expect.stringContaining("redirect") });
    expect(elsewhere.received).toEqual([]);
  });

  it("by not being there, or by hanging up, is an error that says so", async () => {
    const gone = await startModelStandIn();
    await gone.close();
    expect(await errorOf(await ask(await keeperOf(gone.address)))).toMatchObject({ status: 502, message: `${gone.address} did not answer (ECONNREFUSED)` });

    const { address } = await serve((request) => request.socket.destroy());
    expect(await errorOf(await ask(await keeperOf(address)))).toMatchObject({ status: 502, message: expect.stringContaining("did not answer") });
    expect(await errorOf(await ask(await keeperOf(address), { body: Buffer.alloc(5 * 1024 * 1024) }))).toMatchObject({ status: 502 });
  });

  it.each([0, 1, 10])("by answering and hanging up %d ms later, with the question not read, is never an uncaught error", async (delay) => {
    const { address } = await serve((request, response) => response.writeHead(413).end("too large", () => void wait(delay).then(() => request.socket.destroy())));
    const keeper = await keeperOf(address);
    for (const size of [1, 3, 5]) {
      const answer = await ask(keeper, { body: Buffer.alloc(size * 1024 * 1024) });
      // Which one depends on whether the machine saw the hanging up before it read the answer.
      expect([413, 502]).toContain(answer.statusCode);
      await text(answer);
    }
    await wait(50);
  });

  it("by breaking off is seen to, and an error of it is still an answer", async () => {
    const { address } = await serve((request, response) => {
      response.writeHead(request.url === MESSAGES ? 200 : 500);
      response.write("half an", () => response.destroy());
    });
    const keeper = await keeperOf(address);
    const answer = await ask(keeper);
    await expect(text(answer)).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(await errorOf(await ask(keeper, { method: "GET", path: "/v1/models" }))).toMatchObject({ status: 502, message: expect.stringContaining("broke off") });
  });

  it.each<[string, string | undefined, (body: string) => Buffer]>([
    ["plain", undefined, (body) => Buffer.from(body)],
    ["compressed", "gzip", (body) => gzipSync(body)],
    ["compressed another way", "br", (body) => brotliCompressSync(body)],
    // Only a later Node than the oldest supported has it.
    ...(zlib.zstdCompressSync === undefined ? [] : [["compressed a third way", "zstd", (body: string) => zlib.zstdCompressSync(body)] as [string, string, (body: string) => Buffer]]),
  ])("and repeats the credential has it taken out, %s", async (_name, encoding, encode) => {
    const { address } = await serve((_request, response) =>
      response.writeHead(400, { "x-said": SECRET, ...(encoding === undefined ? {} : { "content-encoding": encoding }) }).end(encode(JSON.stringify({ error: { message: `bad key ${SECRET}` } }))),
    );
    const answer = await ask(await keeperOf(address));
    expect([answer.statusCode, answer.headers["x-said"], answer.headers["content-encoding"]]).toEqual([400, "[credential]", undefined]);
    expect(JSON.parse(await text(answer))).toEqual({ error: { message: "bad key [credential]" } });
  });

  it("and does not repeat it has its error as it came, unless it cannot be read", async () => {
    const compressed = gzipSync("no such model");
    const { address } = await serve((request, response) =>
      request.url === MESSAGES ? response.writeHead(404, { "content-encoding": "gzip", "retry-after": "7" }).end(compressed) : response.writeHead(529, { "content-encoding": "unheard-of" }).end(SECRET),
    );
    const keeper = await keeperOf(address);
    const answer = await ask(keeper);
    expect([answer.statusCode, answer.headers["retry-after"], answer.headers["content-encoding"]]).toEqual([404, "7", "gzip"]);
    expect((await buffer(answer)).equals(compressed)).toBe(true);
    const unread = await errorOf(await ask(keeper, { method: "GET", path: "/v1/models" }));
    expect(unread).toMatchObject({ status: 529 });
    expect(JSON.stringify(unread)).not.toContain(SECRET);
  });

  it("by refusing the credential is told to the starter once, and the session has the answer", async () => {
    const standIn = await standInWith({ credential: "another" });
    const keeper = await keeperOf(standIn.address);
    for (let time = 0; time < 2; time += 1) {
      const answer = await ask(keeper);
      expect(answer.statusCode).toBe(401);
      expect(await text(answer)).toContain("authentication_error");
    }
    expect(refusals).toBe(1);
  });

  it("cannot be sent a credential that is no header's value, and that is an error too", async () => {
    const standIn = await standInWith();
    const credential = "invented\u{1f511}";
    const error = await errorOf(await ask(await keeperOf(standIn.address, { credential, credentialHeader: { "x-api-key": credential } })));
    expect(error).toMatchObject({ status: 502 });
    expect(error.message).not.toContain(credential);
    expect(standIn.received).toEqual([]);
  });
});

describe("the keeper of a sandboxed session", () => {
  /** The inodes of the TCP sockets this machine has listening, from the kernel's own table. */
  const listeningInodes = (): Set<string> =>
    new Set(
      ["/proc/net/tcp", "/proc/net/tcp6"].flatMap((table) =>
        readFileSync(table, "utf-8")
          .split("\n")
          .slice(1)
          .map((line) => line.trim().split(/\s+/))
          .filter((fields) => fields[3] === "0A")
          .map((fields) => fields[9]),
      ),
    );
  const ownSocketInodes = (): string[] =>
    readdirSync("/proc/self/fd").flatMap((descriptor) => {
      try {
        return [readlinkSync(`/proc/self/fd/${descriptor}`).match(/^socket:\[(\d+)\]$/)?.[1]].filter((inode) => inode !== undefined);
      } catch {
        return [];
      }
    });

  async function sandboxedKeeper(address: string): Promise<KeyKeeper> {
    const keeper = await startKeyKeeper(
      {
        address,
        credential: SECRET,
        credentialHeader: { "x-api-key": SECRET },
        passedOn: ["POST /v1/messages"],
        errorBody: (status, message) => ({ type: "error", error: { type: `status_${status}`, message } }),
        onCredentialRefused: () => void (refusals += 1),
      },
      { port: 4100 },
    );
    toClose.push(() => keeper.close());
    return keeper;
  }

  async function askThroughSocket(socket: string, headers: Record<string, string>): Promise<{ status?: number; body: string }> {
    const request = httpRequest({ socketPath: socket, method: "POST", path: MESSAGES, headers });
    request.end("{}");
    const [answer] = (await once(request, "response")) as [IncomingMessage];
    return { status: answer.statusCode, body: await text(answer) };
  }

  it("keeps the form of the address and the pass, and names its socket as a door", async () => {
    const standIn = await standInWith();
    const keeper = await sandboxedKeeper(standIn.address);
    expect(keeper.address).toBe("http://127.0.0.1:4100");
    expect(keeper.pass).toMatch(/^[0-9a-f]{64}$/);
    expect(keeper.door).toEqual({ name: "keeper", port: 4100, socket: expect.stringMatching(/duncan-keeper-[^/]+\/keeper\.sock$/) });
    expect(statSync(dirname(keeper.door!.socket)).mode & 0o777).toBe(0o700);
  });

  it("answers through the socket with the pass, passing the credential on, and refuses without it", async () => {
    const standIn = await standInWith();
    const keeper = await sandboxedKeeper(standIn.address);
    const answered = await askThroughSocket(keeper.door!.socket, { "x-api-key": keeper.pass, "content-type": "application/json" });
    expect(answered.status).toBe(200);
    expect(standIn.received.at(-1)?.headers["x-api-key"]).toBe(SECRET);
    const refused = await askThroughSocket(keeper.door!.socket, { "x-api-key": "not-the-pass" });
    expect(refused.status).toBe(401);
    expect(standIn.received).toHaveLength(1);
  });

  it("listens on no port of the machine", async () => {
    const standIn = await standInWith();
    const before = new Set(ownSocketInodes().filter((inode) => listeningInodes().has(inode)));
    await sandboxedKeeper(standIn.address);
    const listening = listeningInodes();
    expect(ownSocketInodes().filter((inode) => listening.has(inode) && !before.has(inode))).toEqual([]);
  });

  it("takes its socket and its folder away when it closes", async () => {
    const standIn = await standInWith();
    const keeper = await sandboxedKeeper(standIn.address);
    const socket = keeper.door!.socket;
    expect(existsSync(socket)).toBe(true);
    await keeper.close();
    expect(existsSync(socket)).toBe(false);
    expect(existsSync(dirname(socket))).toBe(false);
  });
});
