import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { sessionPagePolicy } from "../dashboard/session-text";
import { SESSION_SCRIPT } from "../dashboard/session-script";
import { SESSION_STYLE, sessionPageStyleElement } from "../dashboard/session-view";
import { appendEvent, createSession, updateSession, type HostSessionRecord } from "../host/sessions";

/** How the sign moves, and that it says the same to a reader who sees no movement or hears the page. */

let handle: ServeHandle;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-work-sign-style-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  handle = await startServer(0, { vendorFolder: join(TEST_ROOT, "vendor") });
});

afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<{ headers: Headers; body: string }> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
  return { headers: answer.headers, body: await answer.text() };
};

function session(change: Partial<HostSessionRecord>): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Find the port." });
  const startedAt = new Date().toISOString();
  updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "running", runs: 1, running: { number: 1, startedAt, host: { pid: 1, processStarted: null, pidSpace: null } }, ...change }));
  appendEvent(TEST_ROOT, id, { run: 1, at: startedAt, line: JSON.stringify({ type: "system", subtype: "init" }) });
  return id;
}

/** The rules of the style for one selector, as written. */
const rulesFor = (style: string, selector: string): string[] => [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((rule) => rule[1].trim() === selector).map((rule) => rule[2]);
const reducedMotion = (style: string): string => /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?\})\s*\}/.exec(style)?.[1] ?? "";

describe("the movement", () => {
  it("is made by the page's own style, on the moving sign alone, with no picture, font or file from outside", () => {
    expect(rulesFor(SESSION_STYLE, ".work-sign[data-moving] .work-mark").join("")).toMatch(/animation: work-mark [\d.]+s ease-in-out infinite/);
    expect(SESSION_STYLE).toMatch(/@keyframes work-mark \{/);
    expect(rulesFor(SESSION_STYLE, ".work-mark").join("")).not.toMatch(/animation/);
    expect(SESSION_STYLE).not.toMatch(/url\(|@font-face|@import/);
  });

  it("changes only a duration where the browser asks for reduced motion, and hides nothing", () => {
    const reduced = reducedMotion(SESSION_STYLE);
    expect(reduced).toMatch(/\.work-sign\[data-moving\] \.work-mark \{ animation-duration: [\d.]+s; \}/);
    expect(reduced).not.toMatch(/display|visibility|opacity|animation:|animation-name|content/);
  });

  it("uses tones the page already has and no size of type of its own", () => {
    const signRules = [...SESSION_STYLE.matchAll(/(\.work-[^{}]+)\{([^{}]*)\}/g)].map((rule) => rule[2]).join("");
    expect(signRules).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(|hsl\(|font-size/i);
  });
});

describe("the page", () => {
  it("keeps the sign's words and time as text a reader hears, the mark kept from it, and the time out of the line that announces", async () => {
    const { body } = await get(`/sessions/${session({})}`);
    expect(body).toMatch(/<p class="work-sign" data-kind="thinking" data-moving [^>]*><span class="work-mark" aria-hidden="true"><\/span><span class="work-words">Thinking<\/span> <span class="work-time muted">last sign of life \d+ s ago<\/span><\/p>/);
    const news = body.slice(body.indexOf('id="session-news"'), body.indexOf("</p>", body.indexOf('id="session-news"')));
    expect(news).not.toContain("last sign of life");
    expect(body.indexOf('id="work-sign"')).not.toBe(-1);
    expect(body).not.toMatch(/<[^>]+(role="status"|aria-live)[^>]*>[^<]*<p class="work-sign"/);
  });

  it("tells the sign's changes in a status line of its own that is not shown, and leaves the visible line empty", async () => {
    const { body } = await get(`/sessions/${session({})}`);
    expect(body).toMatch(/<p class="heard-only" id="work-news" role="status"><\/p>/);
    expect(body).toMatch(/<p class="heard-only" id="work-news" role="status"><\/p>\s*<div id="work-sign">/);
    expect(body).toMatch(/<p class="muted" id="session-news" role="status"><\/p>/);
    expect(SESSION_STYLE).toMatch(/\.heard-only \{[^}]*clip-path: inset\(50%\)[^}]*\}/);
  });

  it("has the script write the sign's news to its own line and never to the visible one", () => {
    const tell = /function tell\(before\) \{[^\n]*\}/.exec(SESSION_SCRIPT)?.[0] ?? "";
    expect(tell).toContain('getElementById("work-news")');
    expect(tell).not.toContain("session-news");
  });

  it("draws a sign that waits as the same mark at rest", async () => {
    const { body } = await get(`/sessions/${session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at: new Date().toISOString(), run: 1 }] })}`);
    expect(body).toMatch(/<p class="work-sign" data-kind="waiting-for-person" data-since[^>]*><span class="work-mark" aria-hidden="true"><\/span>/);
  });

  it("has one script and one style element, and passes its policy", async () => {
    const { headers, body } = await get(`/sessions/${session({})}`);
    expect(body.match(/<script\b/g)).toHaveLength(1);
    expect(body.match(/<style\b/g)).toHaveLength(1);
    expect(headers.get("content-security-policy")).toBe(sessionPagePolicy(sessionPageStyleElement()));
    expect(/<style>([\s\S]*)<\/style>/.exec(body)?.[1]).toBe(sessionPageStyleElement());
    expect(body).not.toMatch(/\sstyle="|\son[a-z]+="|<img|<link/);
  });
});
