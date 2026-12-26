import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request, type RequestOptions } from "node:https";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let TEST_ROOT = "";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import * as dashboard from "../dashboard/server";
import { currentPidSpace } from "../heavy/registry";
import { shutWay } from "../host/devices";
import { alreadyRunningSentence, endHost, hostRecordPath, readHostRecord, startHost, type HostOptions, type HostStart } from "../host/instance";
import { NetworkProblem, type Interfaces } from "../host/network";
import { openTerminalCode } from "../host/pairing";
import { resolveHostNetwork, type NetworkSetting } from "../workspaces/part-settings";
import { makeCertificate } from "./helpers/certificates";
import { mcpRoot } from "./helpers/install-fixture";

/**
 * The host follows its address. The interfaces are a table the test changes, and every address in it
 * that the host is meant to listen on is one of loopback, so nothing here is reached from elsewhere.
 */

type Running = Extract<HostStart, { started: true }>;

let folder: string;
let port: number;
let table: Interfaces;
let certificate: { certificateFile: string; keyFile: string };
let running: Running | undefined;
let logged: string[];

const on = (address: string, netmask = "255.0.0.0"): NetworkInterfaceInfo => ({ address, netmask, family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null });

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const found = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(found));
    });
  });

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "host-address-"));
  TEST_ROOT = join(folder, "install");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  certificate = makeCertificate(folder);
  port = await freePort();
  table = { lan0: [on("127.0.0.2")] };
  logged = [];
  jest.spyOn(console, "error").mockImplementation((...words) => void logged.push(words.join(" ")));
});
afterEach(async () => {
  if (running !== undefined) await endHost(TEST_ROOT, running);
  running = undefined;
  jest.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

const setting = (changed: Partial<NetworkSetting> = {}): NetworkSetting => ({ name: "duncan.test", address: "lan0", port, ...certificate, ...changed });

async function start(changed: Partial<NetworkSetting> = {}, options: Partial<HostOptions> = {}): Promise<Running> {
  const result = await startHost(TEST_ROOT, 0, { network: setting(changed), interfaces: () => table, lookEveryMs: 40, ...options });
  if (!result.started) throw new Error(result.sentence);
  running = result;
  return result;
}

const isListening = (address: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: address, port }, () => resolve(true));
    socket.on("error", () => resolve(false));
    socket.on("connect", () => socket.destroy());
  });

async function until(condition: () => boolean | Promise<boolean>, what = "the change"): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`waited for ${what}: ${logged.join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A few looks of the host, after which what it did of a change is done. */
const looked = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300));

function ask(address: string, path: string, options: RequestOptions & { body?: string } = {}): Promise<{ status: number; body: string; cookie: string }> {
  return new Promise((resolve, reject) => {
    const { body, headers, ...rest } = options;
    const sent = request({ host: address, port, path, servername: "duncan.test", ca: readFileSync(certificate.certificateFile, "utf-8"), agent: false, ...rest, headers: { host: `duncan.test:${port}`, ...(body === undefined ? {} : { "content-length": String(Buffer.byteLength(body)) }), ...(headers as Record<string, string> | undefined) } }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text, cookie: String(response.headers["set-cookie"]).split(";")[0] }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

async function pair(address: string): Promise<string> {
  const { code } = openTerminalCode(TEST_ROOT, new Date());
  const answer = await ask(address, "/pair", { method: "POST", headers: { "content-type": "application/json", origin: `https://duncan.test:${port}` }, body: JSON.stringify({ code, name: "phone" }) });
  expect(answer.status).toBe(200);
  return answer.cookie;
}

describe("the setting that names an interface", () => {
  const given = { name: "duncan.test", port: 7443, certificateFile: "/etc/x/host.cert", keyFile: "/etc/x/host.secret" };

  it.each(["eth1", "wlan0", "eth0.100", "br-2eca17066996"])("takes %s", (address) => {
    expect(resolveHostNetwork({ ...given, address })).toEqual({ setting: { ...given, address } });
  });

  it.each(["192.168.1.300", "192.168.1", "duncan.test", "fe80::zz", "all of them", ""])("does not take %j for one", (address) => {
    expect(resolveHostNetwork({ ...given, address })).toEqual({ problem: expect.stringContaining("hostNetwork") });
  });
});

describe("a start on an interface", () => {
  it("listens on its one private address and on no other", async () => {
    await start();
    expect(await isListening("127.0.0.2")).toBe(true);
    expect(await isListening("127.0.0.1")).toBe(false);
    expect(await isListening("127.0.0.3")).toBe(false);
  });

  it("passes over the address of the link alone, which no device can be given", async () => {
    table = { lan0: [on("127.0.0.2"), { ...on("fe80::1", "ffff:ffff:ffff:ffff::"), family: "IPv6", scopeid: 2 }] };
    await start();
    expect(await isListening("127.0.0.2")).toBe(true);
  });

  it.each([
    ["has an address while the certificate is for another name", { lan0: [on("127.0.0.2")] }, { name: "other.test" }, "is not for other.test"],
    ["is not named, and the setting gives a public address in numbers", { lan0: [on("203.0.113.9")] }, { address: "203.0.113.9" }, "not a private address"],
  ] as [string, Interfaces, Partial<NetworkSetting>, string][])("does not start where the interface %s, a fault that will not pass", async (_case, given, changed, sentence) => {
    table = given;
    const fault = await start(changed).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(fault).toBeInstanceOf(NetworkProblem);
    expect((fault as NetworkProblem).message).toContain(sentence);
    expect((fault as NetworkProblem).mayPass).toBe(false);
    for (const address of ["127.0.0.1", "127.0.0.2", "127.0.0.3"]) expect(await isListening(address)).toBe(false);
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
  });
});

describe("a start on an interface with addresses the host must not take", () => {
  it.each([
    ["a public address beside the private one", { lan0: [on("127.0.0.2"), on("203.0.113.9")] }, {}, "public"],
    ["a public address alone", { lan0: [on("203.0.113.9")] }, {}, "public"],
    ["two private addresses", { lan0: [on("127.0.0.2"), on("127.0.0.3")] }, {}, "more than one"],
    ["another address than the number that is the name", { lan0: [on("127.0.0.3")] }, { name: "127.0.0.2" }, "is an address"],
  ] as [string, Interfaces, Partial<NetworkSetting>, string][])("starts closed and waits where it has %s", async (_case, given, changed, sentence) => {
    table = given;
    if (changed.name !== undefined) certificate = makeCertificate(folder, "numbered", `IP:${changed.name}`);
    const host = await start(changed);
    expect(host.record.closed).toContain(sentence);
    await looked();
    for (const address of ["127.0.0.1", "127.0.0.2", "127.0.0.3"]) expect(await isListening(address)).toBe(false);
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
    expect(readHostRecord(TEST_ROOT)).not.toHaveProperty("closed");
  });
});

describe("a start while the address is not there yet", () => {
  it.each([
    ["an interface with no address", "lan0", { lan0: [] }, "no address"],
    ["an interface that is not there", "lan0", { other0: [on("127.0.0.2")] }, "no address"],
    ["an interface with the address of the link alone", "lan0", { lan0: [{ ...on("fe80::1", "ffff:ffff:ffff:ffff::"), family: "IPv6" as const, scopeid: 2 }] }, "no address"],
    ["an address in numbers that no interface has", "127.0.0.2", {}, "no network interface"],
  ] as [string, string, Interfaces, string][])("waits for it: %s", async (_case, address, given, sentence) => {
    table = given;
    const host = await start({ address });
    expect(host.record).toMatchObject({ address: `https://duncan.test:${port}`, closed: expect.stringContaining(sentence) });
    expect(host.link).toBe("");
    await looked();
    for (const listened of ["127.0.0.1", "127.0.0.2"]) expect(await isListening(listened)).toBe(false);
    expect(logged.filter((line) => line.includes("closed"))).toHaveLength(1);
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
    expect(readHostRecord(TEST_ROOT)).not.toHaveProperty("closed");
    expect((await ask("127.0.0.2", "/pair")).status).toBeLessThan(500);
  });

  it("judges what comes: a public address keeps the way closed with a sentence, and a later change opens it", async () => {
    table = {};
    await start();
    table = { lan0: [on("203.0.113.9")] };
    await until(() => readHostRecord(TEST_ROOT)?.closed?.includes("public") === true);
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
  });
});

describe("a running host whose address changes", () => {
  it("closes the old one and opens the new one, the device still paired", async () => {
    await start();
    const cookie = await pair("127.0.0.2");
    table = { lan0: [on("127.0.0.3")] };
    await until(() => isListening("127.0.0.3"));
    expect(await isListening("127.0.0.2")).toBe(false);
    const page = await ask("127.0.0.3", "/", { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(page.body).toContain("was closed");
    expect(readHostRecord(TEST_ROOT)).toMatchObject({ address: `https://duncan.test:${port}` });
    expect(readHostRecord(TEST_ROOT)).not.toHaveProperty("closed");
  });

  it("closes the way while the address is gone, says so, and opens it again when it is back", async () => {
    const host = await start();
    const cookie = await pair("127.0.0.2");
    let isStreamOver = false;
    const stream = request({ host: "127.0.0.2", port, path: "/events", servername: "duncan.test", ca: readFileSync(certificate.certificateFile, "utf-8"), agent: false, headers: { host: `duncan.test:${port}`, cookie } }, (response) => {
      response.resume();
      response.on("close", () => (isStreamOver = true));
    });
    stream.on("error", () => (isStreamOver = true));
    stream.end();
    await looked();
    expect(isStreamOver).toBe(false);

    table = {};
    await until(() => isStreamOver, "the end of the stream");
    await until(async () => !(await isListening("127.0.0.2")));
    expect(logged.join("\n")).toContain("closed");
    expect(readHostRecord(TEST_ROOT)).toMatchObject({ closed: expect.stringContaining("no address") });
    expect(alreadyRunningSentence(readHostRecord(TEST_ROOT) as never)).toContain("closed");
    expect(await startHost(TEST_ROOT, 0)).toMatchObject({ started: false });

    for (const refused of [[on("127.0.0.2"), on("203.0.113.9")], [on("127.0.0.2"), on("127.0.0.3")], []]) {
      table = { lan0: refused };
      await looked();
      expect([await isListening("127.0.0.2"), await isListening("127.0.0.3"), await isListening("127.0.0.1")]).toEqual([false, false, false]);
    }
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
    expect((await ask("127.0.0.2", "/", { headers: { cookie } })).status).toBe(200);
    expect(host.runs).toBe(running?.runs);
  });

  it("follows an address given in numbers that leaves the machine and returns", async () => {
    await start({ address: "127.0.0.2" });
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
  });

  it("closes too when a public address comes beside the one it listens on", async () => {
    await start();
    table = { lan0: [on("127.0.0.2"), on("203.0.113.9")] };
    await until(async () => !(await isListening("127.0.0.2")));
  });

  it("goes on looking when the way cannot open for a fault that will not pass, says it once, and opens when it is put right", async () => {
    await start();
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    renameSync(certificate.certificateFile, `${certificate.certificateFile}.aside`);
    table = { lan0: [on("127.0.0.2")] };
    await until(() => readHostRecord(TEST_ROOT)?.closed?.includes("does not exist") === true);
    await looked();
    expect(logged.filter((line) => line.includes("does not exist"))).toHaveLength(1);
    expect(await isListening("127.0.0.2")).toBe(false);
    renameSync(`${certificate.certificateFile}.aside`, certificate.certificateFile);
    await until(() => isListening("127.0.0.2"));
  });

  it("opens anew when the network of the address changes, so that who is of it is judged by the new one", async () => {
    await start();
    const cookie = await pair("127.0.0.2");
    let isStreamOver = false;
    const stream = request({ host: "127.0.0.2", port, path: "/events", servername: "duncan.test", ca: readFileSync(certificate.certificateFile, "utf-8"), agent: false, headers: { host: `duncan.test:${port}`, cookie } }, (response) => {
      response.resume();
      response.on("close", () => (isStreamOver = true));
    });
    stream.on("error", () => (isStreamOver = true));
    stream.end();
    await looked();
    table = { lan0: [on("127.0.0.2", "255.255.255.0")] };
    await until(() => isStreamOver, "the end of the stream");
    await until(() => isListening("127.0.0.2"));
  });

  it("goes on for this machine alone when the way is shut while it is closed", async () => {
    const host = await start();
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    shutWay(TEST_ROOT, new Date());
    // Back before the host has seen the shut: the way must not open in between.
    table = { lan0: [on("127.0.0.2")] };
    await until(() => host.record.address?.startsWith("http://127.0.0.1:") === true);
    await looked();
    expect(logged.join("\n")).not.toContain("open again");
    expect(await isListening("127.0.0.2")).toBe(false);
    expect((await fetch(`${String(host.record.address)}/`)).status).toBe(200);
  });

  it("listens nowhere after its end, also when the end comes while the way is closed", async () => {
    const host = await start();
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    await endHost(TEST_ROOT, host);
    running = undefined;
    table = { lan0: [on("127.0.0.2")] };
    await looked();
    expect(await isListening("127.0.0.2")).toBe(false);
  });

  describe("a look that is opening the way", () => {
    /** Called each time the host reads the interfaces: a look that opens reads them once, just before it starts to listen. */
    let atRead: (() => void) | undefined;
    const startWatched = (): Promise<Running> => start({}, { interfaces: () => (atRead?.(), table) });
    const once = (act: () => void): void => {
      atRead = () => {
        atRead = undefined;
        act();
      };
    };
    const closeTheWay = async (): Promise<void> => {
      table = {};
      await until(async () => !(await isListening("127.0.0.2")) && readHostRecord(TEST_ROOT)?.closed !== undefined);
    };
    afterEach(() => (atRead = undefined));

    it("writes no record and leaves nothing listening when the host ends under it", async () => {
      const host = await startWatched();
      await closeTheWay();
      let ended: Promise<void> | undefined;
      once(() => (ended = endHost(TEST_ROOT, host)));
      table = { lan0: [on("127.0.0.2")] };
      await until(() => ended !== undefined, "the look that opens");
      await ended;
      running = undefined;
      await looked();
      expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
      expect(await isListening("127.0.0.2")).toBe(false);
    });

    it("leaves nothing listening when the way is shut under it", async () => {
      const host = await startWatched();
      await closeTheWay();
      let isShut = false;
      once(() => {
        shutWay(TEST_ROOT, new Date());
        isShut = true;
      });
      table = { lan0: [on("127.0.0.2")] };
      await until(() => isShut, "the look that opens");
      await until(() => host.record.address?.startsWith("http://127.0.0.1:") === true);
      await looked();
      expect(logged.join("\n")).not.toContain("open again");
      expect(await isListening("127.0.0.2")).toBe(false);
      expect(readHostRecord(TEST_ROOT)?.address).toBe(host.record.address);
    });

    it("says and records nothing more when the way is shut and the opening fails", async () => {
      const host = await startWatched();
      await closeTheWay();
      let isShut = false;
      once(() => {
        shutWay(TEST_ROOT, new Date());
        isShut = true;
      });
      table = { lan0: [on("203.0.113.9")] };
      await until(() => isShut, "the look that opens");
      await until(() => host.record.address?.startsWith("http://127.0.0.1:") === true);
      expect(logged.join("\n")).not.toContain("public");
    });
  });
});

const hold = (address: string): Promise<Server> =>
  new Promise((resolve) => {
    const holder = createServer();
    holder.listen(port, address, () => resolve(holder));
  });

const let_go = (holder: Server): Promise<void> => new Promise((resolve) => void holder.close(() => resolve()));

describe("an opening that fails at the port", () => {
  it("keeps its watchers through an error of a server that listens", async () => {
    const watchers = (): number => process.getActiveResourcesInfo().filter((name) => name === "FSEventWrap").length;
    const host = await start();
    // The watchers of the test before go a moment after its host.
    await looked();
    const listening = watchers();
    host.handle.server.emit("error", new Error("too many open files"));
    host.handle.server.emit("error", new Error("too many open files"));
    await looked();
    expect(watchers()).toBe(listening);
    expect(await isListening("127.0.0.2")).toBe(true);
    expect(logged.some((line) => line.includes("too many open files"))).toBe(true);
  });

  it("leaves no watcher of the projects and no timer of the certificate behind", async () => {
    await start();
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    await looked();
    const watchers = (): number => process.getActiveResourcesInfo().filter((name) => name === "FSEventWrap").length;
    const before = watchers();
    const timers = jest.spyOn(global, "setInterval");
    const cleared = jest.spyOn(global, "clearInterval");
    const holder = await hold("127.0.0.2");
    table = { lan0: [on("127.0.0.2")] };
    await until(() => logged.join("\n").includes("EADDRINUSE"));
    await looked();
    const reloads = timers.mock.results.filter((_, index) => timers.mock.calls[index][1] === 60_000).map((result) => result.value as unknown);
    expect(reloads.length).toBeGreaterThan(1);
    expect(reloads.filter((timer) => !cleared.mock.calls.some(([given]) => given === timer))).toEqual([]);
    expect(watchers()).toBe(before);
    await let_go(holder);
    await until(() => logged.join("\n").includes("open again"));
  });
});

describe("a shut or an end while the way is opened anew", () => {
  it.each(["shut", "end"])("opens nothing where the %s comes while the old address closes", async (what) => {
    let atRead: (() => void) | undefined;
    const host = await start({}, { interfaces: () => (atRead?.(), table) });
    const opened = jest.spyOn(dashboard, "startServer");
    let ended: Promise<void> | undefined;
    let isDone = false;
    atRead = () => {
      atRead = undefined;
      if (what === "shut") shutWay(TEST_ROOT, new Date());
      else ended = endHost(TEST_ROOT, host);
      isDone = true;
    };
    table = { lan0: [on("127.0.0.3")] };
    await until(() => isDone, "the look that sees the change");
    await ended;
    await looked();
    await looked();
    // A count, not the calls: they hold the certificate's key, which a failure would print.
    expect(opened.mock.calls.filter(([, options]) => options?.network !== undefined).length).toBe(0);
    if (what === "end") running = undefined;
  });
});

describe("an end while the way is being shut", () => {
  it("leaves no listener and no record", async () => {
    const host = await start();
    const real = dashboard.startServer;
    let ended: Promise<void> | undefined;
    let local: Promise<dashboard.ServeHandle> | undefined;
    jest.spyOn(dashboard, "startServer").mockImplementation((given, options) => {
      const started = real(given, options);
      if (options?.network === undefined) {
        local = started;
        ended = endHost(TEST_ROOT, host);
      }
      return started;
    });
    shutWay(TEST_ROOT, new Date());
    await until(() => ended !== undefined, "the server for this machine");
    await ended;
    running = undefined;
    const handle = await (local as Promise<dashboard.ServeHandle>);
    await looked();
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
    expect(handle.server.listening).toBe(false);
  });

  it("starts no server for this machine where the end comes first", async () => {
    const host = await start();
    const opened = jest.spyOn(dashboard, "startServer");
    const close = host.handle.close;
    let ended: Promise<void> | undefined;
    jest.spyOn(host.handle, "close").mockImplementationOnce(async () => {
      ended = endHost(TEST_ROOT, host);
      await close();
    });
    shutWay(TEST_ROOT, new Date());
    await until(() => ended !== undefined, "the shut");
    await ended;
    running = undefined;
    await looked();
    expect(opened).not.toHaveBeenCalled();
    expect(existsSync(hostRecordPath(TEST_ROOT))).toBe(false);
  });
});

describe("a record that is another host's", () => {
  const another = (changed: Record<string, unknown> = {}): string => `${JSON.stringify({ address: "https://duncan.test:9", pid: 1, processStarted: "1", pidSpace: "another", root: TEST_ROOT, startedAt: "2026-12-14T08:00:00.000Z", ...changed })}\n`;

  it("is not replaced by a shut, a change of the way or removed by the end", async () => {
    const host = await start();
    writeFileSync(hostRecordPath(TEST_ROOT), another());
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    await looked();
    expect(readFileSync(hostRecordPath(TEST_ROOT), "utf-8")).toBe(another());
    shutWay(TEST_ROOT, new Date());
    await until(() => host.record.address?.startsWith("http://127.0.0.1:") === true);
    expect(readFileSync(hostRecordPath(TEST_ROOT), "utf-8")).toBe(another());
    await endHost(TEST_ROOT, host);
    running = undefined;
    expect(readFileSync(hostRecordPath(TEST_ROOT), "utf-8")).toBe(another());
  });

  it("is told apart from one's own also where only its process's start differs", async () => {
    const host = await start();
    const text = another({ pid: process.pid, pidSpace: currentPidSpace() });
    writeFileSync(hostRecordPath(TEST_ROOT), text);
    await endHost(TEST_ROOT, host);
    running = undefined;
    expect(readFileSync(hostRecordPath(TEST_ROOT), "utf-8")).toBe(text);
  });
});

describe("the end of a host that follows its address", () => {
  it("is not over before a look that is opening the way is over", async () => {
    const host = await start();
    table = {};
    await until(async () => !(await isListening("127.0.0.2")));
    const real = dashboard.startServer;
    let release: (() => void) | undefined;
    jest.spyOn(dashboard, "startServer").mockImplementation(async (given, options) => {
      await new Promise<void>((resolve) => (release = resolve));
      return real(given, options);
    });
    table = { lan0: [on("127.0.0.2")] };
    await until(() => release !== undefined, "the look that opens");
    let isOver = false;
    const ended = endHost(TEST_ROOT, host).then(() => (isOver = true));
    await looked();
    expect(isOver).toBe(false);
    release?.();
    await ended;
    running = undefined;
    expect(await isListening("127.0.0.2")).toBe(false);
  });

  it("ends its watching before it removes its record", async () => {
    const timers = jest.spyOn(global, "setInterval");
    const host = await start();
    const watches = timers.mock.results.filter((_, index) => [40, 500].includes(Number(timers.mock.calls[index][1]))).map((result) => result.value as unknown);
    expect(watches).toHaveLength(2);
    const clear = global.clearInterval;
    const recordThen = new Map<unknown, boolean>();
    jest.spyOn(global, "clearInterval").mockImplementation((timer) => {
      if (watches.includes(timer) && !recordThen.has(timer)) recordThen.set(timer, existsSync(hostRecordPath(TEST_ROOT)));
      clear(timer);
    });
    await endHost(TEST_ROOT, host);
    running = undefined;
    expect([...recordThen.values()]).toEqual([true, true]);
  });
});

describe("an address the system does not have though the interfaces name it", () => {
  it("is waited for, as one that is not there", async () => {
    // A private address no interface of this machine has: the table says otherwise, and the system refuses the listen.
    table = { lan0: [on("10.231.207.199")] };
    const host = await start();
    expect(host.record.closed).toContain("EADDRNOTAVAIL");
    table = { lan0: [on("127.0.0.2")] };
    await until(() => isListening("127.0.0.2"));
  });
});

describe("two interfaces with one address", () => {
  it("is judged by the mask of the named one, at the start and at each look", async () => {
    table = { eth0: [on("127.0.0.2", "255.0.0.0")], lan0: [on("127.0.0.2", "255.255.255.0")] };
    await start();
    await looked();
    expect(logged.join("\n")).not.toContain("closed");
    expect(await isListening("127.0.0.2")).toBe(true);
  });
});

describe("a look that fails unexpectedly", () => {
  /** A host in a process of its own, so that what would end a host ends that one. It reads its interfaces from a file. */
  const hostProgram = (tableFile: string): string => `
    import { readFileSync } from "node:fs";
    const { startHost } = await import(${JSON.stringify(pathToFileURL(join(mcpRoot, "src", "host", "instance.ts")).href)});
    const result = await startHost(${JSON.stringify(TEST_ROOT)}, 0, { network: ${JSON.stringify(setting())}, interfaces: () => JSON.parse(readFileSync(${JSON.stringify(tableFile)}, "utf-8")), lookEveryMs: 40 });
    console.log(result.started ? "started" : result.sentence);
  `;

  it("is logged and tried again where the record cannot be written, and the host stays", async () => {
    const tableFile = join(folder, "interfaces.json");
    const interfaces = (value: Interfaces): void => {
      writeFileSync(`${tableFile}.next`, JSON.stringify(value));
      renameSync(`${tableFile}.next`, tableFile);
    };
    interfaces(table);
    const program = join(folder, "host.mjs");
    writeFileSync(program, hostProgram(tableFile));
    const child = spawn(process.execPath, ["--import", pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href, program], { env: { ...process.env, DUNCAN_ROOT: TEST_ROOT }, stdio: ["ignore", "pipe", "pipe"] });
    let printed = "";
    child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const says = (what: string): Promise<void> => until(() => printed.includes(what) || child.exitCode !== null, `${what} in: ${printed}`);
    try {
      await until(() => printed.includes("started"), `a start: ${printed}`);
      // The record is written beside and renamed over: a folder in the way of the file beside it fails the write, as a full disk does.
      const inTheWay = `${hostRecordPath(TEST_ROOT)}.${child.pid}.next`;
      mkdirSync(inTheWay);
      interfaces({});
      await says("could not be written");
      await looked();
      // What the host wrote is shown when it ended.
      expect([child.exitCode, child.exitCode === null ? "" : printed]).toEqual([null, ""]);
      expect(printed.split("could not be written")).toHaveLength(2);
      expect(readHostRecord(TEST_ROOT)).not.toHaveProperty("closed");
      rmSync(inTheWay, { recursive: true });
      await until(() => readHostRecord(TEST_ROOT)?.closed !== undefined, `the record written: ${printed}`);
      mkdirSync(inTheWay);
      interfaces({ lan0: [on("127.0.0.2")] });
      await until(() => isListening("127.0.0.2"), `the way open: ${printed}`);
      await looked();
      expect(readHostRecord(TEST_ROOT)).toHaveProperty("closed");
      rmSync(inTheWay, { recursive: true });
      await until(() => readHostRecord(TEST_ROOT)?.closed === undefined, `the record written: ${printed}`);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill("SIGKILL");
    }
  }, 60_000);
});
