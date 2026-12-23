/**
 * Injection: into documents, and into nothing else.
 *
 * Most of this is exercised as a pure function over a string, which is the point of the function
 * being pure — a document with no head, a document written in capitals, and a fragment that is not a
 * document at all are all one-line fixtures here and would each be a fake server otherwise. The last
 * describe block puts the whole thing on a socket, because "a compressed HTML response returns
 * readable to the browser" is a claim about decoding, rewriting and header arithmetic agreeing with
 * each other, and no pure test can make it.
 */

import { get, type IncomingMessage } from "node:http";
import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";
import { injectInto, isHtmlDocument } from "../annotate/inject";
import { startProxy, type ProxyHandle } from "../annotate/proxy";
import { decodeForInjection } from "../utils/decode-body";
import {
  startFakeUpstream,
  HTML_WITH_HEAD,
  HTML_WITHOUT_HEAD,
  HTML_UPPERCASE,
  PNG_BYTES,
  type FakeUpstreamHandle,
} from "./helpers/fake-upstream";

const SNIPPET = `<script src="/__annotate__/overlay.js"></script>`;

describe("isHtmlDocument", () => {
  it("recognises a document from its declared type, parameters and all", () => {
    expect(isHtmlDocument("text/html")).toBe(true);
    expect(isHtmlDocument("text/html; charset=utf-8")).toBe(true);
    expect(isHtmlDocument("TEXT/HTML")).toBe(true);
    expect(isHtmlDocument("application/xhtml+xml")).toBe(true);
    // A route with no extension is still a document, which is why the path is never consulted.
    expect(isHtmlDocument(["text/html; charset=utf-8"])).toBe(true);
  });

  it("recognises everything else as not a document", () => {
    expect(isHtmlDocument("application/json")).toBe(false);
    expect(isHtmlDocument("text/css")).toBe(false);
    expect(isHtmlDocument("application/javascript")).toBe(false);
    expect(isHtmlDocument("image/png")).toBe(false);
    expect(isHtmlDocument(undefined)).toBe(false);
    // Matched on the media type, not by substring: this is not HTML however much it looks like it.
    expect(isHtmlDocument("text/html-fragment-notation")).toBe(false);
  });
});

describe("injectInto", () => {
  it("puts the snippet at the end of the head when there is one", () => {
    const result = injectInto(HTML_WITH_HEAD, SNIPPET);
    expect(result).toContain(SNIPPET);
    expect(result.indexOf(SNIPPET)).toBeLessThan(result.indexOf("</head>"));
    // The app's own document is otherwise byte-for-byte what it was.
    expect(result.replace(SNIPPET, "")).toBe(HTML_WITH_HEAD);
  });

  it("injects into a document that has no head at all", () => {
    const result = injectInto(HTML_WITHOUT_HEAD, SNIPPET);
    expect(result).toContain(SNIPPET);
    expect(result.replace(SNIPPET, "")).toBe(HTML_WITHOUT_HEAD);
    expect(result.indexOf(SNIPPET)).toBeGreaterThan(result.indexOf("<body>"));
  });

  it("injects into a document whose tags are not lowercase", () => {
    const result = injectInto(HTML_UPPERCASE, SNIPPET);
    expect(result).toContain(SNIPPET);
    expect(result.indexOf(SNIPPET)).toBeLessThan(result.indexOf("</HEAD>"));
  });

  it("injects into a head that was opened and never closed", () => {
    const result = injectInto("<html><head><title>Half</title><body>x", SNIPPET);
    expect(result).toBe(`<html><head>${SNIPPET}<title>Half</title><body>x`);
  });

  it("does not mistake a header element for a head element", () => {
    const result = injectInto("<html><body><header>Nav</header></body></html>", SNIPPET);
    expect(result.indexOf(SNIPPET)).toBeLessThan(result.indexOf("<header>"));
    expect(result).toContain("<header>Nav</header>");
  });

  it("prepends to a fragment that is not a document", () => {
    expect(injectInto("<div class=\"card\">Fragment</div>", SNIPPET)).toBe(
      `${SNIPPET}<div class="card">Fragment</div>`,
    );
  });

  it("is idempotent, so a document that already carries the overlay gets one and not two", () => {
    const once = injectInto(HTML_WITH_HEAD, SNIPPET);
    expect(injectInto(once, SNIPPET)).toBe(once);
  });

  it("leaves the document alone when there is nothing to inject", () => {
    expect(injectInto(HTML_WITH_HEAD, "")).toBe(HTML_WITH_HEAD);
  });
});

describe("decodeForInjection", () => {
  const body = Buffer.from(HTML_WITH_HEAD, "utf-8");

  it.each([
    ["absent", body, undefined],
    ["identity", body, "identity"],
    ["gzip", gzipSync(body), "gzip"],
    ["deflate", deflateSync(body), "deflate"],
    ["br", brotliCompressSync(body), "br"],
  ])("decodes a %s-encoded body", (_label, encoded, encoding) => {
    expect(decodeForInjection(encoded as Buffer, encoding as string | undefined)).toBe(HTML_WITH_HEAD);
  });

  it("refuses an encoding it does not know rather than guessing", () => {
    expect(decodeForInjection(body, "zstd")).toBeNull();
  });

  it("refuses a body that does not match the encoding it claims", () => {
    expect(decodeForInjection(Buffer.from("not actually gzipped"), "gzip")).toBeNull();
  });
});

describe("injection over the wire", () => {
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

  it("comes back with the overlay present in an HTML response", async () => {
    const body = await (await fetch(at("/index.html"))).text();
    expect(body).toContain("/__annotate__/overlay.js");
    expect(body).toContain("<h1 id=\"title\">Hello</h1>");
  });

  it.each([
    ["/data.json", "application/json"],
    ["/style.css", "text/css"],
    ["/app.js", "application/javascript"],
  ])("leaves %s byte-identical", async (path) => {
    const direct = Buffer.from(await (await fetch(`${upstream.origin}${path}`)).arrayBuffer());
    const proxied = Buffer.from(await (await fetch(at(path))).arrayBuffer());
    expect(proxied.equals(direct)).toBe(true);
    expect(proxied.toString("utf-8")).not.toContain("__annotate__");
  });

  it("leaves image bytes byte-identical", async () => {
    const proxied = Buffer.from(await (await fetch(at("/pixel.png"))).arrayBuffer());
    expect(proxied.equals(PNG_BYTES)).toBe(true);
  });

  it("injects into a document with no head", async () => {
    const body = await (await fetch(at("/no-head.html"))).text();
    expect(body).toContain("/__annotate__/overlay.js");
    expect(body).toContain("<p>No head here</p>");
  });

  it("injects into a document with uppercase tags", async () => {
    const body = await (await fetch(at("/uppercase.html"))).text();
    expect(body).toContain("/__annotate__/overlay.js");
    expect(body).toContain("<TITLE>Shouty</TITLE>");
  });

  it("injects into a gzipped document and hands it back readable", async () => {
    const response = await fetch(at("/gzip.html"));
    const body = await response.text();

    expect(body).toContain("/__annotate__/overlay.js");
    expect(body).toContain("<h1 id=\"title\">Hello</h1>");
    // Sent decoded, so the claims have to say so — a page that still claims gzip is a page the
    // browser refuses to render, and one whose length still describes the compressed body truncates.
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(Number(response.headers.get("content-length"))).toBe(Buffer.byteLength(body, "utf-8"));
  });

  it("leaves a gzipped non-document compressed and untouched", async () => {
    const response = await fetch(at("/gzip.json"));
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(await response.json()).toEqual({ compressed: true });
  });

  it("leaves a 304 alone, which is what a dev server sends for an unchanged document", async () => {
    const cached = await startFakeUpstream({
      routes: {
        "/index.html": (_req, res) => {
          res.writeHead(304, { "content-type": "text/html", etag: "\"v1\"" });
          res.end();
        },
      },
    });
    const shim = await startProxy({ target: cached.origin, port: 0 });
    try {
      const response = await fetch(`http://127.0.0.1:${shim.port}/index.html`);
      expect(response.status).toBe(304);
      // The browser's cached copy already carries the overlay: it came through here the first time.
      expect(response.headers.get("content-length")).toBeNull();
      expect(await response.text()).toBe("");
    } finally {
      await shim.close();
      await cached.close();
    }
  });

  it("leaves a HEAD response alone, which describes a body it does not include", async () => {
    const direct = await fetch(`${upstream.origin}/index.html`, { method: "HEAD" });
    const response = await fetch(at("/index.html"), { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    // Injecting here would put a length claim on the response for a body that was never sent, so the
    // claim has to be whatever the upstream made — including making none.
    expect(response.headers.get("content-length")).toBe(direct.headers.get("content-length"));
  });

  it("passes an encoding it cannot decode straight through rather than mangling the page", async () => {
    const exotic = await startFakeUpstream({
      routes: {
        "/exotic.html": (_req, res) => {
          res.writeHead(200, { "content-type": "text/html", "content-encoding": "zstd" });
          res.end(Buffer.from("pretend-zstd-bytes"));
        },
      },
    });
    const shim = await startProxy({ target: exotic.origin, port: 0 });
    try {
      // Node's fetch decodes zstd from version 24, so the bytes are read off a plain request instead.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(`http://127.0.0.1:${shim.port}/exotic.html`, resolve).on("error", reject);
      });
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).toString("utf-8")).toBe("pretend-zstd-bytes");
      expect(response.headers["content-encoding"]).toBe("zstd");
    } finally {
      await shim.close();
      await exotic.close();
    }
  });
});
