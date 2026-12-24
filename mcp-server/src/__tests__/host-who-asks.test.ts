import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { NOT_THE_PERSONS_BROWSER, PASS_COOKIE, PASS_HEADER, makeHostPass } from "../host/pass";
import { linkWhoAsks, strangerAnswer } from "../host/who-asks";

const asked = (headers: Record<string, string>): IncomingMessage => ({ headers, url: "/", method: "GET" }) as unknown as IncomingMessage;

describe("the link of today as the first way in", () => {
  it("leaves reads open and asks only a write for both values of the pass", () => {
    const pass = makeHostPass();
    const who = linkWhoAsks(pass);
    expect(who.everyAddress).toBe(false);
    expect(who.refusal).toBe(NOT_THE_PERSONS_BROWSER);
    expect(who.mayChange(asked({}))).toBeUndefined();
    expect(who.mayChange(asked({ cookie: `${PASS_COOKIE}=guess`, [PASS_HEADER]: "guess" }))).toBeUndefined();
  });

  it("answers a device when the pass carries the request", () => {
    const who = linkWhoAsks({ link: () => "", carries: () => true, answerLink: () => false });
    expect(who.mayChange(asked({}))).toEqual({ id: "link", name: "this browser" });
    expect(who.hold({ id: "link", name: "this browser" }, () => {}).stillHeld()).toBe(true);
  });
});

describe("a stranger's answer", () => {
  const style = "body { color: black; }";
  const script = "document.title = 'x';";
  const answer = strangerAnswer("<p>Not paired.</p>", style, script);
  const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf-8").digest("base64")}'`;

  it("is one status with headers that keep no copy and a policy that loads nothing from any address", () => {
    expect(answer.status).toBe(401);
    expect(answer.headers["cache-control"]).toBe("no-store");
    const policy = answer.headers["content-security-policy"];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`script-src ${hashOf(script)}`);
    expect(policy).toContain(`style-src ${hashOf(style)}`);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("'self' 'unsafe");
    expect(policy).not.toContain("script-src 'self'");
  });

  it("holds its style and script in the page itself and names nothing", () => {
    expect(answer.body).toContain(`<style>${style}</style>`);
    expect(answer.body).toContain(`<script>${script}</script>`);
    expect(answer.body).not.toMatch(/<(link|img|iframe)\b|src=|https?:|duncan/i);
  });
});
