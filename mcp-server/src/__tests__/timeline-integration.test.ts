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

import { startServer, type ServeHandle } from "../dashboard/server";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";
import { logActivityEvent } from "../activity/emit";
import { validateCorrection } from "../activity/corrections";
import { buildTimelineView, scopeTimelineEvents } from "../activity/timeline";

let handle: ServeHandle;
const at = (s: string) => () => s;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "timeline-integration-"));
  await mkdir(join(TEST_ROOT, "domains", "it", "projects", "demo"), { recursive: true });
  await writeFile(join(TEST_ROOT, "domains", "it", "projects", "demo", "project.md"), "# demo\n\nA project.\n", "utf-8");
  handle = await startServer(0);
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

it("walks events + a correction through the timeline, clocks, and a served render", async () => {
  // A spread of protocol moments emitted through the command layer.
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.taskClaimed, project: "demo", milestone: "m1", task: "P1.1" }, at("2026-07-20T09:00:00.000Z"));
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.cardOpened, project: "demo", milestone: "m1", task: "P1.1", ref: "C1" }, at("2026-07-20T09:00:30.000Z"));
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.cardAnswered, project: "demo", milestone: "m1", task: "P1.1", ref: "C1", meta: { matchedRecommendation: true, class: "data-shape" } }, at("2026-07-20T09:01:00.000Z"));
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.taskStatus, project: "demo", milestone: "m1", task: "P1.1", meta: { status: "done" } }, at("2026-07-20T09:05:00.000Z"));

  // A correction (the shape the correct command validates + appends) discarding the window.
  const meta = { targetKind: "window", target: "2026-07-20T09:00:00.000Z", action: "discard", reason: "stale session" };
  expect(validateCorrection(meta)).toBeNull();
  await logActivityEvent(TEST_ROOT, { kind: ACTIVITY_KINDS.correction, project: "demo", ref: "w", meta }, at("2026-07-20T10:00:00.000Z"));

  // Derive from the store: ordered timeline, three clocks, correction reflected.
  const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
  const view = buildTimelineView(scopeTimelineEvents(events, "demo", { milestone: "m1" }));

  expect(view.entries.map((entry) => entry.label)).toEqual([
    "Task claimed",
    "Card opened",
    "Card answered",
    "Task status",
    "Correction",
  ]);
  expect(view.clocks.attention.humanSignals).toBe(2); // card-answered + correction
  expect(view.clocks.active.totalMs).toBe(0); // window discarded by the correction
  expect(view.basis.corrections).toBe(1);

  // The served timeline route renders the same derived view.
  const res = await fetch(`http://127.0.0.1:${handle.port}/timeline/demo/m1`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain("Timeline · m1");
  expect(html).toContain("Task claimed");
  expect(html).toContain("correction(s) applied");
});
