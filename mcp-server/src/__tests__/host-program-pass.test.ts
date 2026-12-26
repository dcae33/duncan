import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import type { IncomingMessage } from "node:http";
import { startServer, type ServeHandle } from "../dashboard/server";
import { createWrongTries, type WrongTries } from "../host/program";
import type { ProgramLimits } from "../host/program-server";
import { createSession } from "../host/sessions";
import { programWhoAsks } from "../host/who-asks";

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";

let handle: ServeHandle | undefined;
let tries: WrongTries;
let said: string[];
let refused: number;
const sockets: Socket[] = [];

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "host-program-pass-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  said = [];
  refused = 0;
  tries = createWrongTries(TEST_ROOT, (line) => said.push(line));
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await handle?.close();
  handle = undefined;
  tries.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

async function start(limits: Partial<ProgramLimits> = {}, pingMs?: number): Promise<number> {
  const note = (): void => {
    refused += 1;
    tries.note();
  };
  handle = await startServer(0, { who: programWhoAsks(PASS), program: { refused: note, limits }, ...(pingMs === undefined ? {} : { pingMs }) });
  return handle.port;
}

interface Raw {
  socket: Socket;
  /** Everything received so far, without the one line that differs from one answer to the next. */
  text: () => string;
  isClosed: () => boolean;
  closed: Promise<void>;
}

async function open(): Promise<Raw> {
  const socket = connect({ host: "127.0.0.1", port: handle?.port ?? 0 });
  sockets.push(socket);
  let received = "";
  let isClosed = false;
  socket.on("data", (chunk: Buffer) => (received += chunk.toString("latin1")));
  socket.on("error", () => {});
  const closed = new Promise<void>((resolve) =>
    socket.once("close", () => {
      isClosed = true;
      resolve();
    }),
  );
  await new Promise<void>((resolve) => socket.once("connect", resolve));
  return { socket, text: () => received.replace(/^Date: [^\r]*\r\n/gm, ""), isClosed: () => isClosed, closed };
}

/** The whole answer to what is written, up to the end of the connection. */
async function send(bytes: string): Promise<string> {
  const raw = await open();
  raw.socket.write(bytes);
  await raw.closed;
  return raw.text();
}

const head = (line: string, headers: string[] = [], host = "127.0.0.1"): string => `${[line, `Host: ${host}`, ...headers].join("\r\n")}\r\n\r\n`;
const bearer = (pass = PASS): string => `Authorization: Bearer ${pass}`;

async function until(condition: () => boolean, what: string, atMostMs = 5_000): Promise<void> {
  const end = Date.now() + atMostMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The program's request on a connection kept open, answered. */
async function askKept(raw: Raw, path = "/host/sessions", pass = PASS): Promise<string> {
  const before = raw.text().length;
  raw.socket.write(head(`GET ${path} HTTP/1.1`, [bearer(pass)]));
  await until(() => raw.isClosed() || /\r\n0\r\n\r\n$/.test(raw.text().slice(before)), "the answer");
  return raw.text().slice(before);
}

describe("who asks, on a host a program runs", () => {
  const who = programWhoAsks(PASS);
  const asked = (...values: string[]): IncomingMessage => ({ headersDistinct: values.length === 0 ? {} : { authorization: values }, headers: {} }) as unknown as IncomingMessage;

  it("asks on every address, and names the program as no device", () => {
    expect(who.everyAddress).toBe(true);
    expect(who.askerIsNoDevice).toBe(true);
    expect(who.asks(asked(`Bearer ${PASS}`))).toBeDefined();
    expect(who.mayChange(asked(`Bearer ${PASS}`))).toEqual(who.asks(asked(`Bearer ${PASS}`)));
    expect(who.renew).toBeUndefined();
    expect(who.newSecond).toBeUndefined();
  });

  it.each([
    ["nothing", []],
    ["the pass with no word before it", [PASS]],
    ["another scheme", [`Basic ${PASS}`]],
    ["the word in other capitals", [`bearer ${PASS}`]],
    ["two spaces", [`Bearer  ${PASS}`]],
    ["a part of the pass", [`Bearer ${PASS.slice(0, -1)}`]],
    ["more than the pass", [`Bearer ${PASS}x`]],
    ["the pass in other capitals", [`Bearer ${PASS.toLowerCase()}`]],
    ["the pass twice", [`Bearer ${PASS}`, `Bearer ${PASS}`]],
    ["the pass and a wrong one", [`Bearer ${PASS}`, "Bearer wrong"]],
  ])("takes %s for nobody", (_what, values) => {
    expect(who.asks(asked(...(values as string[])))).toBeUndefined();
  });
});

describe("the count of wrong tries", () => {
  it("is kept by the hour, said at the first and at each tenfold, and holds nothing of what was tried", () => {
    let now = new Date("2026-12-26T10:59:00.000Z");
    const counted = createWrongTries(TEST_ROOT, (line) => said.push(line), () => now);
    for (let index = 0; index < 1000; index += 1) counted.note();
    expect(said.map((line) => Number(/(\d+) so far/.exec(line)?.[1]))).toEqual([1, 10, 100, 1000]);
    expect(said[0]).toContain("2026-12-26T10:00Z");
    now = new Date("2026-12-26T11:00:00.000Z");
    counted.note();
    expect(said.at(-1)).toContain("2026-12-26T11:00Z");
    counted.close();
    const kept = JSON.parse(readFileSync(join(TEST_ROOT, "assistant", "host", "refusals.json"), "utf-8")) as { hours: Record<string, Record<string, number>> };
    expect(kept.hours).toEqual({ "2026-12-26T10": { "127.0.0.1": 1000 }, "2026-12-26T11": { "127.0.0.1": 1 } });
    for (const text of [said.join("\n"), JSON.stringify(kept)]) expect(text).not.toContain(PASS);
  });
});

describe("what a stranger is answered", () => {
  it("is the same bytes off the socket for every address, known or not, whatever it sends", async () => {
    await start();
    const session = createSession(TEST_ROOT, { project: null, firstWords: "the marmalade words" }).id;
    const paths = ["/", "/favicon.ico", "/open?secret=x", "/events", "/host/sessions", `/host/sessions/${session}`, "/host/sessions/none", "/api/session-start", "/api/renew-pass", "/api/no-such", "/nowhere", "//[", `/host/sessions?pass=${encodeURIComponent(PASS)}`];
    const reference = await send(head("GET / HTTP/1.1"));
    expect(reference.startsWith("HTTP/1.1 401 Unauthorized\r\n")).toBe(true);
    expect(reference).toContain("\r\nconnection: close\r\n");
    expect(reference.endsWith('\r\n\r\n{"error":"refused"}')).toBe(true);
    expect(reference).not.toMatch(/duncan|host|session|pass|server|version|marmalade|[0-9]+\.[0-9]+\.[0-9]+/i);
    for (const path of paths) {
      for (const headers of [[], [bearer("wrong")], [`Cookie: pass=${PASS}`], [bearer(), bearer()], [bearer(), ...Array.from({ length: 80 }, (_, index) => `x-${index}: 1`), bearer()], ["Origin: http://evil.example", "Content-Type: text/plain"]]) {
        expect({ path, headers, answer: await send(head(`GET ${path} HTTP/1.1`, headers)) }).toEqual({ path, headers, answer: reference });
      }
      expect(await send(head(`GET ${path} HTTP/1.1`, [], "evil.example"))).toBe(reference);
      expect(await send(head(`GET ${path} HTTP/1.1`, [bearer()], "evil.example"))).toBe(reference);
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      expect(await send(head(`${method} /api/session-start HTTP/1.1`, ["Content-Length: 0"]))).toBe(reference);
      expect(await send(head(`${method} /nowhere HTTP/1.1`, ["Content-Length: 0"]))).toBe(reference);
    }
    expect(await send(head("GET http://elsewhere.example/host/sessions HTTP/1.1"))).toBe(reference);
    const headOnly = await send(head("HEAD / HTTP/1.1"));
    expect(headOnly).toBe(reference.slice(0, reference.indexOf("\r\n\r\n") + 4));
    expect(await send(head("HEAD /host/sessions HTTP/1.1"))).toBe(headOnly);
  }, 30_000);

  it.each([
    ["a request the parser refuses", "NOT A REQUEST\r\n\r\n", /^HTTP\/1\.1 400 Bad Request\r\nConnection: close\r\n\r\n$/],
    ["too large a head", head("GET / HTTP/1.1", [`x: ${"a".repeat(20_000)}`]), /^HTTP\/1\.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n$/],
    ["a connection asked for as a proxy", head("CONNECT example.com:443 HTTP/1.1"), /^$/],
  ])("to %s names nothing, and is counted", async (_what, bytes, answer) => {
    await start();
    expect(await send(bytes)).toMatch(answer);
    expect(refused).toBe(1);
  });

  it("is the one answer, and counted, also with no host name at all", async () => {
    await start();
    const reference = await send(head("GET / HTTP/1.1"));
    expect(await send("GET /host/sessions HTTP/1.1\r\n\r\n")).toBe(reference);
    expect(refused).toBe(2);
  });

  it.each([
    ["to a socket", ["Connection: Upgrade", "Upgrade: websocket"]],
    ["to the second version of the protocol", ["Connection: Upgrade, HTTP2-Settings", "Upgrade: h2c", "HTTP2-Settings: AAMAAABk"]],
  ])("is the one answer also when it asks to change %s", async (_what, headers) => {
    await start();
    const reference = await send(head("GET / HTTP/1.1"));
    expect(await send(head("GET /host/sessions HTTP/1.1", headers))).toBe(reference);
    expect(refused).toBe(2);
  });

  it.each([
    ["a body to be asked for first", "100-continue"],
    ["something nobody expects", "200-maybe"],
  ])("is the one answer also when it expects %s, and no body is asked for", async (_what, expectation) => {
    await start();
    const reference = await send(head("GET / HTTP/1.1"));
    expect(await send(head("POST /api/session-start HTTP/1.1", [`Expect: ${expectation}`, "Content-Length: 5"]))).toBe(reference);
  });

  it("asks the program that expects to be asked for its body", async () => {
    await start();
    const raw = await open();
    raw.socket.write(head("POST /api/no-such HTTP/1.1", [bearer(), "Expect: 100-continue", "Content-Type: application/json", "Content-Length: 2"]));
    await until(() => raw.text().startsWith("HTTP/1.1 100 Continue"), "the word to go on");
    raw.socket.write("{}");
    await until(() => raw.text().includes("Unknown command"), "the answer");
  });

  // Each bound far from the others, so that this one alone can end the connection in time.
  it("to a head that does not arrive in time names nothing", async () => {
    await start({ headersMs: 300, requestMs: 20_000, strangerMs: 20_000 });
    const raw = await open();
    raw.socket.write("GET / HTTP/1.1\r\n");
    await until(() => raw.isClosed(), "the head's bound");
    expect(raw.text()).toMatch(/^HTTP\/1\.1 408 Request Timeout\r\nConnection: close\r\n\r\n$/);
    expect(refused).toBe(1);
  });
});

describe("the program with the pass", () => {
  it("is answered under this machine's own name, and held to the refusals of a write", async () => {
    await start();
    expect(await send(head("GET /host/sessions HTTP/1.1", [bearer(), "Connection: close"]))).toMatch(/^HTTP\/1\.1 200 /);
    const write = (headers: string[]): Promise<string> => send(`${head("POST /api/session-start HTTP/1.1", [bearer(), "Connection: close", "Content-Length: 2", ...headers])}{}`);
    for (const headers of [["Content-Type: text/plain"], ["Content-Type: application/json", "Origin: http://evil.example"], ["Content-Type: application/json", "Sec-Fetch-Site: cross-site"]]) expect(await write(headers)).toMatch(/^HTTP\/1\.1 403 /);
    expect(refused).toBe(0);
  });

  it("finds that the addresses of the link, of the pass's renewal and of devices do nothing", async () => {
    await start();
    for (const path of ["/open?secret=x", "/devices"]) expect(await send(head(`GET ${path} HTTP/1.1`, [bearer(), "Connection: close"]))).toMatch(/^HTTP\/1\.1 404 /);
    for (const command of ["renew-pass", "device-code", "device-remove"]) {
      const answer = await send(`${head(`POST /api/${command} HTTP/1.1`, [bearer(), "Connection: close", "Content-Type: application/json", "Content-Length: 2"])}{}`);
      expect(answer).toMatch(/^HTTP\/1\.1 404 /);
      expect(answer).not.toContain("set-cookie");
    }
  });

  it("is answered while the places of the others are all taken, the oldest of them given up", async () => {
    await start({ strangers: 3 });
    const others = [await open(), await open(), await open()];
    for (const other of others) other.socket.write("GET / HTTP/1.1\r\n");
    expect(others.map((other) => other.isClosed())).toEqual([false, false, false]);
    expect(await askKept(await open())).toContain("HTTP/1.1 200 ");
    await others[0].closed;
    expect(others.map((other) => other.isClosed())).toEqual([true, false, false]);
    expect(others[0].text()).toBe("");
    expect(refused).toBe(1);
  });

  it("keeps a connection that has shown it, however many others come, and however long others are held", async () => {
    await start({ strangers: 2, strangerMs: 2_000 });
    const own = await open();
    expect(await askKept(own)).toContain("HTTP/1.1 200 ");
    const others = [await open(), await open(), await open(), await open()];
    for (const other of others) await other.closed;
    expect(refused).toBe(4);
    expect(own.isClosed()).toBe(false);
    expect(await askKept(own)).toContain("HTTP/1.1 200 ");
  }, 20_000);

  it("has its connection closed after the answer to a request that does not show it", async () => {
    await start();
    const own = await open();
    await askKept(own);
    own.socket.write(head("GET /host/sessions HTTP/1.1"));
    await own.closed;
    expect(own.text()).toContain("HTTP/1.1 401 ");
  });

  it("follows a session's stream for longer than any bound", async () => {
    await start({ headersMs: 2_000, requestMs: 3_000, keepAliveMs: 1_000, strangerMs: 2_000, strangers: 1 }, 100);
    const session = createSession(TEST_ROOT, { project: null, firstWords: "x" }).id;
    const stream = await open();
    stream.socket.write(head(`GET /host/sessions/${session}/stream HTTP/1.1`, [bearer()]));
    // Answered first, so that the others cannot take its place before its head was read, however busy the machine.
    await until(() => stream.text().includes("HTTP/1.1 200 "), "the stream", 20_000);
    for (let count = 0; count < 3; count += 1) (await open()).socket.write("GET");
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(stream.isClosed()).toBe(false);
    expect(stream.text().split("event: ping").length).toBeGreaterThan(8);
  }, 30_000);

  it.each([
    ["to a socket", ["Connection: Upgrade", "Upgrade: websocket"]],
    ["to the second version of the protocol", ["Connection: Upgrade, HTTP2-Settings", "Upgrade: h2c", "HTTP2-Settings: AAMAAABk"]],
  ])("is answered also when it asks to change %s, its body read", async (_what, headers) => {
    await start();
    expect(await askKept(await open())).toContain("HTTP/1.1 200 ");
    const raw = await open();
    raw.socket.write(head("GET /host/sessions HTTP/1.1", [bearer(), ...headers]));
    await until(() => /HTTP\/1\.1 200 [\s\S]*sessions/.test(raw.text()), "the answer to a read");
    const write = await open();
    write.socket.write(`${head("POST /api/no-such HTTP/1.1", [bearer(), ...headers, "Content-Type: application/json", "Content-Length: 2"])}{}`);
    await until(() => write.text().includes("Unknown command"), "the answer to a write");
    expect(refused).toBe(0);
  });

  it("is refused a second pass however many headers stand between the two", async () => {
    await start();
    const between = Array.from({ length: 2_100 }, () => "a:");
    expect(await send(head("GET /host/sessions HTTP/1.1", [bearer(), ...between, bearer("another"), "Connection: close"]))).toMatch(/^HTTP\/1\.1 401 /);
  });

  it("is not waited for beyond the time a request may take, when its body arrives slowly", async () => {
    await start({ headersMs: 300, requestMs: 600 });
    const raw = await open();
    raw.socket.write(`${head("POST /api/claim-task HTTP/1.1", [bearer(), "Content-Type: application/json", "Content-Length: 100"])}{`);
    await until(() => raw.isClosed(), "the request's bound");
  });

  it("is answered every time when it comes with many connections at once, the places all taken by others", async () => {
    // The number of places is the host's own. The times are long, so that how busy the machine is decides nothing.
    await start({ headersMs: 100_000, requestMs: 100_000, strangerMs: 100_000 });
    let taken = 0;
    handle?.server.on("connection", () => (taken += 1));
    const others: Raw[] = [];
    while (others.length < 512) others.push(...(await Promise.all(Array.from({ length: Math.min(64, 512 - others.length) }, open))));
    // A busy program connects a hundred times before it has written one request, so all hundred are unproven at once.
    const answers: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const own = await Promise.all(Array.from({ length: 100 }, open));
      await until(() => taken === others.length + (round + 1) * own.length, "the host to take them all", 30_000);
      for (const raw of own) raw.socket.write(head("GET /host/sessions HTTP/1.1", [bearer(), "Connection: close"]));
      await Promise.all(own.map((raw) => raw.closed));
      answers.push(...own.map((raw) => raw.text().split("\r\n")[0]));
    }
    expect(answers).toHaveLength(500);
    expect(answers.filter((answer) => answer !== "HTTP/1.1 200 OK")).toEqual([]);
    // Nothing is counted but the others that were given up for a newer connection.
    expect(refused).toBeGreaterThan(0);
    await until(() => others.filter((other) => other.isClosed()).length === refused, "those given up to be closed", 30_000);
  }, 90_000);

  it("is refused a body larger than the host takes", async () => {
    await start({ bodyBytes: 100 });
    const answer = await send(head("POST /api/claim-task HTTP/1.1", [bearer(), "Content-Type: application/json", "Content-Length: 101"]));
    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
  });

  it("is let in after a thousand wrong tries", async () => {
    await start();
    for (let index = 0; index < 1000; index += 50) await Promise.all(Array.from({ length: 50 }, () => send(head("GET /host/sessions HTTP/1.1", [bearer("wrong-and-telling")]))));
    expect(refused).toBe(1000);
    expect(said.join("\n")).not.toContain("wrong-and-telling");
    expect(await askKept(await open())).toContain("HTTP/1.1 200 ");
  }, 60_000);
});

describe("a server of a program", () => {
  it("is not started without a way in that asks on every address", async () => {
    writeFileSync(join(TEST_ROOT, "unused"), "");
    await expect(startServer(0, { program: { refused: () => {} } })).rejects.toThrow("pass");
  });
});
