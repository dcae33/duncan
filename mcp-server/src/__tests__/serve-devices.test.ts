import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { hostAddresses, startServer, type ServeHandle } from "../dashboard/server";
import { strangerPage } from "../dashboard/devices-view";
import { DEVICES_SCRIPT_PATH } from "../dashboard/devices-script";
import { addDevice } from "../host/devices";
import { checkNetwork, ownNameOf } from "../host/network";
import { createPairing, pairedDevices, pairedWhoAsks, type PairedWhoAsks, type Pairing } from "../host/pairing";
import { PASS_HEADER, PASS_STORAGE } from "../host/pass";
import { createRefusalLog, type RefusalLog } from "../host/refusals";
import { createSession } from "../host/sessions";
import { writeRefusal } from "../utils/local-request";
import { makeCertificate } from "./helpers/certificates";

/** Pairing and the person's devices through the pages' own addresses, and a policy on every page. */

const DAY_MS = 86_400_000;

let folder: string;
let authority: string;
let files: { certificateFile: string; keyFile: string };
let handle: ServeHandle;
let who: PairedWhoAsks;
let pairing: Pairing;
let refusals: RefusalLog;
let port: number;
let session: string;
let ahead = 0;

async function start(): Promise<void> {
  pairing = createPairing(TEST_ROOT);
  refusals = createRefusalLog(TEST_ROOT);
  refusals.seen();
  const network = checkNetwork({ name: "duncan.test", address: "127.0.0.1", port: 7443, ...files }, [TEST_ROOT]);
  const ownName = (): ReturnType<typeof ownNameOf> => ownNameOf("duncan.test", port);
  who = pairedWhoAsks(TEST_ROOT, { pairing, stranger: strangerPage(), refusalOfWrite: (asked) => writeRefusal(asked, ownName()), onRefused: (asked) => refusals.note(asked.socket.remoteAddress) });
  handle = await startServer(0, {
    who,
    devices: pairedDevices(TEST_ROOT, { pairing, sweep: who.sweep, refusals, address: () => ownName().origin }),
    network: { ...network, outside: [TEST_ROOT], refusals, now: () => new Date(Date.now() + ahead) },
  });
  port = handle.port;
}

beforeEach(async () => {
  ahead = 0;
  folder = await mkdtemp(join(tmpdir(), "serve-devices-"));
  TEST_ROOT = join(folder, "install");
  const project = join(TEST_ROOT, "domains", "it", "projects", "alpha");
  mkdirSync(join(project, "state"), { recursive: true });
  writeFileSync(join(project, "project.md"), "# alpha\n\nThe alpha project.\n");
  writeFileSync(join(project, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones:\n  - m1\n");
  mkdirSync(join(project, "plans"), { recursive: true });
  writeFileSync(join(project, "plans", "m1.md"), "# m1\n\n## Phase 1: x\n\n- task: T1\n  name: one\n- task: T2\n  name: two\n");
  mkdirSync(join(project, "state", "milestones"), { recursive: true });
  writeFileSync(join(project, "state", "milestones", "m1.yaml"), "version: 1\nmilestone: m1\nplan: plans/m1.md\ntasks:\n  T1:\n    status: completed\n");
  files = makeCertificate(folder);
  authority = readFileSync(files.certificateFile, "utf-8");
  session = createSession(TEST_ROOT, { project: "alpha", firstWords: "the marmalade words" }).id;
  await start();
});
afterEach(async () => {
  await handle.close();
  who.close();
  refusals.close();
  await rm(folder, { recursive: true, force: true });
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function ask(path: string, options: { method?: string; headers?: Record<string, string>; body?: string; from?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        servername: "duncan.test",
        ca: authority,
        agent: false,
        ...(options.from === undefined ? {} : { localAddress: options.from }),
        headers: { host: `duncan.test:${port}`, ...(options.body === undefined ? {} : { "content-length": String(Buffer.byteLength(options.body)) }), ...options.headers },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk: Buffer) => (body += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
      },
    );
    sent.on("error", reject);
    sent.end(options.body);
  });
}

type Device = Record<string, string>;
const post = (path: string, device: Device, body: unknown): Promise<Answer> =>
  ask(path, { method: "POST", headers: { "content-type": "application/json", origin: `https://duncan.test:${port}`, ...device }, body: JSON.stringify(body) });
const page = async (path: string, device: Device): Promise<string> => (await ask(path, { headers: device })).body;

async function pairWith(code: string, name: string): Promise<Device> {
  const answer = await post("/pair", {}, { code, name });
  expect(answer.status).toBe(200);
  return { cookie: String(answer.headers["set-cookie"]).split(";")[0], [PASS_HEADER]: (JSON.parse(answer.body) as { second: string }).second };
}
const first = (name = "first phone"): Promise<Device> => {
  const opened = pairing.openCode();
  if ("pausedUntil" in opened) throw new Error("paused");
  return pairWith(opened.code, name);
};
/** A further device, paired by a code that a paired one shows. */
async function further(by: Device, name: string): Promise<Device> {
  const shown = JSON.parse((await post("/api/device-code", by, {})).body) as { code: string };
  return pairWith(shown.code, name);
}
const idOf = async (by: Device, name: string): Promise<string> => {
  const rows = [...(await page("/devices", by)).matchAll(/data-remove="([0-9a-f]+)" data-name="([^"]*)"/g)];
  return String(rows.find((row) => row[2] === name)?.[1]);
};

describe("the page for a device that is not paired", () => {
  it("has a box for the code and one for a name, needs nothing from elsewhere and names nothing", async () => {
    const answer = await ask("/");
    expect(answer.status).toBe(401);
    expect(answer.body).toMatch(/<input[^>]*name="code"/);
    expect(answer.body).toMatch(/<input[^>]*name="name"/);
    expect(answer.body).toMatch(/<button[^>]*type="submit"/);
    expect(answer.body).not.toMatch(/src=|href=|url\(|duncan|alpha|claude|marmalade/i);
    expect((await ask("/devices")).body).toBe(answer.body);
    expect(answer.headers["content-security-policy"]).toContain("connect-src 'self'");
  });

  it("sends what was typed, keeps the second value and goes to the first page; a refusal is said", async () => {
    const script = String(/<script>([\s\S]*)<\/script>/.exec(strangerPage().body)?.[1]);
    const stored = new Map<string, string>();
    const gone: string[] = [];
    const said = { textContent: "" };
    let submit: (event: { preventDefault: () => void }) => void = () => {};
    let status = 403;
    const sent: unknown[] = [];
    const elements: Record<string, unknown> = {
      pair: { addEventListener: (_kind: string, listener: typeof submit) => (submit = listener) },
      code: { value: "ABCDE-23456" },
      name: { value: "my phone" },
      said,
      go: { disabled: false },
    };
    runInNewContext(script, {
      document: { getElementById: (id: string) => elements[id] },
      window: { localStorage: { setItem: (key: string, value: string) => void stored.set(key, value) }, location: { replace: (to: string) => gone.push(to) } },
      fetch: async (address: string, options: { body: string }) => {
        sent.push([address, JSON.parse(options.body)]);
        return { ok: status === 200, status, json: async () => (status === 200 ? { second: "the second value", keep: PASS_STORAGE, name: "my phone" } : { error: "That code was not taken." }) };
      },
    });
    const press = async (): Promise<void> => {
      submit({ preventDefault: () => {} });
      await new Promise((resolve) => setImmediate(resolve));
    };
    await press();
    expect([said.textContent, gone]).toEqual(["That code was not taken.", []]);
    status = 200;
    await press();
    expect(sent[1]).toEqual(["/pair", { code: "ABCDE-23456", name: "my phone" }]);
    expect([stored.get(PASS_STORAGE), gone]).toEqual(["the second value", ["/"]]);
  });
});

describe("the page of the devices", () => {
  it("lists each with its name and times and says which one asks", async () => {
    const mine = await first("kitchen tablet");
    await further(mine, "old <phone>");
    const body = await page("/devices", mine);
    expect(body).toContain("kitchen tablet");
    expect(body).toContain("old &lt;phone&gt;");
    expect(body).toMatch(/Paired .*Last used /);
    expect(body.match(/This device</g)).toHaveLength(1);
    expect(body).toContain(`<script src="${DEVICES_SCRIPT_PATH}"></script>`);
    expect((await ask(DEVICES_SCRIPT_PATH, { headers: mine })).body).toContain("/api/device-remove");
    expect(await page("/", mine)).toContain('href="/devices"');
  });

  it("shows a code that pairs one more device, with the address to open", async () => {
    const mine = await first();
    const shown = JSON.parse((await post("/api/device-code", mine, {})).body) as { code: string; address: string };
    expect(shown.code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    expect(shown.address).toBe(`https://duncan.test:${port}`);
    const other = await pairWith(shown.code, "laptop");
    expect((await ask("/", { headers: other })).status).toBe(200);
  });

  it("takes a device off, and what it holds open ends at once", async () => {
    const mine = await first();
    const other = await further(mine, "lost phone");
    const ended = new Promise<string>((resolve) => {
      const sent = request({ host: "127.0.0.1", port, path: `/host/sessions/${session}/stream`, servername: "duncan.test", ca: authority, agent: false, headers: { host: `duncan.test:${port}`, ...other } }, (response) => {
        response.on("data", () => {});
        response.on("close", () => resolve("ended"));
      });
      sent.on("error", () => resolve("ended"));
      sent.end();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await post("/api/device-remove", mine, { device: await idOf(mine, "lost phone") })).status).toBe(200);
    expect(await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve("open"), 150))])).toBe("ended");
    expect((await ask("/", { headers: other })).status).toBe(401);
    expect((await post("/api/device-remove", mine, { device: "nobody" })).status).toBe(400);
  });

  it("ends what a device holds before the removal is answered, not at the next look", () => {
    const device = addDevice(TEST_ROOT, { name: "x", tokenDigest: "t", secondDigest: "s", at: new Date() });
    let swept = 0;
    const devices = pairedDevices(TEST_ROOT, { pairing, sweep: () => (swept += 1), refusals, address: () => "" });
    expect([devices.remove(device.id), swept]).toEqual([true, 1]);
  });

  it("takes off the one in the hand too, after which the next one comes in from the terminal's code", async () => {
    const mine = await first();
    expect((await post("/api/device-remove", mine, { device: await idOf(mine, "first phone") })).status).toBe(200);
    expect((await ask("/devices", { headers: mine })).status).toBe(401);
  });

  it("gives no code and takes nothing off from another site's page", async () => {
    const mine = await first();
    for (const path of ["/api/device-code", "/api/device-remove"]) {
      expect((await post(path, { ...mine, origin: "https://elsewhere.test" }, {})).status).toBe(403);
      expect((await post(path, { cookie: mine.cookie }, {})).status).toBe(403);
    }
  });
});

describe("the notices at the top of a page", () => {
  it("tell every other device once that a new one was paired, with its name and the time", async () => {
    const mine = await first();
    const other = await further(mine, "guest tablet");
    expect(await page("/", other)).not.toContain("A new device was paired");
    const told = await page("/alpha.html", mine);
    expect(told).toMatch(/A new device was paired: <b>guest tablet<\/b>, [^<]*\d\d:\d\d/);
    expect(await page("/alpha.html", mine)).not.toContain("A new device was paired");
  });

  it("say how many tries were refused until the devices were looked at", async () => {
    const mine = await first();
    await ask("/host/sessions", { from: "127.0.0.5" });
    await ask("/host/sessions", { from: "127.0.0.5" });
    expect(await page("/rules", mine)).toContain("2 tries to get in were refused");
    expect(await page("/devices", mine)).toContain("127.0.0.5");
    expect(await page("/rules", mine)).not.toContain("refused since");
  });

  it("say when the certificate ends, once that is near and not before", async () => {
    const mine = await first();
    expect(await page("/", mine)).not.toContain("certificate ends");
    ahead = 80 * DAY_MS;
    expect(await page("/", mine)).toContain("certificate ends on");
  });
});

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf-8").digest("base64")}'`;

/** What a browser would refuse to run or draw on this page under the policy it came with. */
function blockedBy(policy: string, html: string): string[] {
  const directive = (name: string): string => policy.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";
  const blocked: string[] = [];
  for (const [, style] of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) if (!directive("style-src").includes(hashOf(style))) blocked.push("a style element");
  for (const [, value] of html.matchAll(/<[^>]* style="([^"]*)"/g)) if (!(directive("style-src").includes("'unsafe-hashes'") && directive("style-src").includes(hashOf(value)))) blocked.push(`style="${value}"`);
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) if (!directive("script-src").includes(hashOf(script))) blocked.push("an inline script");
  if (/<script src=/.test(html) && !directive("script-src").includes("'self'")) blocked.push("a served script");
  if (/<[a-z][^>]* on[a-z]+=/i.test(html)) blocked.push("a handler attribute");
  if (/<form[^>]* method="get"/.test(html) && !directive("form-action").includes("'self'")) blocked.push("the search form");
  return blocked;
}

describe("the policy", () => {
  it("is on every page the host sends, lets the page's own things through and nothing else", async () => {
    const mine = await first();
    const whatChanged = join(TEST_ROOT, "domains", "it", "projects", "alpha", "what-changed", "page");
    mkdirSync(whatChanged, { recursive: true });
    writeFileSync(join(whatChanged, "index.html"), "<!doctype html><title>bare</title>");
    mkdirSync(join(TEST_ROOT, "domains", "it", "projects", "alpha", "state", "cards"), { recursive: true });
    const card = { id: "C1", taskRef: "T1", class: "pattern", status: "open", ts: "2026-03-01T10:00:00Z", context: "Which?", options: [{ label: "a", tradeoff: "x" }, { label: "b", tradeoff: "y" }], recommendation: { option: "a", why: "z" }, default: "a" };
    writeFileSync(join(TEST_ROOT, "domains", "it", "projects", "alpha", "state", "cards", "m1.yaml"), JSON.stringify({ v: 1, cards: [card] }));
    const paths = [...hostAddresses(session).filter((entry) => entry.method === "GET").map((entry) => entry.path), "/knowledge/alpha?q=x"];
    const seen: string[] = [];
    for (const path of paths) {
      if (path.endsWith("/stream") || path === "/events") continue;
      const answer = await ask(path, { headers: mine });
      if (!String(answer.headers["content-type"]).startsWith("text/html")) continue;
      seen.push(path);
      const policy = String(answer.headers["content-security-policy"]);
      expect({ path, policy: policy.startsWith("default-src 'none'"), framed: policy.includes("frame-ancestors 'none'") || answer.headers["x-frame-options"] === "DENY" }).toEqual({ path, policy: true, framed: true });
      expect({ path, inline: /script-src[^;]*'unsafe-inline'|style-src[^;]*'unsafe-inline'|script-src[^;]*'unsafe-eval'/.test(policy) }).toEqual({ path, inline: false });
      expect({ path, blocked: blockedBy(policy, answer.body) }).toEqual({ path, blocked: [] });
    }
    for (const expected of ["/", "/alpha.html", "/cards/alpha/m1", "/timeline/alpha/m1", "/knowledge/alpha", "/rules", `/sessions/${session}`, "/devices"]) expect(seen).toContain(expected);
    expect(await page("/alpha.html", mine)).toContain('style="width:');
    expect(await page("/cards/alpha/m1", mine)).toContain('data-card-answer="C1"');
  });
});
