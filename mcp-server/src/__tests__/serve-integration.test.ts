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

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { startServer, routeForPath, type ServeHandle } from "../dashboard/server";
import { releaseHostRecord, hostRecordPath, startHost } from "../host/instance";
import { NOT_THE_PERSONS_BROWSER, makeHostPass, type HostPass } from "../host/pass";
import { makeInstallFixture, mcpRoot } from "./helpers/install-fixture";
import { readActivityEvents, ACTIVITY_EVENTS_PATH } from "../activity/store";
import { saveCards, cardFilePath, loadCards, type Card } from "../posture/cards";
import { openLink, type PassHeaders } from "./helpers/open-link";
import { AS_IN_A_TERMINAL } from "./helpers/terminal";

function makeCard(id: string): Card {
  return {
    id,
    taskRef: "P1.1",
    class: "data-shape",
    context: "How to shape it?",
    options: [
      { label: "flat", tradeoff: "simple" },
      { label: "nested", tradeoff: "structured" },
    ],
    recommendation: { option: "nested", why: "structure" },
    default: "nested",
    status: "open",
    ts: "2026-07-20T09:00:00.000Z",
  };
}

/** Read an SSE stream for up to `ms`, resolving true if an invalidate frame arrives. */
async function waitForInvalidation(port: number, ms: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/events`, { signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return false;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.includes("event: invalidate")) return true;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

let handle: ServeHandle;
/** The browser the person opened the link in: every write asks for its pass. */
let pass: HostPass;
let browser: PassHeaders;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-integration-"));
  const dir = join(TEST_ROOT, "domains", "it", "projects", "demo");
  await mkdir(join(dir, "state"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
  await saveCards(cardFilePath(join(TEST_ROOT, "domains", "it", "projects"), "demo", "m1"), [makeCard("C1")]);
  handle = await startServer(0, { pass: (pass = makeHostPass()) });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("the companion loop end to end", () => {
  it("walks a served card answer from POST to inbox file, event, and SSE invalidation", async () => {
    const base = `http://127.0.0.1:${handle.port}`;

    // Page loads live.
    const page = await fetch(`${base}/demo.html`);
    expect(page.status).toBe(200);

    // Subscribe to the live-read stream, then answer a card through the endpoint.
    const invalidation = waitForInvalidation(handle.port, 3000);
    const res = await fetch(`${base}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested" }),
    });
    expect(res.status).toBe(200);

    // The inbox file was updated with answeredBy through the validated path.
    const { cards } = await loadCards(cardFilePath(join(TEST_ROOT, "domains", "it", "projects"), "demo", "m1"));
    expect(cards.find((card) => card.id === "C1")).toMatchObject({ status: "answered", answer: "nested", answeredBy: "web:companion" });

    // A card-answered event landed with the meta conventions.
    const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
    expect(events.some((event) => event.kind === "card-answered" && event.ref === "C1")).toBe(true);

    // The file change fanned an SSE invalidation to the subscribed browser.
    expect(await invalidation).toBe(true);
  });
});

describe("tier-3 non-preclusion checklist", () => {
  it("routes by slug, not filesystem path", () => {
    expect(routeForPath("/demo.html")).toEqual({ kind: "project", slug: "demo" });
    expect(routeForPath("/cards/demo/m1")).toEqual({ kind: "cards", slug: "demo", milestone: "m1" });
  });

  it("keeps card/event protocols free of absolute-path assumptions", async () => {
    // Answering records ids and strings, never an absolute path.
    await fetch(`http://127.0.0.1:${handle.port}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested", answeredBy: "web:tester" }),
    });
    const { cards } = await loadCards(cardFilePath(join(TEST_ROOT, "domains", "it", "projects"), "demo", "m1"));
    const answered = cards.find((card) => card.id === "C1")!;
    expect(answered.answeredBy).toBe("web:tester"); // answeredBy present (no single-operator assumption)
    expect(JSON.stringify(answered)).not.toContain(TEST_ROOT); // no absolute path leaked into the card
  });
});

describe("the host's pass", () => {
  const cardAnswer = (port: number, held?: PassHeaders): Promise<Response> =>
    fetch(`http://127.0.0.1:${port}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...held },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested" }),
    });

  it("refuses a browser after the host is started again, until it opens the new link", async () => {
    const first = await startHost(TEST_ROOT, 0);
    if (!first.started) throw new Error(first.sentence);
    const kept = await openLink(first.link);
    expect((await cardAnswer(first.handle.port, kept)).status).not.toBe(403);
    await first.handle.close();
    releaseHostRecord(TEST_ROOT);

    const again = await startHost(TEST_ROOT, 0);
    if (!again.started) throw new Error(again.sentence);
    try {
      const refused = await cardAnswer(again.handle.port, kept);
      expect(refused.status).toBe(403);
      expect((await refused.json()).error).toBe(NOT_THE_PERSONS_BROWSER);
      expect(again.link).not.toBe(first.link);
      expect((await cardAnswer(again.handle.port, await openLink(again.link))).status).not.toBe(403);
    } finally {
      await again.handle.close();
      releaseHostRecord(TEST_ROOT);
    }
  });

  it("is printed by serve once, on a line of its own after the line of today, and nowhere else", async () => {
    const fixture = await makeInstallFixture("serve-integration-link-");
    const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
    const child = spawn(process.execPath, ["--import", tsxLoader, ...AS_IN_A_TERMINAL, join(mcpRoot, "src", "cli.ts"), "serve", JSON.stringify({ port: 0 })], { cwd: tmpdir(), env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root } });
    let printed = "";
    child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString()));
    const ended = new Promise<void>((resolve) => child.on("close", () => resolve()));
    try {
      const deadline = Date.now() + 30_000;
      while (!/\/open\?secret=\S+\n/.test(printed) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      const lines = printed.split("\n");
      expect(lines[0]).toMatch(/^companion server on http:\/\/127\.0\.0\.1:\d+ \(localhost only\), Ctrl-C to stop$/);
      expect(lines[1]).toBe("Open this link in your browser to let that browser change things here. It opens once, and it is printed only now:");
      expect(lines[2]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/open\?secret=[A-Za-z0-9_-]{43}$/);
      const secret = String(new URL(lines[2]).searchParams.get("secret"));
      expect(printed.split(secret)).toHaveLength(2);
      expect(readFileSync(hostRecordPath(fixture.root), "utf-8")).not.toContain(secret);
    } finally {
      child.kill("SIGINT");
      await ended;
      await fixture.cleanup();
    }
  }, 60_000);
});
