import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { NOT_THE_PERSONS_BROWSER, PASS_HEADER, PASS_STORAGE, makeHostPass, type HostPass } from "../host/pass";
import { startServer, type ServeHandle } from "../dashboard/server";
import { renderCardsPage } from "../dashboard/cards-view";
import { loadCards, cardFilePath, type Card } from "../posture/cards";
import { openLink, type PassHeaders } from "./helpers/open-link";

function cardsDir(slug: string, milestone: string): string {
  return cardFilePath(join(TEST_ROOT, "domains", "it", "projects"), slug, milestone);
}

function makeCard(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    taskRef: "P1.1",
    class: "data-shape",
    context: "How to shape it?",
    options: [
      { label: "flat", tradeoff: "simple, less structured" },
      { label: "nested", tradeoff: "structured, one level deeper" },
    ],
    recommendation: { option: "nested", why: "structure wins" },
    default: "nested",
    status: "open",
    ts: "2026-07-20T09:00:00.000Z",
    ...overrides,
  };
}

let handle: ServeHandle;
/** The browser the person opened the link in: every write asks for its pass. */
let pass: HostPass;
let browser: PassHeaders;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-cards-"));
  const dir = join(TEST_ROOT, "domains", "it", "projects", "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  const { saveCards } = await import("../posture/cards");
  await saveCards(cardsDir("demo", "m1"), [makeCard("C1"), makeCard("C2", { status: "answered", answer: "flat", answeredBy: "terminal" })]);
  handle = await startServer(0, { pass: (pass = makeHostPass()) });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("renderCardsPage (pure)", () => {
  it("renders an open card answerable and a settled card as read-state", () => {
    const html = renderCardsPage([makeCard("C1"), makeCard("C2", { status: "answered", answer: "flat", answeredBy: "web:companion" })], {
      project: "demo",
      milestone: "m1",
    });
    expect(html).toContain("How to shape it?");
    expect(html).toContain('name="answer-C1"'); // open card has an answer form
    expect(html).toContain("recommended");
    expect(html).toContain("Answer:</b> flat"); // settled card shows its answer
    expect(html).toContain("web:companion");
  });

  it("shows a staleness warning when premises changed", () => {
    const html = renderCardsPage([makeCard("C1")], {
      project: "demo",
      milestone: "m1",
      staleness: { C1: { stale: true, changed: ["loader.ts"] } },
    });
    expect(html).toContain("Premises changed");
    expect(html).toContain("loader.ts");
  });
});

describe("the card UI over the server", () => {
  const base = () => `http://127.0.0.1:${handle.port}`;

  it("serves the card inbox page", async () => {
    const res = await fetch(`${base()}/cards/demo/m1`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("How to shape it?");
    expect(html).toContain('name="answer-C1"');
  });

  it("has a script that sends the second value this browser keeps with the answer, and holds neither value of the pass", async () => {
    const html = await (await fetch(`${base()}/cards/demo/m1`, { headers: browser })).text();
    expect(html).toContain(`localStorage.getItem(${JSON.stringify(PASS_STORAGE)})`);
    expect(html).toContain(`headers[${JSON.stringify(PASS_HEADER)}] = kept`);
    expect(html).toContain("method: 'POST', headers: headers,");
    for (const value of [browser.cookie.split("=")[1], browser[PASS_HEADER]]) expect(html).not.toContain(value);
  });

  it("refuses an answer from a browser that keeps no second value with the pass's sentence, which the page shows", async () => {
    const res = await fetch(`${base()}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: browser.cookie },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested" }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(NOT_THE_PERSONS_BROWSER);
    const { cards } = await loadCards(cardsDir("demo", "m1"));
    expect(cards.find((card) => card.id === "C1")?.status).toBe("open");
  });

  it("answers a card through the validated path, writing answer + answeredBy to the inbox", async () => {
    const res = await fetch(`${base()}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ cardId: "C1", answer: "nested", answeredBy: "web:companion", matchedRecommendation: true, matchedDefault: true });

    // The inbox file itself was updated (not a raw write — through the card path).
    const { cards } = await loadCards(cardsDir("demo", "m1"));
    const answered = cards.find((card) => card.id === "C1");
    expect(answered).toMatchObject({ status: "answered", answer: "nested", answeredBy: "web:companion" });
  });

  it("400s answering a missing card with the command error", async () => {
    const res = await fetch(`${base()}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C9", answer: "flat" }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/not found/);
  });
});
