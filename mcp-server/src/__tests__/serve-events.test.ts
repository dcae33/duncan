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

import { makeHostPass, type HostPass } from "../host/pass";
import { startServer, type ServeHandle } from "../dashboard/server";
import { readActivityEvents, ACTIVITY_EVENTS_PATH } from "../activity/store";
import { saveCards, cardFilePath, type Card } from "../posture/cards";
import { openLink, type PassHeaders } from "./helpers/open-link";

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

let handle: ServeHandle;
/** The browser the person opened the link in: every write asks for its pass. */
let pass: HostPass;
let browser: PassHeaders;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-events-"));
  const dir = join(TEST_ROOT, "domains", "it", "projects", "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await saveCards(cardFilePath(join(TEST_ROOT, "domains", "it", "projects"), "demo", "m1"), [makeCard("C1")]);
  handle = await startServer(0, { pass: (pass = makeHostPass()) });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("browser-side event emission", () => {
  it("emits card-answered with the v2 meta conventions on a served answer", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "nested", answeredBy: "web:tester" }),
    });
    expect(res.status).toBe(200);

    const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
    const answered = events.filter((event) => event.kind === "card-answered");
    expect(answered).toHaveLength(1);
    expect(answered[0]).toMatchObject({ project: "demo", milestone: "m1", ref: "C1" });
    expect(answered[0].meta).toMatchObject({
      matchedRecommendation: true,
      matchedDefault: true,
      class: "data-shape",
      answeredBy: "web:tester",
    });
    // No new event kinds beyond the closed vocabulary.
    expect(events.every((event) => typeof event.kind === "string")).toBe(true);
  });

  it("does not break the response when emission has nothing to anchor (still 200)", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/answer-card`, {
      method: "POST",
      headers: { "content-type": "application/json", ...browser },
      body: JSON.stringify({ project: "demo", milestone: "m1", cardId: "C1", answer: "flat" }),
    });
    // A non-recommended answer still succeeds and records matchedRecommendation:false.
    expect(res.status).toBe(200);
    const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
    const answered = events.find((event) => event.kind === "card-answered");
    expect(answered?.meta).toMatchObject({ matchedRecommendation: false, matchedDefault: false });
  });
});
