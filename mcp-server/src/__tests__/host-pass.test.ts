import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { LINK_OPENED_ALREADY, NOT_THE_PERSONS_BROWSER, PASS_COOKIE, PASS_HEADER, PASS_LINK_PATH, PASS_SCRIPT, PASS_SCRIPT_PATH, PASS_STORAGE, makeHostPass, type HostPass } from "../host/pass";

/** A server that answers the link through the module and anything else with 200 when the request carries the pass. */
let server: Server;
let address: string;
let hostPass: HostPass;

beforeEach(async () => {
  hostPass = makeHostPass();
  server = createServer((request, response) => {
    if (hostPass.answerLink(request, response)) return;
    response.writeHead(hostPass.carries(request) ? 200 : 403, { "content-type": "text/plain" });
    response.end(hostPass.carries(request) ? "yours" : NOT_THE_PERSONS_BROWSER);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const secretOf = (link: string): string => String(new URL(link).searchParams.get("secret"));
const open = (url: string): Promise<Response> => fetch(url, { redirect: "manual" });
const withPass = (headers: Record<string, string>): Promise<Response> => fetch(`${address}/`, { headers });
const cookieOf = (response: Response): string => String(/^duncan-host-pass=([^;]+);/.exec(response.headers.get("set-cookie") ?? "")?.[1]);
const secondOf = (page: string): string => String(/data-pass="([^"]+)"/.exec(page)?.[1]);

/** The two values a browser holds after opening the link: the cookie from the header, the second value from the page. */
async function openAsBrowser(link: string): Promise<{ cookie: string; second: string }> {
  const response = await open(link);
  return { cookie: cookieOf(response), second: secondOf(await response.text()) };
}
const both = (held: { cookie: string; second: string }): Record<string, string> => ({ cookie: `${PASS_COOKIE}=${held.cookie}`, [PASS_HEADER]: held.second });

describe("the link", () => {
  it("carries a secret from the system's randomness, long enough not to be guessed, at the host's own address", () => {
    const link = hostPass.link(address);
    expect(link.startsWith(`${address}${PASS_LINK_PATH}?secret=`)).toBe(true);
    expect(secretOf(link)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(secretOf(makeHostPass().link(address))).not.toBe(secretOf(link));
  });

  it("with the right secret answers one small page that sets the cookie and hands the second value to the host's script", async () => {
    const response = await open(hostPass.link(address));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookie = String(response.headers.get("set-cookie"));
    expect(cookie.split("; ").slice(1)).toEqual(["Path=/", "Max-Age=2592000", "HttpOnly", "SameSite=Strict"]);
    expect(cookie).not.toMatch(/Domain=|Expires=/i);
    const page = await response.text();
    expect(page.match(/<script\b[^>]*>/g)).toEqual([`<script src="${PASS_SCRIPT_PATH}" data-pass="${secondOf(page)}">`]);
    expect(secondOf(page)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(secondOf(page)).not.toBe(cookieOf(response));
    expect(page).not.toMatch(/\son[a-z]+=|javascript:|<style|<link|<img|<iframe/i);
    expect(page).toMatch(/<noscript>[^<]*<p>The console's buttons need scripts\./);
  });

  it("is sent under a policy that runs only the host's own script and loads nothing else", async () => {
    const response = await open(hostPass.link(address));
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; script-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("has a script that keeps the second value for this address under the module's name and goes to the first page in place of the link", () => {
    expect(PASS_SCRIPT).toContain(`window.localStorage.setItem(${JSON.stringify(PASS_STORAGE)}, element.getAttribute("data-pass"))`);
    expect(PASS_SCRIPT).toContain('window.location.replace("/")');
    expect(PASS_SCRIPT).not.toMatch(/location\.(assign|href)|history\.push/);
    expect(() => new Function(PASS_SCRIPT)).not.toThrow();
  });

  it("opens once: a second opening is refused with its own sentence and sets nothing", async () => {
    const link = hostPass.link(address);
    const held = await openAsBrowser(link);
    const again = await open(link);
    expect(again.status).toBe(403);
    expect(again.headers.get("set-cookie")).toBeNull();
    const said = await again.text();
    expect(said).toBe(LINK_OPENED_ALREADY);
    expect(said).not.toContain(held.second);
    expect(LINK_OPENED_ALREADY).toContain("start the host again");
    expect((await withPass(both(held))).status).toBe(200);
  });

  it.each([
    ["a wrong secret", (link: string) => link.replace(/secret=.*/, "secret=wrong")],
    ["a secret one letter off", (link: string) => link.slice(0, -1) + (link.endsWith("A") ? "B" : "A")],
    ["no secret", (link: string) => link.replace(/\?.*/, "")],
    ["an empty secret", (link: string) => link.replace(/secret=.*/, "secret=")],
  ])("with %s is refused, sets nothing and leaves the link usable", async (_name, change) => {
    const link = hostPass.link(address);
    const response = await open(change(link));
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe(NOT_THE_PERSONS_BROWSER);
    expect((await open(link)).status).toBe(200);
  });

  it("is answered only to a GET, and a request of another kind does not use it up", async () => {
    const response = await fetch(hostPass.link(address), { method: "POST", redirect: "manual" });
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect((await open(hostPass.link(address))).status).toBe(200);
  });
});

describe("whether a request carries the pass", () => {
  it("is so with both the cookie and the second value in its header", async () => {
    const held = await openAsBrowser(hostPass.link(address));
    expect((await withPass(both(held))).status).toBe(200);
    expect((await withPass({ ...both(held), cookie: `other=1; ${PASS_COOKIE}=${held.cookie}; more=2` })).status).toBe(200);
  });

  it("is not so with the cookie alone, as another server of the machine is sent it, nor with the header alone", async () => {
    const held = await openAsBrowser(hostPass.link(address));
    const cookieAlone = await withPass({ cookie: `${PASS_COOKIE}=${held.cookie}` });
    expect(cookieAlone.status).toBe(403);
    expect(await cookieAlone.text()).toBe(NOT_THE_PERSONS_BROWSER);
    expect((await withPass({ [PASS_HEADER]: held.second })).status).toBe(403);
    expect((await fetch(`${address}/`)).status).toBe(403);
  });

  it("is not so with either value wrong, empty or swapped", async () => {
    const held = await openAsBrowser(hostPass.link(address));
    const wrongs: Record<string, string>[] = [
      { ...both(held), cookie: `${PASS_COOKIE}=${held.cookie}x` },
      { ...both(held), [PASS_HEADER]: `${held.second}x` },
      { ...both(held), [PASS_HEADER]: "" },
      { ...both(held), cookie: `${PASS_COOKIE}=` },
      { cookie: `${PASS_COOKIE}=${held.second}`, [PASS_HEADER]: held.cookie },
    ];
    for (const headers of wrongs) {
      expect((await withPass(headers)).status).toBe(403);
    }
  });

  it("is not so with the pair of a host started before, which needs the new link", async () => {
    const old = await openAsBrowser(hostPass.link(address));
    hostPass = makeHostPass();
    const refused = await withPass(both(old));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe(NOT_THE_PERSONS_BROWSER);
    const renewed = await openAsBrowser(hostPass.link(address));
    expect(renewed.cookie).not.toBe(old.cookie);
    expect(renewed.second).not.toBe(old.second);
    expect((await withPass(both(renewed))).status).toBe(200);
  });

  it("is not so with the values in any other place, or with the link's secret in their place", async () => {
    const link = hostPass.link(address);
    const held = await openAsBrowser(link);
    for (const response of [
      await fetch(`${address}/?${PASS_COOKIE}=${held.cookie}&${PASS_HEADER}=${held.second}`),
      await fetch(`${address}/`, { headers: { authorization: `Bearer ${held.cookie}`, [PASS_HEADER]: held.second } }),
      await fetch(`${address}/`, { headers: { [PASS_COOKIE]: held.cookie, [PASS_HEADER]: held.second } }),
      await withPass({ cookie: `other-name=${held.cookie}`, [PASS_HEADER]: held.second }),
      await withPass({ cookie: `${PASS_COOKIE}=${held.cookie}; ${PASS_HEADER}=${held.second}` }),
      await withPass({ cookie: `${PASS_COOKIE}=${secretOf(link)}`, [PASS_HEADER]: secretOf(link) }),
    ]) {
      expect(response.status).toBe(403);
    }
  });
});

describe("the secret and the pass", () => {
  it("appear in nothing the module writes or returns besides the link and its one answer", async () => {
    const link = hostPass.link(address);
    const secret = secretOf(link);
    const refused = await open(link.replace(/secret=.*/, "secret=wrong"));
    const answered = await open(link);
    const answeredHeaders = JSON.stringify([...answered.headers]);
    const page = await answered.text();
    const held = { cookie: cookieOf(answered), second: secondOf(page) };
    const again = await open(link);
    const cookieAlone = await withPass({ cookie: `${PASS_COOKIE}=${held.cookie}` });
    const others = [JSON.stringify(hostPass), NOT_THE_PERSONS_BROWSER, LINK_OPENED_ALREADY, PASS_SCRIPT, JSON.stringify([...refused.headers]), await refused.text(), JSON.stringify([...again.headers]), await again.text(), JSON.stringify([...cookieAlone.headers]), await cookieAlone.text(), JSON.stringify(process.env)];
    for (const text of [...others, answeredHeaders, page]) expect(text).not.toContain(secret);
    for (const text of others) {
      expect(text).not.toContain(held.cookie);
      expect(text).not.toContain(held.second);
    }
    expect(page).not.toContain(held.cookie);
    expect(answeredHeaders).not.toContain(held.second);
  });
});
