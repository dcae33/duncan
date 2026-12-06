/**
 * The transparent case: everything reaches the dev server and comes back as itself.
 *
 * This suite guards the property the whole tool rests on, so it is deliberately about what does NOT
 * change. It asserts byte-identity only on the responses the proxy has no business touching — JSON,
 * CSS, JavaScript, images — and never on HTML, because HTML is the one content type the proxy is
 * built to add a script tag to. Asserting HTML identity here would encode "no injection yet" as a
 * permanent rule and force this file to be edited the moment injection lands, which is how a
 * regression test quietly becomes a rubber stamp. What HTML must preserve is asserted in inject.test.
 */

import { startProxy, forwardRequestHeaders, type ProxyHandle } from "../annotate/proxy";
import { startFakeUpstream, PNG_BYTES, type FakeUpstreamHandle } from "./helpers/fake-upstream";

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

const at = (path: string): string => `http://127.0.0.1:${proxy.port}${path}`;

describe("forwardRequestHeaders", () => {
  it("points host at the dev server and drops the per-hop headers", () => {
    const forwarded = forwardRequestHeaders(
      {
        host: "localhost:7318",
        connection: "keep-alive",
        "transfer-encoding": "chunked",
        accept: "text/html",
        cookie: "session=abc",
      },
      "127.0.0.1:4200",
    );

    // Host is rewritten on purpose: dev servers that check it answer "Invalid Host header" otherwise,
    // and that failure reads as the app being broken rather than as the proxy being in the way.
    expect(forwarded.host).toBe("127.0.0.1:4200");
    expect(forwarded.connection).toBeUndefined();
    expect(forwarded["transfer-encoding"]).toBeUndefined();
    expect(forwarded.accept).toBe("text/html");
    expect(forwarded.cookie).toBe("session=abc");
  });
});

describe("a request through the proxy", () => {
  it("reaches the upstream with its method, path, query, headers and body intact", async () => {
    const response = await fetch(at("/echo?flavour=vanilla&n=2"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-operator": "operator-1" },
      body: JSON.stringify({ hello: "upstream" }),
    });

    const echoed = await response.json();
    expect(echoed.method).toBe("POST");
    expect(echoed.url).toBe("/echo?flavour=vanilla&n=2");
    expect(echoed.headers["x-operator"]).toBe("operator-1");
    expect(echoed.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(echoed.body)).toEqual({ hello: "upstream" });
  });

  it("returns the upstream's own response headers", async () => {
    const response = await fetch(at("/data.json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
  });
});

describe("responses the proxy has no business touching", () => {
  it("returns JSON byte-identical, including text that looks like markup", async () => {
    const direct = await (await fetch(`${upstream.origin}/data.json`)).arrayBuffer();
    const proxied = await (await fetch(at("/data.json"))).arrayBuffer();
    expect(Buffer.from(proxied).equals(Buffer.from(direct))).toBe(true);
    // The fixture body contains "</head>" as data. A proxy that injects by string position rather
    // than by declared content type corrupts this into an API response with a script tag in it.
    expect(Buffer.from(proxied).toString("utf-8")).toContain("</head> is data here");
  });

  it.each([
    ["/style.css", "text/css"],
    ["/app.js", "application/javascript"],
  ])("returns %s byte-identical", async (path, contentType) => {
    const direct = await (await fetch(`${upstream.origin}${path}`)).arrayBuffer();
    const response = await fetch(at(path));
    const proxied = await response.arrayBuffer();
    expect(response.headers.get("content-type")).toBe(contentType);
    expect(Buffer.from(proxied).equals(Buffer.from(direct))).toBe(true);
  });

  it("returns image bytes byte-identical", async () => {
    const proxied = Buffer.from(await (await fetch(at("/pixel.png"))).arrayBuffer());
    expect(proxied.equals(PNG_BYTES)).toBe(true);
  });
});

describe("statuses that are not 200", () => {
  it("passes a redirect through as a redirect, with its Location", async () => {
    const response = await fetch(at("/redirect"), { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/index.html");
    expect(response.headers.get("x-upstream")).toBe("yes");
  });

  it("passes an error status through as itself rather than as a proxy error", async () => {
    const response = await fetch(at("/boom"));
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("upstream exploded");
    expect(response.headers.get("x-upstream")).toBe("yes");
  });
});

describe("a response that streams", () => {
  it("relays the first chunk before the upstream has finished", async () => {
    const response = await fetch(at("/stream"));
    const reader = response.body!.getReader();

    // Nothing has released the upstream's gate yet, so this chunk can only have arrived because the
    // proxy piped it rather than waiting for the whole body.
    const first = await reader.read();
    expect(Buffer.from(first.value!).toString("utf-8")).toBe("first-chunk");

    upstream.releaseStream();

    const rest: string[] = [];
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      rest.push(Buffer.from(chunk.value!).toString("utf-8"));
    }
    expect(rest.join("")).toBe("second-chunk");
  });
});

describe("when the dev server is not there", () => {
  it("answers 502 naming the target instead of hanging", async () => {
    const orphan = await startProxy({ target: "http://127.0.0.1:1", port: 0 });
    try {
      const response = await fetch(`http://127.0.0.1:${orphan.port}/index.html`);
      expect(response.status).toBe(502);
      expect(await response.text()).toContain("http://127.0.0.1:1");
    } finally {
      await orphan.close();
    }
  });

  it("refuses a target that is not an http origin at start rather than per request", async () => {
    await expect(startProxy({ target: "not-a-url", port: 0 })).rejects.toThrow(/Not a URL/);
    await expect(startProxy({ target: "https://example.com", port: 0 })).rejects.toThrow(/Unsupported target protocol/);
  });
});
