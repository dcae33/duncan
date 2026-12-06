import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendActivityEvent,
  readActivityEvents,
  ACTIVITY_SCHEMA_VERSION,
} from "../activity/store";

// store.ts imports only node:fs/promises + node:path, so no config mock is
// needed — every test runs against a real temp store it owns.

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "activity-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("appendActivityEvent", () => {
  it("creates the directory and file on first write, stamping the schema version", async () => {
    const storePath = join(root, "assistant", "activity", "events.jsonl");
    const ok = await appendActivityEvent(storePath, {
      ts: "2026-07-14T10:00:00.000Z",
      kind: "task-claimed",
      project: "demo",
      milestone: "m1",
      task: "P1.1",
    });
    expect(ok).toBe(true);

    const raw = await readFile(storePath, "utf-8");
    const lines = raw.split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed).toMatchObject({
      v: ACTIVITY_SCHEMA_VERSION,
      ts: "2026-07-14T10:00:00.000Z",
      kind: "task-claimed",
      project: "demo",
    });
    // Single-line JSON: no embedded newline in the serialized event.
    expect(lines[0]).not.toContain("\n");
  });

  it("appends without disturbing prior lines and preserves order", async () => {
    const storePath = join(root, "activity", "events.jsonl");
    await appendActivityEvent(storePath, { ts: "2026-07-14T10:00:00.000Z", kind: "task-claimed", project: "a" });
    await appendActivityEvent(storePath, { ts: "2026-07-14T10:05:00.000Z", kind: "task-status", project: "b", meta: { status: "done" } });

    const { events, skipped } = await readActivityEvents(storePath);
    expect(skipped).toBe(0);
    expect(events).toHaveLength(2);
    expect(events[0].project).toBe("a");
    expect(events[1].project).toBe("b");
    expect(events[1].meta).toEqual({ status: "done" });
  });

  it("is non-fatal when the path cannot be written — returns false, never throws", async () => {
    // A regular file where a directory is expected makes mkdir/append fail.
    const blocker = join(root, "blocker");
    await writeFile(blocker, "not a directory", "utf-8");
    const storePath = join(blocker, "events.jsonl");

    await expect(appendActivityEvent(storePath, { ts: "2026-07-14T10:00:00.000Z", kind: "task-claimed", project: "demo" })).resolves.toBe(false);
  });
});

describe("readActivityEvents", () => {
  it("returns an empty result for a missing store", async () => {
    const { events, skipped } = await readActivityEvents(join(root, "nope", "events.jsonl"));
    expect(events).toEqual([]);
    expect(skipped).toBe(0);
  });

  it("skips malformed and incomplete lines, counting them, without throwing", async () => {
    const storePath = join(root, "events.jsonl");
    await mkdir(root, { recursive: true });
    const lines = [
      JSON.stringify({ v: 1, ts: "2026-07-14T10:00:00.000Z", kind: "task-claimed", project: "demo" }),
      "{ not valid json",
      "", // blank line — ignored, not counted as malformed
      JSON.stringify({ v: 1, ts: "2026-07-14T10:05:00.000Z", kind: "task-status", project: "demo" }),
      JSON.stringify({ v: 1, kind: "missing-anchors" }), // no ts/project → skipped
    ];
    await writeFile(storePath, `${lines.join("\n")}\n`, "utf-8");

    const { events, skipped } = await readActivityEvents(storePath);
    expect(events).toHaveLength(2);
    expect(skipped).toBe(2);
    expect(events.map((event) => event.kind)).toEqual(["task-claimed", "task-status"]);
  });
});
