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

import { startServer, routeForPath, type ServeHandle } from "../dashboard/server";
import { renderTimelinePage } from "../dashboard/timeline-view";
import { buildTimelineView } from "../activity/timeline";
import { logActivityEvent } from "../activity/emit";
import { ACTIVITY_KINDS } from "../activity/store";

let handle: ServeHandle;

async function seedEvents(): Promise<void> {
  await mkdir(join(TEST_ROOT, "domains", "it", "projects", "demo"), { recursive: true });
  await writeFile(join(TEST_ROOT, "domains", "it", "projects", "demo", "project.md"), "# demo\n\nA project.\n", "utf-8");
  const at = (s: string) => () => s;
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.taskClaimed, project: "demo", milestone: "m1", task: "P1.1" }, at("2026-07-20T09:00:00.000Z"));
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.cardOpened, project: "demo", milestone: "m1", task: "P1.1", ref: "C1" }, at("2026-07-20T09:00:30.000Z"));
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.cardAnswered, project: "demo", milestone: "m1", task: "P1.1", ref: "C1", meta: { matchedRecommendation: true } }, at("2026-07-20T09:01:00.000Z"));
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-timeline-"));
  await seedEvents();
  handle = await startServer(0);
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("routeForPath", () => {
  it("maps the timeline route by slug + milestone", () => {
    expect(routeForPath("/timeline/demo/m1")).toEqual({ kind: "timeline", slug: "demo", milestone: "m1" });
  });
});

describe("renderTimelinePage (pure)", () => {
  it("renders the ordered timeline and the three clocks, self-contained", () => {
    const events = [
      { v: 1, kind: "task-claimed", ts: "2026-07-20T09:00:00.000Z", project: "demo", milestone: "m1", task: "P1.1" },
      { v: 1, kind: "card-answered", ts: "2026-07-20T09:01:00.000Z", project: "demo", milestone: "m1", ref: "C1", meta: { matchedRecommendation: true } },
    ];
    const html = renderTimelinePage(buildTimelineView(events as never), { project: "demo", milestone: "m1" });
    expect(html).toContain("Timeline · m1");
    expect(html).toContain("Task claimed");
    expect(html).toContain("Card answered");
    expect(html).toContain("active (effort)");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<(link|script)\b/);
  });
});

describe("the timeline route over the server", () => {
  it("serves the milestone timeline reflecting the same derived view as the CLI", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/timeline/demo/m1`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Timeline · m1");
    expect(html).toContain("Task claimed");
    expect(html).toContain("Card answered");
    // 1 human signal (card-answered) / 2 agent turns (claim, card-opened).
    expect(html).toContain("1/2");
  });
});
