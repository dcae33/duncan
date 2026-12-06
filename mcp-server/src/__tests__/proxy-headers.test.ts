/**
 * The content-policy rewrite, which is the security-relevant part of the proxy.
 *
 * These tests are written to be readable as a specification of what the proxy permits, because that
 * is the question anyone auditing this will actually be asking. They assert the additions are the
 * narrow set the overlay needs, that directives the overlay does not touch come back untouched, and
 * that an app which sent no policy is not handed one — a proxy that invented a policy would be
 * tightening someone else's app while claiming to be transparent.
 */

import { relaxContentSecurityPolicy, rewriteHeaders } from "../annotate/headers";
import { startProxy, type ProxyHandle } from "../annotate/proxy";
import { startFakeUpstream, STRICT_CSP, HTML_WITH_HEAD, type FakeUpstreamHandle } from "./helpers/fake-upstream";

/** Read one directive's sources out of a serialised policy. */
function sourcesOf(policy: string, directive: string): string[] {
  const found = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.toLowerCase().startsWith(`${directive} `) || part.toLowerCase() === directive);
  return found ? found.split(/\s+/).slice(1) : [];
}

describe("relaxContentSecurityPolicy", () => {
  it("permits the overlay's script, styles and fetch under a strict policy", () => {
    const relaxed = relaxContentSecurityPolicy(STRICT_CSP);

    expect(sourcesOf(relaxed, "script-src")).toEqual(expect.arrayContaining(["'self'", "'unsafe-inline'"]));
    expect(sourcesOf(relaxed, "style-src")).toEqual(expect.arrayContaining(["'self'", "'unsafe-inline'"]));
    expect(sourcesOf(relaxed, "connect-src")).toEqual(expect.arrayContaining(["'self'"]));
  });

  it("keeps the app's own sources rather than replacing them", () => {
    const relaxed = relaxContentSecurityPolicy("script-src 'self' https://cdn.example.com 'nonce-abc123'");
    expect(sourcesOf(relaxed, "script-src")).toEqual(
      expect.arrayContaining(["https://cdn.example.com", "'nonce-abc123'", "'unsafe-inline'"]),
    );
  });

  it("leaves directives the overlay does not touch exactly as they were", () => {
    const relaxed = relaxContentSecurityPolicy(
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'",
    );
    expect(sourcesOf(relaxed, "img-src")).toEqual(["'self'", "data:"]);
    expect(sourcesOf(relaxed, "frame-ancestors")).toEqual(["'none'"]);
    expect(sourcesOf(relaxed, "form-action")).toEqual(["'self'"]);
  });

  it("materialises a missing directive from default-src instead of loosening default-src", () => {
    const relaxed = relaxContentSecurityPolicy("default-src 'self' https://api.example.com");

    // default-src is the fallback for everything, including directives the overlay has no business
    // relaxing, so it comes back as it went in.
    expect(sourcesOf(relaxed, "default-src")).toEqual(["'self'", "https://api.example.com"]);
    expect(sourcesOf(relaxed, "script-src")).toEqual(["'self'", "https://api.example.com", "'unsafe-inline'"]);
    expect(sourcesOf(relaxed, "connect-src")).toEqual(["'self'", "https://api.example.com"]);
  });

  it("leaves a directive alone that is neither named nor covered by a default-src", () => {
    // Nothing restricts connect-src here, so inventing one would be tightening the policy while
    // claiming to relax it.
    const relaxed = relaxContentSecurityPolicy("frame-ancestors 'none'");
    expect(sourcesOf(relaxed, "connect-src")).toEqual([]);
    expect(sourcesOf(relaxed, "script-src")).toEqual([]);
    expect(relaxed).toBe("frame-ancestors 'none'");
  });

  it("replaces 'none' rather than adding alongside it, which the grammar forbids", () => {
    const relaxed = relaxContentSecurityPolicy("default-src 'none'; script-src 'none'");
    expect(sourcesOf(relaxed, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(sourcesOf(relaxed, "script-src")).not.toContain("'none'");
    // The fallback itself is still 'none' — only the three directives the overlay needs moved.
    expect(sourcesOf(relaxed, "default-src")).toEqual(["'none'"]);
  });

  it("drops strict-dynamic, which would otherwise make the whole relaxation inert", () => {
    const relaxed = relaxContentSecurityPolicy("script-src 'nonce-xyz' 'strict-dynamic' https:");
    expect(sourcesOf(relaxed, "script-src")).not.toContain("'strict-dynamic'");
    expect(sourcesOf(relaxed, "script-src")).toEqual(expect.arrayContaining(["'nonce-xyz'", "https:", "'self'"]));
  });
});

describe("rewriteHeaders", () => {
  it("invents no policy for an upstream that sent none", () => {
    const out = rewriteHeaders({ "content-type": "text/html" }, { injectedByteLength: 10 });
    expect(out["content-security-policy"]).toBeUndefined();
    expect(Object.keys(out).map((name) => name.toLowerCase())).not.toContain("content-security-policy");
  });

  it("relaxes every copy when a response carries more than one policy", () => {
    const out = rewriteHeaders(
      { "content-security-policy": ["script-src 'self'", "script-src 'none'"] },
      { injectedByteLength: 10 },
    );
    // Multiple policies are enforced as an intersection: one strict survivor still blocks the overlay.
    for (const policy of out["content-security-policy"] as unknown as string[]) {
      expect(sourcesOf(policy, "script-src")).toContain("'unsafe-inline'");
    }
  });

  it("leaves a report-only policy alone, since it blocks nothing and carries signal", () => {
    const out = rewriteHeaders(
      { "content-security-policy-report-only": "script-src 'none'" },
      { injectedByteLength: 10 },
    );
    expect(out["content-security-policy-report-only"]).toBe("script-src 'none'");
  });

  it("corrects the encoding and length claims that injection invalidated", () => {
    const out = rewriteHeaders(
      { "content-encoding": "gzip", "content-length": "42", "content-type": "text/html" },
      { injectedByteLength: 1234 },
    );
    expect(out["content-encoding"]).toBeUndefined();
    expect(out["content-length"]).toBe("1234");
  });

  it("declares a length for a response that arrived without one", () => {
    // Chunked upstream: the proxy has the whole document by the time it injects, so a declared length
    // is strictly better information than an implied one.
    const out = rewriteHeaders({ "content-type": "text/html" }, { injectedByteLength: 77 });
    expect(out["content-length"]).toBe("77");
  });

  it("leaves the claims alone when nothing was injected", () => {
    const out = rewriteHeaders({ "content-encoding": "gzip", "content-length": "42" });
    expect(out["content-encoding"]).toBe("gzip");
    expect(out["content-length"]).toBe("42");
  });

  it("drops the per-hop headers that describe the upstream's connection rather than the message", () => {
    const out = rewriteHeaders({ connection: "keep-alive", "transfer-encoding": "chunked", etag: "\"abc\"" });
    expect(out.connection).toBeUndefined();
    expect(out["transfer-encoding"]).toBeUndefined();
    expect(out.etag).toBe("\"abc\"");
  });
});

describe("over the wire", () => {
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

  it("turns a strict upstream policy into one the overlay can run under", async () => {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/strict-csp.html`);
    const policy = response.headers.get("content-security-policy")!;

    expect(policy).not.toBe(STRICT_CSP);
    expect(sourcesOf(policy, "script-src")).toContain("'unsafe-inline'");
    expect(sourcesOf(policy, "connect-src")).toContain("'self'");
    expect(await response.text()).toContain("/__annotate__/overlay.js");
  });

  it("leaves a page with no policy without one", async () => {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/index.html`);
    expect(response.headers.get("content-security-policy")).toBeNull();
    expect(await response.text()).toContain(HTML_WITH_HEAD.slice(-30));
  });
});
