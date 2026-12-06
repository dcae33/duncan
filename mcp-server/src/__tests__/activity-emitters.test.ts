import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitStateEvent } from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH } from "../activity/store";

// emit.ts takes rootDir as a parameter (no config import), so these run against
// a temp root with no config mock. The three state commands (claim-task,
// update-status, complete) call emitStateEvent through cli.ts's non-fatal wrapper.

let root: string;
const FIXED_TS = "2026-07-14T12:00:00.000Z";
const now = () => FIXED_TS;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "activity-emit-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function storeEvents() {
  return readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
}

describe("emitStateEvent", () => {
  it("appends exactly one correctly-anchored task-claimed event", async () => {
    const ok = await emitStateEvent(root, "task-claimed", { project: "demo", milestone: "m1", task: "P1.1" }, now);
    expect(ok).toBe(true);

    const { events, skipped } = await storeEvents();
    expect(skipped).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ v: 1, ts: FIXED_TS, kind: "task-claimed", project: "demo", milestone: "m1", task: "P1.1" });
  });

  it("carries the new status in meta for a task-status event", async () => {
    await emitStateEvent(root, "task-status", { project: "demo", milestone: "m1", task: "P1.1", meta: { status: "done" } }, now);
    const { events } = await storeEvents();
    expect(events[0].kind).toBe("task-status");
    expect(events[0].meta).toEqual({ status: "done" });
  });

  it("anchors a milestone-completed event to project + milestone only", async () => {
    await emitStateEvent(root, "milestone-completed", { project: "demo", milestone: "m1" }, now);
    const { events } = await storeEvents();
    expect(events[0]).toMatchObject({ kind: "milestone-completed", project: "demo", milestone: "m1" });
    expect(events[0].task).toBeUndefined();
  });

  it("produces one event per call — three calls, three ordered lines", async () => {
    await emitStateEvent(root, "task-claimed", { project: "demo", milestone: "m1", task: "P1.1" }, now);
    await emitStateEvent(root, "task-status", { project: "demo", milestone: "m1", task: "P1.1", meta: { status: "done" } }, now);
    await emitStateEvent(root, "milestone-completed", { project: "demo", milestone: "m1" }, now);
    const { events } = await storeEvents();
    expect(events.map((event) => event.kind)).toEqual(["task-claimed", "task-status", "milestone-completed"]);
  });

  it("is non-fatal when the store path is unwritable — returns false, never throws", async () => {
    // A file where the assistant/ directory is expected makes the write fail.
    await writeFile(join(root, "assistant"), "not a directory", "utf-8");
    await expect(emitStateEvent(root, "task-claimed", { project: "demo", task: "P1.1" }, now)).resolves.toBe(false);
  });
});
