import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as tls from "node:tls";
import { connect as tlsConnect, type TLSSocket } from "node:tls";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { PASS_RENEWAL_PATH, PASS_RENEWAL_SCRIPT, PASS_RENEWAL_SCRIPT_PATH } from "../dashboard/devices-script";
import { startServer, type ServeHandle } from "../dashboard/server";
import { readDevices, removeDevice, replaceSecond } from "../host/devices";
import { checkNetwork, ownNameOf, type NetworkLimits } from "../host/network";
import { createPairing, pairedWhoAsks, type PairedWhoAsks, type Pairing } from "../host/pairing";
import { createRefusalLog, type RefusalLog } from "../host/refusals";
import { makeHostPass, PASS_HEADER, PASS_STORAGE } from "../host/pass";
import { strangerAnswer } from "../host/who-asks";
import { writeRefusal } from "../utils/local-request";
import { makeCertificate } from "./helpers/certificates";

/** The host behind TLS on a loopback address: the one way in once the setting is there. */

const STRANGER = strangerAnswer("<p>Not paired.</p>", "", "");
const LIMITS: Partial<NetworkLimits> = { requestMs: 1500, headersMs: 1000, strangerMs: 2500, strangersPerAddress: 4, strangers: 8 };
const SETTING = { name: "duncan.test", address: "127.0.0.1", port: 7443 };

let folder: string;
let files: { certificateFile: string; keyFile: string };
let authority: string;
let handle: ServeHandle;
let who: PairedWhoAsks;
let pairing: Pairing;
let refusals: RefusalLog;
let port: number;
let made = 0;
const held: Socket[] = [];
/** A loopback address the stand-in says is not of the network. */
const OUTSIDER = "127.0.0.66";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "serve-network-"));
  TEST_ROOT = join(folder, "install");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
});
afterAll(() => rm(folder, { recursive: true, force: true }));

beforeEach(async () => {
  files = makeCertificate(folder, `host-${(made += 1)}`);
  authority = readFileSync(files.certificateFile, "utf-8");
  pairing = createPairing(TEST_ROOT);
  refusals = createRefusalLog(TEST_ROOT);
  refusals.seen();
  const network = checkNetwork({ ...SETTING, ...files }, [TEST_ROOT]);
  who = pairedWhoAsks(TEST_ROOT, { pairing, stranger: STRANGER, refusalOfWrite: (asked) => writeRefusal(asked, ownNameOf("duncan.test", port)), onRefused: (asked) => refusals.note(asked.socket.remoteAddress) });
  const isOfNetwork = (address: string | undefined): boolean => address !== OUTSIDER && network.isOfNetwork(address);
  handle = await startServer(0, { who, network: { ...network, isOfNetwork, outside: [TEST_ROOT], refusals, reloadMs: 100, limits: LIMITS } });
  port = handle.port;
});
afterEach(async () => {
  for (const socket of held.splice(0)) socket.destroy();
  await handle.close();
  who.close();
  refusals.close();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  fingerprint: string;
}

function ask(path: string, options: { method?: string; headers?: Record<string, string>; body?: string; host?: string; from?: string; ca?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        servername: "duncan.test",
        ca: options.ca ?? authority,
        agent: false,
        ...(options.from === undefined ? {} : { localAddress: options.from }),
        headers: { host: options.host ?? `duncan.test:${port}`, ...(options.body === undefined ? {} : { "content-length": String(Buffer.byteLength(options.body)) }), ...options.headers },
      },
      (response) => {
        const fingerprint = (response.socket as TLSSocket).getPeerCertificate().fingerprint256;
        let body = "";
        response.on("data", (chunk: Buffer) => (body += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body, fingerprint }));
      },
    );
    sent.on("error", reject);
    sent.end(options.body);
  });
}

async function pairDevice(): Promise<Record<string, string>> {
  const opened = pairing.openCode();
  if ("pausedUntil" in opened) throw new Error("paused");
  const answer = await ask("/pair", { method: "POST", headers: { "content-type": "application/json", origin: `https://duncan.test:${port}` }, body: JSON.stringify({ code: opened.code, name: "phone" }) });
  expect(answer.status).toBe(200);
  return { cookie: String(answer.headers["set-cookie"]).split(";")[0], [PASS_HEADER]: (JSON.parse(answer.body) as { second: string }).second };
}

/** Whether the connection is ended by the host within the time. */
const isEnded = (socket: Socket, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (socket.destroyed) return resolve(true);
    const timer = setTimeout(() => resolve(false), ms);
    socket.on("data", () => {});
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
const openPlain = (from = "127.0.0.2"): Promise<Socket> =>
  new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1", localAddress: from }, () => resolve(socket));
    socket.on("error", () => resolve(socket));
    socket.resume();
    held.push(socket);
  });
const stillOpen = (sockets: Socket[]): number => sockets.filter((socket) => !socket.destroyed && socket.readyState === "open").length;
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the one encrypted address", () => {
  it("answers a stranger and a paired device over TLS under its own name", async () => {
    expect((await ask("/")).status).toBe(401);
    const device = await pairDevice();
    const page = await ask("/", { headers: device });
    expect(page.status).toBe(200);
    expect(page.headers["set-cookie"]?.[0]).toContain("Secure; HttpOnly");
  });

  it("gives a plain request neither a page nor a redirect", async () => {
    const socket = await openPlain("127.0.0.1");
    let answered = "";
    socket.on("data", (chunk) => (answered += chunk.toString()));
    socket.write(`GET / HTTP/1.1\r\nHost: duncan.test:${port}\r\n\r\n`);
    expect(await isEnded(socket, 3000)).toBe(true);
    expect(answered).not.toMatch(/HTTP\/|location|<html/i);
  });

  it("gives a sender from outside the network no byte and no handshake, and counts it", async () => {
    const socket = await openPlain(OUTSIDER);
    let bytes = 0;
    socket.on("data", (chunk: Buffer) => (bytes += chunk.length));
    socket.write(`GET / HTTP/1.1\r\nHost: duncan.test:${port}\r\n\r\n`);
    expect(await isEnded(socket, 1000)).toBe(true);
    expect(bytes).toBe(0);
    const outcome = await new Promise<string>((resolve) => {
      const secured = tlsConnect({ port, host: "127.0.0.1", localAddress: OUTSIDER, ca: authority, servername: "duncan.test" } as tls.ConnectionOptions, () => resolve("spoke"));
      secured.on("error", () => resolve("refused"));
      held.push(secured);
    });
    expect(outcome).toBe("refused");
    expect(refusals.unseen()).toEqual({ count: 2, addresses: [OUTSIDER] });
  });
  it("takes a request under no other name, and a write from no other site's page", async () => {
    const device = await pairDevice();
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `elsewhere.test:${port}`, "duncan.test"]) {
      expect((await ask("/", { headers: device, host })).body).toBe(STRANGER.body);
    }
    for (const origin of [`http://duncan.test:${port}`, "https://elsewhere.test"]) {
      const write = await ask("/api/claim-task", { method: "POST", headers: { ...device, "content-type": "application/json", origin }, body: "{}" });
      expect(write.status).toBe(403);
    }
    const own = await ask("/api/claim-task", { method: "POST", headers: { ...device, "content-type": "application/json", origin: `https://duncan.test:${port}` }, body: "{}" });
    expect(own.status).toBe(400);
  });

  it("is not started without a way in that asks on every address", async () => {
    const network = checkNetwork({ ...SETTING, ...files }, [TEST_ROOT]);
    await expect(startServer(0, { network: { ...network, outside: [TEST_ROOT], refusals } })).rejects.toThrow("pairing");
  });

  it("takes up a renewed certificate without a restart, and keeps the old one while the new one is faulty", async () => {
    const before = (await ask("/")).fingerprint;
    const renewed = makeCertificate(folder, `renewed-${made}`);
    const renewedAuthority = readFileSync(renewed.certificateFile, "utf-8");
    copyFileSync(renewed.certificateFile, files.certificateFile);
    await later(300);
    expect((await ask("/")).fingerprint).toBe(before);
    copyFileSync(renewed.keyFile, files.keyFile);
    await later(300);
    const after = await ask("/", { ca: renewedAuthority });
    expect(after.fingerprint).not.toBe(before);
    await writeFile(files.certificateFile, "rubbish");
    await later(300);
    expect((await ask("/", { ca: renewedAuthority })).fingerprint).toBe(after.fingerprint);
  });
});

/**
 * OpenSSL's own security level refuses TLS 1.1 whatever a server is set to, which would pass for our
 * setting. So the level is lowered for both sides, a control server shows that 1.1 is then spoken, and
 * only the host's own setting can refuse it.
 */
describe("an older TLS", () => {
  const LOWERED = "DEFAULT@SECLEVEL=0";
  let usual: string;
  const lowered = jest.requireActual<{ DEFAULT_CIPHERS: string }>("node:tls");
  beforeAll(() => {
    usual = lowered.DEFAULT_CIPHERS;
    lowered.DEFAULT_CIPHERS = LOWERED;
  });
  afterAll(() => (lowered.DEFAULT_CIPHERS = usual));

  const spoken = (to: number): Promise<string> =>
    new Promise((resolve) => {
      const socket = tlsConnect({ port: to, host: "127.0.0.1", ca: authority, servername: "duncan.test", minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: LOWERED }, () => resolve(String(socket.getProtocol())));
      socket.on("error", () => resolve("refused"));
      held.push(socket);
    });

  it("is spoken by a server that allows it, and refused by the host", async () => {
    const control = tls.createServer({ cert: authority, key: readFileSync(files.keyFile, "utf-8"), minVersion: "TLSv1" }, (socket) => socket.end());
    await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
    try {
      expect(await spoken((control.address() as { port: number }).port)).toBe("TLSv1.1");
      expect(await spoken(port)).toBe("refused");
    } finally {
      control.close();
    }
  });
});

describe("what a stranger may use up", () => {
  it("ends a request whose headers are too large", async () => {
    const answer = await ask("/", { headers: { "x-long": "x".repeat(20_000) } }).then(
      (given) => given.status,
      () => 0,
    );
    expect([0, 431]).toContain(answer);
  });

  it("refuses a body over the size before it is read, from a paired device too", async () => {
    const device = await pairDevice();
    const answer = await ask("/api/claim-task", { method: "POST", headers: { ...device, "content-type": "application/json" }, body: JSON.stringify({ project: "x".repeat(2_000_000) }) }).then(
      (given) => given.status,
      () => 413,
    );
    expect(answer).toBe(413);
  });

  it("ends a connection that sends its request slowly, and one that says nothing", async () => {
    const silent = await openPlain();
    const slow = tlsConnect({ port, host: "127.0.0.1", ca: authority, servername: "duncan.test" });
    held.push(slow);
    await new Promise((resolve) => slow.once("secureConnect", resolve));
    slow.on("error", () => {});
    slow.write("GET / HTTP/1.1\r\n");
    const drip = setInterval(() => slow.write("x-more: 1\r\n"), 200);
    try {
      expect(await isEnded(slow, 6000)).toBe(true);
      expect(await isEnded(silent, 6000)).toBe(true);
    } finally {
      clearInterval(drip);
    }
  }, 20_000);

  it("holds one address and all strangers to their places, while a paired device still gets a page", async () => {
    const device = await pairDevice();
    const first: Socket[] = [];
    for (let index = 0; index < 20; index += 1) first.push(await openPlain());
    await later(100);
    expect(stillOpen(first)).toBeLessThanOrEqual(4);
    for (let index = 3; index < 10; index += 1) for (let more = 0; more < 4; more += 1) await openPlain(`127.0.0.${index}`);
    await later(100);
    expect(stillOpen(held)).toBeLessThanOrEqual(8);
    expect((await ask("/", { headers: device })).status).toBe(200);
  });

  it("does not count the open stream of a known device as a stranger's place", async () => {
    const device = await pairDevice();
    const streams = await Promise.all(
      Array.from(
        { length: 6 },
        () =>
          new Promise<() => boolean>((resolve) => {
            const sent = request({ host: "127.0.0.1", port, path: "/events", servername: "duncan.test", ca: authority, agent: false, headers: { host: `duncan.test:${port}`, ...device } }, (response) => {
              let open = true;
              response.on("data", () => {});
              response.on("close", () => (open = false));
              held.push(response.socket);
              resolve(() => open);
            });
            sent.end();
          }),
      ),
    );
    await later(3000);
    expect(streams.every((isOpen) => isOpen())).toBe(true);
  }, 20_000);

  it("counts refused tries by address, and nothing of a first visit", async () => {
    await ask("/");
    expect(refusals.unseen().count).toBe(0);
    await ask("/host/sessions", { from: "127.0.0.5" });
    await ask("/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "2222222222" }), from: "127.0.0.5" });
    expect(refusals.unseen()).toEqual({ count: 2, addresses: ["127.0.0.5"] });
  });
});

describe("a paired device that lost its second value", () => {
  const own = (): string => `https://duncan.test:${port}`;
  const renew = (headers: Record<string, string>): Promise<Answer> => ask(PASS_RENEWAL_PATH, { method: "POST", headers: { "content-type": "application/json", origin: own(), ...headers }, body: "{}" });
  /** A write that changes nothing: 400 when the way in let it through, 403 when not. */
  const write = async (headers: Record<string, string>): Promise<number> => (await ask("/api/claim-task", { method: "POST", headers: { "content-type": "application/json", origin: own(), ...headers }, body: "{}" })).status;

  it("is given a new one by its cookie alone, which replaces the kept one", async () => {
    const device = await pairDevice();
    const answer = await renew({ cookie: device.cookie });
    expect(answer.status).toBe(200);
    expect(answer.headers["cache-control"]).toBe("no-store");
    const { second } = JSON.parse(answer.body) as { second: string };
    expect(await write({ cookie: device.cookie, [PASS_HEADER]: second })).toBe(400);
    expect(await write(device)).toBe(403);
    expect(readFileSync(join(TEST_ROOT, "assistant", "host", "devices.json"), "utf-8")).not.toContain(second);
  });

  it("is given none from another site's page, under another origin or as a form, and keeps the old one", async () => {
    const device = await pairDevice();
    const tries: Record<string, string>[] = [
      { origin: `https://duncan.test:${port + 1}`, "sec-fetch-site": "same-site" },
      { origin: "https://elsewhere.test" },
      { "sec-fetch-site": "cross-site" },
      { "content-type": "text/plain" },
      { host: "duncan.test" },
    ];
    for (const headers of tries) {
      const answer = await renew({ cookie: device.cookie, ...headers });
      expect({ headers, given: answer.body.includes("second") }).toEqual({ headers, given: false });
      expect(answer.status).toBeGreaterThanOrEqual(400);
    }
    expect((await renew({})).body).toBe(STRANGER.body);
    expect(await write(device)).toBe(400);
  });

  it("is given none once it was taken off", async () => {
    const device = await pairDevice();
    const read = readDevices(TEST_ROOT);
    for (const known of "devices" in read ? read.devices : []) removeDevice(TEST_ROOT, known.id);
    expect((await renew({ cookie: device.cookie })).body).toBe(STRANGER.body);
    // Also for one taken off between the look at its cookie and the writing of the new value.
    expect(replaceSecond(TEST_ROOT, "gone", "digest")).toBe(false);
  });

  /** A tab of the browser: the page's script run over the real host, the storage and the cookie shared. */
  function openTab(storage: Map<string, string>, cookie: string): (address: string, options: object) => Promise<{ status: number }> {
    const window = {
      localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) },
      fetch: async (address: string, options: { method: string; headers: Record<string, string>; body: string }) => {
        const answer = await ask(address, { method: options.method, body: options.body, headers: { ...options.headers, cookie, origin: own() } });
        return { status: answer.status, ok: answer.status < 300, json: async () => JSON.parse(answer.body) as unknown };
      },
    };
    runInNewContext(PASS_RENEWAL_SCRIPT, { window });
    return (address, options) => window.fetch(address, options as never);
  }

  it("works in both tabs when two ask at once", async () => {
    const device = await pairDevice();
    const storage = new Map<string, string>();
    const tabs = [openTab(storage, device.cookie), openTab(storage, device.cookie)];
    await later(300);
    expect(storage.get(PASS_STORAGE)).toEqual(expect.any(String));
    const send = (tab: (typeof tabs)[number]) => tab("/api/claim-task", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    for (const tab of [...tabs, ...tabs]) expect((await send(tab)).status).toBe(400);
    storage.delete(PASS_STORAGE);
    expect((await Promise.all(tabs.map(send))).map((answer) => answer.status)).toEqual([400, 400]);
    storage.set(PASS_STORAGE, "a value the host no longer knows");
    expect((await Promise.all(tabs.map(send))).map((answer) => answer.status)).toEqual([400, 400]);
  });

  it("asks for it on every page of the network's way in, and on none of this machine's own", async () => {
    const device = await pairDevice();
    const tag = `<script src="${PASS_RENEWAL_SCRIPT_PATH}"></script>`;
    for (const path of ["/", "/rules"]) expect((await ask(path, { headers: device })).body).toContain(tag);
    const script = await ask(PASS_RENEWAL_SCRIPT_PATH, { headers: device });
    expect(script.body).toBe(PASS_RENEWAL_SCRIPT);

    const local = await startServer(0, { pass: makeHostPass() });
    try {
      const page = await (await fetch(`http://127.0.0.1:${local.port}/`)).text();
      expect(page).not.toContain(PASS_RENEWAL_SCRIPT_PATH);
      const refused = await fetch(`http://127.0.0.1:${local.port}${PASS_RENEWAL_PATH}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(refused.status).toBe(403);
    } finally {
      await local.close();
    }
  });
});
