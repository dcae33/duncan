import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startProxy, type ProxyHandle } from "../annotate/proxy";
import { startServer, type ServeHandle } from "../dashboard/server";
import { makeHostPass } from "../host/pass";
import { isNamedLocally, writeRefusal } from "../utils/local-request";
import { openLink, type PassHeaders } from "./helpers/open-link";

const asked = (headers: Record<string, string>): IncomingMessage => ({ headers }) as unknown as IncomingMessage;
const OWN = { host: "localhost:7317", "content-type": "application/json" };

describe("a request to a server of this machine", () => {
  it.each(["localhost", "localhost:7317", "127.0.0.1:7317", "[::1]:7317", "app.localhost:4200", "LOCALHOST:7317"])("may name it %s", (host) => {
    expect(isNamedLocally(asked({ host }))).toBe(true);
  });

  it.each(["evil.example.com", "evil.example.com:7317", "localhost.example.com", "127.0.0.1.example.com:7317", "192.168.1.5:7317"])("may not name it %s", (host) => {
    expect(isNamedLocally(asked({ host }))).toBe(false);
    expect(writeRefusal(asked({ ...OWN, host }))).toContain("own name");
  });

  it.each<[string, Record<string, string>]>([
    ["no page at all", {}],
    ["its own page", { origin: "http://localhost:7317", "sec-fetch-site": "same-origin" }],
    ["a charset beside the kind", { "content-type": "application/json; charset=utf-8" }],
  ])("may change something from %s", (_name, headers) => {
    expect(writeRefusal(asked({ ...OWN, ...headers }))).toBeNull();
  });

  it.each<[string, Record<string, string>]>([
    ["another site", { origin: "https://evil.example.com" }],
    ["another port of this machine", { origin: "http://localhost:4200" }],
    ["a page that hides where it is from", { origin: "null" }],
    ["another site, by the browser's word", { "sec-fetch-site": "cross-site" }],
    ["a sibling site, by the browser's word", { "sec-fetch-site": "same-site" }],
    ["a form", { "content-type": "text/plain" }],
  ])("may not change anything from %s", (_name, headers) => {
    expect(writeRefusal(asked({ ...OWN, ...headers }))).not.toBeNull();
  });

  it("may not change anything without saying what it sends", () => {
    expect(writeRefusal(asked({ host: "localhost:7317" }))).toContain("JSON");
  });
});

/** A request with headers of the test's own, which fetch would not let through. */
function send(port: number, method: string, path: string, headers: Record<string, string>, body = ""): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, method, path, headers: { "content-length": Buffer.byteLength(body), ...headers } }, (answer) => {
      let text = "";
      answer.on("data", (chunk) => (text += chunk));
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body: text }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

describe("the servers", () => {
  let console_: ServeHandle;
  let proxy: ProxyHandle;
  let app: Server;
  let marksDir: string;
  let browser: PassHeaders;
  let appWasSent: (string | undefined)[];

  beforeEach(async () => {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "local-request-"));
    marksDir = join(TEST_ROOT, "marks");
    const pass = makeHostPass();
    console_ = await startServer(0, { pass });
    browser = await openLink(pass.link(`http://127.0.0.1:${console_.port}`));
    appWasSent = [];
    app = createServer((request, response) => {
      appWasSent.push(request.headers.cookie);
      response.end("app");
    });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    proxy = await startProxy({ target: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, port: 0, project: "demo", marksDir });
  });
  afterEach(async () => {
    await console_.close();
    await proxy.close();
    await new Promise((resolve) => app.close(resolve));
    await rm(TEST_ROOT, { recursive: true, force: true });
  });

  const FORM = { "content-type": "text/plain", origin: "https://evil.example.com" };

  it("refuse a change sent by a page of another site", async () => {
    const body = JSON.stringify({ project: "demo" });
    for (const command of ["claim-task", "update-status", "complete", "answer-card"]) {
      expect(await send(console_.port, "POST", `/api/${command}`, FORM, body)).toMatchObject({ status: 403 });
    }
    const own = await send(console_.port, "POST", "/api/claim-task", { "content-type": "application/json", ...browser }, body);
    expect(own).toMatchObject({ status: 400, body: expect.stringContaining("Missing required") });
  });

  it("refuse a mark left by a page of another site", async () => {
    const route = "/__annotate__/mark";
    expect(await send(proxy.port, "POST", route, FORM, "{}")).toMatchObject({ status: 403 });
    expect(await send(proxy.port, "POST", route, { "content-type": "application/json" }, "{}")).toMatchObject({ status: 400 });
    expect(await readdir(marksDir).catch(() => [])).toEqual([]);
  });

  it("show the console's pages under no other name", async () => {
    expect(await send(console_.port, "GET", "/", { host: "evil.example.com" })).toMatchObject({ status: 403 });
    expect(await send(console_.port, "GET", "/", { host: "localhost" })).toMatchObject({ status: 200 });
  });

  it("let a server behind the proxy that is sent the person's cookie change nothing at the console with it", async () => {
    expect(await send(proxy.port, "GET", "/", { cookie: browser.cookie })).toMatchObject({ status: 200, body: "app" });
    expect(appWasSent).toEqual([browser.cookie]);
    const body = JSON.stringify({ project: "demo" });
    expect(await send(console_.port, "POST", "/api/claim-task", { "content-type": "application/json", cookie: String(appWasSent[0]) }, body)).toMatchObject({ status: 403 });
  });

  it("leave the app behind the proxy as it was", async () => {
    expect(await send(proxy.port, "POST", "/save", FORM, "x")).toMatchObject({ status: 200, body: "app" });
  });
});
