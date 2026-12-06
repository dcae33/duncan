import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateLogActivity,
  logActivityEvent,
  LOGGABLE_KINDS,
} from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "posture-log-activity-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the log-activity vocabulary", () => {
  it("includes the six posture kinds", () => {
    for (const kind of [
      "card-opened",
      "card-answered",
      "slice-accepted",
      "steer",
      "take-over",
      "lesson-accepted",
    ]) {
      expect(LOGGABLE_KINDS).toContain(kind);
    }
  });

  it("rejects an unknown kind naming the known set", () => {
    const reason = validateLogActivity({ kind: "vibe-shift", project: "demo" });
    expect(reason).toContain('Unknown kind "vibe-shift"');
    expect(reason).toContain("card-opened");
  });

  it("requires the project anchor", () => {
    expect(validateLogActivity({ kind: ACTIVITY_KINDS.cardOpened })).toContain("project");
  });

  it("rejects a non-object meta", () => {
    expect(
      validateLogActivity({ kind: ACTIVITY_KINDS.steer, project: "demo", meta: [1] as never }),
    ).toContain("meta");
  });

  it("accepts every known kind with a project anchor", () => {
    for (const kind of LOGGABLE_KINDS) {
      expect(validateLogActivity({ kind, project: "demo" })).toBeNull();
    }
  });
});

describe("logActivityEvent", () => {
  it("appends a valid event with the command-stamped timestamp", async () => {
    const result = await logActivityEvent(
      root,
      {
        kind: ACTIVITY_KINDS.cardAnswered,
        project: "demo",
        milestone: "m1",
        task: "P1.1",
        ref: "C2",
        meta: { answer: "throw" },
      },
      () => "2026-07-16T12:00:00.000Z",
    );

    expect(result.appended).toBe(true);
    expect(result.ts).toBe("2026-07-16T12:00:00.000Z");
    expect(result.note).toBeUndefined();

    const stored = await readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
    expect(stored.skipped).toBe(0);
    expect(stored.events).toHaveLength(1);
    expect(stored.events[0]).toMatchObject({
      kind: "card-answered",
      project: "demo",
      milestone: "m1",
      task: "P1.1",
      ref: "C2",
      ts: "2026-07-16T12:00:00.000Z",
    });
  });

  it("reports a store failure as a non-fatal note, never an error", async () => {
    // A file where the store's directory should be makes the append fail.
    await writeFile(join(root, "assistant"), "not a directory", "utf-8");

    const result = await logActivityEvent(root, {
      kind: ACTIVITY_KINDS.takeOver,
      project: "demo",
    });

    expect(result.appended).toBe(false);
    expect(result.note).toContain("non-fatal");
  });
});
